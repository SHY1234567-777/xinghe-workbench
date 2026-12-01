/* 微信入站消息处理
 *
 * 一条老师消息进来后要做的事：
 *   1. 校验、去重、限流
 *   2. 用 deviceKey 找到这个老师的天关编号，再取他那份最新数据
 *   3. 交给 ai-chat-server 跑一轮对话（读工具直接跑，写工具只出提案）
 *   4. 老师说「确认」时，在最新数据上执行写入，带版本号落库，冲突重试一次
 *   5. 把结果回发到同一个微信对话
 *
 * 这一层不接收任何未鉴权的公网请求：调用方必须是 clawbot 服务，带共享密钥。
 */
'use strict';

const cfg = require('./config');
const remind = require('./remind');
const chat = require('./ai-chat-server');
const tools = require('./ai-tools-server');

const RATE_MAX = 12;          /* 每个老师每分钟最多 12 条，防刷和防模型费用失控 */
const RATE_WINDOW = 60000;
const rate = new Map();       /* tid -> [ts...] */

function rateOk(tid) {
  const now = Date.now();
  const arr = (rate.get(tid) || []).filter(function (t) { return now - t < RATE_WINDOW; });
  if (arr.length >= RATE_MAX) {
    rate.set(tid, arr);
    return false;
  }
  arr.push(now);
  rate.set(tid, arr);
  return true;
}

function validTid(tid) {
  return /^[0-9a-zA-Z_-]{12,64}$/.test(String(tid || ''));
}

/* 写进 aiAudit：谁在什么时候通过微信改了什么。排查和追责都靠它。 */
function audit(payload, name, args, result) {
  payload.aiAudit = Array.isArray(payload.aiAudit) ? payload.aiAudit : [];
  payload.aiAudit.push({
    id: 'wa' + Date.now(),
    at: new Date().toISOString(),
    by: 'wechat',
    tool: name,
    args: args || {},
    result: result && result.ok === false ? ('失败：' + result.error) : '成功'
  });
  if (payload.aiAudit.length > 200) payload.aiAudit = payload.aiAudit.slice(-200);
}

/* 在最新数据上执行写操作；版本号对不上就重取一次再试。
 * 这样老师在网页上刚好也在改的时候，不会把对方的改动冲掉。 */
async function executeWrite(sub, name, args) {
  let lastErr = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    let wb;
    try {
      wb = await remind.fetchWorkbench(sub);
    } catch (e) {
      return { ok: false, error: '取不到数据：' + String((e && e.message) || e).slice(0, 80) };
    }
    const r = tools.runWrite(name, args, wb.payload);
    if (!r.ok) return r;
    audit(wb.payload, name, args, r);
    try {
      const put = await remind.putWorkbench(sub, wb.payload, wb.updatedAt);
      if (put.ok) return { ok: true, result: r, updatedAt: put.updatedAt };
      lastErr = '版本冲突';
    } catch (e) {
      lastErr = String((e && e.message) || e);
    }
  }
  return { ok: false, error: '数据刚被别处改过，没敢覆盖（' + lastErr.slice(0, 60) + '），再说一次' };
}

