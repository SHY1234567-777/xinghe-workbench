/* 排课多时间段专项验证（2026-12-08）
 * 用 jsdom 把 index.html 跑起来，模拟真实点按钮：
 *  1. 打开「+ 排课」弹窗
 *  2. 选一个班
 *  3. 加第二个时间段，两个时间段分别勾选不同周几、不同时间
 *  4. 保存
 *  5. 读回班级课表，断言是两条规则（不覆盖）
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
    url: 'http://localhost/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.fetch = function (url, opts) {
        const method = (opts && opts.method) || 'GET';
        let body = {};
        try { body = opts && opts.body ? JSON.parse(opts.body) : {}; } catch (e) {}
        return Promise.resolve(handle(method, url, body)).then((res) => ({
          ok: !!res.ok, status: res.ok ? 200 : 500,
          text: () => Promise.resolve(JSON.stringify(res)),
          json: () => Promise.resolve(res)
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
  for (let i = 0; i < 60; i++) {
    await sleep(100);
    if (w.document.getElementById('view') && w.document.getElementById('view').innerHTML.trim().length > 50) return true;
  }
  return false;
}

function click(w, el) {
  el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
}

(async function main() {
  let fail = 0;
  const { window: w, errors, dom } = boot();
  if (!(await ready(w))) { console.error('页面没渲染'); process.exit(1); }

  // 进排课页
  w.location.hash = '#/teach';
  await sleep(800);

  // 点「+ 排课」打开弹窗
  const planBtn = w.document.querySelector('[data-schplan]');
  if (!planBtn) { console.error('找不到「+ 排课」按钮'); process.exit(1); }
  click(w, planBtn);
  await sleep(500);

  let modal = w.document.getElementById('modalRoot');
  if (!modal || modal.innerHTML.indexOf('时间段') < 0) { console.error('排课弹窗没打开或不是多时间段版'); process.exit(1); }

  // 选第一个班
  const clsBtn = modal.querySelector('[data-planclass]');
  if (!clsBtn) { console.error('没有可选班级'); process.exit(1); }
  click(w, clsBtn);
  await sleep(400);

  // 时间段1：勾选 周六(6) + 周日(7)，设时间 19:00
  click(w, modal.querySelector('[data-planslotday="0|6"]'));
  click(w, modal.querySelector('[data-planslotday="0|7"]'));
  const t0 = modal.querySelector('[data-planslottime="0"]');
  t0.value = '19:00';
  t0.dispatchEvent(new w.Event('change', { bubbles: true }));

  // 加第二个时间段
  click(w, modal.querySelector('[data-planslotadd]'));
  await sleep(400);
  modal = w.document.getElementById('modalRoot');
  click(w, modal.querySelector('[data-planslotday="1|2"]'));
  const t1 = modal.querySelector('[data-planslottime="1"]');
  t1.value = '10:00';
  t1.dispatchEvent(new w.Event('change', { bubbles: true }));
  click(w, modal.querySelector('[data-planslotdur="1|90"]'));

  // 保存
  const errBefore = rejections.length + errors.length;
  click(w, modal.querySelector('[data-plansave]'));
  await sleep(800);

  // 读回班级课表
  const cid = clsBtn.getAttribute('data-planclass');
  const clsData = await w.CiciDB.getClass(cid);
  const rules = w.CiciDB.normSchedule(clsData && clsData.schedule);
  const newErrs = rejections.slice(0).concat(errors.slice(0)).length;

  console.log('保存后规则数:', rules.length);
  rules.forEach((r, i) => console.log('  规则' + (i + 1) + ': 天=[' + r.days.join(',') + '] 时间=' + r.time + ' 时长=' + r.duration + '分'));

  const ok1 = rules.some((r) => r.days.join(',') === '6,7' && r.time === '19:00');
  const ok2 = rules.some((r) => r.days.join(',') === '2' && r.time === '10:00' && r.duration === 90);

  if (rules.length === 2 && ok1 && ok2) console.log('PASS：多时间段保存正确，两个时间段都在，未被覆盖');
  else { console.error('FAIL：规则数量或内容不对'); fail = 1; }

  if (newErrs > errBefore) { console.error('FAIL：出现异常'); rejections.forEach((e) => console.error(e)); fail = 1; }
  else console.log('PASS：无异常');

  /* 二次排课：再给同一个班排周三，验证旧的两条规则不被覆盖 */
  click(w, w.document.querySelector('[data-schplan]'));
  await sleep(500);
  modal = w.document.getElementById('modalRoot');
  const clsBtn2 = [...modal.querySelectorAll('[data-planclass]')].find((b) => b.getAttribute('data-planclass') === cid);
  click(w, clsBtn2);
  await sleep(400);
  click(w, modal.querySelector('[data-planslotday="0|3"]'));
  const t2 = modal.querySelector('[data-planslottime="0"]');
  t2.value = '16:00';
  t2.dispatchEvent(new w.Event('change', { bubbles: true }));
  click(w, modal.querySelector('[data-plansave]'));
  await sleep(800);

  const clsData2 = await w.CiciDB.getClass(cid);
  const rules2 = w.CiciDB.normSchedule(clsData2 && clsData2.schedule);
  console.log('二次排课后规则数:', rules2.length);
  rules2.forEach((r, i) => console.log('  规则' + (i + 1) + ': 天=[' + r.days.join(',') + '] 时间=' + r.time + ' 时长=' + r.duration + '分'));
  const hasOld = rules2.some((r) => r.days.join(',') === '6,7' && r.time === '19:00') &&
                 rules2.some((r) => r.days.join(',') === '2' && r.time === '10:00');
  const hasNew = rules2.some((r) => r.days.join(',') === '3' && r.time === '16:00');
  if (rules2.length === 3 && hasOld && hasNew) console.log('PASS：新增排课没有覆盖旧规则，三条共存');
  else { console.error('FAIL：新增排课覆盖了旧规则'); fail = 1; }

  dom.window.close();
  process.exit(fail);
})();
