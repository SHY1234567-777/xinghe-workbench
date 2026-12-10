/* 班级作业名单口径（2026-12-07）回归测试。
 * 老师口径：除了退款/延期，其他所有学生的作业都要记 —— 市场连报也算。
 * 以前 homeworkRoster 排除市场连报（statusAt === 1），新模型下(statusAt 把 1 转成 9)
 * 其实早就不命中，但文案仍写「市场连报不计」；现在统一改成排除退款(11)/延期(12)。
 *
 * 注意：数据层的 db 是 IIFE 内的单例，ensure() 只在首次加载。每个用例必须建独立
 * 沙箱重新 runInContext，否则改 localStorage 不会生效，会拿到上一个用例的数据。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const root = path.resolve(__dirname, '..');
const SRC = fs.readdirSync(path.join(root, 'src/data')).filter(f => f.endsWith('.js')).sort()
  .map(f => fs.readFileSync(path.join(root, 'src/data/' + f), 'utf8')).join('\n');

const CLS = 'c-test';
const TODAY = '2026-12-07';
const MON = '2026-12-07';

function student(id, initial, opts) {
  const o = opts || {};
  const s = { id, name: id, class_id: CLS, initial_status: initial, current_status: initial,
    market_joint: !!o.marketJoint };
  if (o.joinDate) s.join_date = o.joinDate;
  return s;
}

/* 每个用例：新沙箱 + 注入 payload + init，互不串数据 */
async function withDb(students, logs, fn) {
  const store = new Map();
  const ctx = {
    console, Date, Math, JSON, RegExp, isFinite, parseInt, parseFloat,
    setTimeout, clearTimeout, Promise, Map,
    localStorage: {
      getItem: k => store.get(k) || null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    fetch: () => Promise.reject(new Error('offline')),
    S: {},
    document: { getElementById: () => null, querySelectorAll: () => [], addEventListener: () => {} },
    addEventListener: () => {}, toast: () => {}, confirm: () => true
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: 'src-data.js' });
  const payload = {
    version: 1,
    classes: [{ id: CLS, name: '1001', level: '星1', lesson_no: 1,
      lesson_anchor_week: MON, lesson_base_no: 1, todo_from: 1,
      open_date: '2026-11-01', start_date: '2026-11-01', closed: false, in_term: true,
      total_students: students.length, effective_count: students.length,
      market_joint_count: 0, plan: [] }],
    students, status_logs: logs || [], homework: [], lessons: [],
    todoLog: [], todoProof: [], todoTpl: {}
  };
  store.set('cici_workbench_v0', JSON.stringify(payload));
  await ctx.window.CiciDB.init();
  return fn(ctx.window.CiciDB);
}

let checks = 0;
function ok(value, name) { assert.ok(value, name); checks++; console.log('ok ' + name); }
const ids = list => list.map(x => x.id).sort().join(',');

(async () => {
  /* 1. 普通阶段 + 市场连报都算，退款/延期不算 */
  await withDb([
    student('s1', 9),                                  /* 一咨·父母不知道 */
    student('s2', 3, { marketJoint: true }),           /* 市场连报 + 三咨单报 */
    student('s3', 11),                                 /* 退款 */
    student('s4', 12)                                  /* 延期 */
  ], [], async DB => {
    const roster = await DB.homeworkRoster(CLS, TODAY);
    ok(ids(roster) === 's1,s2', 'market-joint counted; refund and postponed excluded');
  });

  /* 2. 老模型 id=1（市场连报）经 normalize 转成 market_joint=true + 阶段9，仍计入 */
  await withDb([
    student('old1', 1),
    student('old2', 2)
  ], [], async DB => {
    const roster = await DB.homeworkRoster(CLS, TODAY);
    ok(ids(roster) === 'old1,old2', 'legacy market-joint id=1 counted');
  });

  /* 3. 按截止日回放：那天还没退款 → 计入；退款之后 → 不计入 */
  const logs = [
    { student_id: 's5', dim: 'stage', to_status: 3, changed_at: '2026-12-01' },
    { student_id: 's5', dim: 'stage', to_status: 11, changed_at: '2026-12-05' }
  ];
  await withDb([student('s5', 9)], logs, async DB => {
    let roster = await DB.homeworkRoster(CLS, '2026-12-03');
    ok(ids(roster) === 's5', 'student before refund date is counted');
    roster = await DB.homeworkRoster(CLS, '2026-12-06');
    ok(roster.length === 0, 'student after refund date is excluded');
  });

  /* 4. join_date 晚于当天不计入 */
  await withDb([student('s6', 3, { joinDate: '2026-12-10' }), student('s7', 3)], [], async DB => {
    let roster = await DB.homeworkRoster(CLS, '2026-12-07');
    ok(ids(roster) === 's7', 'student joining in the future is excluded');
    roster = await DB.homeworkRoster(CLS, '2026-12-12');
    ok(ids(roster) === 's6,s7', 'student counted once join date has passed');
  });

  /* 5. getHomeworkDay 的 total / submitted 跟着新口径走 */
  await withDb([student('s1', 9), student('s2', 3, { marketJoint: true }), student('s3', 11)],
    [], async DB => {
      const day = await DB.getHomeworkDay(CLS, TODAY);
      ok(day.total === 2, 'getHomeworkDay total uses new roster (2, not 1)');
      ok(day.submitted === 2 && day.students.length === 2, 'day students and submitted match roster');
    });

  console.log('\nall ' + checks + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