function writeReply(name, r) {
  if (!r.ok) return '没改成：' + String(r.error || '未知原因').slice(0, 120) + '。';
  if (name === 'createStudent') {
    return '已添加：「' + r.student + '」已加入 ' + r.className + ' 班（' + r.statusName + '）。' +
      (r.duplicate ? '\n注意：这个班原来就有同名的人，确认没建重。' : '');
  }
  if (name === 'updateStudentStatus') {
    return '已改：「' + r.student + '」' + r.from + ' → ' + r.to + '（' + r.at + '）。';
  }
  if (name === 'completeTask') {
    return (r.done ? '已标记完成：「' : '已恢复未完成：「') + r.text + '」。';
  }
  if (name === 'markHomework') {
    const who = Array.isArray(r.absentNames) ? r.absentNames.join('、') : '';
    return '已记录：' + r.className + ' ' + r.date + ' 作业，' +
      (r.absentCount ? who + ' 没交（' + r.absentCount + ' 人）' : '全班都交了') + '。';
  }
  if (name === 'saveLesson') {
    return '已记录：' + r.className + ' ' + r.date + ' 上课，' +
      (r.absentCount ? '缺勤 ' + r.absentCount + ' 人' : '全勤') +
      (r.advanced ? '，课次推进到第 ' + r.lessonNo + ' 节' : '') + '。';
  }
  if (name === 'saveFollowUp') {
    const bits = [];
    if (r.logged) bits.push('加了一条沟通记录');
    if (r.nextAction) bits.push('下次：' + r.nextAction + (r.nextDate ? '（' + r.nextDate + '）' : ''));
    else if (r.nextDate) bits.push('下次跟进 ' + r.nextDate);
    return '已更新「' + r.student + '」的跟进：' + (bits.join('；') || '已保存') + '。';
  }
  if (name === 'createTask') {
    const when = [r.date, r.time].filter(Boolean).join(' ');
    return '已加入待办：「' + r.text + '」，时间 ' + when + '。';
  }
  return '已执行。';
}

/**
 * 处理一条入站消息。调用方不等待结果也能工作（内部会自己回发）。
 * @returns {Promise<{ok:boolean, reply?:string, skipped?:string}>}
 */
async function handle(opts) {
  const tid = String(opts.teacherId || '').trim();
  const text = String(opts.text || '').trim();
  const messageId = String(opts.messageId || '');

  if (!validTid(tid)) return { ok: false, skipped: 'teacherId 不合法' };
  if (!text) return { ok: false, skipped: '空消息' };
  if (chat.seenMessage(tid, messageId)) return { ok: true, skipped: '重复消息' };
  if (!rateOk(tid)) {
    await safeSend(tid, '消息太密了，等一分钟再说。');
    return { ok: true, skipped: '限流' };
  }

  remind.load();
  const rec = remind.teacherRecord(tid);
  let sub = rec && rec.subject;
  /* 老绑定迁移过来可能没有 subject：用 deviceKey 反查一次，避免让老师重扫码。 */
  if (!sub) {
    sub = await remind.resolveSubjectByKey(tid);
  }
  if (!sub) {
    const msg = '还没把这个微信和工作台账号对上。请打开工作台 → 设置 → 微信，扫码完成绑定后再试。';
    await safeSend(tid, msg);
    return { ok: true, reply: msg };
  }

  let wb;
  try {
    wb = await remind.fetchWorkbench(sub);
  } catch (e) {
    const msg = '读不到你的工作台数据（' + String((e && e.message) || e).slice(0, 80) + '）。确认工作台能正常打开后再试。';
    await safeSend(tid, msg);
    return { ok: false, reply: msg };
  }

  let out;
  try {
    out = await chat.runTurn({
      cfg: cfg.deepseek,
      payload: wb.payload,
      text: text,
      teacherId: tid
    });
  } catch (e) {
    const msg = '处理你的消息时出错了，稍后再试一次。';
    await safeSend(tid, msg);
    return { ok: false, reply: msg, error: String((e && e.message) || e) };
  }

  if (out.kind === 'execute') {
    const r = await executeWrite(sub, out.name, out.args);
    const msg = writeReply(out.name, r);
    await safeSend(tid, msg);
    return { ok: r.ok, reply: msg, tool: out.name };
  }

  await safeSend(tid, out.text);
  return { ok: out.kind !== 'error', reply: out.text, kind: out.kind };
}

async function safeSend(tid, text) {
  try {
    await remind.sendRaw(tid, text);
  } catch (e) {
    /* 发不出去（额度用完/会话过期）只能记日志，不能让整条链路崩掉 */
    console.error('[wechat-inbound] 回复失败 ' + String(tid).slice(0, 6) + '…: ' + String((e && e.message) || e).slice(0, 120));
  }
}

module.exports = { handle: handle };
