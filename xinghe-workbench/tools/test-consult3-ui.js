/* 隔离 DOM 回归：三咨多选、持久化、统计，以及单个/批量建档。 */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const { JSDOM, VirtualConsole } = require('jsdom');
const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const bundle = dir => fs.readdirSync(path.join(root, dir)).filter(f => /\.(js|css)$/.test(f)).sort().map(f => read(dir + '/' + f)).join('\n');
const app = bundle('src/app').replace('DB.init().then(boot)', 'DB.init().then(async function () { S.cloudSignedIn = true; S.isAdmin = true; await route(); window.testReady = true; })');
let html = read('src/shell.html').replace('@@CSS@@', () => bundle('src/styles')).replace('@@APP@@', () => app);
html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net[^\"]+"><\/script>/, '');
html = html.replace('<script src="cici-data-20261024.js"></script>', () => '<script>' + bundle('src/data') + '</script>');
const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => errors.push(e.message));
function boot(saved) {
  return new JSDOM(html, {
    url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      if (saved) w.localStorage.setItem('cici_workbench_v0', saved);
      w.fetch = () => Promise.reject(new Error('offline test'));
      w.matchMedia = () => ({ matches: false, addListener() {}, addEventListener() {} });
      w.ResizeObserver = class { observe() {} disconnect() {} };
      w.scrollTo = () => {};
      w.alert = () => {};
      w.confirm = () => true;
    }
  });
}
const dom = boot(), w = dom.window, doc = w.document;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn) {
  for (let i = 0; i < 100; i++) { if (await fn()) return; await sleep(20); }
  throw new Error('页面未达到预期状态：' + fn.toString());
}
async function click(selector) {
  const el = doc.querySelector(selector);
  assert.ok(el, '按钮存在：' + selector);
  el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await sleep(60);
}
async function go(hash) { w.location.hash = hash; await sleep(120); }
const equalList = (actual, expected) => assert.strictEqual(JSON.stringify(Array.from(actual)), JSON.stringify(expected));

