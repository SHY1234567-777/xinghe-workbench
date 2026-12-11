const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sourcePath = path.join(__dirname, '..', 'src', 'app', '15-ai.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const calls = [];
const db = {
  STATUSES: [{ id: 9, name: '一咨·父母不知道', short: '父母不知道', key: 'c1_unaware' }],
  FLAGS: [{ key: 'maker', name: '创客' }],
  today: () => '2026-12-11',
  listClasses: async () => [{ id: 'c1', name: '星二A班' }],
  getClass: async () => ({ id: 'c1', name: '星二A班' }),
  listStudents: async () => [{ id: 's1', name: '张三' }],
  getStudent: async () => ({ id: 's1', name: '张三' }),
  listLessons: async () => [],
  listTasks: async () => [{ id: 't1', text: '联系家长' }],
  listShowRecords: async () => [],
  studentImpact: async () => ({ logs: 2, records: 1, weeklies: 3 }),
  classImpact: async () => ({ students: 2, homeworkDays: 4, weeklies: 3, records: 1, logs: 5 }),
  getForm: async () => ({ form: { title: '旧问卷', status: 'draft' } }),
  createForm: async () => { calls.push(['createForm']); return { ok: true, id: 'f1' }; },
  updateForm: async (id, patch) => { calls.push(['updateForm', id, patch]); return { ok: true, publish: { ok: true } }; },
  setStatus: async (...args) => { calls.push(['setStatus', ...args]); return { ok: true }; },
  saveFollowUp: async (data) => { calls.push(['saveFollowUp', data]); return { ok: true }; },
  addFollowLog: async (...args) => { calls.push(['addFollowLog', ...args]); return { ok: true }; },
  saveLesson: async (...args) => { calls.push(['saveLesson', ...args]); return { ok: true }; },
  setClassSchedule: async (...args) => { calls.push(['setClassSchedule', ...args]); return { ok: true }; },
  setTaskStatus: async (...args) => { calls.push(['setTaskStatus', ...args]); return { ok: true }; },
  saveShowRecord: async (data) => { calls.push(['saveShowRecord', data]); return { ok: true }; },
  createClass: async (data) => { calls.push(['createClass', data]); return { ok: true }; },
  updateClass: async (...args) => { calls.push(['updateClass', ...args]); return { ok: true }; },
  setFlag: async (...args) => { calls.push(['setFlag', ...args]); return { ok: true }; },
  deleteStudent: async (...args) => { calls.push(['deleteStudent', ...args]); return { ok: true }; },
  deleteClass: async (...args) => { calls.push(['deleteClass', ...args]); return { ok: true }; },
  deleteTask: async (...args) => { calls.push(['deleteTask', ...args]); return { ok: true }; },
  deleteForm: async (...args) => { calls.push(['deleteForm', ...args]); return { ok: true }; },
  deleteLesson: async (...args) => { calls.push(['deleteLesson', ...args]); return { ok: true }; },
  deleteShowRecord: async (...args) => { calls.push(['deleteShowRecord', ...args]); return { ok: true }; }
};

const context = { DB: db, S: {}, location: { protocol: 'https:' }, console };
vm.createContext(context);
vm.runInContext(source, context, { filename: sourcePath });

async function main() {
  const writeNames = ['createQuestionnaire', 'setStudentStatus', 'saveFollowUp', 'addFollowLog', 'recordLesson',
    'setClassSchedule', 'setTaskStatus', 'saveShowRecord', 'updateQuestionnaire', 'createClass', 'updateClass', 'setStudentFlag', 'deleteTeacherItem'];
  writeNames.forEach(name => assert(context.AI_WRITE[name], name + ' must require confirmation as a write tool'));

  const form = await context.aiExecWrite('createQuestionnaire', {
    title: '明天空闲时间', classIds: ['c1'], fields: [{ type: 'text', label: '可用时间' }], publish: false
  });
  assert.strictEqual(form.ok, true);
  assert.strictEqual(calls.find(call => call[0] === 'updateForm')[2].status, 'draft');

  assert.strictEqual((await context.aiExecWrite('setStudentStatus', { studentId: 's1', status: '父母不知道' })).ok, true);
  assert.strictEqual((await context.aiExecWrite('saveFollowUp', { studentId: 's1', nextAction: '联系', nextDate: '2026-12-12' })).ok, true);
  assert.strictEqual((await context.aiExecWrite('addFollowLog', { studentId: 's1', content: '已沟通' })).ok, true);
  assert.strictEqual((await context.aiExecWrite('recordLesson', { classId: 'c1', date: '2026-12-11', absentStudentIds: ['outside'] })).ok, false);
  assert.strictEqual((await context.aiExecWrite('recordLesson', { classId: 'c1', date: '2026-12-11', absentStudentIds: ['s1'] })).ok, true);
  assert.strictEqual((await context.aiExecWrite('setClassSchedule', { classId: 'c1', rules: [{ days: [6], time: '10:00' }] })).ok, true);
  assert.strictEqual((await context.aiExecWrite('setTaskStatus', { id: 't1', status: 'completed' })).ok, true);
  assert.strictEqual((await context.aiExecWrite('saveShowRecord', { classId: 'c1', members: ['outside'], scores: {} })).ok, false);
  assert.strictEqual((await context.aiExecWrite('saveShowRecord', { classId: 'c1', members: ['s1'], scores: {} })).ok, true);
  assert.strictEqual((await context.aiExecWrite('updateQuestionnaire', { formId: 'f1', title: '更新标题' })).ok, true);
  assert.strictEqual((await context.aiExecWrite('createClass', { name: '星二B班', openDate: '2026-12-11', level: '星2' })).ok, true);
  assert.strictEqual((await context.aiExecWrite('updateClass', { classId: 'c1', closed: true })).ok, true);
  assert.strictEqual((await context.aiExecWrite('setStudentFlag', { studentId: 's1', key: 'maker', value: true })).ok, true);
  assert.strictEqual((await context.aiExecWrite('deleteTeacherItem', { kind: 'class', id: 'c1' })).ok, true);
  assert.strictEqual(calls.find(call => call[0] === 'deleteClass')[1], 'c1');
  assert.strictEqual(context.AI_NO_UNDO.deleteTeacherItem, 1, '删除不会显示虚假的撤销能力');

  const proposal = context.aiProposalLines('createQuestionnaire', {
    title: '空闲时间', classIds: ['c1'], _classNames: ['星二A班'], fields: [{ label: '周几有空', type: 'checkbox', required: true }]
  });
  assert(proposal.some(line => line.includes('星二A班')));
  assert(proposal.some(line => line.includes('周几有空')));
  const deleteProposal = context.aiProposalLines('deleteTeacherItem', {
    kind: 'class', id: 'c1', _deleteLabel: '星二A班', _impact: { students: 2, homeworkDays: 4, weeklies: 3, records: 1, logs: 5 }
  });
  assert(deleteProposal.some(line => line.includes('2 名学生')));
  assert(deleteProposal.some(line => line.includes('不可撤销')));
  console.log('PASS AI 教师端读写工具均进入确认流程，问卷、教学、班级与删除预览正确');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
