'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const root = path.resolve(__dirname, '..');
const code = fs.readdirSync(path.join(root, 'src/data')).filter(f => f.endsWith('.js')).sort()
  .map(f => fs.readFileSync(path.join(root, 'src/data', f), 'utf8')).join('\n');
function load(seed) {
  const storage = new Map(seed ? [['cici_workbench_v0', JSON.stringify(seed)]] : []);
  const w = { localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    fetch: () => Promise.reject(new Error('offline')), setTimeout, clearTimeout };
  w.window = w;
  const sb = { window: w, console, setTimeout, clearTimeout, fetch: w.fetch, Promise, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error };
  vm.createContext(sb); vm.runInContext(code, sb);
  return w.CiciDB;
}
const eq = (a, b, msg) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), msg);
const log = message => { if (!process.argv.includes('--export')) console.log(message); };

(async () => {
  const D = load();
  const C = async (level, name) => (await D.createClass({ level, name, openDate: '2026-09-01', termId: D.currentTerm() })).class;
  const A = async (cls, name) => (await D.createStudent({ classId: cls.id, name })).student;
  const c1 = await C('star1', '星一测试'), c2 = await C('star2', '星二测试'), c3 = await C('star3', '星三测试');
  const choices = [[], ['已报星二'], ['已报星三'], ['已报星二', '已报星三'], ['连报'], ['已报星二', '连报'], ['已报星三', '连报'], ['已报星二', '已报星三', '连报']];
  const expected = ['none', 'single', 'none', 'joint', 'joint', 'joint', 'joint', 'joint'];
  for (let i = 0; i < choices.length; i++) {
    const student = await A(c1, '星一组合' + i);
    if (choices[i].length) await D.setConsult3(student.id, choices[i]);
    const info = await D.getStudent(student.id);
    eq(info.promotion.kind, expected[i], '星一组合 ' + choices[i]);
  }
  const one = await D.getClass(c1.id);
  eq([one.single, one.joint, one.enrolled, one.den], [1, 5, 6, 8]);
  assert.strictEqual(one.rate, one.singleRate + one.jointRate);
  log('PASS 星一全部多选组合，单报率＋连报率＝升学率');

  for (let i = 0; i < 20; i++) {
    const student = await A(c2, '星二' + i);
    if (i < 8) await D.setConsult3(student.id, ['连报']);
    else if (i < 14) await D.setConsult3(student.id, ['已报星二', '已报星三']);
    else await D.setConsult3(student.id, ['已报星二']);
  }
  const two = await D.getClass(c2.id);
  eq([two.prepaid, two.den, two.enrolled, two.single, two.joint, two.rate], [8, 12, 6, 6, 0, .5]);
  const month = D.today().slice(0, 7);
  const monthMetrics = await D.getPromotionMetrics('month', month);
  eq([monthMetrics.star1Den, monthMetrics.star1Single, monthMetrics.star1Joint,
    monthMetrics.star2Den, monthMetrics.star2Single, monthMetrics.den, monthMetrics.enrolled], [8, 1, 5, 12, 6, 20, 12]);
  const totalMetrics = await D.getPromotionMetrics('total');
  eq([totalMetrics.den, totalMetrics.enrolled], [20, 12], '累计分母按班只计一次');
  const existing = (await D.listStudents(c2.id)).find(s => s.promotion.prepaid);
  await D.setStatus(existing.id, 11);
  eq((await D.getClass(c2.id)).den, 12, '提前报名退款不使应升分母漂移');
  const normal = (await D.listStudents(c2.id)).find(s => s.promotion.enrolled);
  await D.setStatus(normal.id, 11);
  eq([(await D.getClass(c2.id)).den, (await D.getClass(c2.id)).enrolled], [12, 5], '本级退款只减分子');
  const third = await A(c3, '星三学生');
  await D.setConsult3(third.id, ['已报星三']);
  const three = await D.getClass(c3.id);
  eq([three.eligible, three.den, three.enrolled, three.rate], [false, 0, 0, null]);
  log('PASS 星二 6÷12＝50%、提前报名和本级退款，以及星三排除');

  const original = await C('star1', '转出原班'), next = await C('star2', '转入星二');
  const single = await A(original, '先单报'), joint = await A(original, '先连报');
  await D.setConsult3(single.id, ['已报星二'], { promotedTerm: '2026春' });
  await D.setConsult3(joint.id, ['已报星二', '已报星三'], { promotedTerm: '2026春' });
  const handoff = await D.buildHandoffPayload(joint.id);
  await D.promoteClass(original.id, { toClassId: next.id, moves: [single, joint].map(s => ({ studentId: s.id, action: 'move' })) });
  eq([(await D.getClass(original.id)).single, (await D.getClass(original.id)).joint], [1, 1], '原班保留业绩');
  eq([(await D.getClass(next.id)).den, (await D.getClass(next.id)).enrolled, (await D.getClass(next.id)).prepaid], [1, 0, 1]);
  await D.setConsult3(single.id, ['已报星二', '已报星三']);
  eq((await D.getClass(next.id)).single, 1);
  eq((await D.getStudent(single.id)).promotedTerm, D.currentTerm(), '星二新增使用本级归期');
  const spring = (await D.getTermMetrics()).find(t => t.term === '2026春');
  eq([spring.star1Single, spring.star1Joint], [1, 1], '转走后原班学期业绩保留');
  const receiver = load();
  const target = (await receiver.createClass({ name: '接手星二', level: 'star2', openDate: '2026-09-01' })).class;
  const received = await receiver.applyHandoffLocal({ transfer_id: 'promotion-test', to_class_id: target.id, payload: handoff });
  assert.strictEqual(received.ok, true);
  eq([(await receiver.getClass(target.id)).den, (await receiver.getClass(target.id)).prepaid], [0, 1]);
  log('PASS 同老师转班和跨老师交接保留来源业绩，星二不重复记连报');

  const hist = await A(c2, '历史双级');
  await D.setConsult3(hist.id, ['已报星二', '已报星三']);
  await D.setStar3Prepaid(hist.id, true);
  eq((await D.getStudent(hist.id)).promotion.prepaid, true);
  await D.setStar3Prepaid(hist.id, false);
  eq((await D.getStudent(hist.id)).promotion.kind, 'single');
  const seed = await D.exportAll();
  const old = seed.students.find(s => s.id === hist.id);
  delete old.star3_prepaid; delete old.entry_consult3;
  eq((await load(seed).getStudent(hist.id)).promotion.kind, 'single', '历史双级缺记录默认星二新增');
  // 跨老师交接在原班保留学生时，转出快照不得重复计人。
  seed.classes.find(c => c.id === c2.id).transfers_out = [{ studentId: hist.id, status: 3, consult3_statuses: ['已报星二', '已报星三'] }];
  const restored = load(seed), before = await D.getClass(c2.id), after = await restored.getClass(c2.id);
  eq([after.den, after.enrolled], [before.den, before.enrolled]);
  log('PASS 历史修正、备份重载、交接快照去重');
  const payload = await restored.exportAll(), classes = await restored.listClasses();
  if (process.argv.includes('--export')) console.log(JSON.stringify({ payload, classes,
    month, monthMetrics: await restored.getPromotionMetrics('month', month),
    totalMetrics: await restored.getPromotionMetrics('total') }));
})().catch(e => { console.error(e); process.exitCode = 1; });
