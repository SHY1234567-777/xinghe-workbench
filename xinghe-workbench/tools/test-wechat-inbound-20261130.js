/* 微信对话通道 · 离线自测
 *
 * 不连微信、不连模型、不碰真实数据：用固定 payload 跑工具层，
 * 用桩替换 ai.chat 跑对话编排（读工具 / 写提案 / 确认 / 取消）。
 *
 * 用法：node tools/test-wechat-inbound-20261130.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

/* 会话文件写到临时目录，避免污染 data/wechat-chat.json */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'xinghe-chat-'));
process.env.REMIND_DATA_DIR = TMP;

const tools = require('../lib/ai-tools-server');
const ai = require('../lib/ai');

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}

const T = tools.todayStr();
const D1 = (function () { const d = new Date(); d.setDate(d.getDate() - 1); return d.toISOString().slice(0, 10); })();
const D2 = (function () { const d = new Date(); d.setDate(d.getDate() - 2); return d.toISOString().slice(0, 10); })();

function fixture() {
  return {
    version: 1,
    classes: [
      { id: 'c1', name: '1011', effective_count: 2, total_students: 2, closed: false, open_date: '2026-10-11' }
    ],
    students: [
      { id: 's1', name: '张三', en_name: 'Tom', class_id: 'c1', current_status: 6, status_updated_at: '2026-11-01', enroll_level: '星一', revenue_class_id: 'c1' },
      { id: 's2', name: '李四', en_name: 'Amy', class_id: 'c1', current_status: 2, status_updated_at: '2026-11-02', enroll_level: '星一', revenue_class_id: 'c1' }
    ],
    homework: [
      { id: 'h1', class_id: 'c1', date: D1, absent: ['s1'], none: false },
      { id: 'h2', class_id: 'c1', date: D2, absent: [], none: false }
    ],
    showRecords: [
      { id: 'sh1', date: '2026-11-20', scores: { s1: { overall: 'B' } } }
    ],
    profiles: { s1: { school: '某中学', mental_health: '不该外泄' } },
    followups: [{ student_id: 's1', next_action: '家长沟通', next_date: '2026-12-05' }],
    status_logs: [
      { id: 'l1', student_id: 's1', from_status: 9, to_status: 6, changed_at: '2026-11-01', reason: '' }
    ],
    tasks: [{ id: 't1', text: '交材料', date: T, done: false, time: '15:00' }],
    term: { name: '2026 秋', start_date: '2026-09-01', end_date: '2027-01-15' },
    settings: { targetRate: 0.6 },
    aiAudit: []
  };
}

