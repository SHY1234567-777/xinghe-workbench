/* 学生交接目录回归测试（2026-12-07）
 *
 * 背景：teacher_directory 以前没写稳定 id，同一个老师被同步了十几行；
 * 交接弹层的「选老师」里一个名字重复几十次，还混着测试账号 "1"。
 * 这里用假后端塞入重复行，验证：
 *   1) 同一 uid 只出现一次，纯数字名字不出现；
 *   2) 校区是下拉框，选了校区之后老师列表按校区过滤。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const SEED = fs.readFileSync(path.join(ROOT, '..', '星禾教师工作台_测试老师数据导入文件_20261201.json'), 'utf8');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (o) => ({ ok: true, ...o });

function teacherRows() {
  const rows = [];
  const at = (d) => '2026-12-' + d + 'T00:00:00.000Z';
  /* 7 行测试账号 "1" + 14 行时浩云：全部是同一个 uid 的重复副本 */
  for (let i = 0; i < 7; i++) {
    rows.push({ id: 'junk' + i, uid: '1', teacher_name: '1', campus: '', active: true, updated_at: at('01') });
  }
  for (let i = 0; i < 14; i++) {
    rows.push({ id: 'dup' + i, uid: 'u-shi', teacher_name: '时浩云', campus: 'A校区', active: true, updated_at: at('02') });
  }
  rows.push({ id: 'lin', uid: 'u-lin', teacher_name: '林老师', campus: 'B校区', active: true, updated_at: at('03') });
  return rows;
}

function makeBackend() {
  const payload = JSON.parse(SEED);
  const tables = {
    teacher_directory: teacherRows(),
    class_directory: [],
    campus_options: [
      { id: 'c1', name: 'A校区', active: true, sort_order: 1 },
      { id: 'c2', name: 'B校区', active: true, sort_order: 2 }
    ]
  };
  return function handle(method, url, body) {
    const p = String(url).split('?')[0];
    if (p === '/api/session') return ok({ user: { sub: 'dev-teacher', name: '测试老师', is_admin: true, cloud_phone: '' } });
    if (p === '/api/data' || p === '/api/data/health') {
      if (method === 'PUT') return ok({ updated_at: new Date().toISOString() });
      return ok({ payload, updated_at: '2026-12-05T00:00:00.000Z', owner_name: '测试老师' });
    }
    if (p === '/api/db') {
      const list = (tables[body.table] = tables[body.table] || []);
      if (body.op === 'select') return ok({ data: list.slice() });
      if (body.op === 'insert' || body.op === 'upsert') {
        const v = body.values || {};
        const i = list.findIndex((x) => x.id === v.id);
        if (i >= 0) list[i] = v; else list.push(v);
        return ok({ data: [v] });
      }
      if (body.op === 'update') { list.forEach((x) => Object.assign(x, body.values || {})); return ok({ data: list }); }
      if (body.op === 'delete') { tables[body.table] = []; return ok({ deleted: 0 }); }
    }
    return { ok: false, error: 'test: 未实现 ' + p };
  };
}

(async function main() {
  const handle = makeBackend();
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => {
    const m = String((e && e.message) || e);
    if (/Not implemented|Could not parse CSS/i.test(m)) return;
    console.error('jsdomError: ' + m);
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
    }
  });
  const w = dom.window;
  for (let i = 0; i < 60; i++) {
    await sleep(100);
    const v = w.document.getElementById('view');
    if (v && v.innerHTML.trim().length > 50) break;
  }

  /* 直接派发一个带 data-hoopen 的按钮，走和界面点击同一条委托链路 */
  const trigger = w.document.createElement('button');
  trigger.setAttribute('data-hoopen', '1');
  w.document.body.appendChild(trigger);
  trigger.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  await sleep(700);

  const fail = [];
  function opts(sel) {
    const el = w.document.querySelector(sel);
    if (!el || el.tagName !== 'SELECT') return null;
    return [...el.options].map((o) => o.textContent.trim());
  }
  const campusSel = w.document.querySelector('[data-hocampus]');
  if (!campusSel || campusSel.tagName !== 'SELECT') fail.push('校区不是下拉框');
  const teacherOpts = opts('[data-hoteacher]') || [];
  const teachers = teacherOpts.filter((x) => x.indexOf('—') !== 0);
  /* 当前登录老师启动时也会自注册一行，所以是 3 位：测试老师 / 林老师 / 时浩云 */
  if (teachers.length !== 3) fail.push('老师数应为 3，实际 ' + teachers.length + '：' + teachers.join(' / '));
  if (teachers.some((x) => /^1$/.test(x))) fail.push('测试账号 "1" 没被过滤');
  if (!teachers.some((x) => x.indexOf('时浩云') === 0)) fail.push('时浩云丢了');
  if (teachers.filter((x) => x.indexOf('时浩云') === 0).length !== 1) fail.push('时浩云还是重复');

  const campusOpts = opts('[data-hocampus]') || [];
  if (campusOpts.indexOf('A校区') < 0 || campusOpts.indexOf('B校区') < 0) fail.push('校区下拉缺候选：' + campusOpts.join(' / '));

  if (campusSel && campusSel.tagName === 'SELECT') {
    campusSel.value = 'A校区';
    campusSel.dispatchEvent(new w.Event('change', { bubbles: true }));
    await sleep(250);
    const after = (opts('[data-hoteacher]') || []).filter((x) => x.indexOf('—') !== 0);
    if (after.length !== 1 || after[0].indexOf('时浩云') !== 0) {
      fail.push('选完 A校区 后老师列表不对：' + after.join(' / '));
    }
  }

  dom.window.close();
  if (fail.length) {
    console.error('FAIL 学生交接目录\n  - ' + fail.join('\n  - '));
    process.exit(1);
  }
  console.log('PASS 学生交接目录：重复老师已去重，校区筛选生效');
})().catch((e) => { console.error('测试崩了：' + (e && e.stack || e)); process.exit(1); });
