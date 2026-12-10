/* 数据层回归测试（不依赖浏览器）
 *
 * 目的：改待办模型之前，先把现有行为锁住。改完如果这些挂了，说明碰坏了老功能。
 *
 * 用法：node tools/test-db.js
 *
 * 加载方式：把 src/data/*.js 拼起来，在一个假 window 里执行。
 * 数据层不碰 document / navigator，只依赖 localStorage，所以能在 Node 里跑。
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const dataDir = path.join(__dirname, '..', 'src', 'data');

function loadDB(sharedStore) {
  const code = fs.readdirSync(dataDir)
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => fs.readFileSync(path.join(dataDir, f), 'utf8'))
    .join('\n');

  const store = sharedStore || new Map();
  const win = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    fetch: () => Promise.reject(new Error('offline')),
    setTimeout,
    clearTimeout,
  };
  win.window = win;

  const sandbox = { window: win, console, setTimeout, clearTimeout, fetch: win.fetch, Promise, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'data-bundle.js' });

  if (!sandbox.window.CiciDB) throw new Error('数据层没有挂上 window.CiciDB');
  return { DB: sandbox.window.CiciDB, store };
}

/* ---------------- 迷你测试框架 ---------------- */

let pass = 0;
let fail = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log('  ok   ' + name);
  } catch (e) {
    fail += 1;
    failures.push({ name, error: e });
    console.log('  FAIL ' + name + '  →  ' + (e && e.message));
  }
}

const TODAY = (() => {
  const d = new Date();
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
})();

/* ---------------- 用例 ---------------- */

