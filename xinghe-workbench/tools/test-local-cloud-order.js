/* 回归测试：本地数据通道的查询构造器必须支持 .order()
 * 起因（2026-12-05）：from().eq().order() 里 order 不存在 → TypeError，
 * 学生交接弹层直接静默不打开。这里锁住这条链，别再退化。
 * 用法：node tools/test-local-cloud-order.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'data', '00-local-cloud.js'), 'utf8');

let fail = 0;
function ok(name, cond, extra) {
  if (cond) console.log('PASS ' + name);
  else { fail += 1; console.error('FAIL ' + name + (extra ? '  ' + extra : '')); }
}

const rows = [
  { uid: 'u1', teacher_name: '周老师', campus: 'A', active: true },
  { uid: 'u2', teacher_name: '安老师', campus: 'A', active: true },
  { uid: 'u3', teacher_name: '张老师', campus: 'B', active: true },
  { uid: 'u4', teacher_name: null, campus: 'A', active: true }
];

const calls = [];
const sandbox = {
  console: console,
  setTimeout: setTimeout,
  fetch: function (url, opts) {
    calls.push({ url: url, body: opts && opts.body ? JSON.parse(opts.body) : null });
    return Promise.resolve({
      ok: true,
      status: 200,
      text: function () { return Promise.resolve(JSON.stringify({ ok: true, data: rows })); }
    });
  }
};
sandbox.window = sandbox;

vm.createContext(sandbox);
vm.runInContext(src, sandbox);

const cloud = sandbox.window.LocalCloud.create();

(async function () {
  const r = await cloud.database.from('teacher_directory')
    .select('uid, teacher_name, campus, active')
    .eq('active', true).order('teacher_name');

  ok('order() 可以被链式调用，不抛错', !!(r && !r.error), r && r.error && r.error.message);
  const names = (r.data || []).map(function (x) { return String(x.teacher_name || ''); });
  ok('按 teacher_name 升序（中文拼音序，空值在前）',
     names.length === 4 && names[0] === '' && names[1] === '安老师' && names[2] === '张老师' && names[3] === '周老师',
     JSON.stringify(names));
  ok('eq 过滤条件仍照旧传给后端',
     !!(calls[0] && calls[0].body && JSON.stringify(calls[0].body.filters) === JSON.stringify([['active', true]])),
     JSON.stringify(calls[0] && calls[0].body && calls[0].body.filters));

  const d = await cloud.database.from('class_directory')
    .select('teacher_uid, class_id, class_name')
    .eq('teacher_uid', 'u1').eq('active', true)
    .order('class_name', { ascending: false });
  ok('order(..., {ascending:false}) 支持降序', !!(d && !d.error), d && d.error && d.error.message);

  if (fail) { console.error('\n' + fail + ' 项失败'); process.exit(1); }
  console.log('\n全部通过');
})().catch(function (e) {
  console.error('FAIL 抛异常：' + (e && e.message || e));
  process.exit(1);
});
