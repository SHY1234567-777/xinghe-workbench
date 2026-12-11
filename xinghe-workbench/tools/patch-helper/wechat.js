/* 微信数据接入 —— 服务端封装（单一数据源：本机微信 4.x 本地库）。
 *
 * 职责：把 bridge/wechat_bridge.py（解密本机微信的 SQLCipher 库）包成子进程调用，
 * 并在这里把「接龙模板 / 周自评 / 学生信息表」解析成结构化数据。
 * 学生库在工作台云端（前端），这里只碰微信侧的数据：
 *   服务端：读本机微信 → 解析模板结构（日期/天数/名单+表情数）
 *   前端  ：发送者备注名 → 学生匹配 → 老师确认 → 落库
 *
 * 约束：
 *   - 只读。不发消息、不点微信界面、不改聊天记录。
 *   - 参数走 JSON stdin，不拼 shell 命令；消息正文由前端做 HTML 转义。
 *   - 只能在本地版（127.0.0.1:8848）用：云端沙箱里没有微信、也没有 Python。
 */
'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BRIDGE_SCRIPT = path.join(ROOT, 'bridge', 'wechat_bridge.py');
/* 读取库会往当前目录写 wechatauto_logs/，指到临时目录，别弄脏项目（也别被发布上传） */
const BRIDGE_CWD = path.join(os.tmpdir(), 'cici-wechat-bridge');

/* ---------- Python 环境 ---------- */

function pythonCandidates() {
  const list = [];
  if (process.env.CICI_WECHAT_PY) list.push(process.env.CICI_WECHAT_PY);
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  list.push(path.join(local, 'cici-wechat-bridge', 'venv', 'Scripts', 'python.exe'));
  list.push(path.join(ROOT, '.wechat-venv', 'Scripts', 'python.exe'));
  list.push('D:\\AI\\wechat-bridge-venv\\Scripts\\python.exe');   /* 开发机 */
  return list;
}

/* 光有 python.exe 不算装好：建了一半的环境（venv 建好、库没装上）也会留着一个
 * python.exe，排在正确环境前面就会一路报 "No module named 'wechatauto'"。
 * 所以必须真的 import 一次。 */
function usablePython(p) {
  try {
    if (!p || !fs.existsSync(p)) return false;
    const r = spawnSync(p, ['-c', 'import wechatauto'], { windowsHide: true, timeout: 30000 });
    return !!r && r.status === 0;
  } catch (e) {
    return false;
  }
}

/* 只缓存「找到可用环境」的结果。失败不缓存——老师装完环境回来点重试，
 * 不重启服务也能立刻生效。 */
let PY_OK = '';

function findPython() {
  if (PY_OK) return PY_OK;
  for (const p of pythonCandidates()) {
    if (usablePython(p)) { PY_OK = p; return p; }
  }
  return '';
}

/* ---------- 起进程、收发 JSON ---------- */

function runBridge(payload, timeoutMs) {
  return new Promise(function (resolve) {
    const py = findPython();
    if (!py) {
      return resolve({ ok: false, code: 'NoPython',
        message: '没找到能用的微信读取环境。双击 setup-wechat.bat 装一次'
          + '（在助手安装目录里，或工作台的 tools\\ 目录下）；'
          + '装过也要重跑一次——上次可能只建了环境、库没装成。' });
    }
    try { fs.mkdirSync(BRIDGE_CWD, { recursive: true }); } catch (e) {}
    let child;
    try {
      child = spawn(py, [BRIDGE_SCRIPT], { windowsHide: true, cwd: BRIDGE_CWD, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ ok: false, code: 'Spawn', message: '起不来微信读取进程：' + String(e && e.message || e) });
    }
    let out = '', err = '', done = false;
    const timer = setTimeout(function () {
      if (done) return;
      done = true;
      try { child.kill(); } catch (e) {}
      resolve({ ok: false, code: 'Timeout',
        message: '读微信超时（' + Math.round((timeoutMs || 60000) / 1000) + ' 秒）' });
    }, timeoutMs || 60000);
    child.stdout.on('data', function (d) { out += d.toString('utf8'); });
    child.stderr.on('data', function (d) { err += d.toString('utf8'); });
    child.on('error', function (e) {
      if (done) return;
      done = true; clearTimeout(timer);
      resolve({ ok: false, code: 'Spawn', message: '微信读取进程出错：' + String(e && e.message || e) });
    });
    child.on('close', function () {
      if (done) return;
      done = true; clearTimeout(timer);
      const line = String(out || '').trim().split('\n').pop() || '';
      let j = null;
      try { j = JSON.parse(line); } catch (e) {}
      if (!j) {
        return resolve({ ok: false, code: 'BadOutput',
          message: '微信读取没返回结果' + (err ? '：' + err.slice(-200) : '') });
      }
      resolve(j);
    });
    try { child.stdin.write(JSON.stringify(payload)); child.stdin.end(); } catch (e) {}
  });
}

