/* 按钮冒烟测试：用 jsdom 把 index.html 真跑起来，连内存后端，逐个按钮点一遍。
 *
 * 为什么要有它：这个项目的按钮处理器全都是委托的 async 函数，里面任何一处
 * TypeError 都会变成 unhandled rejection —— 界面上就是「点了没反应」，
 * 控制台不打开根本看不见（2026-12-05 的「交接学生」就是这么漏掉的）。
 *
 * 判定：每点一个按钮都重启一次页面（互不污染），比较点击前后的 DOM 快照，
 *   抛异常        → 真 bug，必须修
 *   点了没变化    → 可能是缺前置状态，也可能真没接线，人工看
 *
 * 用法：node tools/smoke-buttons.js            跑全部路由
 *      node tools/smoke-buttons.js students   只跑某个路由
 * 依赖：jsdom（仓库根目录 npm i jsdom --no-save）
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(process.env.SMOKE_HTML || path.join(ROOT, 'index.html'), 'utf8');
const SEED_FILE = path.join(ROOT, '..', '星禾教师工作台_测试老师数据导入文件_20261201.json');
if (!fs.existsSync(SEED_FILE)) { console.error('找不到测试数据：' + SEED_FILE); process.exit(1); }
const SEED_RAW = fs.readFileSync(SEED_FILE, 'utf8');

/* 危险属性一律不点：删、清、退出、解绑 */
const DANGER = /(del|clear|arm|remove|trash|close|logout|signout|quit|reset|drop|unbind)/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const REJECTIONS = [];
process.on('unhandledRejection', (e) => {
  REJECTIONS.push(String((e && e.stack) || e));
});

function makeBackend() {
  const tables = {};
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
    if (p === '/api/db') {
      const t = body.table || 'x';
      const list = (tables[t] = tables[t] || []);
      if (body.op === 'select') return ok({ data: list.slice() });
      if (body.op === 'insert' || body.op === 'upsert') {
        const v = body.values || {};
        if (!v.id) v.id = 'row' + (list.length + 1);
        const i = list.findIndex((x) => x.id === v.id);
        if (i >= 0) list[i] = v; else list.push(v);
        return ok({ data: [v] });
      }
      if (body.op === 'update') { list.forEach((x) => Object.assign(x, body.values || {})); return ok({ data: list }); }
      if (body.op === 'delete') { tables[t] = []; return ok({ deleted: 0 }); }
    }
    return { ok: false, error: 'smoke: 未实现 ' + p };
  };
}

function boot() {
  const handle = makeBackend();
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => {
    const m = String((e && e.message) || e);
    if (/Not implemented|Could not parse CSS/i.test(m)) return;
    errors.push('jsdomError: ' + m);
  });

  const dom = new JSDOM(HTML, {
    url: 'http://localhost:5173/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.fetch = function (url, opts) {
        const method = (opts && opts.method) || 'GET';
        let body = {};
        try { body = opts && opts.body ? JSON.parse(opts.body) : {}; } catch (e) { body = {}; }
        return Promise.resolve(handle(method, url, body)).then((res) => ({
          ok: !!res.ok,
          status: res.ok ? 200 : 500,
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
      window.Notification = class { static permission = 'denied'; static requestPermission() { return Promise.resolve('denied'); } close() {} };
      window.speechSynthesis = { speak() {}, cancel() {}, getVoices() { return []; } };
      window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
      window.MediaRecorder = class { static isTypeSupported() { return false; } start() {} stop() {} };
      if (!window.navigator.clipboard) Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: () => Promise.resolve() } });
    }
  });
  return { dom, errors, window: dom.window };
}

function snap(window) {
  const view = window.document.getElementById('view');
  const modal = window.document.getElementById('modalRoot');
  const toasts = window.document.getElementById('toasts');
  return [
    view ? view.innerHTML.length : 0,
    modal ? modal.innerHTML.length : 0,
    toasts ? toasts.textContent.length : 0,
    window.location.hash
  ].join('|');
}

function sig(el) {
  return el.tagName + '||' +
    [...el.attributes].map((a) => a.name + '=' + a.value).sort().join(',') + '||' +
    (el.textContent || '').trim().slice(0, 20) + '||' + (el.getAttribute('data-sid') || '');
}

async function ready(window) {
  for (let i = 0; i < 60; i++) {
    await sleep(100);
    const v = window.document.getElementById('view');
    if (v && v.innerHTML.trim().length > 50) return true;
  }
  return false;
}