(async function main() {
  const { DB, store } = loadDB();
  await DB.init();

  console.log('\n待办（现状行为）');

  await test('加一条能在当天列表里读到', async () => {
    const r = await DB.addTask({ text: '交教研材料', date: TODAY });
    assert.strictEqual(r.ok, true);
    const list = await DB.listTasks(TODAY, TODAY);
    assert.ok(list.some((t) => t.text === '交教研材料'));
  });

  await test('空文本被拒绝', async () => {
    const r = await DB.addTask({ text: '   ', date: TODAY });
    assert.strictEqual(r.ok, false);
  });

  await test('超过 60 字被拒绝', async () => {
    const r = await DB.addTask({ text: '啊'.repeat(61), date: TODAY });
    assert.strictEqual(r.ok, false);
  });

  await test('同 ref 不会堆重复（跟进抽屉反复保存）', async () => {
    const a = await DB.addTask({ text: '跟进示例午', date: TODAY, ref: 'fu:s1:2026-11-13' });
    const b = await DB.addTask({ text: '跟进示例午', date: TODAY, ref: 'fu:s1:2026-11-13' });
    assert.strictEqual(a.ok, true);
    assert.strictEqual(b.dup, true);
    assert.strictEqual(a.task.id, b.task.id);
    const list = await DB.listTasks(TODAY, TODAY);
    assert.strictEqual(list.filter((t) => t.ref === 'fu:s1:2026-11-13').length, 1);
  });

  await test('勾选后 done 为 true，再点回 false', async () => {
    const r = await DB.addTask({ text: '整理周报', date: TODAY });
    const id = r.task.id;
    const t1 = await DB.toggleTask(id);
    assert.strictEqual(t1.done, true);
    const t2 = await DB.toggleTask(id);
    assert.strictEqual(t2.done, false);
  });

  await test('删除后不在列表里', async () => {
    const r = await DB.addTask({ text: '临时加一条', date: TODAY });
    await DB.deleteTask(r.task.id);
    const list = await DB.listTasks(TODAY, TODAY);
    assert.ok(!list.some((t) => t.id === r.task.id));
  });

  await test('未完成永远排在已完成前面', async () => {
    const list = await DB.listTasks(TODAY, TODAY);
    const firstDone = list.findIndex((t) => t.done);
    if (firstDone >= 0) {
      assert.ok(list.slice(firstDone).every((t) => t.done), '已完成后面不该再出现未完成');
    }
  });

  await test('日期区间过滤生效', async () => {
    const far = '2030-01-01';
    const r = await DB.addTask({ text: '很远的一条', date: far });
    const near = await DB.listTasks(TODAY, TODAY);
    const wide = await DB.listTasks(TODAY, '2030-12-31');
    assert.ok(!near.some((t) => t.id === r.task.id));
    assert.ok(wide.some((t) => t.id === r.task.id));
  });

  console.log('\n配置与持久化');

  await test('settings 读写', async () => {
    await DB.setSetting('teacherName', 'Cici');
    const v = await DB.getSetting('teacherName', '');
    assert.strictEqual(v, 'Cici');
  });

  await test('换成新实例重新加载后，之前写的数据还在', async () => {
    const before = await DB.listTasks(TODAY, TODAY);
    assert.ok(before.length > 0, '前置：今天必须有待办');

    const { DB: DB2 } = loadDB(store);   // 共用同一份 localStorage
    await DB2.init();
    const after = await DB2.listTasks(TODAY, TODAY);
    assert.strictEqual(after.length, before.length, '重新加载后条数应一致：' + before.length + ' vs ' + after.length);
    // 注意：不能对两个 vm 沙箱里的数组用 deepStrictEqual —— 原型链不同会误判。
    // 比 JSON 字符串最稳。
    assert.strictEqual(
      JSON.stringify(after.map((t) => t.id).sort()),
      JSON.stringify(before.map((t) => t.id).sort()),
      '重新加载后应拿到同一批待办'
    );
  });

  await test('导出的备份是合法 JSON 且带版本', async () => {
    const raw = await DB.exportAll();
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    assert.ok(obj && typeof obj === 'object');
    assert.ok('version' in obj || 'tasks' in obj);
  });

  /* ---------------- 待办换代（2026-11-13） ---------------- */

  async function fresh() {
    const r = loadDB();
    await r.DB.init();
    return r;
  }

  console.log('\n待办换代');

  await test('老数据（只有 8 字段）加载后自动补 status/source', async () => {
    const store2 = new Map();
    const legacy = {
      version: 1, region: '',
      term: { id: 't1', name: '本学期', start_date: '', end_date: '' },
      settings: {}, classes: [], students: [], status_logs: [], profiles: {}, records: [],
      weeklies: [], homework: [], pastes: [], lessons: [],
      tasks: [{ id: 'old1', date: TODAY, time: '', text: '老待办', done: false, done_at: '', created_at: TODAY, ref: '' }],
      hwAliases: {}, handoffs: {}, assessments: [], showRecords: [], showAudios: [],
      followups: [], plans: [], packs: [], profileTouchedAt: {}, meta: { lastBackupAt: null, backupCount: 0 }, aiAudit: []
    };
    store2.set('cici_workbench_v0', JSON.stringify(legacy));
    const { DB: D } = loadDB(store2);
    await D.init();
    const list = await D.listTasks(TODAY, TODAY);
    assert.strictEqual(list.length, 1, '老待办不该丢');
    assert.strictEqual(list[0].status, 'pending_followup');
    assert.strictEqual(list[0].source, 'adhoc');
    assert.strictEqual(list[0].done, false);
  });

  await test('老数据里 done=true 的补成 completed', async () => {
    const store2 = new Map();
    store2.set('cici_workbench_v0', JSON.stringify({
      version: 1, region: '', term: { id: 't1', name: '', start_date: '', end_date: '' },
      settings: {}, classes: [], students: [], status_logs: [], profiles: {}, records: [],
      weeklies: [], homework: [], pastes: [], lessons: [],
      tasks: [{ id: 'old2', date: TODAY, text: '做完了的', done: true, done_at: TODAY, created_at: TODAY, ref: '' }],
      hwAliases: {}, handoffs: {}, assessments: [], showRecords: [], showAudios: [],
      followups: [], plans: [], packs: [], profileTouchedAt: {}, meta: {}, aiAudit: []
    }));
    const { DB: D } = loadDB(store2);
    await D.init();
    const list = await D.listTasks(TODAY, TODAY);
    assert.strictEqual(list[0].status, 'completed');
  });

  await test('勾选 → completed，取消 → 回 pending_followup', async () => {
    const r = await DB.addTask({ text: '状态同步测试', date: TODAY });
    assert.strictEqual(r.task.status, 'pending_followup');
    const on = await DB.toggleTask(r.task.id);
    assert.strictEqual(on.status, 'completed');
    const off = await DB.toggleTask(r.task.id);
    assert.strictEqual(off.status, 'pending_followup');
  });

  await test('setTaskStatus 能设「进行中」，不再被打回待跟进', async () => {
    const r = await DB.addTask({ text: '在做的任务', date: TODAY });
    const s = await DB.setTaskStatus(r.task.id, 'in_progress');
    assert.strictEqual(s.task.status, 'in_progress');
    assert.strictEqual(s.task.done, false);
    const bad = await DB.setTaskStatus(r.task.id, '乱写的状态');
    assert.strictEqual(bad.ok, false);
  });

  await test('updateTask 只改传进来的字段', async () => {
    const r = await DB.addTask({ text: '原标题', date: TODAY, target: 'Ryan' });
    await DB.updateTask(r.task.id, { note: '补一句备注' });
    const list = await DB.listTasks(TODAY, TODAY);
    const t = list.filter((x) => x.id === r.task.id)[0];
    assert.strictEqual(t.text, '原标题', '没传 text 就不该改标题');
    assert.strictEqual(t.target, 'Ryan', '没传 target 就该保留');
    assert.strictEqual(t.note, '补一句备注');
  });

  console.log('\n固定规则');

  await test('每周一三五，7 天生成 3 条', async () => {
    const { DB: D } = await fresh();
    await D.saveTemplate({ title: '备课', rule: { type: 'weekly', weekdays: [1, 3, 5] } });
    const r = await D.ensureRange('2026-11-16', '2026-11-22');   /* 周一到周日 */
    assert.strictEqual(r.created, 3);
  });

  await test('再跑一次不重复生成', async () => {
    const { DB: D } = await fresh();
    await D.saveTemplate({ title: '备课', rule: { type: 'weekly', weekdays: [1, 3, 5] } });
    await D.ensureRange('2026-11-16', '2026-11-22');
    const again = await D.ensureRange('2026-11-16', '2026-11-22');
    assert.strictEqual(again.created, 0, '只补缺，不覆盖');
  });

  await test('删掉的实例不会复活', async () => {
    const { DB: D } = await fresh();
    await D.saveTemplate({ title: '备课', rule: { type: 'weekly', weekdays: [1, 3, 5] } });
    await D.ensureRange('2026-11-16', '2026-11-22');
    const list = await D.listTasks('2026-11-16', '2026-11-22');
    await D.deleteTask(list[0].id);
    const after = await D.ensureRange('2026-11-16', '2026-11-22');
    assert.strictEqual(after.created, 0, '删了又长出来是最典型的生成式 bug');
    const left = await D.listTasks('2026-11-16', '2026-11-22');
    assert.strictEqual(left.length, 2);
  });

  await test('每日规则 7 天生成 7 条', async () => {
    const { DB: D } = await fresh();
    await D.saveTemplate({ title: '打卡', rule: { type: 'daily' } });
    const r = await D.ensureRange('2026-11-23', '2026-11-29');
    assert.strictEqual(r.created, 7);
  });

  await test('待确认（confirmed=false）的规则不生成', async () => {
    const { DB: D } = await fresh();
    await D.saveTemplate({ title: '待确认事项', rule: { type: 'weekly', weekdays: [2] }, confirmed: false });
    const r = await D.ensureRange('2026-11-24', '2026-11-24');   /* 周二 */
    assert.strictEqual(r.created, 0);
  });

  await test('停用的规则不生成，重新启用后才生成', async () => {
    const { DB: D } = await fresh();
    const t = await D.saveTemplate({ title: '例会', rule: { type: 'weekly', weekdays: [1] }, enabled: false });
    const off = await D.ensureRange('2026-11-16', '2026-11-16');
    assert.strictEqual(off.created, 0, '停用就不该出现');
    await D.toggleTemplate(t.template.id, true);
    const on = await D.ensureRange('2026-11-16', '2026-11-16');
    assert.strictEqual(on.created, 1);
  });

  await test('同名同星期的规则复用，不重复建', async () => {
    const { DB: D } = await fresh();
    const a = await D.saveTemplate({ title: '备课', rule: { type: 'weekly', weekdays: [1] } });
    const b = await D.saveTemplate({ title: '备课', rule: { type: 'weekly', weekdays: [1] } });
    assert.strictEqual(b.dup, true);
    assert.strictEqual(a.template.id, b.template.id);
    const list = await D.listTemplates();
    assert.strictEqual(list.length, 1);
  });

  await test('规则生成的实例带 genKey 和 source=fixed', async () => {
    const { DB: D } = await fresh();
    await D.saveTemplate({ title: '周报', rule: { type: 'weekly', weekdays: [5] } });
    await D.ensureRange('2026-11-16', '2026-11-22');
    const list = await D.listTasks('2026-11-16', '2026-11-22');
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].source, 'fixed');
    assert.ok(list[0].genKey.indexOf('|2026-11-20') > 0);
  });

  console.log('\n周计划');

  await test('存入后能读回，父子关系不丢', async () => {
    const { DB: D } = await fresh();
    await D.saveWeekPlan('2026-11-16', [
      { id: 'a', title: '教研团工作', done: false, parentId: null, order: 0 },
      { id: 'b', title: '跟进老师', done: false, parentId: 'a', order: 1 },
      { id: 'c', title: '发音跟进', done: true, parentId: 'b', order: 2 }
    ]);
    const p = await D.getWeekPlan('2026-11-16');
    assert.strictEqual(p.items.length, 3);
    assert.strictEqual(p.items[1].parentId, 'a');
    assert.strictEqual(p.items[2].done, true);
    assert.strictEqual(p.weekOf, '2026-11-16');
  });

  await test('勾选计划项会落库', async () => {
    const { DB: D } = await fresh();
    await D.saveWeekPlan('2026-11-16', [{ id: 'x', title: '一条计划', done: false }]);
    const r = await D.togglePlanItem('2026-11-16', 'x');
    assert.strictEqual(r.done, true);
    const p = await D.getWeekPlan('2026-11-16');
    assert.strictEqual(p.items[0].done, true);
  });

  await test('没有计划的周返回空数组，不报错', async () => {
    const { DB: D } = await fresh();
    const p = await D.getWeekPlan('2027-01-04');
    assert.strictEqual(p.items.length, 0);
    assert.strictEqual(p.weekOf, '2027-01-04');
  });

  console.log('\n旧教研数据导入');

  function legacySample() {
    return {
      version: 4,
      tasks: [
        { id: 'a1', genKey: 't1|2026-11-16', originDate: '2026-11-16', title: '备课', source: 'fixed',
          tag: 'routine', date: '2026-11-16', start: '19:00', end: '21:00', timeLabel: '晚上',
          due: '', owner: 'Cici', target: '', status: 'in_progress', waiting: '', nextStep: '准备 Unit 7',
          followUp: '', link: { url: 'https://x', label: '课件' }, note: '', unconfirmed: false,
          light: false, createdAt: '2026-11-01', updatedAt: '2026-11-10' },
        { id: 'a2', title: '交材料', source: 'adhoc', tag: 'campus', date: '2026-11-13',
          status: 'pending_followup', done: false },
        { id: 'a3', title: '   ', source: 'adhoc', date: '2026-11-13' }
      ],
      templates: [
        { id: 't1', title: '备课', rule: { type: 'weekly', weekdays: [1, 3] },
          start: '19:00', timeLabel: '晚上', tag: 'routine', enabled: true, confirmed: true },
        { id: 't2', title: '待确认的事项', rule: { type: 'weekly', weekdays: [5] },
          enabled: true, confirmed: false },
        { id: 't3', title: '', rule: { type: 'daily' } }
      ],
      weekPlans: {
        '2026-11-16': { items: [
          { id: 'p1', title: '教研团', done: false, parentId: null, order: 0 },
          { id: 'p2', title: '跟进老师', done: true, parentId: 'p1', order: 1 }
        ] }
      },
      tombstones: ['t1|2026-11-18']
    };
  }

  await test('dryRun 不写任何东西', async () => {
    const { DB: D } = await fresh();
    const r = await D.importLegacy(legacySample(), { dryRun: true });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.report.templates, 2, '两条有名字的规则');
    assert.strictEqual(r.report.tasks, 2, '空标题那条不算');
    assert.strictEqual((await D.listTemplates()).length, 0, 'dryRun 不该落库');
  });

  await test('真导入：规则 2 条、待办 2 条、周计划 1 周 2 项', async () => {
    const { DB: D } = await fresh();
    const r = await D.importLegacy(legacySample());
    assert.strictEqual(r.report.templates, 2);
    assert.strictEqual(r.report.tasks, 2);
    assert.strictEqual(r.report.weeks, 1);
    assert.strictEqual(r.report.planItems, 2);
    assert.strictEqual((await D.listTemplates()).length, 2);
  });

  await test('tag=campus 这种没进过界面的值被丢弃', async () => {
    const { DB: D } = await fresh();
    await D.importLegacy(legacySample());
    const list = await D.listTasks('2026-11-13', '2026-11-13');
    const t = list.filter((x) => x.text === '交材料')[0];
    assert.ok(t, '任务应该在');
    assert.strictEqual(t.tag, '', 'campus 不搬');
  });

  await test('genKey 里的旧规则 id 被换成新 id', async () => {
    const { DB: D } = await fresh();
    await D.importLegacy(legacySample());
    const tpls = await D.listTemplates();
    const beike = tpls.filter((x) => x.title === '备课')[0];
    const list = await D.listTasks('2026-11-16', '2026-11-16');
    const t = list.filter((x) => x.text === '备课')[0];
    assert.ok(t, '备课应该导入');
    assert.strictEqual(t.genKey, beike.id + '|2026-11-16');
    assert.strictEqual(t.source, 'fixed');
    assert.strictEqual(t.status, 'in_progress');
    assert.strictEqual(t.timeLabel, '晚上');
    assert.strictEqual(t.link.url, 'https://x');
  });

  await test('墓碑跟着换 id，导入后那天仍不会被生成', async () => {
    const { DB: D } = await fresh();
    await D.importLegacy(legacySample());
    const tpls = await D.listTemplates();
    const beike = tpls.filter((x) => x.title === '备课')[0];
    /* 11-18 是周三，规则命中，但有墓碑，所以不该生成 */
    const gen = await D.ensureRange('2026-11-16', '2026-11-22');
    const list = await D.listTasks('2026-11-18', '2026-11-18');
    assert.strictEqual(list.filter((x) => x.genKey === beike.id + '|2026-11-18').length, 0,
      '墓碑那天不该长出来');
    assert.ok(gen.created >= 0);
  });

  await test('重复导入不会堆两份', async () => {
    const { DB: D } = await fresh();
    await D.importLegacy(legacySample());
    const before = (await D.listTasks('2026-11-13', '2026-11-22')).length;
    const again = await D.importLegacy(legacySample());
    const after = (await D.listTasks('2026-11-13', '2026-11-22')).length;
    assert.strictEqual(again.report.templates, 0, '同名同星期的规则已存在，全部跳过');
    assert.strictEqual(after, before, '第二次不该新增待办');
  });

  /* ---------------- 周自评批量导入去重（2026-11-15） ---------------- */

  console.log('\n周自评批量去重');

  /* 空库没有预置数据：建一个班 + 一个学生（开班日期远离测试日期，避开种子周自评） */
  async function mkStu() {
    const { DB: D } = await fresh();
    const c = await D.createClass({ level: 'star1', name: '测试班A', openDate: '2026-09-01' });
    const s = await D.createStudent({ classId: c.class.id, name: '李心茹', enName: 'Lily' });
    return { D, stu: s.student };
  }

  function wkRow(stuId, fields, extra) {
    return Object.assign({
      taken: true, studentId: stuId, senderName: 'Lily老师',
      date: '2026-01-05', timeMs: 0, raw: '', fields: fields
    }, extra || {});
  }

  await test('同一天发了两条：只写字段最全的那条（打平取发得晚的）', async () => {
    const { D, stu } = await mkStu();
    const few = wkRow(stu.id, { harvest: '少的那条' }, { timeMs: 2000 });
    const more = wkRow(stu.id, { harvest: '多的那条', progress: 'x', hardest: 'y', score: '8 分' }, { timeMs: 1000 });
    const r = await D.applyWeeklyBatch([few, more], 3);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.appliedCount, 1, '只写一条');
    assert.strictEqual(r.skippedDup, 1, '同日另一条算重复跳过');
    const list = (await D.listWeeklies(stu.id)).filter((w) => w.date === '2026-01-05');
    assert.strictEqual(list.length, 1, '库里该日期只有一条');
    assert.strictEqual(list[0].fields.harvest, '多的那条', '留的是字段最全的');
    assert.strictEqual(list[0].weekNo, 3, '按钉的周次写入');
  });

  await test('同一天两条一样全：留发得晚的那条', async () => {
    const { D, stu } = await mkStu();
    const early = wkRow(stu.id, { harvest: '早发的' }, { timeMs: 1000 });
    const late = wkRow(stu.id, { harvest: '晚发的' }, { timeMs: 3000 });
    const r = await D.applyWeeklyBatch([early, late], 1);
    const list = (await D.listWeeklies(stu.id)).filter((w) => w.date === '2026-01-05');
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].fields.harvest, '晚发的', '打平取最新的');
  });

  await test('已录在第 1 周，再钉第 5 周写入同日期：旧记录挪到第 5 周，不堆两条', async () => {
    const { D, stu } = await mkStu();
    const r1 = await D.applyWeeklyBatch([wkRow(stu.id, { harvest: '第一次' })], 1);
    assert.strictEqual(r1.appliedCount, 1);
    const r2 = await D.applyWeeklyBatch([wkRow(stu.id, { harvest: '第一次' })], 5);
    assert.strictEqual(r2.appliedCount, 1, '挪周也算成功写入');
    assert.strictEqual(r2.movedCount, 1, '走的是挪周');
    const list = (await D.listWeeklies(stu.id)).filter((w) => w.date === '2026-01-05');
    assert.strictEqual(list.length, 1, '不重复插行');
    assert.strictEqual(list[0].weekNo, 5, '周次挪到了第 5 周');
    assert.strictEqual(list[0].fields.harvest, '第一次', '内容不被覆盖');
  });

  await test('已录过、这次不钉周次（自动排）：真重复，跳过', async () => {
    const { D, stu } = await mkStu();
    await D.applyWeeklyBatch([wkRow(stu.id, { harvest: '已有' })], 1);
    const r = await D.applyWeeklyBatch([wkRow(stu.id, { harvest: '已有' })]);
    assert.strictEqual(r.appliedCount, 0);
    assert.strictEqual(r.skippedDup, 1, '没钉周次时同日期就是真重复');
  });

  await test('已录过且就在目标周次：真重复，跳过不挪', async () => {
    const { D, stu } = await mkStu();
    await D.applyWeeklyBatch([wkRow(stu.id, { harvest: '已有' })], 5);
    const r = await D.applyWeeklyBatch([wkRow(stu.id, { harvest: '已有' })], 5);
    assert.strictEqual(r.appliedCount, 0);
    assert.strictEqual(r.skippedDup, 1);
    assert.strictEqual(r.movedCount, 0);
    const list = (await D.listWeeklies(stu.id)).filter((w) => w.date === '2026-01-05');
    assert.strictEqual(list.length, 1);
  });

  /* ---------------- 接龙分组 + 无作业标记 ---------------- */
  console.log('\n接龙分组与无作业标记');

  await test('跨天转发按「第 N 天」归到同一张表，日期候选带出来', async () => {
    const { DB: D } = await fresh();
    const mk = (id, sender, timeMs, dayNo, date) => ({
      id, sender, senderName: sender, isSend: false, timeMs,
      date, dayNo, taskCount: 2,
      tasks: ['任务一', '任务二'], entries: [], raw: '原文' + id, rawHead: ''
    });
    // 11.14 的表（第 14 天）跨到 11.15 还有人在接：两天的转发都带 dayNo=14
    const reposts = [
      mk('a', '学生A', 1000, 14, '2026-11-14'),
      mk('b', '学生B', 2000, 14, '2026-11-14'),
      mk('c', '学生C', 3000, 15, '2026-11-15'),   // 新的一天，新表
      mk('d', '学生D', 4000, 14, '2026-11-15')    // 11.15 接的还是 11.14 的表
    ];
    const tables = D.groupJielongTables(reposts);
    assert.strictEqual(tables.length, 2, 'dayNo=14 的一组 + dayNo=15 的一组');
    const t14 = tables.filter((t) => t.dayNo === 14)[0];
    assert.strictEqual(t14.repostCount, 3, '跨天的三条转发归同一张表');
    assert.strictEqual(t14.date, '2026-11-14', '主日期取出现最多的');
    assert.ok(t14.dateMismatch && t14.dateCandidates.length === 2, '两个日期都要给老师看');
    assert.strictEqual(t14.latestSenderName, '学生D', '最新一条是最后接的');
  });

  await test('「这天没作业」标记后不进完成率分母，录入作业自动解除', async () => {
    const { D, stu } = await mkStu();
    const c = await D.createClass({ level: 'star1', name: '测试班B', openDate: '2026-01-01' });
    const clsId = c.class.id;
    /* 用上一周：getHomeworkWeek 会跳过「今天以后」的日期，
     * 原来取本周一，碰上当天就是周一（d2 = 明天）会让这个用例必挂。 */
    const week0 = D.addDays(D.weekStart(D.today()), -7);
    const d1 = D.addDays(week0, 0), d2 = D.addDays(week0, 1);
    // 第 1 天正常录入 1 人未交，第 2 天标记无作业
    await D.saveHomeworkDay(clsId, d1, [stu.id]);
    await D.setHomeworkNone(clsId, d2, true);
    const wk = await D.getHomeworkWeek(clsId, week0);
    const noneDay = wk.days.filter((x) => x.date === d2)[0];
    assert.ok(noneDay && noneDay.none && noneDay.recorded, '无作业天是「已录 + none」');
    assert.strictEqual(wk.recordedDays, 1, '完成率分母只算有作业的天');
    const day2 = await D.getHomeworkDay(clsId, d2);
    assert.ok(day2.none, 'getHomeworkDay 要回传 none');
    // 导入真作业自动解除
    await D.saveHomeworkDay(clsId, d2, []);
    const day2b = await D.getHomeworkDay(clsId, d2);
    assert.ok(!day2b.none, '录入后无作业标记自动解除');
    assert.strictEqual((await D.getHomeworkWeek(clsId, week0)).recordedDays, 2, '解除后分母恢复');
    // 再标记回无作业：取消标记可以恢复录入
    await D.setHomeworkNone(clsId, d2, true);
    await D.setHomeworkNone(clsId, d2, false);
    const day2c = await D.getHomeworkDay(clsId, d2);
    assert.ok(!day2c.none);
  });

  /* ---------------- 待办 × 排课联动 ---------------- */
  console.log('\n待办与排课联动');

  await test('班级排了周末的课，例行任务里要出现周六周日的上课条目', async () => {
    const { DB: D } = await fresh();
    const c = await D.createClass({ level: 'star1', name: '周末班A', openDate: '2026-01-01' });
    const clsId = c.class.id;
    const sr = await D.setClassSchedule(clsId, { days: [6, 7], time: '10:00', duration: 120 });
    assert.ok(sr.ok && sr.schedule.length === 1 && sr.schedule[0].days.length === 2);
    // 覆盖从今天起 8 天（过去的课次不回补，所以窗口从今天起算）
    const t0 = D.today();
    await D.ensureRange(t0, D.addDays(t0, 8));
    const tasks = await D.listTasks(t0, D.addDays(t0, 8));
    const clsTasks = tasks.filter((t) => t.genKey && String(t.genKey).indexOf('cls|' + clsId + '|') === 0);
    const byDow = {};
    clsTasks.forEach((t) => { byDow[D.weekday(t.date) || 7] = t; });
    assert.ok(byDow[6] && byDow[7], '周六、周日都要有上课任务');
    assert.ok(!byDow[1] && !byDow[3], '没排课的日子不生成');
    assert.strictEqual(byDow[6].time, '10:00');
    assert.strictEqual(byDow[6].source, 'fixed', '算每周例行');
  });

  await test('改课表后旧生成任务清掉、新表重新生成；开班前的日期不生成', async () => {
    const { DB: D } = await fresh();
    // 开班日期设在本周中段：开班前的课次不应生成
    const future = D.addDays(D.today(), 5);
    const c = await D.createClass({ level: 'star1', name: '改表班B', openDate: future });
    const clsId = c.class.id;
    await D.setClassSchedule(clsId, { days: [1, 6], time: '09:00', duration: 90 });
    const ws = D.weekStart(D.today());
    await D.ensureRange(ws, D.addDays(ws, 13));
    const before = (await D.listTasks(ws, D.addDays(ws, 13)))
      .filter((t) => t.genKey && String(t.genKey).indexOf('cls|' + clsId + '|') === 0);
    assert.ok(before.every((t) => t.date >= future), '开班前的课次不生成');
    assert.ok(before.some((t) => (D.weekday(t.date) || 7) === 6), '未来有周六课次');
    // 改课表：去掉周六只留周日 → 未来周六任务清掉，周日生成
    await D.setClassSchedule(clsId, { days: [7], time: '09:00', duration: 90 });
    await D.ensureRange(ws, D.addDays(ws, 13));
    const after = (await D.listTasks(ws, D.addDays(ws, 13)))
      .filter((t) => t.genKey && String(t.genKey).indexOf('cls|' + clsId + '|') === 0);
    assert.ok(after.every((t) => (D.weekday(t.date) || 7) === 7), '旧周六任务已清，只剩周日');
    assert.ok(after.length > 0, '新课表正常生成');
  });

  await test('多时间段：周六周日不同时间都能排，新增规则不覆盖旧的', async () => {
    const { DB: D } = await fresh();
    const c = await D.createClass({ level: 'star1', name: '多时段班C', openDate: '2026-01-01' });
    const clsId = c.class.id;
    // 第一条：周六周日 19:00
    await D.setClassSchedule(clsId, { rules: [{ days: [6, 7], time: '19:00', duration: 120 }] });
    // 新增第二条：周二 15:00（覆盖式传入完整规则集，模拟前端合并后的结果）
    await D.setClassSchedule(clsId, { rules: [
      { days: [6, 7], time: '19:00', duration: 120 },
      { days: [2], time: '15:00', duration: 90 }
    ] });
    const got = await D.getClass(clsId);
    const rules = D.normSchedule(got.schedule);
    assert.strictEqual(rules.length, 2, '应有两条规则');
    assert.ok(rules.some((r) => r.days.join(',') === '6,7' && r.time === '19:00'));
    assert.ok(rules.some((r) => r.days.join(',') === '2' && r.time === '15:00' && r.duration === 90));
  });

  await test('老数据单对象课表自动兼容成数组读取', async () => {
    const { DB: D } = await fresh();
    const c = await D.createClass({ level: 'star1', name: '老数据班D', openDate: '2026-01-01' });
    const clsId = c.class.id;
    // 老写法：单对象
    await D.setClassSchedule(clsId, { days: [1, 4], time: '18:30', duration: 120 });
    const got = await D.getClass(clsId);
    const rules = D.normSchedule(got.schedule);
    assert.strictEqual(rules.length, 1, '老单对象包成一条规则');
    assert.strictEqual(rules[0].time, '18:30');
    assert.ok(rules[0].days.indexOf(1) >= 0 && rules[0].days.indexOf(4) >= 0);
  });

  console.log('\n学生交接与校区');

  await test('每课资料字段已彻底下线', async () => {
    const { DB: D, store } = await fresh();
    const raw = JSON.parse(store.get('cici_workbench_v0'));
    assert.ok(!('packs' in raw), '不应再有 packs 字段');
    assert.ok(!('plans' in raw), '不应再有 plans 字段');
    assert.strictEqual(typeof D.listPacks, 'undefined', '课包方法不应存在');
  });

  await test('校区默认空，设置后可读回', async () => {
    const { DB: D } = await fresh();
    assert.strictEqual(await D.getCampus(), '');
    await D.setCampus('武汉校区');
    assert.strictEqual(await D.getCampus(), '武汉校区');
    await D.setCampus('');
    assert.strictEqual(await D.getCampus(), '');
  });

  await test('交接快照带上学生主表、信息表和对接表', async () => {
    const { DB: D } = await fresh();
    const c = await D.createClass({ level: 'star1', name: '转出班', openDate: TODAY });
    const st = await D.createStudent({ classId: c.class.id, name: '转交学生', statusId: 2 });
    await D.updateProfile(st.student.id, { school: '测试大学', why_oral: '想练口语' });
    await D.setHandoffField(st.student.id, 'stage1_teacher', '来源老师');
    const p = D.buildHandoffPayload(st.student.id);
    assert.strictEqual(p.student.name, '转交学生');
    assert.strictEqual(p.profile.school, '测试大学');
    assert.strictEqual(p.handoff.stage1_teacher, '来源老师');
  });

  await test('接收自动落库：学生、信息表、对接表一次到位且幂等', async () => {
    const { DB: D, store } = await fresh();
    const src = await D.createClass({ level: 'star1', name: '来源班', openDate: TODAY });
    const srcStu = await D.createStudent({ classId: src.class.id, name: '交接学生', statusId: 2 });
    await D.updateProfile(srcStu.student.id, { school: '某某大学' });
    await D.setHandoffField(srcStu.student.id, 'stage1_teacher', '来源老师');
    const payload = D.buildHandoffPayload(srcStu.student.id);

    const to = await D.createClass({ level: 'star2', name: '目标班', openDate: TODAY });
    const row = {
      transfer_id: 'ho_test_001', to_uid: 'receiver_uid', to_teacher: '目标老师',
      to_class_id: to.class.id, to_class_name: to.class.name,
      from_teacher: '来源老师', payload
    };
    const a = D.applyHandoffLocal(row);
    assert.ok(a.ok && !a.duplicate, '第一次应写入');
    const b = D.applyHandoffLocal(row);
    assert.ok(b.ok && b.duplicate, '第二次应跳过');

    const all = await D.listAllStudents();
    assert.strictEqual(all.length, 2, '只多一个学生');
    const got = all.filter((x) => x.className === '目标班')[0];
    assert.ok(got, '学生应出现在接收方名单');
    assert.strictEqual(got.className, '目标班');
    assert.strictEqual(got.statusId, 2, '阶段应照搬');

    const raw = JSON.parse(store.get('cici_workbench_v0'));
    assert.strictEqual(raw.students.length, 2, '本地库里只有两条学生');
    const sid = raw.students.filter((x) => x.transfer_id === 'ho_test_001')[0].id;
    assert.strictEqual(raw.profiles[sid].school, '某某大学', '信息表同步过去');
    assert.strictEqual(raw.handoffs[sid].stage1_teacher, '来源老师', '对接表同步过去');
    assert.strictEqual(raw.students.filter((x) => x.transfer_id === 'ho_test_001')[0].revenue_teacher_id, 'receiver_uid');
    assert.deepStrictEqual(raw.appliedHandoffs, ['ho_test_001'], '去重标记只记一次');
  });

  /* ================= 已报级别（2026-12-10） =================
   * 口诀：单报还是连报，看「超出本班级别的个数」。
   *   1 个 → 单报，2 个以上 → 连报，0 个 → 不算报名（阶段不动）。
   * 星一/星二/星三 三档试卷，星三班是末级，勾了星三就算报名。 */

  console.log('\n已报级别 → 单报/连报 自动判定');

  async function mkClassStu(level, name, enrollLevels) {
    const { DB: D } = await fresh();
    const c = await D.createClass({ level: level, name: name, openDate: '2026-09-01' });
    const opts = { classId: c.class.id, name: '测试学生' };
    if (enrollLevels) opts.enrollLevels = enrollLevels;
    const s = await D.createStudent(opts);
    return { D, cid: c.class.id, stu: s.student };
  }

  await test('星一班勾「星二」→ 单报', async () => {
    const { D, stu } = await mkClassStu('star1', '星一班A');
    const r = await D.setEnrollLevels(stu.id, ['星一', '星二']);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.statusId, 3, '单报 id=3');
    const d = await D.getStudent(stu.id);
    assert.strictEqual(d.statusId, 3);
    assert.strictEqual(JSON.stringify(d.enrollLevels), JSON.stringify(['星一', '星二']));
    assert.strictEqual(d.enrollLevel, '星一+星二', '展示文案跟着写');
  });

  await test('星一班勾「星二+星三」→ 连报', async () => {
    const { D, stu } = await mkClassStu('star1', '星一班B');
    const r = await D.setEnrollLevels(stu.id, ['星二', '星三']);
    assert.strictEqual(r.statusId, 2, '连报 id=2');
    const d = await D.getStudent(stu.id);
    assert.strictEqual(d.statusId, 2);
    assert.strictEqual(d.promotedTerm, D.currentTerm(), '缺归期默认本学期，不然升学率算不到这一期');
  });

  await test('星二班勾「星二+星三」→ 单报（星二本身不算往后报）', async () => {
    const { D, stu } = await mkClassStu('star2', '星二班A');
    const r = await D.setEnrollLevels(stu.id, ['星二', '星三']);
    assert.strictEqual(r.statusId, 3, '星二阶段只往后报了一级 = 单报');
  });

  await test('星二班只勾「星二」→ 还没往后续报，阶段不动', async () => {
    const { D, stu } = await mkClassStu('star2', '星二班B', ['星二']);
    assert.strictEqual(stu.current_status, 9, '建档时没往后续报，就是初始阶段');
    const r = await D.setEnrollLevels(stu.id, ['星二']);
    assert.strictEqual(r.kind, 0, '判定为未报名');
    const d = await D.getStudent(stu.id);
    assert.strictEqual(d.statusId, 9, '阶段保持不变');
  });

  await test('星三班勾「星三」→ 单报（末级班）', async () => {
    const { D, stu } = await mkClassStu('star3', '星三班A');
    const r = await D.setEnrollLevels(stu.id, ['星三']);
    assert.strictEqual(r.statusId, 3, '末级班勾了自己这一级就算报名');
  });

  await test('建档默认勾本班级别，已报级别不会是空', async () => {
    const { D, stu } = await mkClassStu('star1', '星一班C');
    const d = await D.getStudent(stu.id);
    assert.strictEqual(JSON.stringify(d.enrollLevels), JSON.stringify(['星一']), '加到星一班默认报星一');
    assert.strictEqual(d.statusId, 9, '还没往后续报，不算已报名');
  });

  await test('勾选全取消 → 退出单报/连报，退回二咨·父母支持', async () => {
    const { D, stu } = await mkClassStu('star1', '星一班D');
    await D.setEnrollLevels(stu.id, ['星一', '星二']);
    const r = await D.setEnrollLevels(stu.id, []);
    assert.strictEqual(r.statusId, 4, '退回二咨·父母支持');
    const d = await D.getStudent(stu.id);
    assert.strictEqual(JSON.stringify(d.enrollLevels), JSON.stringify([]));
    assert.strictEqual(d.promotedTerm, '', '归期一起清掉');
  });

  await test('老路径 setStatus(连报) 会同步补齐已报级别', async () => {
    const { D, stu } = await mkClassStu('star1', '星一班E');
    const r = await D.setStatus(stu.id, 2, '测试', '', D.currentTerm());
    assert.strictEqual(r.ok, true);
    const d = await D.getStudent(stu.id);
    assert.strictEqual(JSON.stringify(d.enrollLevels), JSON.stringify(['星一', '星二', '星三']), '连报 = 本级 + 后两级');
  });

  await test('老数据只有「双连报」文案，也能读出级别', async () => {
    const { DB: D } = await fresh();
    const c = await D.createClass({ level: 'star1', name: '星一班F', openDate: '2026-09-01' });
    assert.strictEqual(JSON.stringify(D.levelsFromLegacyLabel('双连报')), JSON.stringify(['星一', '星二']));
    assert.strictEqual(JSON.stringify(D.levelsFromLegacyLabel('三连报')), JSON.stringify(['星一', '星二', '星三']));
    assert.strictEqual(JSON.stringify(D.levelsFromLegacyLabel('未报名')), JSON.stringify([]));
    assert.strictEqual(D.classStarIndex('star2'), 1);
    assert.strictEqual(D.classStarIndex('星三班'), 2);
    assert.ok(c.class.id);
  });

  /* ---------------- 汇总 ---------------- */
  console.log('\n' + '-'.repeat(46));
  console.log(`通过 ${pass}　失败 ${fail}`);
  if (fail) {
    console.log('\n失败详情：');
    failures.forEach((f) => console.log('  ' + f.name + '\n    ' + (f.error && f.error.stack || f.error)));
    process.exit(1);
  }
})();