function fromBridgeMsg(m) {
  return {
    id: String(m.id), kind: m.kind, sender: m.sender || '', senderName: m.senderName || '',
    isSend: !!m.isSend, timeMs: m.timeMs || 0,
    content: String(m.content || '').slice(0, 8000)
  };
}

/* 一次进程内扫完最近私聊（周自评 / 学生信息表 / 聊天搜索都走它） */
async function bridgeInbox(hours, chatLimit) {
  /* 周自评和聊天联系人保留原来的轻量扫描。信息表走全量私聊扫描，
   * 否则学生数超过最近 40 个会话时，明明在时间范围内的表也会被漏掉。 */
  const r = await runBridge({ action: 'directInbox', hours: hours,
    chats: chatLimit === undefined ? 40 : chatLimit }, 300000);
  if (!r.ok) return { ok: false, error: { code: r.code, message: r.message } };
  const msgs = (r.items || []).map(function (m) {
    return {
      id: String(m.id), kind: m.kind, sender: m.sender || '',
      sender_name: m.senderName || '', is_send: !!m.isSend,
      time_ms: m.timeMs || 0, content: String(m.content || ''),
      conversation_name: m.conversationName || '',
      conversation_id: m.conversation || ''
    };
  });
  return { ok: true, msgs: msgs, newCount: msgs.length, firstRun: false,
    sinceMs: r.sinceMs, untilMs: r.untilMs };
}

/* ---------- 对外接口 ---------- */

async function authStatus() {
  const d = await runBridge({ action: 'doctor' }, 120000);
  if (d.ok && d.keyOk) {
    return {
      authorized: true, nickname: '', driver: 'bridge',
      account: d.account || '', groups: d.groups || 0, chats: d.chats || 0,
      wechatRunning: !!d.wechatRunning
    };
  }
  return {
    authorized: false, driver: 'bridge',
    message: d.message || (d.code === 'NoPython' ? d.message : '读不到微信数据，确认微信已登录')
  };
}

/* 不需要扫码：微信桌面端自己登录着就行。保留这个动作是为了兼容前端流程。 */
async function loginStart() {
  const d = await runBridge({ action: 'doctor' }, 120000);
  return {
    ok: true, needManual: true,
    message: d.ok && d.keyOk
      ? '这台电脑的微信已经登录，可以直接拉取'
      : '请先在这台电脑上打开微信并登录，然后重试（不需要扫码授权）'
  };
}

async function accounts() {
  const r = await runBridge({ action: 'accounts' }, 120000);
  if (!r.ok) return { ok: false, error: { code: r.code, message: r.message } };
  return { ok: true, items: (r.items || []).map(function (a) {
    return {
      account_id: a.accountId || '', wxid: a.wxid || '',
      wechat_name: a.wxid || a.accountId || ''
    };
  }) };
}

async function conversations(accountId) {
  /* accountId 只是沿用旧接口的形参：本机微信只可能有一个已登录账号 */
  const r = await runBridge({ action: 'conversations', limit: 120 }, 180000);
  if (!r.ok) return { ok: false, error: { code: r.code, message: r.message } };
  /* 群聊才可能是接龙来源；按最后消息时间倒序给前端 */
  const items = (r.items || []).filter(function (x) { return x.isGroup; });
  items.sort(function (a, b) { return (b.lastTimeMs || 0) - (a.lastTimeMs || 0); });
  return { ok: true, items: items.map(function (x) {
    return {
      username: x.id, name: x.name, remark: '',
      lastTime: x.lastTimeMs || 0,
      lastMessage: String(x.summary || '').slice(0, 120)
    };
  }) };
}