(async function main() {
  const want = process.argv.slice(2);
  const seed = JSON.parse(SEED_RAW);
  const cls = (seed.classes[0] || {}).id || '';
  const stu = (seed.students[0] || {}).id || '';
  const routes = want.length
    ? want.map((r) => (r.startsWith('#') ? r : '#/' + r))
    : ['#/', '#/todo', '#/schedule', '#/homework', '#/students', '#/class/' + cls, '#/promo',
       '#/promo/todo', '#/follow', '#/show', '#/forms', '#/report', '#/remind', '#/student/' + stu];

  const findings = [];

  for (const route of routes) {
    /* 第一遍：只为了拿到这个页面上有哪些按钮 */
    const probe = boot();
    if (!(await ready(probe.window))) {
      console.error(route + '：页面没渲染出来，跳过');
      probe.dom.window.close();
      continue;
    }
    probe.window.location.hash = route;
    await sleep(700);
    const view = probe.window.document.getElementById('view');
    const list = [];
    view.querySelectorAll('button, a').forEach((el) => {
      const desc = [...el.attributes].map((a) => a.name + '=' + a.value).join(' ');
      if (DANGER.test(desc)) return;
      if (el.disabled) return;
      if (el.tagName === 'A' && !el.getAttribute('data-nav')) return;
      list.push({ sig: sig(el), label: labelOf(el) });
    });
    const unique = [];
    const seen = new Set();
    for (const x of list) { if (seen.has(x.sig)) continue; seen.add(x.sig); unique.push(x); }
    probe.dom.window.close();
    console.log(route + '：' + unique.length + ' 个待测按钮');

    for (const item of unique.slice(0, 26)) {
      const { window, errors, dom } = boot();
      if (!(await ready(window))) { dom.window.close(); continue; }
      window.location.hash = route;
      await sleep(650);
      const scope = window.document.getElementById('view');
      const target = [...scope.querySelectorAll('button, a')].find((el) => sig(el) === item.sig);
      if (!target) { dom.window.close(); continue; }

      const before = snap(window);
      const err0 = errors.length;
      const rej0 = REJECTIONS.length;
      const t0 = Date.now();
      try {
        target.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
      } catch (e) {
        errors.push('dispatch: ' + (e && e.message));
      }
      await sleep(420);
      const after = snap(window);
      const newErrs = errors.slice(err0).concat(REJECTIONS.slice(rej0));
      /* 页面自己装了全局兜底（19-login-boot.js），被它接住的异常也算 */
      const caught = window.__ciciLastErrorAt && window.__ciciLastErrorAt >= t0
        ? ['页面兜底捕获：' + window.__ciciLastError] : [];
      const toastTxt = (window.document.getElementById('toasts') || {}).textContent || '';

      if (newErrs.length || caught.length) {
        findings.push({ route, label: item.label, kind: 'error', detail: String((newErrs[0] || caught[0])).split('\n').slice(0, 2).join(' ⏎ ') });
      } else if (before === after) {
        findings.push({ route, label: item.label, kind: 'silent', detail: '' });
      } else if (toastTxt.trim()) {
        /* 有 toast 说明给过反馈，即便没变化也算有响应 */
      }
      dom.window.close();
    }
  }

  const errs = findings.filter((f) => f.kind === 'error');
  const silent = findings.filter((f) => f.kind === 'silent');
  console.log('\n================ 结果 ================');
  console.log('抛异常：' + errs.length + ' 处');
  errs.forEach((f) => console.log('  ' + f.route + '  ' + f.label + '\n       ' + f.detail));
  console.log('\n点了没变化：' + silent.length + ' 处');
  const byRoute = {};
  silent.forEach((f) => { (byRoute[f.route] = byRoute[f.route] || []).push(f.label); });
  Object.keys(byRoute).forEach((r) => console.log('  ' + r + '\n    - ' + byRoute[r].join('\n    - ')));
  process.exit(errs.length ? 1 : 0);

  function labelOf(el) {
    const data = [...el.attributes].filter((a) => a.name.startsWith('data-')).map((a) => a.name + '=' + a.value).join(' ');
    return (el.textContent || '').trim().slice(0, 12) + ' {' + data + '}';
  }
})().catch((e) => { console.error('烟测崩了：' + (e && e.stack || e)); process.exit(1); });
