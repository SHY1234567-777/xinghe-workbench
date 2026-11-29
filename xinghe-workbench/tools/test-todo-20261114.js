/* Offline regression: real data layer + todo/home/schedule renderers. No cloud credentials. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const root = path.resolve(__dirname, '..');
const store = new Map(), view = { innerHTML: '' }, fields = {}, listeners = {};
const ctx = { console, Date, Math, JSON, setTimeout, clearTimeout, Promise, Map,
  localStorage: { getItem: k => store.get(k) || null, setItem: (k,v) => store.set(k,String(v)), removeItem: k => store.delete(k) },
  fetch: () => Promise.reject(new Error('offline')), S: { month: 'all' },
  document: { getElementById: id => id === 'view' ? view : fields[id] || null, querySelectorAll: () => [], addEventListener: (type, fn) => (listeners[type] ||= []).push(fn) },
  esc: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
  addEventListener: () => {}, toast: () => {}, confirm: () => true, cutoffOf: () => '', emptyState: () => '<p>还没有班级</p>', renderAllModals: () => {},
  WD_CN: ['日','一','二','三','四','五','六'], mdLabel: d => d.slice(5),
};
ctx.window = ctx;
vm.createContext(ctx);
const read = p => fs.readFileSync(path.join(root,p),'utf8');
vm.runInContext(fs.readdirSync(path.join(root,'src/data')).filter(f => f.endsWith('.js')).sort().map(f => read('src/data/'+f)).join('\n'),ctx);
ctx.DB = ctx.CiciDB;
const core = read('src/app/01-core.js');
vm.runInContext(core.slice(core.indexOf('  function esc('), core.indexOf('  function toast(')), ctx);
for (const f of ['04-homework.js','05-todo.js','02-home.js','05-schedule.js','18-events.js']) vm.runInContext(read('src/app/'+f),ctx,{filename:f});
let checks = 0;
function ok(value, name) { assert.ok(value,name); checks++; console.log('ok '+name); }
(async () => {
 const db=ctx.DB, today=db.today(), next=db.addDays(today,7), past=db.addDays(today,-70);
 await db.init();
 let r=await db.addTask({title:'离线例行',date:today,sourceKind:'routine',time:'09:30',owner:'测试老师',due:past,waiting:'other',nextStep:'测试跟进',link:{url:'https://example.com'},note:'仅测试'});
 ok(r.ok && r.task.title===r.task.text && r.task.genKey,'title/text compatibility and routine linkage');
 ok(r.task.due===past && r.task.waiting==='other' && r.task.link.url==='https://example.com' && r.task.note==='仅测试','routine creation preserves entered fields');
 const id=r.task.id, key=r.task.genKey;
 let dup=await db.addTask({title:'离线例行',date:today,sourceKind:'routine'});
 ok(dup.dup && dup.task.id===id,'same routine/day deduplicates');
 await db.ensureRange(next,next);
 const future=(await db.listTasks(next,next)).find(t=>t.title==='离线例行');
 ok(future && !future.due && !future.link,'future instances keep independent deadlines');
 await db.updateTask(id,{title:'改名',status:'doing'});
 r=(await db.listTasks()).find(t=>t.id===id);
 ok(r.title==='改名' && r.status==='in_progress','edit title and legacy status aliases');
 await db.updateTask(id,{date:next,sourceKind:'routine'});
 r=(await db.listTasks()).find(t=>t.id===id);
 ok(r.genKey===key,'moving routine preserves original generation key');
 await db.updateTask(id,{sourceKind:'adhoc'});
 r=(await db.listTasks()).find(t=>t.id===id);
 ok(r.source==='adhoc' && !r.genKey,'routine converts to temporary');
 ok((await db.listTemplates()).find(t=>key.startsWith(t.id+'|')).enabled===false,'conversion disables linked rule');
 await db.updateTask(id,{date:today,title:'重新例行',sourceKind:'routine'});
 r=(await db.listTasks()).find(t=>t.id===id);
 ok(r.source==='fixed' && r.genKey,'temporary converts to routine');
 await db.deleteTask(id); await db.ensureRange(today,today);
 ok(!(await db.listTasks()).some(t=>t.id===id || t.genKey===r.genKey),'deleted instance does not regenerate');
 r=await db.addTask({title:'重新例行',date:today,sourceKind:'routine'});
 ok(r.ok && r.task.genKey,'explicit re-add clears only its tombstone');
 await db.setTaskStatus(r.task.id,'done');
 ok((await db.listTasks()).find(t=>t.id===r.task.id).done,'done alias synchronizes checkbox');
 const skipped=await db.addTask({title:'已跳过测试',date:today,due:past,status:'skipped'});
 ok(!ctx.tdOverdue(skipped.task,today),'skipped task is not overdue');
 ok(!ctx.tdBadges(skipped.task,today).includes('逾期') && !ctx.tdMeta(skipped.task,today).includes('class="over"'),'skipped task has no overdue visual labels');
 await db.addTask({text:'很早的逾期',date:past,due:past});
 await ctx.renderTodo();
 ok(view.innerHTML.includes('很早的逾期'),'today view does not drop old overdue tasks');
 const far=db.addDays(today,84); ctx.tdState().tab='calendar'; ctx.tdState().cursor=far;
 await db.saveWeekPlan(db.weekStart(far),[{id:'far-plan',title:'远期周计划'}]);
 await ctx.renderTodo();
 ok(view.innerHTML.includes('远期周计划'),'calendar loads selected week plan');
 ok((await db.listTasks(db.weekStart(far),db.addDays(db.weekStart(far),6))).some(t=>t.source==='fixed'),'calendar generates visible distant week');
 await ctx.tdPlanToggle('far-plan');
 ok((await db.getWeekPlan(db.weekStart(far))).items[0].done,'plan actions save selected week');
 await ctx.renderHome();
 /* 2026-11-28：无班级时首页只显示建班引导，直接 return，不再渲染待办摘要。
  * 老断言要求「无班级也显示待办摘要」是 11-14 的行为，已过期。
  * 现在验证空状态正确出现；有班级时的摘要另在下方集成用例里验。 */
 /* 测试桩里的 emptyState 是简化版（只有标题，没有按钮），
  * 所以这里只验无班级时空状态文案出现、且没有误渲染待办摘要。 */
 ok(view.innerHTML.includes('还没有班级') && !view.innerHTML.includes('待办摘要'),'home shows class-setup empty state without classes');
 await ctx.renderSchedule();
 /* 2026-11-27 起标题移到二级 tab，页面内不再渲染「排课与课次」；
  * data-taskadd / evtask 这两个旧待办标记也已从源码删除。
  * 断言改成：页面正常渲染出排课操作入口，且没有旧标记复活。 */
 ok(view.innerHTML.includes('data-schplan') && !view.innerHTML.includes('data-taskadd') && !view.innerHTML.includes('evtask'),'schedule renders without duplicate tasks');
 const created = await db.createClass({ level: 'star1',name:'离线测试班',openDate:today });
 ok(created.ok,'create class for integration');
 const cid=created.class.id;
 const student=await db.createStudent({classId:cid,name:'虚构学员',statusId:9});
 ok(student.ok,'create fictional student');
 await db.setClassSchedule(cid,{days:[db.weekday(today)||7],time:'19:00',duration:90});
 ctx.S.schFrom=db.weekStart(today);
 await ctx.renderSchedule();
 ok(view.innerHTML.includes('离线测试班') && view.innerHTML.includes('19:00'),'course week view preserves scheduled class');
 ctx.S.schView='list'; await ctx.renderSchedule();
 ok(view.innerHTML.includes('离线测试班') && !view.innerHTML.includes('data-tasktoggle'),'course list preserves class without task controls');
 await db.saveLesson(cid,{date:today,time:'19:00',absent:[student.student.id]});
 ok((await db.listLessons(cid))[0].absent.length===1,'lesson attendance persists');
 await ctx.renderHome();
 /* 2026-11-28：首页待办区块标题从「待办摘要」改为「今日待办」，内容未变。 */
 ok(view.innerHTML.includes('离线测试班') && view.innerHTML.includes('今日待办'),'populated home keeps class and native tasks together');
 const reminderTask=await db.addTask({title:'提醒联动测试',date:today,due:today});
 const unconfirmed=await db.addTask({title:'待确认测试',date:today,due:past,unconfirmed:true});
 const reminders=await db.attention();
 const reminderItems=Array.isArray(reminders)?reminders:reminders.items;
 ok(reminderItems.some(t=>t.refId===reminderTask.task.id && t.route==='#/todo'),'reminder points to native todo');
 ok(reminderItems.some(t=>t.title==='很早的逾期'),'explicit overdue deadlines older than a week remain visible');
 ok(!reminderItems.some(t=>t.refId===unconfirmed.task.id),'unconfirmed task does not trigger overdue reminders');
 await db.toggleTask(reminderTask.task.id);
 const afterDone=await db.attention();
 ok(!(Array.isArray(afterDone)?afterDone:afterDone.items).some(t=>t.refId===reminderTask.task.id),'completed task disappears from reminders');
 const restored={window:null,localStorage:ctx.localStorage,console,setTimeout,clearTimeout,fetch:ctx.fetch}; restored.window=restored;
 vm.createContext(restored);
 vm.runInContext(fs.readdirSync(path.join(root,'src/data')).filter(f=>f.endsWith('.js')).sort().map(f=>read('src/data/'+f)).join('\n'),restored);
 await restored.CiciDB.init();
 ok((await restored.CiciDB.listTasks()).some(t=>t.id===reminderTask.task.id && t.done),'reload preserves task completion');
 ok((await restored.CiciDB.listLessons(cid))[0].absent.length===1,'reload preserves attendance');
 let deleted=''; ctx.tdTplDel=async id=>{deleted=id;};
 const target={closest: sel=>sel==='[data-td-tpldel]' ? {getAttribute:()=> 'test-rule'} : null};
 for(const fn of listeners.click) await fn({target});
 ok(deleted==='test-rule','delegated rule delete calls function rather than DOM element');
 console.log('\nPASS '+checks+' checks (offline, memory-only)');
})().catch(e=>{console.error(e);process.exitCode=1;});