async function main() {
  console.log('\n[1] 读工具');
  let p = fixture();
  const cls = tools.runRead('listClasses', {}, p);
  ok('listClasses 返回 1 个班', cls.classes && cls.classes.length === 1);
  ok('listClasses 带有效人数', cls.classes[0].effectiveCount === 2);

  const se = tools.runRead('searchStudents', { query: '张' }, p);
  ok('searchStudents 命中张三', se.students && se.students.length === 1 && se.students[0].name === '张三');
  ok('searchStudents 带状态名', se.students[0].statusName === '不同意');

  const ov = tools.runRead('getStudentOverview', { studentName: '张三' }, p);
  ok('getStudentOverview 命中', ov.student && ov.student.name === '张三');
  ok('概况含状态变动', Array.isArray(ov.statusTimeline) && ov.statusTimeline.length === 1);
  ok('概况不含心理字段', !('mental_health' in (ov.profile || {})));
  ok('作业完成率可算', ov.homework && ov.homework.rate === 0.5);

  const hw = tools.runRead('getHomeworkSummary', { className: '1011', weekStart: D2 }, p);
  ok('作业汇总有记录天数', hw.recordedDays === 2);
  ok('作业汇总按完成率升序', hw.perStudent.length === 2 && hw.perStudent[0].rate <= hw.perStudent[1].rate);
  ok('作业汇总整体完成率', hw.rate === 0.75);

  const tk = tools.runRead('listTasks', {}, p);
  ok('待办列出今天 1 条', tk.undone.length === 1 && tk.undone[0].text === '交材料');

  console.log('\n[2] 写工具（只改副本）');
  p = fixture();
  const w1 = tools.runWrite('updateStudentStatus', { studentName: '张三', status: '同意', reason: '已电话沟通' }, p);
  ok('改状态成功', w1.ok === true && w1.to === '同意');
  ok('学生状态已变', p.students[0].current_status === 4);
  ok('追加了一条状态记录', p.status_logs.length === 2 && p.status_logs[1].changed_by === 'wechat');
  ok('状态时间已更新', p.students[0].status_updated_at === T);

  const w2 = tools.runWrite('updateStudentStatus', { studentName: '张三', status: '同意' }, p);
  ok('重复改成同一状态被拒', w2.ok === false);

  const w3 = tools.runWrite('updateStudentStatus', { studentName: '张三', status: '瞎写' }, p);
  ok('非法状态被拒', w3.ok === false);

  const w4 = tools.runWrite('createTask', { text: '给家长回电话', date: T, time: '20:30' }, p);
  ok('加待办成功', w4.ok === true && p.tasks.length === 2);
  ok('待办带来源标记', p.tasks[1].note === '微信添加');

  ok('写工具识别正确', tools.isWrite('updateStudentStatus') && tools.isWrite('createTask') && !tools.isWrite('searchStudents'));

  console.log('\n[2b] 新增写工具');
  p = fixture();
  const ns = tools.runWrite('createStudent', { className: '1011', name: '王五', enName: 'Leo' }, p);
  ok('加学生成功', ns.ok === true && ns.student === '王五');
  ok('学生 id 顺延', ns.id === 'c1-s01');
  ok('班级人数重算', p.classes[0].total_students === 3 && p.classes[0].effective_count === 3);
  ok('档案同步建了英文名', p.profiles['c1-s01'] && p.profiles['c1-s01'].name_en === 'Leo');
  const ns2 = tools.runWrite('createStudent', { className: '1011', name: '张三' }, p);
  ok('同名给提示但仍允许', ns2.ok === true && ns2.duplicate === true);
  const ns3 = tools.runWrite('createStudent', { className: '9999', name: '赵六' }, p);
  ok('班级不存在被拒', ns3.ok === false);

  const hw2 = tools.runWrite('markHomework', { className: '1011', date: T, absent: ['李四'] }, p);
  ok('记作业成功', hw2.ok === true && hw2.absentCount === 1);
  const hw3 = tools.runWrite('markHomework', { className: '1011', date: T, absent: ['不存在的人'] }, p);
  ok('作业名单有错被拒', hw3.ok === false && hw3.error.indexOf('不存在的人') >= 0);

  const ls = tools.runWrite('saveLesson', { className: '1011', date: T, absent: ['张三'], note: '复习音标' }, p);
  ok('记上课成功', ls.ok === true && ls.absentCount === 1);
  ok('课次推进', ls.advanced === true && p.classes[0].lesson_no === 2);
  ok('上课记录落库', p.lessons.length === 1 && p.lessons[0].note === '复习音标');

  const ct = tools.runWrite('completeTask', { text: '交材料' }, p);
  ok('完成待办', ct.ok === true && ct.done === true);
  ok('待办状态同步', p.tasks[0].done === true && p.tasks[0].status === 'completed');

  const fu = tools.runWrite('saveFollowUp', {
    studentName: '张三', content: '家长说下周来试听', nextAction: '约试听', nextDate: '2026-12-05'
  }, p);
  ok('写跟进成功', fu.ok === true && fu.logged === true);
  ok('跟进记录落库', p.followups.length === 1 && p.followups[0].logs.length === 1);
  ok('下次跟进已存', p.followups[0].next_date === '2026-12-05');

  console.log('\n[3] 对话编排（用桩替换模型）');
  const chat = require('../lib/ai-chat-server');
  let queue = [];
  ai.chat = async function () {
    const next = queue.shift();
    if (!next) return { ok: false, message: '桩里没有下一句了' };
    return { ok: true, message: next };
  };

  /* 3.1 读工具循环 → 最终文字 */
  queue = [
    { content: '', tool_calls: [{ id: 'k1', type: 'function', function: { name: 'getClassSummary', arguments: JSON.stringify({ className: '1011' }) } }] },
    { content: '1011 班共 28 人，有效 27 人。' }
  ];
  const r1 = await chat.runTurn({ cfg: {}, payload: fixture(), text: '1011 班多少人', teacherId: 'tid_test_000001' });
  ok('读问题返回文字', r1.kind === 'text' && r1.text.indexOf('1011') >= 0);

  /* 3.2 写工具 → 只出提案 */
  queue = [
    { content: '', tool_calls: [{ id: 'k2', type: 'function', function: { name: 'updateStudentStatus', arguments: JSON.stringify({ studentName: '张三', status: '同意' }) } }] }
  ];
  const r2 = await chat.runTurn({ cfg: {}, payload: fixture(), text: '把张三改成同意', teacherId: 'tid_test_000001' });
  ok('写操作先出提案', r2.kind === 'proposal' && r2.text.indexOf('确认') >= 0);
  ok('提案里没有「已改」', r2.text.indexOf('已改') < 0);
  ok('提案已挂起', !!chat.getPending('tid_test_000001'));
  const sess2 = chat._session('tid_test_000001');
  ok('提案不进对话记忆', !sess2.msgs.some(function (m) {
    return m.role === 'assistant' && m.content.indexOf('准备') === 0;
  }));

  /* 3.3 回「确认」→ 交回上层执行 */
  const r3 = await chat.runTurn({ cfg: {}, payload: fixture(), text: '确认', teacherId: 'tid_test_000001' });
  ok('确认后返回 execute', r3.kind === 'execute' && r3.name === 'updateStudentStatus');
  ok('确认后提案已清空', !chat.getPending('tid_test_000001'));

  /* 3.4 回「取消」→ 不改 */
  queue = [
    { content: '', tool_calls: [{ id: 'k3', type: 'function', function: { name: 'createTask', arguments: JSON.stringify({ text: '测试待办' }) } }] }
  ];
  await chat.runTurn({ cfg: {}, payload: fixture(), text: '加个待办', teacherId: 'tid_test_000001' });
  const r4 = await chat.runTurn({ cfg: {}, payload: fixture(), text: '取消', teacherId: 'tid_test_000001' });
  ok('取消后返回 cancel', r4.kind === 'cancel');
  ok('取消后提案已清空', !chat.getPending('tid_test_000001'));

  /* 3.5 单发一个「1」不调模型 */
  queue = [];
  const r5 = await chat.runTurn({ cfg: {}, payload: fixture(), text: '1', teacherId: 'tid_test_000001' });
  ok('「1」直接回执不调模型', r5.kind === 'text' && r5.text.indexOf('收到') >= 0);

  console.log('\n[4] 重复消息去重');
  ok('首次不是重复', chat.seenMessage('tid_test_000002', 'm1') === false);
  ok('第二次判定重复', chat.seenMessage('tid_test_000002', 'm1') === true);

  console.log('\n[5] 入站全链路（桩掉通道和网关）');
  const remind = require('../lib/remind');
  const inbound = require('../lib/wechat-inbound');

  let storeState = { payload: fixture(), at: 'v1' };
  let putCalls = 0;
  let conflictOnce = false;
  const sent = [];

  remind.load = function () {};
  remind.teacherRecord = function () { return { subject: 'sub1' }; };
  remind.resolveSubjectByKey = async function () { return ''; };
  remind.fetchWorkbench = async function () {
    return { payload: JSON.parse(JSON.stringify(storeState.payload)), updatedAt: storeState.at };
  };
  remind.putWorkbench = async function (sub, payload, expected) {
    putCalls++;
    if (conflictOnce) { conflictOnce = false; storeState.at = storeState.at + 'x'; return { ok: false, conflict: true }; }
    if (expected !== storeState.at) return { ok: false, conflict: true };
    storeState.payload = payload;
    storeState.at = 'v' + (putCalls + 1);
    return { ok: true, updatedAt: storeState.at };
  };
  remind.sendRaw = async function (tid, text) { sent.push(text); return 'ok'; };

  /* 5.1 没绑定：提示去绑定 */
  remind.teacherRecord = function () { return { subject: '' }; };
  await inbound.handle({ teacherId: 'tid_test_000010', text: '你好', messageId: 'i0' });
  ok('未绑定给出绑定提示', sent.length === 1 && sent[0].indexOf('扫码') >= 0);

  /* 5.2 读问题：直接回文字 */
  remind.teacherRecord = function () { return { subject: 'sub1' }; };
  queue = [
    { content: '', tool_calls: [{ id: 'q1', type: 'function', function: { name: 'listClasses', arguments: '{}' } }] },
    { content: '你现在有 1 个班：1011，有效 27 人。' }
  ];
  await inbound.handle({ teacherId: 'tid_test_000011', text: '我有几个班', messageId: 'i1' });
  ok('读问题回了班级信息', sent[sent.length - 1].indexOf('1011') >= 0);

  /* 5.3 写提案 → 确认 → 真正落库 */
  queue = [
    { content: '', tool_calls: [{ id: 'q2', type: 'function', function: { name: 'updateStudentStatus', arguments: JSON.stringify({ studentName: '张三', status: '同意' }) } }] }
  ];
  await inbound.handle({ teacherId: 'tid_test_000012', text: '把张三改成同意', messageId: 'i2' });
  ok('写操作先回提案', sent[sent.length - 1].indexOf('回复「确认」') >= 0);
  ok('提案阶段没有落库', putCalls === 0);

  /* 确认时先制造一次版本冲突，验证重取重试 */
  conflictOnce = true;
  await inbound.handle({ teacherId: 'tid_test_000012', text: '确认', messageId: 'i3' });
  ok('确认后写入了数据', putCalls >= 1);
  ok('状态真的改了', storeState.payload.students[0].current_status === 4);
  ok('回复告知已改', sent[sent.length - 1].indexOf('已改') >= 0);
  ok('审计留痕', (storeState.payload.aiAudit || []).some(function (a) { return a.tool === 'updateStudentStatus'; }));

  /* 5.4 取消：不落库 */
  const before = putCalls;
  queue = [
    { content: '', tool_calls: [{ id: 'q3', type: 'function', function: { name: 'createTask', arguments: JSON.stringify({ text: '不该被加进去' }) } }] }
  ];
  await inbound.handle({ teacherId: 'tid_test_000013', text: '加个待办', messageId: 'i4' });
  await inbound.handle({ teacherId: 'tid_test_000013', text: '取消', messageId: 'i5' });
  ok('取消后没有新的写入', putCalls === before);
  ok('取消有回复', sent[sent.length - 1].indexOf('已取消') >= 0);

  console.log('\n结果：' + pass + ' 通过，' + fail + ' 失败');
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  process.exit(fail ? 1 : 0);
}

main().catch(function (e) {
  console.error('测试崩了：', e);
  process.exit(2);
});
