/* 元素绑定审计：代码里 getElementById('x').addEventListener 的地方，
 * 如果页面里根本没有 id="x"，按钮/输入框就永远不会接线 —— 表现同样是「点了没反应」。
 *
 * 用法：node tools/audit-ids.js   （只读）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIRS = ['src/app', 'src/data', 'src/styles'];
const shell = fs.readFileSync(path.join(ROOT, 'src', 'shell.html'), 'utf8');

function walk(dir, out) {
  for (const f of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = [];
for (const d of DIRS) {
  const abs = path.join(ROOT, d);
  if (fs.existsSync(abs)) files.push(...walk(abs, []));
}

const srcAll = shell + '\n' + files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');

/* 代码里通过 getElementById 拿的元素 */
const used = new Map();
for (const f of files.filter((x) => /\.js$/.test(x))) {
  const code = fs.readFileSync(f, 'utf8');
  const re = /getElementById\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(code))) {
    if (!used.has(m[1])) used.set(m[1], []);
    used.get(m[1]).push(path.relative(ROOT, f));
  }
}

const missing = [];
for (const [id, places] of used) {
  /* 页面里出现 id="x" 或 id='x'，或者是拼接出来的（'id="' + ...），都算存在 */
  const reId = new RegExp('id\\s*=\\s*["\']?' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '["\'\\s>]');
  if (reId.test(srcAll)) continue;
  if (srcAll.indexOf("'" + id + "'") >= 0 && /id:/.test(srcAll)) { /* 动态创建的，单独人工看 */ }
  missing.push([id, [...new Set(places)]]);
}

console.log('getElementById 引用 ' + used.size + ' 个 id');
if (!missing.length) { console.log('全部能在页面里找到。'); process.exit(0); }

console.log('\n=== 页面里找不到对应元素（绑定会落空）===');
for (const [id, places] of missing) console.log('  #' + id + '  ← ' + places.slice(0, 3).join(', '));
console.log('\n共 ' + missing.length + ' 个。有些是运行时动态插入的，需人工确认。');