/* 拉一段时间内的消息（升序返回）。maxPages 保留形参，桥内部自己翻页。 */
async function messagesList(accountId, conversation, sinceIso, untilIso, maxPages) {
  const since = Date.parse(sinceIso);
  const until = Date.parse(untilIso);
  const r = await runBridge({
    action: 'messages', conversation: conversation,
    sinceMs: isNaN(since) ? 0 : since,
    untilMs: isNaN(until) ? Date.now() : until,
    limit: 3000
  }, 180000);
  if (!r.ok) return { ok: false, error: { code: r.code, message: r.message } };
  return { ok: true, items: (r.items || []).map(fromBridgeMsg) };
}

/* ---------- 解析器：src/data 里的片段是唯一事实源，这里原样加载 ----------
 * 片段是浏览器脚本（var + 函数声明，顶层无副作用），包一个 Function 壳就能在
 * Node 里跑。改了解析器只改 src/data，服务端自动跟上，不存在两份拷贝。
 *
 * 2026-12-11 修复：老师电脑的本地助手包（%LOCALAPPDATA%\XingheAgent）只有
 * lib/wechat.js + agent + bridge，既没有 src/data 也没有 index.html，原来死读
 * src/data/*.js 必报 ENOENT。改为三级来源：
 *   1. src/data/*.js       —— 开发机 / 服务器，直接读，事实源。
 *   2. 同目录的解析器快照 —— 打包时由 tools/build-parser-snapshot.js 从 src/data
 *      自动生成 lib/_parser-snapshot.js，随包分发，老师端用它。
 *   3. 内嵌兜底            —— 万一快照也丢了，给出明确错误。
 * 快照由脚本生成、不手改，改解析器后重新打包即同步，不会两份拷贝漂移。 */
const PARSER_FILES = ['src/data/02-fields.js', 'src/data/03-parse-profile.js',
  'src/data/04-weekly.js', 'src/data/06-parse-checkin.js'];

function parserCodeFromSnapshot() {
  const p = path.join(__dirname, '_parser-snapshot.js');
  if (!fs.existsSync(p)) return null;
  return fs.readFileSync(p, 'utf8');
}

