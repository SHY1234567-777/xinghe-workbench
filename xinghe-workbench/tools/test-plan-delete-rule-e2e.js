/* 排课弹窗「删行=删每周规则」端到端验证（2026-12-08）
 * 用 jsdom 跑 index.html，模拟真实操作：
 *  1. 给某班排两节课（周二 19:00 + 周三 19:00）
 *  2. 再打开排课弹窗，点这个班 → 应回显这两条规则
 *  3. 删掉「周二」那一行 → 保存
 *  4. 断言该班 schedule 里只剩周三，周二那条每周规则被真正删除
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
      window.confirm = () => true;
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
  const D = w.CiciDB;

  w.location.hash = '#/teach';
  await sleep(800);

  // 第一步：排两节课（周二 + 周三，各 19:00）
  const planBtn = w.document.querySelector('[data-schplan]');
  if (!planBtn) { console.error('找不到「+ 排课」'); process.exit(1); }
  click(w, planBtn); await sleep(400);
  let modal = w.document.getElementById('modalRoot');
  const clsBtn = modal.querySelector('[data-planclass]');
  if (!clsBtn) { console.error('没有可选班级'); process.exit(1); }
  const cid = clsBtn.getAttribute('data-planclass');
  click(w, clsBtn); await sleep(300);

  // 第一行勾周二（2），再删掉默认的空白行重勾？直接：第一行=周二，第二行=周三
  modal = w.document.getElementById('modalRoot');
  click(w, modal.querySelector('[data-planslotday="0|2"]')); await sleep(150); // 周二
  click(w, modal.querySelector('[data-planslotadd]')); await sleep(200);       // 加第二行
  modal = w.document.getElementById('modalRoot');
  click(w, modal.querySelector('[data-planslotday="1|3"]')); await sleep(150); // 周三
  const t0 = modal.querySelector('[data-planslottime="0"]');
  t0.value = '19:00'; t0.dispatchEvent(new w.Event('change', { bubbles: true }));
  const t1 = modal.querySelector('[data-planslottime="1"]');
  t1.value = '19:00'; t1.dispatchEvent(new w.Event('change', { bubbles: true }));
  click(w, modal.querySelector('[data-plansave]')); await sleep(800);

  // 断言排好两节课
  let cls = await D.getClass(cid);
  let rules1 = D.normSchedule(cls.schedule);
  const hasTue = rules1.some((r) => r.days.indexOf(2) >= 0);
  const hasWed = rules1.some((r) => r.days.indexOf(3) >= 0);
  if (!hasTue || !hasWed) { console.error('FAIL：第一步没排成周二+周三', JSON.stringify(rules1)); process.exit(1); }
  console.log('第一步 OK：已排周二+周三两条每周规则');

  // 第二步：再打开排课弹窗，点同一个班 → 应回显两行
  const planBtn2 = w.document.querySelector('[data-schplan]');
  click(w, planBtn2); await sleep(400);
  modal = w.document.getElementById('modalRoot');
  const clsBtn2 = modal.querySelector('[data-planclass="' + cid + '"]');
  click(w, clsBtn2); await sleep(400);
  modal = w.document.getElementById('modalRoot');
  const slotRows = modal.querySelectorAll('[data-planslot]');
  if (slotRows.length < 2) { console.error('FAIL：选班后没有回显已有规则，行数=' + slotRows.length); process.exit(1); }
  console.log('第二步 OK：选班回显了 ' + slotRows.length + ' 条规则');

  // 第三步：删掉「周二」那一行（找到 days 含周二的行索引）
  let tueIdx = -1;
  modal.querySelectorAll('[data-planslot]').forEach((row) => {
    const si = row.getAttribute('data-planslot');
    const tueBtn = row.querySelector('[data-planslotday="' + si + '|2"]');
    if (tueBtn && tueBtn.classList.contains('on')) tueIdx = parseInt(si, 10);
  });
  if (tueIdx < 0) { console.error('FAIL：找不到含周二的行'); process.exit(1); }
  modal = w.document.getElementById('modalRoot');
  const delBtn = modal.querySelector('[data-planslotdel="' + tueIdx + '"]');
  if (!delBtn) { console.error('FAIL：周二是唯一一行时没有删除按钮'); process.exit(1); }
  click(w, delBtn); await sleep(300);

  // 第四步：保存
  modal = w.document.getElementById('modalRoot');
  click(w, modal.querySelector('[data-plansave]')); await sleep(800);

  // 断言：周二规则被删，周三还在
  cls = await D.getClass(cid);
  const rules2 = D.normSchedule(cls.schedule);
  const stillTue = rules2.some((r) => r.days.indexOf(2) >= 0);
  const stillWed = rules2.some((r) => r.days.indexOf(3) >= 0);
  if (stillTue) { console.error('FAIL：周二规则没有被删除', JSON.stringify(rules2)); fail = 1; }
  else if (!stillWed) { console.error('FAIL：周三规则被误删了', JSON.stringify(rules2)); fail = 1; }
  else console.log('PASS：删行保存后，周二每周规则被删除，周三保留');

  if (fail === 0 && rejections.length === 0 && errors.length === 0) {
    console.log('全部通过');
  } else {
    console.error('FAIL：异常');
    rejections.forEach((r) => console.error('  reject:', r));
    errors.forEach((r) => console.error('  jsdomError:', r));
    fail = 1;
  }

  dom.window.close();
  process.exit(fail);
})();
