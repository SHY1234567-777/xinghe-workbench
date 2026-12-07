/* 升学待办课次按现实自然周自动推进（2026-12-07）回归测试。
 * 直接调数据层挂出来的纯函数 lessonAdvanceByWeek，传固定日期，不碰系统时钟。
 * 覆盖：老班立基准不补历史 / 跨 1 周 +2 / 跨 3 周 +6 / 同周幂等 /
 *       老师手改后重设基准 / 结课班不推进 / 时钟回拨不倒退。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const root = path.resolve(__dirname, '..');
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
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const parts = fs.readdirSync(path.join(root, 'src/data')).filter(f => f.endsWith('.js')).sort()
  .map(f => read('src/data/' + f)).join('\n');
vm.runInContext(parts, ctx, { filename: 'src-data.js' });
const DB = ctx.window.CiciDB;
assert.ok(DB && typeof DB.lessonAdvanceByWeek === 'function', 'lessonAdvanceByWeek exported on DB');

let checks = 0;
function ok(value, name) { assert.ok(value, name); checks++; console.log('ok ' + name); }

/* 2026-12-07 是周一；2026-12-14 / 12-28 分别是 +1 / +3 周 */
const MON = '2026-12-07';
const WED = '2026-12-09';       /* 同一周的周三 */
const NEXT_MON = '2026-12-14';
const THREE_WEEK_MON = '2026-12-28';

(async () => {
  await DB.init();

  /* 1. 老班没有基准：立基准、课次不动、不补历史 */
  let cls = { id: 'c1', lesson_no: 12 };
  let moved = DB.lessonAdvanceByWeek(cls, MON);
  ok(moved === true, 'old class flags a change when anchor is created');
  ok(cls.lesson_no === 12, 'old class keeps its lesson number (no retro advance)');
  ok(cls.lesson_anchor_week === MON && cls.lesson_base_no === 12, 'old class anchor/base set to current week');

  /* 2. 同一周内（含周三）反复跑都不动 —— 幂等 */
  moved = DB.lessonAdvanceByWeek(cls, WED);
  ok(moved === false && cls.lesson_no === 12, 'same week (Wednesday) does not advance');
  moved = DB.lessonAdvanceByWeek(cls, MON);
  ok(moved === false && cls.lesson_no === 12, 'same week re-run is idempotent');

  /* 3. 跨 1 个自然周 +2 —— 基准周三是周三填的，到周一也算跨周 */
  moved = DB.lessonAdvanceByWeek(cls, NEXT_MON);
  ok(moved === true && cls.lesson_no === 14, 'one calendar week advances by 2 (12 -> 14)');
  ok(cls.lesson_anchor_week === MON, 'anchor stays at base week (not shifted)');

  /* 4. 同周幂等：刚推进完再读几次还是 14 */
  DB.lessonAdvanceByWeek(cls, NEXT_MON);
  DB.lessonAdvanceByWeek(cls, '2026-12-17');
  ok(cls.lesson_no === 14, 'no double advance within the advanced week');

  /* 5. 跨 3 周 +6，从基准一次算到位（基准没被挪过） */
  moved = DB.lessonAdvanceByWeek(cls, THREE_WEEK_MON);
  ok(moved === true && cls.lesson_no === 18, 'three weeks advances by 6 from base (12 -> 18)');

  /* 6. 老师手改课次 = 重设基准：模拟 updateClass 的 lessonNo 分支 */
  cls.lesson_no = 4;
  cls.lesson_anchor_week = DB.weekStart(THREE_WEEK_MON);
  cls.lesson_base_no = 4;
  moved = DB.lessonAdvanceByWeek(cls, THREE_WEEK_MON);
  ok(moved === false && cls.lesson_no === 4, 'manual reset becomes the new base for this week');
  moved = DB.lessonAdvanceByWeek(cls, '2027-01-04');
  ok(cls.lesson_no === 6, 'advance continues from manually set base (4 -> 6)');

  /* 7. 结课班不推进，只把基准跟到本周 */
  let closed = { id: 'c2', lesson_no: 9, closed: true };
  DB.lessonAdvanceByWeek(closed, MON);            // 立基准
  moved = DB.lessonAdvanceByWeek(closed, NEXT_MON);
  ok(moved === true && closed.lesson_no === 9, 'closed class does not advance lesson number');
  ok(closed.lesson_anchor_week === NEXT_MON && closed.lesson_base_no === 9,
     'closed class anchor follows current week so reopen starts fresh');

  /* 8. 时钟回拨不倒退 */
  let back = { id: 'c3', lesson_no: 5, lesson_anchor_week: NEXT_MON, lesson_base_no: 5 };
  moved = DB.lessonAdvanceByWeek(back, MON);
  ok(moved === false && back.lesson_no === 5, 'clock rollback never decreases lesson number');

  /* 9. 上限 200 */
  let top = { id: 'c4', lesson_no: 199, lesson_anchor_week: MON, lesson_base_no: 199 };
  DB.lessonAdvanceByWeek(top, THREE_WEEK_MON);
  ok(top.lesson_no === 200, 'lesson number capped at 200');

  console.log('\nall ' + checks + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