(async () => {
  await waitFor(() => w.testReady);
  const D = w.CiciDB;
  const { class: cls } = await D.createClass({ name: '多选测试班', level: 'star1', openDate: '2026-09-01' });
  await go('#/class/' + cls.id);
  const classLevelSelect = doc.querySelector('[data-classlevelchange="' + cls.id + '"]');
  assert.ok(classLevelSelect, '班级详情页提供星级入口');
  classLevelSelect.value = 'star2';
  classLevelSelect.dispatchEvent(new w.Event('change', { bubbles: true }));
  await sleep(100);
  assert.strictEqual((await D.getClass(cls.id)).level, 'star2', '班级详情页保存星级');
  const refreshedLevelSelect = doc.querySelector('[data-classlevelchange="' + cls.id + '"]');
  refreshedLevelSelect.value = 'star1';
  refreshedLevelSelect.dispatchEvent(new w.Event('change', { bubbles: true }));
  await sleep(100);
  assert.strictEqual((await D.getClass(cls.id)).level, 'star1');
  console.log('PASS 班级详情页修改星级');

  await D.eduImportResolve({ mode: 'full', classes: [{ action: 'import', edu: {
    id: 'edu-level-repair-test', name: '测试老师 0913 班', course: { name: '课程' }, students: []
  } }] });
  const legacyClass = (await D.listClasses()).find(c => c.name === '0913');
  assert.ok(legacyClass, '导入未识别星级的班级');
  assert.strictEqual((await D.getClass(legacyClass.id)).level, '', '无法识别时保留未设置');
  const levelSyncResult = await D.eduImportResolve({ mode: 'light', classActions: {}, studentActions: [], eduClasses: [{
    id: 'edu-level-repair-test', name: '测试老师 0913 班', course: { name: '星二课程' }, students: []
  }] });
  assert.strictEqual((await D.getClass(legacyClass.id)).level, 'star2', '同步为旧的已关联班补齐星级');
  assert.strictEqual(levelSyncResult.updatedClassLevel, 1, '同步结果统计补齐的班级星级');
  await D.updateClass(legacyClass.id, { level: 'star1' });
  await D.eduImportResolve({ mode: 'light', classActions: {}, studentActions: [], eduClasses: [{
    id: 'edu-level-repair-test', name: '测试老师 0913 班', course: { name: '星三课程' }, students: []
  }] });
  assert.strictEqual((await D.getClass(legacyClass.id)).level, 'star1', '同步保留已填写的本地星级');
  console.log('PASS 教务同步补空班级星级并保留老师设置');

  const { student } = await D.createStudent({ classId: cls.id, name: '测试学生' });
  await go('#/students');
  const panel = '[data-act="toggle"][data-sid="' + student.id + '"]';
  await click(panel);
  equalList(Array.from(doc.querySelectorAll('[data-c3]'), el => el.getAttribute('data-c3')), ['已报星二', '已报星三', '连报']);
  for (const x of D.CONSULT3_OPTIONS) await click('[data-c3="' + x + '"]');
  assert.strictEqual(doc.querySelectorAll('[data-c3].on').length, 3);
  assert.strictEqual((await D.getStudent(student.id)).statusId, 9, '确认前不写库');
  await click('[data-act="undoedit"]');
  assert.strictEqual(doc.querySelectorAll('[data-c3].on').length, 0);
  await click('[data-c3="已报星二"]');
  await click('[data-c3="已报星三"]');
  await click('[data-act="done"]');
  equalList((await D.getStudent(student.id)).consult3, ['已报星二', '已报星三']);
  await click(panel);
  assert.strictEqual(doc.querySelectorAll('[data-c3].on').length, 2);
  // 先选三咨再选退款，以最后选择为准；反方向同样成立。
  await click('[data-c3="连报"]');
  await click('[data-act="set"][data-st="11"]');
  await click('[data-act="done"]');
  assert.strictEqual((await D.getStudent(student.id)).statusId, 11);
  await click(panel);
  await click('[data-act="set"][data-st="9"]');
  await click('[data-c3="连报"]');
  await click('[data-act="done"]');
  equalList((await D.getStudent(student.id)).consult3, ['连报']);
  console.log('PASS 名单多选、暂存、撤销、确认和操作顺序');

  await go('#/student/' + student.id);
  await click('[data-status-panel]');
  await click('[data-setc3="已报星二"]');
  await click('[data-setc3="已报星三"]');
  assert.strictEqual(doc.querySelectorAll('[data-setc3].on').length, 3);
  await click('[data-setc3="连报"]');
  equalList((await D.getStudent(student.id)).consult3, ['已报星二', '已报星三']);
  await go('#/class/' + cls.id);
  await click(panel);
  assert.strictEqual(doc.querySelectorAll('[data-c3].on').length, 2);
  console.log('PASS 档案页多选与班级页回显');

  await go('#/students');
  await click('[data-newstu]');
  equalList(Array.from(doc.querySelectorAll('#nsLevel option'), el => el.value), ['星一', '星二', '星三']);
  assert.strictEqual(doc.querySelector('#nsLevel').value, '星一');
  doc.querySelector('#nsName').value = '单个新生';
  doc.querySelector('#nsLevel').value = '星三';
  await click('[data-docreatestu]');
  let added = (await D.listAllStudents()).find(s => s.name === '单个新生');
  assert.strictEqual(added.enrollLevel, '星三');
  assert.strictEqual(added.statusId, 9);
  await go('#/students');
  await click('[data-newstu]');
  await click('[data-stumode="batch"]');
  equalList(Array.from(doc.querySelectorAll('#nsLevel option'), el => el.value), ['星一', '星二', '星三']);
  doc.querySelector('#nsLevel').value = '星二';
  doc.querySelector('#nsBatch').value = '张小明\n李小红';
  await click('[data-docreatestu]');
  for (const name of ['张小明', '李小红']) {
    added = (await D.listAllStudents()).find(s => s.name === name);
    assert.ok(added, name + ' 已添加');
    assert.strictEqual(added.enrollLevel, '星二');
    assert.strictEqual(added.statusId, 9);
  }
  console.log('PASS 单个、批量添加只提供三个级别并正确保存');

  const { student: counted } = await D.createStudent({ classId: cls.id, name: '统计测试' });
  const before = (await D.getClass(cls.id)).enrolled;
  for (const choices of [['已报星二'], ['已报星三'], ['已报星二', '已报星三'], ['连报'], ['已报星二', '已报星三', '连报']]) {
    assert.strictEqual((await D.setConsult3(counted.id, choices, { promotedTerm: '2026春' })).ok, true);
    equalList((await D.getStudent(counted.id)).consult3, choices);
    assert.strictEqual((await D.getClass(cls.id)).enrolled, before + (choices.length === 1 && choices[0] === '已报星三' ? 0 : 1), '按本级规则去重计人');
    assert.strictEqual((await D.getStudent(counted.id)).enrollLevel, '星一');
  }
  await D.setConsult3(counted.id, ['已报星二']);
  assert.strictEqual((await D.getStudent(counted.id)).promotedTerm, '2026春');
  assert.ok((await D.listLogs(counted.id)).some(l => l.to === '三咨·已报星三'));
  const reloaded = boot(w.localStorage.getItem('cici_workbench_v0'));
  try {
    await waitFor(() => reloaded.window.testReady);
    equalList((await reloaded.window.CiciDB.getStudent(counted.id)).consult3, ['已报星二']);
  } finally { reloaded.window.close(); }
  await D.setConsult3(counted.id, []);
  assert.strictEqual((await D.getStudent(counted.id)).statusId, 4);
  assert.strictEqual((await D.getStudent(counted.id)).promotedTerm, '');
  assert.strictEqual((await D.setConsult3(counted.id, ['单报'])).ok, false);
  for (const level of ['双连报', '三连报', '未报名', '']) {
    assert.strictEqual((await D.createStudent({ classId: cls.id, name: '非法级别', enrollLevel: level })).ok, false);
  }
  const grade2 = (await D.createClass({name:'星二验证',level:'star2',openDate:'2026-09-01'})).class;
  const grade3 = (await D.createClass({name:'星三验证',level:'star3',openDate:'2026-09-01'})).class;
  const grade2Stu = (await D.createStudent({classId:grade2.id,name:'星二核对'})).student;
  await D.setConsult3(grade2Stu.id, ['已报星二', '已报星三']);
  await go('#/student/' + grade2Stu.id);
  await click('[data-status-panel]');
  await click('[data-prepaid="1"]');
  assert.strictEqual((await D.getClass(grade2.id)).den, 0);
  assert.ok(doc.querySelector('#view').textContent.includes('不计星二应升'));
  await click('[data-prepaid="0"]');
  assert.strictEqual((await D.getClass(grade2.id)).rate, 1);
  await go('#/class/' + grade2.id);
  assert.ok(doc.querySelector('.kpis-edu').textContent.includes('星二→星三单报'));
  assert.ok(!doc.querySelector('.kpis-edu').textContent.includes('星二＋星三连报'));
  await click('[data-act="toggle"][data-sid="' + grade2Stu.id + '"]');
  await click('[data-c3="连报"]');
  assert.ok(doc.querySelector('#view').textContent.includes('星一已提前报星三 · 不计星二应升'));
  assert.strictEqual((await D.getClass(grade2.id)).rate, 1, '提前报名预览确认前不改统计');
  await click('[data-act="undoedit"]');
  await go('#/class/' + grade3.id);
  assert.ok(doc.querySelector('.kpis-edu').textContent.includes('不计算升学率'));
  await go('#/promo');
  assert.ok(doc.querySelector('#view').textContent.includes('星一升学率'));
  assert.ok(doc.querySelector('#view').textContent.includes('星二→星三单报率'));
  assert.ok(doc.querySelector('#view').textContent.includes('不计算升学率'));
  await click('[data-promo-period="month"]');
  assert.ok(doc.querySelector('[data-promo-month]'));
  assert.ok(doc.querySelector('#view').textContent.includes('班级明细'));
  await click('[data-promo-period="total"]');
  await go('#/promo/mine');
  assert.ok(doc.querySelector('#view').textContent.includes('不适用'));
  const rankRequests = [];
  w.fetch = async url => {
    if (!String(url).startsWith('/api/admin/rank?')) throw new Error('offline');
    rankRequests.push(String(url));
    const level = new URL(String(url), 'http://localhost').searchParams.get('level');
    const total = {single:1,joint:level==='star2'?0:1,enrolled:level==='star2'?1:2,den:4,rate_pct:level==='star2'?'25.0%':'50.0%'};
    const row = {...total,name:'虚构老师',rank:1};
    const data = {ok:true,totals:total,stages:[{...total,name:level==='star2'?'星二':'星一'}],campuses:[row],regions:[row],teachers:[row]};
    return {ok:true,json:async()=>data};
  };
  await go('#/admin/rank');
  await click('[data-rank-dim="teacher"]');
  await click('[data-rank-period="month"]');
  assert.ok(rankRequests.some(u=>u.includes('period=month')));
  await click('[data-rank-level="star2"]');
  assert.ok(rankRequests.some(u=>u.includes('level=star2')));
  assert.ok(doc.querySelector('#view').textContent.includes('星二→星三单报率'));
  assert.strictEqual(doc.querySelector('[data-rank-scope="joint"]'),null);
  await click('[data-rank-level="star1"]');
  assert.ok(doc.querySelector('[data-rank-scope="joint"]'));
  await click('[data-rank-scope="joint"]');
  console.log('PASS 分级升学页面、历史归属修正与 PK 级别筛选');
  assert.deepStrictEqual(errors, []);
  console.log('PASS 持久化、升学人数去重、归期保留、取消和输入校验');
})().then(() => { dom.window.close(); }, e => { console.error(e); dom.window.close(); process.exitCode = 1; });
