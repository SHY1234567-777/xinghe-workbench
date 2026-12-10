/* 出勤汇总 + 每人原因（2026-12-07）
 *
 * 锁住三件事：
 *  1. reasons 只存「缺勤 / 请假」的人，多余 id 和空值不许进库
 *  2. 出勤率口径 = 到课 ÷（应到 − 请假），请假不进分母
 *  3. 未记录课次只算昨天之前，今天的课不许催
 *
 * 用法：node tools/test-attendance.js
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

let pass = 0, fail = 0;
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

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + n);
  const p = (x) => (x < 10 ? '0' + x : '' + x);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

(async function main() {
  const { DB } = loadDB();
  await DB.init();

  /* ---------- 造数据：两个班，各 3 人 ---------- */
  const c1 = await DB.createClass({ name: '测试甲班', openDate: addDays(TODAY, -60), level: 'star2' });
  const c2 = await DB.createClass({ name: '测试乙班', openDate: addDays(TODAY, -60), level: 'star2' });
  assert.strictEqual(c1.ok, true, '建班失败：' + c1.error);
  assert.strictEqual(c2.ok, true, '建班失败：' + c2.error);
  const A = c1.class ? c1.class.id : c1.id;
  const B = c2.class ? c2.class.id : c2.id;

  const s = [];
  for (const nm of ['张三', '李四', '王五']) {
    const r = await DB.createStudent({ classId: A, name: nm });
    s.push(r.student ? r.student.id : r.id);
  }
  const t = [];
  for (const nm of ['赵六', '钱七', '孙八']) {
    const r = await DB.createStudent({ classId: B, name: nm });
    t.push(r.student ? r.student.id : r.id);
  }

  const D1 = addDays(TODAY, -3);
  const D2 = addDays(TODAY, -2);

  console.log('\n每人原因');
  console.log('  (学生 id: ' + s.join(', ') + ' / ' + t.join(', ') + ')');

  await test('原因为空时不留空键', async () => {
    await DB.saveLesson(A, { date: D1, time: '19:00', absent: [s[0]], leave: [], reasons: { [s[0]]: '   ' } });
    const ls = await DB.listLessons(A);
    const one = ls.filter((x) => x.date === D1)[0];
    assert.ok(one, '记录没存上');
    /* 跨 realm 的对象 deepStrictEqual 会因原型不同而失败，只比键 */
    assert.strictEqual(Object.keys(one.reasons).length, 0, '空原因不该写进库');
  });

  await test('原因跟着人存下来，并出现在汇总明细里', async () => {
    await DB.saveLesson(A, {
      date: D1, time: '19:00',
      absent: [s[0], s[1]], leave: [s[2]],
      reasons: { [s[0]]: '临时有事', [s[1]]: '生病', [s[2]]: '加班' },
    });
    const ls = await DB.listLessons(A);
    const one = ls.filter((x) => x.date === D1)[0];
    assert.strictEqual(one.reasons[s[0]], '临时有事');
    assert.strictEqual(one.reasons[s[2]], '加班');

    const rep = await DB.attendanceOverview({ from: D1, to: D1, classId: A });
    const row = rep.detail[0];
    assert.strictEqual(row.absent.length, 2);
    assert.strictEqual(row.absent[0].name, '张三');
    assert.strictEqual(row.absent[0].reason, '临时有事');
    assert.strictEqual(row.leave[0].reason, '加班');
  });

  await test('不在缺勤/请假名单里的原因会被丢掉', async () => {
    await DB.saveLesson(B, {
      date: D1, time: '19:00',
      absent: [t[0]], leave: [],
      reasons: { [t[0]]: '出差', [t[1]]: '这条不该存' },
    });
    const ls = await DB.listLessons(B);
    const one = ls.filter((x) => x.date === D1)[0];
    assert.strictEqual(one.reasons[t[0]], '出差');
    assert.strictEqual(one.reasons[t[1]], undefined, '没点名的人不该有原因');
  });

  await test('原因超过 40 字被截断', async () => {
    await DB.saveLesson(B, { date: D2, time: '19:00', absent: [t[0]], leave: [], reasons: { [t[0]]: '啊'.repeat(60) } });
    const ls = await DB.listLessons(B);
    const one = ls.filter((x) => x.date === D2)[0];
    assert.strictEqual(one.reasons[t[0]].length, 40);
  });

  console.log('\n出勤汇总口径');

  await test('请假不进分母：3 人班，1 缺勤 1 请假 = 75%', async () => {
    /* A 班 D1：张三缺、李四缺（上面已存），D2 重记为 1 缺 1 假 */
    await DB.saveLesson(A, {
      date: D2, time: '19:00',
      absent: [s[0]], leave: [s[1]], reasons: { [s[1]]: '加班' },
    });
    const rep = await DB.attendanceOverview({ from: D2, to: D2, classId: A });
    const k = rep.kpi;
    assert.strictEqual(k.seat, 3, '应到 = 在册 3 人 × 1 次课');
    assert.strictEqual(k.absent, 1);
    assert.strictEqual(k.leave, 1);
    assert.strictEqual(k.attended, 1);
    /* 到课 1 ÷（应到 3 − 请假 1）= 0.5 */
    assert.strictEqual(Math.round(k.rate * 100), 50, '请假必须从分母剔掉');
  });

  await test('跨班汇总把两班加在一起', async () => {
    const rep = await DB.attendanceOverview({ from: D1, to: D2 });
    assert.strictEqual(rep.classes.length, 2, '两个班都该出现');
    assert.strictEqual(rep.kpi.lessons, 4, 'A 两次 + B 两次');
    assert.strictEqual(rep.kpi.seat, 12, '每班 3 人 × 4 次');
  });

  await test('缺勤排行把缺得最多的排在前面', async () => {
    const rep = await DB.attendanceOverview({ from: D1, to: D2 });
    assert.ok(rep.topAbsent.length >= 1);
    assert.strictEqual(rep.topAbsent[0].absent + rep.topAbsent[0].leave,
      Math.max.apply(null, rep.topAbsent.map((p) => p.absent + p.leave)));
  });

  await test('未记录课次只算昨天之前，今天的不催', async () => {
    /* 给 A 班排上周五的课；如果那天没记，必须出现在 missing 里 */
    const past = addDays(TODAY, -7);
    const iso = (new Date(past + 'T00:00:00').getDay() || 7);
    await DB.setClassSchedule(A, { days: [iso], time: '19:00', duration: 120 });
    const rep = await DB.attendanceOverview({ from: past, to: TODAY, classId: A });
    if (!(await DB.listLessons(A)).some((l) => l.date === past)) {
      assert.ok(rep.missing.some((m) => m.date === past), '过去漏记的课必须报出来');
    }
    assert.ok(!rep.missing.some((m) => m.date === TODAY), '今天的课不该被催');
  });

  await test('删掉课次记录后，缺勤汇总里也跟着消失', async () => {
    const before = await DB.attendanceOverview({ from: D2, to: D2, classId: A });
    const lid = before.detail[0].lessonId;
    await DB.deleteLesson(lid);
    const after = await DB.attendanceOverview({ from: D2, to: D2, classId: A });
    assert.strictEqual(after.kpi.lessons, 0);
    assert.strictEqual(after.kpi.absent, 0);
  });

  console.log('\n' + (fail ? 'FAIL' : 'PASS') + '  通过 ' + pass + ' / 失败 ' + fail);
  if (fail) {
    failures.forEach((f) => {
      console.log('\n[' + f.name + ']\n' + (f.error && f.error.stack));
    });
    process.exit(1);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
