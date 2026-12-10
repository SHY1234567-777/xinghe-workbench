/* 数值验证：学期升学率分子分母是否正确 */
const fs = require('fs'), path = require('path'), vm = require('vm');
const dataDir = path.join(__dirname, '..', 'src', 'data');
function loadDB() {
  const code = fs.readdirSync(dataDir).filter(f=>f.endsWith('.js')).sort().map(f=>fs.readFileSync(path.join(dataDir,f),'utf8')).join('\n');
  const store = new Map();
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

  console.log('\n结果：'+pass+' 通过 / '+fail+' 失败');
  process.exit(fail?1:0);
})().catch(e=>{ console.error('异常:', e); process.exit(1); });
