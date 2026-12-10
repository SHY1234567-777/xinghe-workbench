/* 编辑单节课端到端验证（2026-12-08）
 * 用 jsdom 跑 index.html，模拟真实点按钮：
 *  1. 进排课页，给第一个班排「周二 19:00」
 *  2. 跳到下一个周二所在的周
 *  3. 点课块上的「改」按钮 → 弹「编辑这节课」
 *  4. 改时间 10:00 → 保存
 *  5. 断言 override 生效：这一天变 10:00，下一周还是 19:00
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const SEED_FILE = path.join(ROOT, '..', '星禾教师工作台_测试老师数据导入文件_20261201.json');
const SEED_RAW = fs.readFileSync(SEED_FILE, 'utf8');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rejections = [];
process.on('unhandledRejection', (e) => rejections.push(String((e && e.stack) || e)));

function makeBackend() {
  const payload = JSON.parse(SEED_RAW);
  let updatedAt = '2026-12-05T00:00:00.000Z';
  const ok = (o) => ({ ok: true, ...o });
  return function handle(method, url, body) {
    const p = String(url).split('?')[0];
    if (p === '/api/session') return ok({ user: { sub: 'dev-teacher', name: '测试老师', is_admin: true, cloud_phone: '' } });
    if (p === '/api/data' || p === '/api/data/health') {
      if (method === 'PUT') { updatedAt = new Date().toISOString(); return ok({ updated_at: updatedAt }); }
      return ok({ payload: payload, updated_at: updatedAt, owner_name: '测试老师' });
    }
    if (p === '/api/db') return ok({ rows: [] });
    return ok({});
  };
}

function boot() {
  const vc = new VirtualConsole();
  const errors = [];
  vc.on('jsdomError', (e) => errors.push(String(e && e.message || e)));
  const handle = makeBackend();
  const dom = new JSDOM(HTML, {
    url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(window) {
      window.fetch = function (url, opts) {
        const method = (opts && opts.method) || 'GET';
        let body = {};
        try { body = opts && opts.body ? JSON.parse(opts.body) : {}; } catch (e) {}
        return Promise.resolve(handle(method, url, body)).then((res) => ({
          ok: !!res.ok, status: res.ok ? 200 : 500,
          text: () => Promise.resolve(JSON.stringify(res)), json: () => Promise.resolve(res)
        }));
      };
      window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
      window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
      window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
      window.scrollTo = () => {};
      window.alert = () => {};
      window.confirm = () => false;
      window.Notification = class { static requestPermission() { return Promise.resolve('denied'); } close() {} };
      window.speechSynthesis = { speak() {}, cancel() {}, getVoices() { return []; } };
      window.SpeechSynthesisUtterance = class {};
      window.MediaRecorder = class { static isTypeSupported() { return false; } start() {} stop() {} };
    }
  });
  return { dom, errors, window: dom.window };
}

async function ready(w) {
  for (let i = 0; i < 60; i++) { await sleep(100); if (w.document.getElementById('view') && w.document.getElementById('view').innerHTML.trim().length > 50) return true; }
  return false;
}

function click(w, el) { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); }

(async function main() {
  let fail = 0;
  const { window: w, errors, dom } = boot();
  if (!(await ready(w))) { console.error('页面没渲染'); process.exit(1); }

  // 进排课页，给第一个班排「每天 19:00」（保证本周有可点的课块）
  w.location.hash = '#/teach';
  await sleep(800);
  const planBtn = w.document.querySelector('[data-schplan]');
  if (!planBtn) { console.error('找不到「+ 排课」'); process.exit(1); }
  click(w, planBtn); await sleep(400);
  let modal = w.document.getElementById('modalRoot');
  const clsBtn = modal.querySelector('[data-planclass]');
  if (!clsBtn) { console.error('没有可选班级'); process.exit(1); }
  click(w, clsBtn); await sleep(300);
  const cid = clsBtn.getAttribute('data-planclass');
  // 只勾今天对应的星期几（这样本周今天就有课块）
  const D = w.CiciDB;
  const today = D.today();
  const todayIso = D.weekday(today) || 7;
  modal = w.document.getElementById('modalRoot');
  click(w, modal.querySelector('[data-planslotday="0|' + todayIso + '"]'));
  await sleep(200);
  modal = w.document.getElementById('modalRoot');
  const t0 = modal.querySelector('[data-planslottime="0"]');
  t0.value = '19:00'; t0.dispatchEvent(new w.Event('change', { bubbles: true }));
  click(w, modal.querySelector('[data-plansave]')); await sleep(800);

  // 重新渲染排课页（保存后会自动 renderSchedule），直接找课块「改」按钮
  await sleep(500);
  const editBtn = w.document.querySelector('[data-lessonedit]');
  if (!editBtn) { console.error('周视图里没找到课块的「改」按钮'); process.exit(1); }
  const editAttr = editBtn.getAttribute('data-lessonedit').split('|');
  const editDate = editAttr[1];
  const editRuleKey = editAttr[2];
  click(w, editBtn); await sleep(500);

  modal = w.document.getElementById('modalRoot');
  if (modal.innerHTML.indexOf('编辑这节课') < 0) { console.error('编辑这节课弹窗没打开'); process.exit(1); }

  // 改时间 10:00
  let curModal = w.document.getElementById('modalRoot');
  const leTime = curModal.querySelector('#leTime');
  leTime.value = '10:00'; leTime.dispatchEvent(new w.Event('change', { bubbles: true }));
  curModal = w.document.getElementById('modalRoot');
  const saveBtnNow = curModal.querySelector('[data-editlsave]');
  click(w, saveBtnNow); await sleep(800);
  const newErrs = rejections.length + errors.length;
  if (newErrs > 0) { console.error('FAIL：出现异常'); rejections.forEach((r) => console.error('  ', r)); errors.forEach((r) => console.error('  ', r)); fail = 1; }

  // 断言 override 生效
  const ws = await D.weekSchedule(D.weekStart(editDate));
  const day = ws.days.find((x) => x.date === editDate);
  const thisDay = day && day.lessons.filter((l) => l.classId === cid);
  const nextWeekDate = D.addDays(editDate, 7);
  const ws2 = await D.weekSchedule(D.weekStart(nextWeekDate));
  const day2 = ws2.days.find((x) => x.date === nextWeekDate);
  const nextDay = day2 && day2.lessons.filter((l) => l.classId === cid);

  const okA = thisDay && thisDay.some((l) => l.time === '10:00');
  const okB = nextDay && nextDay.some((l) => l.time === '19:00');
  if (okA && okB) console.log('PASS：改单节只影响这一周这一天，下周仍 19:00');
  else { console.error('FAIL：单节改动影响范围不对'); fail = 1; }

  dom.window.close();
  process.exit(fail);
})();
