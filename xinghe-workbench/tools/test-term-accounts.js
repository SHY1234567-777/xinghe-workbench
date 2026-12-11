/* 不同账号、旧缓存/备份/云端入口使用同一套学期口径；全部是隔离的虚构数据。 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const root = path.resolve(__dirname, '..');
const bundle = fs.readdirSync(path.join(root, 'src/data')).filter(f=>f.endsWith('.js')).sort()
  .map(f=>fs.readFileSync(path.join(root, 'src/data', f), 'utf8')).join('\n');
const clone = x => JSON.parse(JSON.stringify(x));
const NOW = '2026-12-10T12:00:00Z';
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [NOW])); }
  static now() { return Date.parse(NOW); }
}
function load(seed, accounts) {
  const store = new Map(seed ? [['cici_workbench_v0', JSON.stringify(seed)]] : []);
  const session = { account: 0, calls: [] };
  const fetch = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    session.calls.push({ url, method, account: session.account });
    let data;
    if (url === '/api/session') data = {user:{sub:'fixture-' + session.account, name:'测试老师'}};
    else if (url === '/api/data' && method === 'GET' && accounts) {
      data = {payload:clone(accounts[session.account]), updated_at:'2026-12-10T10:00:00Z'};
    } else throw new Error('不允许测试请求 ' + method + ' ' + url);
    return {ok:true, text:async()=>JSON.stringify(data)};
  };
  // 禁止后台同步定时器访问任何实际账号；cloudBoot/cloudPull 仍走真实 HTTP 适配层。
  const win = {fetch, setTimeout:()=>1, clearTimeout:()=>{}, location:{href:''},
    localStorage:{getItem:k=>store.get(k)||null, setItem:(k,v)=>store.set(k,String(v)), removeItem:k=>store.delete(k)}};
  win.window = win;
  const context = {window:win, fetch, console, Date:Clock, setTimeout:win.setTimeout, clearTimeout:win.clearTimeout};
  vm.createContext(context); vm.runInContext(bundle, context);
  return {DB:win.CiciDB, session};
}
let checks = 0;
function equal(actual, expected, label) {
  assert.deepStrictEqual(clone(actual), clone(expected), label);
  checks++;
}
async function verify(DB, expectedTerm, label) {
  const c = (await DB.listClasses('2026-12-10'))[0];
  equal(c.termId, expectedTerm, label + ' 明细归期');
  equal((await DB.getClass(c.id)).termId, expectedTerm, label + ' 详情归期');
  const terms = await DB.getTermMetrics('2026-12-10');
  assert.ok(terms.every(t=>/^\d{4}(春|秋)$/.test(t.term)), label + ' 不产生伪学期'); checks++;
  const target = terms.find(t=>t.term===expectedTerm);
  if (expectedTerm && expectedTerm !== 'none') equal(target.den, 3, label + ' 分母');
  const sum = await DB.getSemester('2026-12-10');
  equal([sum.classes,sum.den,sum.enrolled,sum.refund,sum.postpone],
    expectedTerm==='2026秋' ? [1,3,1,1,1] : [0,0,1,0,0], label + ' 当前学期');
}
(async()=>{
  const seed = await load().DB.exportAll();
  seed.settings.targetRate = .75;
  seed.classes = [{id:'same-class',name:'测试班',level:'star1',term_id:'t1',in_term:true,
    open_date:'2026-09-01',start_date:'2026-09-01',effective_count:3,total_students:3}];
  seed.students = [3,11,12].map((status,i)=>({id:'s'+i,name:'虚构'+i,class_id:'same-class',revenue_class_id:'same-class',
    initial_status:status,current_status:status,market_joint:false,promoted_term:i===0?'2026秋':'',created_at:'2026-09-01'}));
  const cases = [
    [{term_id:'t1'},'2026秋'], [{term_id:'t2026'},'2026秋'], [{term_id:''},'2026秋'],
    [{term_id:null},'2026秋'], [{term_id:'old-account-id'},'2026秋'],
    [{term_id:'2026春'},'2026春'], [{term_id:'none'},'none'],
    [{term_id:'t1',in_term:false},'none'], [{term_id:'2026秋',in_term:false},'2026秋'],
    [{term_id:'t1',term:'2026春'},'2026春'], [{term_id:'2026秋',term:'none'},'2026秋'],
    [{term_id:' 2026秋 '},'2026秋'], [{term_id:'t1',open_date:'bad-date'},'2026秋'],
    [{term_id:'t1',open_date:'',start_date:'2027-01-10'},'2026秋'],
    [{term_id:'t1',open_date:'',start_date:''},'']
  ];
  for (let i=0;i<cases.length;i++) {
    const [patch, term] = cases[i], data = clone(seed);
    Object.assign(data.classes[0], patch);
    data.settings.teacherName = '虚构账号' + i;
    await verify(load(data).DB, term, '旧缓存 '+i);
    const restore = load().DB;
    equal((await restore.importAll(clone(data))).ok, true, '备份导入 '+i);
    await verify(restore, term, '备份导入 '+i);
    const online = load(null, [data]);
    equal((await online.DB.cloudBoot()).pulled.fromCloud, true, '云端首次拉取 '+i);
    await verify(online.DB, term, '云端首次拉取 '+i);
  }
  console.log('PASS 15 种历史数据 × 缓存、备份、云端三个入口');

  const other = clone(seed);
  other.students[0].initial_status=9; other.students[0].current_status=9; other.students[0].promoted_term='';
  const switched = load(null,[seed,other]);
  await switched.DB.cloudBoot();
  equal((await switched.DB.getSemester()).enrolled,1,'账号 A');
  await switched.DB.cloudSignOut(); switched.session.account=1;
  await switched.DB.cloudBoot();
  equal((await switched.DB.getSemester()).enrolled,0,'同班级 ID 的账号 B 不复用 A 的统计');
  await switched.DB.cloudSignOut(); switched.session.account=0;
  await switched.DB.cloudBoot();
  equal((await switched.DB.getSemester()).enrolled,1,'切回账号 A');
  equal(switched.session.calls.some(c=>c.method!=='GET'),false,'只读云端验证');
  console.log('PASS 同班级 ID 的不同账号退出后切换');

  const D=load().DB;
  for (const [opts,expected] of [[{},'2026秋'],[{inTerm:false},'none'],[{termId:'none'},'none'],
    [{termId:'2026春',inTerm:false},'2026春'],[{termId:'t1'},'2026秋']]) {
    const result=await D.createClass({name:'创建'+checks,openDate:'2026-09-01',level:'star1',...opts});
    equal(result.ok,true,'新建成功'); equal(result.class.term_id,expected,'新建归期');
    equal(result.class.in_term,expected!=='none','新建开关同步');
  }
  const cid=(await D.listClasses())[0].id;
  await D.updateClass(cid,{inTerm:false}); equal((await D.getClass(cid)).termId,'none','旧编辑排除');
  await D.updateClass(cid,{inTerm:true}); equal((await D.getClass(cid)).termId,'2026秋','旧编辑加入当前学期');
  await D.updateClass(cid,{termId:'none'}); equal((await D.exportAll()).classes[0].in_term,false,'新编辑同步旧开关');
  await D.updateClass(cid,{termId:'2026春',inTerm:false}); equal((await D.exportAll()).classes[0].in_term,true,'显式归期优先');
  await D.updateClass(cid,{termId:'',openDate:'2027-02-01'}); equal((await D.getClass(cid)).termId,'2027春','改日期并自动归期');
  await D.updateClass(cid,{termId:'t1'}); equal((await D.getClass(cid)).termId,'2027春','旧编号不重新写入');
  console.log('PASS 新建、编辑、旧学期开关入口');

  const dates=[['2026-01-31','2025秋'],['2026-02-01','2026春'],['2026-07-31','2026春'],['2026-08-01','2026秋'],['2027-01-31','2026秋']];
  for (const [date,term] of dates) {
    const data=clone(seed); data.classes[0].open_date=date; data.students[0].promoted_term=term;
    const sum=await load(data).DB.getSemester(date);
    equal([sum.term,sum.den,sum.enrolled],[term,3,1],'边界 '+date);
  }
  const malformed=clone(seed); malformed.students[0].promoted_term='t1'; malformed.students[0].promoted_at='2026-09-10';
  equal((await load(malformed).DB.getSemester()).enrolled,1,'学生旧归期值回退到日期');
  console.log('PASS 春秋分界、跨年一月、学生日期回退');

  const zero=clone(seed); zero.classes[0].term_id='none';
  const view={innerHTML:''}, db=load(zero).DB;
  const ui={DB:db,document:{getElementById:id=>id==='view'?view:null},pct:n=>(n*100).toFixed(2)+'%',esc:String,
    S:{reportTo:'2026-12-10',reportRange:'week'},renderAllModals(){},emptyState:()=>'<div>还没有班级</div>'};
  ui.window = { CiciDB: db };
  ui.location = { hash: '' };
  vm.createContext(ui);
  vm.runInContext(['01-core.js', '16-report.js'].map(f =>
    fs.readFileSync(path.join(root, 'src/app', f), 'utf8')).join('\n') +
    '\nS.reportTo = "2026-12-10"; Object.assign(window, {renderPromo, renderPromoMine, renderReport, PROMO_VIEW});})();', ui);
  ui.window.PROMO_VIEW.period = 'month'; ui.window.PROMO_VIEW.month = '2026-01';
  for (const fn of ['renderPromo','renderPromoMine','renderReport']) {
    await ui.window[fn]();
    assert.ok(view.innerHTML.includes('暂无法计算升学率') && !view.innerHTML.includes(' · 还差 0 人') && !view.innerHTML.includes('目标需 0 人'),fn+' 零分母不误报'); checks++;
  }
  console.log('PASS 数据视角、我的数据、复盘的零分母提示');
  console.log('通过 '+checks+' 项检查');
})().catch(e=>{console.error(e);process.exitCode=1;});