let PARSER = null;
function parser() {
  if (PARSER) return PARSER;
  const stubs = { db: {}, pad: n => (n < 10 ? '0' : '') + n };
  let code, from;
  try {
    code = PARSER_FILES.map(f => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
    from = 'src/data';
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const snap = parserCodeFromSnapshot();
    if (snap === null) {
      const err = new Error('解析规则缺失：本机既没有 src/data，也没有随包分发的解析快照 _parser-snapshot.js。请重装最新版本地助手。');
      err.code = 'ParserMissing';
      throw err;
    }
    code = snap;
    from = 'snapshot';
  }
  const fn = new Function('db', 'pad', 'addDays', 'todayStr', 'weekStart', code +
    ';return { parseHomeworkText: parseHomeworkText, recognizeWith: recognizeWith, parseWeeklyTitle: parseWeeklyTitle, WEEKLY_FIELDS: WEEKLY_FIELDS, PROFILE_FIELDS: PROFILE_FIELDS };');
  PARSER = fn(stubs.db, stubs.pad,
    d => d, () => '1970-01-01', d => d);
  PARSER.__from = from;
  return PARSER;
}

/* 本地库的正文偶尔带「wxid_xxx:」前缀（同一条消息被转发时留下的痕迹），解析前剥掉。
 * 只剥 wxid / 群号——绝不能把「时间: 7:00」这类正常内容当成前缀切掉。 */
function stripWxidPrefix(content) {
  return String(content || '').replace(/^\s*(wxid_[A-Za-z0-9_-]+|\d+@chatroom)\s*[:：]\s*/, '');
}

/* 判断一条消息是不是接龙模板（有「第 N 天」+ 日期 + 至少一个名单行） */
function looksLikeJielong(p) {
  return p && (p.dayNo !== null) && (p.date !== null) &&
    (p.tasks.length > 0 || p.entries.length > 0);
}

/* ---------- 接龙拉取：拉消息 → 逐条解析 → 只留模板消息 ---------- */

async function pullJielong(accountId, conversation, hours) {
  const until = new Date(Date.now() + 60 * 1000);
  const since = new Date(until.getTime() - Math.max(1, Math.min(hours || 48, 24 * 14)) * 3600 * 1000);
  const fmt = d => d.toISOString().replace(/\.\d{3}Z$/, '+00:00');
  const mr = await messagesList(accountId, conversation, fmt(since), fmt(until), 8);
  if (!mr.ok) return mr;
  const P = parser();
  const reposts = [];
  mr.items.forEach(function (m) {
    if (m.kind !== 'text') return;
    const body = stripWxidPrefix(m.content);
    if (body.indexOf('第') < 0 && body.indexOf('表情') < 0 && body.indexOf('接龙') < 0) return;
    const p = P.parseHomeworkText(body);
    if (!looksLikeJielong(p)) return;
    reposts.push({
      id: m.id, sender: m.sender, senderName: m.senderName, isSend: m.isSend,
      timeMs: m.timeMs,
      date: p.date, dayNo: p.dayNo, taskCount: p.taskCount,
      tasks: p.tasks.map(t => t.slice(0, 80)),
      entries: p.entries.map(e => ({ name: e.name, marks: e.marks })),
      rawHead: body.slice(0, 400),
      raw: body.slice(0, 8000)          /* 完整原文：给老师核对 + AI 复核用 */
    });
  });
  return { ok: true, reposts: reposts, sinceMs: since.getTime(), untilMs: until.getTime() };
}

/* ---------- 群里的周自评（偶有转发） ---------- */

async function pullWeekly(accountId, conversation, hours) {
  const until = new Date(Date.now() + 60 * 1000);
  const since = new Date(until.getTime() - Math.max(1, Math.min(hours || 24 * 7, 24 * 31)) * 3600 * 1000);
  const fmt = d => d.toISOString().replace(/\.\d{3}Z$/, '+00:00');
  const mr = await messagesList(accountId, conversation, fmt(since), fmt(until), 10);
  if (!mr.ok) return mr;
  const P = parser();
  const out = [];
  mr.items.forEach(function (m) {
    if (m.kind !== 'text') return;
    const body = stripWxidPrefix(m.content);
    if (body.indexOf('自评') < 0 && body.indexOf('▫️') < 0 && body.indexOf('周记') < 0) return;
    const rec = P.recognizeWith(body, P.WEEKLY_FIELDS);
    const title = P.parseWeeklyTitle(body);
    if (!rec.items.length && !title.name) return;
    out.push({
      id: m.id, sender: m.sender, senderName: m.senderName, isSend: m.isSend, timeMs: m.timeMs,
      titleName: title.name, titleWeek: title.week,
      fields: rec.items.map(it => ({ key: it.key, label: it.displayLabel, value: it.value, confidence: it.confidence, source: it.source })),
      unmatched: rec.unmatched.slice(0, 6),
      hitCount: rec.items.length, rawHead: body.slice(0, 300)
    });
  });
  return { ok: true, weeklies: out, sinceMs: since.getTime(), untilMs: until.getTime() };
}

/* ---------- 周自评批量拉取（私聊） ----------
 * 真实场景：学生把周自评私聊发给老师（群里偶有转发）。一次扫最近私聊，
 * 本地过滤出带模板特征的文本，逐条解析。老师自己发的（isSend / 「你的名字」占位）一律跳过。 */

function looksLikeWeekly(body) {
  return body.indexOf('自评') >= 0 || body.indexOf('▫️') >= 0 || body.indexOf('周记') >= 0;
}

async function pullWeeklyDirect(accountId, hours) {
  const until = new Date(Date.now() + 60 * 1000);
  const since = new Date(until.getTime() - Math.max(1, Math.min(hours || 24, 24 * 31)) * 3600 * 1000);
  const ex = await bridgeInbox(Math.max(1, Math.min(hours || 24, 24 * 31)));
  if (!ex.ok) return ex;
  try {
    const P = parser();
    const weeklies = [];
    for (const m of ex.msgs) {
      if (m.kind !== 'text') continue;
      if (m.is_send) continue;                       /* 老师自己发的（含空白模板）跳过 */
      const body = stripWxidPrefix(m.content || '');
      if (!looksLikeWeekly(body)) continue;
      if (body.indexOf('你的名字') >= 0) continue;    /* 空白模板被学生原样转回来的情况 */
      const rec = P.recognizeWith(body, P.WEEKLY_FIELDS);
      if (!rec.items.length) continue;               /* 纯闲聊里带个"自评"字样的 */
      const title = P.parseWeeklyTitle(body);
      weeklies.push({
        id: String(m.id), sender: m.sender || '', senderName: m.sender_name || '',
        conversationName: m.conversation_name || '', timeMs: m.time_ms || 0,
        titleName: title.name, titleWeek: title.week,
        fields: rec.items.map(it => ({ key: it.key, label: it.displayLabel, value: it.value, confidence: it.confidence, source: it.source })),
        hitCount: rec.items.length,
        highCount: rec.stats.high,
        rawHead: body.slice(0, 200),
        raw: body.slice(0, 8000)
      });
    }
    weeklies.sort(function (a, b) { return a.timeMs - b.timeMs; });
    return { ok: true, weeklies: weeklies, sinceMs: since.getTime(), untilMs: until.getTime(),
      newCount: ex.newCount, firstRun: ex.firstRun };
  } catch (e) {
    return { ok: false, error: { code: 'Parse', message: String(e && e.message || e) } };
  }
}

/* ---------- 信息表批量拉取 ----------
 * 信息表是「学生信息表💯」标题 + 1~18 编号字段的长文，特征非常明确：
 * 有「中英文名」行 + 好几个数字编号行。比周自评好认，误报极少。 */

function looksLikeProfile(body) {
  if (body.length < 100) return false;
  const hasTitle = body.indexOf('信息表') >= 0;
  const hasKey = body.indexOf('中英文名') >= 0;
  const numbered = (body.match(/(^|\n)\s*\d{1,2}\s*[.、．]/g) || []).length;
  return (hasTitle && numbered >= 5) || (hasKey && numbered >= 5) || (hasKey && hasTitle);
}

async function pullProfileDirect(accountId, hours) {
  const until = new Date(Date.now() + 60 * 1000);
  const since = new Date(until.getTime() - Math.max(1, Math.min(hours || 24 * 7, 24 * 31)) * 3600 * 1000);
  /* 信息表不能按「最近几个会话」截断。一个学生在范围内发过表，
   * 就应该被读到，即使他的会话在微信列表里排到 40 名以后。 */
  const ex = await bridgeInbox(Math.max(1, Math.min(hours || 24 * 7, 24 * 31)), 0);
  if (!ex.ok) return ex;
  try {
    const P = parser();
    const profiles = [];
    for (const m of ex.msgs) {
      if (m.kind !== 'text') continue;
      if (m.is_send) continue;
      const body = stripWxidPrefix(m.content || '');
      if (!looksLikeProfile(body)) continue;
      if (body.indexOf('你的名字') >= 0) continue;
      const rec = P.recognizeWith(body, P.PROFILE_FIELDS);
      /* 先按信息表结构纳入预览。老师的字段叫法可能和默认解析规则不同，
       * 不能因默认只认出少量字段就提前丢弃，否则后续 AI 模板核对也没有机会处理。 */
      profiles.push({
        id: String(m.id), sender: m.sender || '', senderName: m.sender_name || '',
        conversationName: m.conversation_name || '', timeMs: m.time_ms || 0,
        fields: rec.items.map(it => ({ key: it.key, label: it.displayLabel, value: it.value, confidence: it.confidence, source: it.source })),
        hitCount: rec.items.length,
        highCount: rec.stats.high,
        raw: body.slice(0, 8000)
      });
    }
    profiles.sort(function (a, b) { return a.timeMs - b.timeMs; });
    return { ok: true, profiles: profiles, sinceMs: since.getTime(), untilMs: until.getTime(),
      newCount: ex.newCount, firstRun: ex.firstRun };
  } catch (e) {
    return { ok: false, error: { code: 'Parse', message: String(e && e.message || e) } };
  }
}

/* ---------- 聊天记录读取（给问 AI 用的原文查询） ----------
 * 直接读最近私聊的原文（一次进程内扫完），不落盘缓存。
 * 只在本地版可用：微信数据本来就在这台机器上，不经云端。 */

/* 联系人列表：按会话聚合，带消息数、最后联系时间和最后一句话（截 60 字）。
 * AI 用它把「学生名字」对应到「微信联系人」，再拿名字去搜原文。 */
async function listChatContacts(accountId) {
  const r = await bridgeInbox(24 * 7);
  if (!r.ok) return r;
  const byConv = new Map();
  for (const m of r.msgs) {
    const name = m.conversation_name || m.sender_name || m.sender || '';
    if (!name) continue;
    let rec = byConv.get(name);
    if (!rec) { rec = { name, count: 0, lastTimeMs: 0, lastText: '' }; byConv.set(name, rec); }
    rec.count += 1;
    if ((m.time_ms || 0) >= rec.lastTimeMs) {
      rec.lastTimeMs = m.time_ms || 0;
      rec.lastText = String(m.content || '').replace(/\s+/g, ' ').slice(0, 60);
    }
  }
  const contacts = Array.from(byConv.values()).sort((a, b) => b.lastTimeMs - a.lastTimeMs);
  return { ok: true, contacts, totalMessages: r.msgs.length, newCount: r.newCount };
}

/* 搜聊天原文：contact（会话名/发送者，模糊匹配）+ hours（最近多少小时）+ keyword（可选）。
 * 命中太多时取最近的一批，单条截 300 字，别把模型上下文撑爆。 */
async function searchChatHistory(accountId, opts) {
  const o = opts || {};
  const hours = Math.max(1, Math.min(o.hours || 24 * 7, 24 * 31));
  const r = await bridgeInbox(hours);
  if (!r.ok) return r;
  const contact = String(o.contact || '').trim().toLowerCase();
  const kw = String(o.keyword || '').trim().toLowerCase();
  const sinceMs = Date.now() - hours * 3600 * 1000;
  let hit = r.msgs.filter(m => {
    if ((m.time_ms || 0) < sinceMs) return false;
    if (contact) {
      const cn = String(m.conversation_name || '') + '\u0000' + String(m.sender_name || '');
      if (cn.toLowerCase().indexOf(contact) < 0) return false;
    }
    if (kw && String(m.content || '').toLowerCase().indexOf(kw) < 0) return false;
    return true;
  });
  const totalMatched = hit.length;
  const limit = Math.max(1, Math.min(o.limit || 80, 150));
  hit = hit.slice(-limit);
  const messages = hit.map(m => {
    let text = String(m.content || '').replace(/\u2005/g, ' ');
    /* 图片/语音/文件等是 XML 结构，模型读了浪费上下文，转成占位标签 */
    if (/^\s*<\?xml/i.test(text)) {
      text = m.kind ? '[图片/文件等非文本消息]' : '[非文本消息]';
    }
    if (/撤回了一条消息/.test(text)) text = '[撤回了一条消息]';
    return {
      time: new Date(m.time_ms || 0).toLocaleString('zh-CN', { hour12: false }),
      from: m.is_send ? '我' : (m.sender_name || m.sender || ''),
      text: text.slice(0, 300)
    };
  });
  return { ok: true, contact: o.contact || '', hours, keyword: kw,
    totalMatched, returned: messages.length, messages,
    truncated: totalMatched > messages.length };
}

module.exports = {
  authStatus, loginStart, accounts, conversations,
  messagesList, pullJielong, pullWeekly, pullWeeklyDirect, pullProfileDirect,
  listChatContacts, searchChatHistory,
  _parser: parser, _bridgeInbox: bridgeInbox, _findPython: findPython,
  _looksLikeJielong: looksLikeJielong, _looksLikeProfile: looksLikeProfile,
  _looksLikeWeekly: looksLikeWeekly, _stripWxidPrefix: stripWxidPrefix
};
