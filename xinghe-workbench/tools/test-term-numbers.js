/* 数值验证：学期升学率分子分母是否正确 */
const fs = require('fs'), path = require('path'), vm = require('vm');
const dataDir = path.join(__dirname, '..', 'src', 'data');
function loadDB(seed) {
  const code = fs.readdirSync(dataDir).filter(f=>f.endsWith('.js')).sort().map(f=>fs.readFileSync(path.join(dataDir,f),'utf8')).join('\n');
  const store = new Map();
  if (seed) store.set('cici_workbench_v0', JSON.stringify(seed));
  const win = { localStorage:{getItem:k=>(store.has(k)?store.get(k):null),setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)}, fetch:()=>Promise.reject(new Error('offline')), setTimeout, clearTimeout };
  win.window = win;
  const sb = { window:win, console, setTimeout, clearTimeout, fetch:win.fetch, Promise, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error };
  vm.createContext(sb); vm.runInContext(code, sb, {filename:'data-bundle.js'});
  return sb.window.CiciDB;
}
let pass=0, fail=0; const ok=(n,c)=>{c?(pass++,console.log('  ✓ '+n)):(fail++,console.log('  ✗ '+n));};

(async () => {
  const DB = loadDB();
  // 两个班
  const c1 = await DB.createClass({ name:'秋班', openDate:'2026-09-01', level:'star1', termId:'2026秋' });
  const c2 = await DB.createClass({ name:'春班', openDate:'2026-03-01', level:'star1', termId:'2026春' });

  // 秋班 3 人，春班 2 人
  const s1 = await DB.createStudent({ classId: c1.class.id, name:'甲' });
  const s2 = await DB.createStudent({ classId: c1.class.id, name:'乙' });
  const s3 = await DB.createStudent({ classId: c1.class.id, name:'丙' });
  const s4 = await DB.createStudent({ classId: c2.class.id, name:'丁' });
  const s5 = await DB.createStudent({ classId: c2.class.id, name:'戊' });

  // 甲、乙 单报，升学时间在 2026秋（9月）；丙 连报，升学时间也在秋
  await DB.setStatus(s1.student.id, 3, 't', '2026-09-10', '');
  await DB.setStatus(s2.student.id, 3, 't', '2026-10-01', '');
  await DB.setStatus(s3.student.id, 2, 't', '', '2026秋');  // 快捷归期
  // 丁 单报，升学时间在 2026春（4月）
  await DB.setStatus(s4.student.id, 3, 't', '2026-04-15', '');
  // 戊 不升学（保持默认 9 一咨）

  // 验证：秋班 effective_count=3, 春班=2
  const g1 = await DB.getClass(c1.class.id);
  const g2 = await DB.getClass(c2.class.id);
  ok('秋班 den=3', g1.den === 3);
  ok('春班 den=2', g2.den === 2);
  ok('秋班 enrolled=3', g1.enrolled === 3);
  ok('春班 enrolled=1', g2.enrolled === 1);
  ok('秋班 single=2 joint=1', g1.single === 2 && g1.joint === 1);

  // 学期聚合：2026秋 den=3, enrolled=3；2026春 den=2, enrolled=1
  const tm = await DB.getTermMetrics();
  const autumn = tm.find(x => x.term === '2026秋');
  const spring = tm.find(x => x.term === '2026春');
  ok('学期2026秋 den=3', autumn && autumn.den === 3);
  ok('学期2026秋 enrolled=3', autumn && autumn.enrolled === 3);
  ok('学期2026秋 single=2 joint=1', autumn && autumn.single === 2 && autumn.joint === 1);
  ok('学期2026春 den=2', spring && spring.den === 2);
  ok('学期2026春 enrolled=1', spring && spring.enrolled === 1);
  ok('学期2026秋 rate=100%', autumn && Math.abs(autumn.rate - 1) < 1e-9);
  ok('学期2026春 rate=50%', spring && Math.abs(spring.rate - 0.5) < 1e-9);

  // 市场连报剔除：把乙标为市场连报，秋班 den 应变 2，enrolled 应变 2（乙剔除）
  await DB.setFlag(s2.student.id, 'market_joint', true);
  const g1b = await DB.getClass(c1.class.id);
  ok('乙标市场连报后 秋班 den=2', g1b.den === 2);
  const tm2 = await DB.getTermMetrics();
  const autumn2 = tm2.find(x => x.term === '2026秋');
  ok('乙剔除后 学期2026秋 enrolled=2', autumn2 && autumn2.enrolled === 2);
  ok('市场连报也从班级已升学人数剔除', (await DB.getClass(c1.class.id)).enrolled === 2);

  // 重现截图：旧教务导入仍使用 t1，不能把所有分母归到一个不存在的学期。
  const seed = await loadDB().exportAll();
  seed.settings.targetRate = 0.75;
  const fixtures = [
    ['0705', '2026-10-28', 28, 1, 6, 8, 1, 1],
    ['0725', '2026-07-25', 28, 0, 6, 14, 1, 0],
    ['1011', '2026-10-11', 28, 1, 1, 0, 0, 0],
    ['1031', '2026-10-31', 28, 0, 0, 0, 0, 0],
    ['1204', '2026-12-04', 30, 0, 0, 0, 0, 0]
  ];
  fixtures.forEach(([id, date, total, market, single, joint, refund, postpone]) => {
    seed.classes.push({ id, name: id, term_id: 't1', in_term: true, open_date: date,
      start_date: date, total_students: total, effective_count: total - market, level: 'star1' });
    const states = [...Array(single).fill(3), ...Array(joint).fill(2),
      ...Array(refund).fill(11), ...Array(postpone).fill(12)];
    for (let i = 0; i < total; i++) {
      const st = states[i] || 9;
      seed.students.push({ id: id + '-' + i, name: '测试学生' + i, class_id: id, revenue_class_id: id,
        initial_status: st, current_status: st, market_joint: i >= total - market,
        promoted_term: st === 2 || st === 3 ? '2026秋' : '', created_at: date });
    }
  });
  const legacy = loadDB(seed);
  const summary = await legacy.getSemester('2026-12-10');
  const cards = await legacy.listClasses('2026-12-10');
  const terms = await legacy.getTermMetrics('2026-12-10');
  console.log('\n截图复现（旧 t1 班级）：', JSON.stringify(summary));
  ok('旧 t1 按日期归期：秋学期 4 班、有效 112 人', summary.classes === 4 && summary.den === 112);
  ok('跨班按升学时间统计：已升 35、单报 13、连报 22', summary.enrolled === 35 && summary.single === 13 && summary.joint === 22);
  ok('秋学期升学率 31.25%，目标 84 人、还差 49 人', summary.rate === 0.3125 && summary.targetCount === 84 && summary.gapCount === 49);
  ok('退款/延期按所属班级学期汇总，不再写死 0', summary.refund === 1 && summary.postpone === 1);
  ok('所有班级累计有效 140 人、已升 35 人、退款 2 人', cards.reduce((n,c)=>n+c.den,0) === 140 && cards.reduce((n,c)=>n+c.enrolled,0) === 35 && cards.reduce((n,c)=>n+c.refund,0) === 2);
  ok('明细与汇总使用相同的班级归期', cards.filter(c=>c.termId==='2026秋').length === summary.classes);
  ok('不生成 t1 伪学期，春学期退款保留', !terms.some(t=>t.term==='t1') && terms.find(t=>t.term==='2026春').refund === 1);
  await legacy.updateClass('0725', { termId: '2026秋' });
  const moved = await legacy.getSemester('2026-12-10');
  ok('手动归秋后：5 班、140 人、25%、退款 2、还差 70 人', moved.classes===5 && moved.den===140 && moved.rate===0.25 && moved.refund===2 && moved.gapCount===70);

  const variants = JSON.parse(JSON.stringify(seed));
  variants.classes[0].term_id = 'none';
  variants.classes[1].term_id = '2026秋'; // 手工归期优先于开班日期
  variants.classes[1].in_term = false;  // 新学期字段优先于旧开关
  variants.classes[2].in_term = false; // 没有新归期时尊重旧的排除设置
  variants.classes[3].term = '2026春'; // 兼容有效的旧 term 字段
  delete variants.classes[4].term_id; // 缺失时仍按日期推导
  const vdb = loadDB(variants);
  const variantCards = await vdb.listClasses('2026-12-10');
  ok('尊重显式归期、none、旧排除设置及日期回退', variantCards.map(c=>c.termId).join(',') === 'none,2026秋,none,2026春,2026秋');
  const vs = await vdb.getSemester('2026-12-10');
  ok('兼容设置后分母与卡片归期一致', vs.den===58 && vs.classes===2 && vs.refund===1);
  await vdb.setClassInTerm('1204', false);
  ok('旧排除开关同步为不计入学期', (await vdb.getClass('1204')).termId === 'none' && !(await vdb.getClass('1204')).inTerm);
  await vdb.setClassInTerm('1204', true);
  ok('重新勾选后计入当前学期', (await vdb.getClass('1204')).termId === vdb.currentTerm() && (await vdb.getClass('1204')).inTerm);

  const imported = loadDB();
  await imported.eduImportResolve({mode:'full', classes:[{action:'import', edu:{id:'edu-a', name:'0901班', students:[]}}]});
  await imported.eduImportResolve({mode:'light', classActions:{'edu-b':{action:'import',edu:{id:'edu-b',name:'0725班',students:[]}}}});
  const raw = await imported.exportAll();
  ok('教务全量和轻量导入均写入自然学期标签', raw.classes.every(c=>/^\d{4}(春|秋)$/.test(c.term_id)));

  // 用真实数据层渲染升学页，验证用户看到的数值和口径说明。
  const view = { innerHTML: '' };
  const ui = { DB: legacy, document: {getElementById: id => id==='view' ? view : null},
    pct: n => (n*100).toFixed(2)+'%', esc: s=>String(s), S:{}, renderAllModals(){} };
  vm.createContext(ui);
  ui.window = { CiciDB: legacy };
  ui.location = { hash: '' };
  vm.runInContext(['01-core.js', '16-report.js'].map(f =>
    fs.readFileSync(path.join(__dirname, '..', 'src', 'app', f), 'utf8')).join('\n') +
    '\nwindow.renderPromo = renderPromo; window.PROMO_VIEW = PROMO_VIEW;})();', ui);
  ui.renderPromo = ui.window.renderPromo;
  const currentSemester = legacy.getSemester.bind(legacy);
  legacy.getSemester = () => currentSemester('2026-12-10');
  await ui.renderPromo();
  ok('页面标出累计总览、计算口径和班级明细', view.innerHTML.includes('全部班级累计') && view.innerHTML.includes('累计总览按截止当前日统计') && view.innerHTML.includes('班级明细'));
  ui.window.PROMO_VIEW.period = 'month'; ui.window.PROMO_VIEW.month = '2026-06';
  await ui.renderPromo();
  ok('月榜显示月份筛选和月度班级明细', view.innerHTML.includes('data-promo-month') && view.innerHTML.includes('2026年06月班级明细'));
  for (const cls of seed.classes) await legacy.updateClass(cls.id, {termId:'none'});
  ui.window.PROMO_VIEW.period = 'month'; ui.window.PROMO_VIEW.month = '2026-06';
  await ui.renderPromo();
  ok('无应升人数时不显示虚假的目标差额', view.innerHTML.includes('暂无法计算升学率') && !view.innerHTML.includes('目标需 0 人'));

  console.log('\n结果：'+pass+' 通过 / '+fail+' 失败');
  process.exit(fail?1:0);
})().catch(e=>{ console.error('异常:', e); process.exit(1); });
