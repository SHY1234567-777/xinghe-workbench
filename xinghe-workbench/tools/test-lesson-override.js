/* 课表单次覆盖（override）专项验证：增 / 改 / 删单节课，只影响这一周这一天 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dataDir = path.join(__dirname, '..', 'src', 'data');

function loadDB(sharedStore) {
  const code = fs.readdirSync(dataDir)
    .filter((f) => f.endsWith('.js')).sort()
    .map((f) => fs.readFileSync(path.join(dataDir, f), 'utf8')).join('\n');
  const store = sharedStore || new Map();
  const win = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    fetch: () => Promise.reject(new Error('offline')),
    setTimeout, clearTimeout,
  };
  win.window = win;
  const sandbox = { window: win, console, setTimeout, clearTimeout, fetch: win.fetch, Promise, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'data-bundle.js' });
  if (!sandbox.window.CiciDB) throw new Error('数据层没挂上');
  return { DB: sandbox.window.CiciDB, store };
}

(async function main() {
  const { DB } = loadDB();
  await DB.init();
  let fail = 0;
  const ok = (name, cond) => { if (cond) console.log('PASS ' + name); else { console.error('FAIL ' + name); fail = 1; } };

  const c = await DB.createClass({ level: 'star1', name: '覆盖测试班', openDate: '2026-01-01' });
  const clsId = c.class.id;
  await DB.setClassSchedule(clsId, { rules: [{ days: [2], time: '19:00', duration: 120 }] });

  const today = DB.today();
  function nextTue() { for (let i = 0; i < 14; i++) { const d = DB.addDays(today, i); if ((DB.weekday(d) || 7) === 2) return d; } return today; }
  const tue = nextTue();

  let ws = await DB.weekSchedule(DB.weekStart(tue));
  let day = ws.days.find((x) => x.date === tue);
  ok('默认周二有一节 19:00', day && day.lessons.length === 1 && day.lessons[0].time === '19:00');
  const ruleKey = day && day.lessons[0].ruleKey;
  ok('lesson 带 ruleKey', !!ruleKey);

  await DB.setClassOverride(clsId, tue, { ruleKey, time: '10:00', duration: 90 });
  ws = await DB.weekSchedule(DB.weekStart(tue));
  day = ws.days.find((x) => x.date === tue);
  ok('改单节后这一天变 10:00/90分', day && day.lessons.length === 1 && day.lessons[0].time === '10:00' && day.lessons[0].duration === 90);

  const nextWeekTue = DB.addDays(tue, 7);
  ws = await DB.weekSchedule(DB.weekStart(nextWeekTue));
  day = ws.days.find((x) => x.date === nextWeekTue);
  ok('下一周周二仍是 19:00（不受单次改动影响）', day && day.lessons.length === 1 && day.lessons[0].time === '19:00');

  await DB.setClassOverride(clsId, tue, { ruleKey, deleted: true });
  ws = await DB.weekSchedule(DB.weekStart(tue));
  day = ws.days.find((x) => x.date === tue);
  ok('删单节后这一天没课了', day && day.lessons.length === 0);
  ws = await DB.weekSchedule(DB.weekStart(nextWeekTue));
  day = ws.days.find((x) => x.date === nextWeekTue);
  ok('删单节不影响下一周周二', day && day.lessons.length === 1 && day.lessons[0].time === '19:00');

  await DB.setClassOverride(clsId, tue, { ruleKey: 'extra', time: '15:00', duration: 60 });
  ws = await DB.weekSchedule(DB.weekStart(tue));
  day = ws.days.find((x) => x.date === tue);
  ok('临时课只在指定那一天出现', day.lessons.filter((l) => l.isExtra).length === 1);
  ws = await DB.weekSchedule(DB.weekStart(nextWeekTue));
  day = ws.days.find((x) => x.date === nextWeekTue);
  ok('临时课不污染下一周', day.lessons.filter((l) => l.isExtra).length === 0);

  process.exit(fail);
})();
