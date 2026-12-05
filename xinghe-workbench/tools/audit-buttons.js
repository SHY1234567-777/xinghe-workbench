/* 按钮接线审计：把界面渲染出来的 data-* 和代码里真正响应它的地方对一遍。
 *
 * 为什么要有这个脚本：页面上的按钮是字符串拼出来的，属性名写错或处理器没写，
 * 界面上看不出来 —— 只有老师点下去才发现「没反应」。静态对一遍能提前抓出来。
 *
 * 判定规则：
 *   渲染侧：字符串里出现 data-xxx=  （HTML 属性）
 *   响应侧：
 *     [data-xxx] 选择器 / closes(  / matches(
 *     getAttribute('data-xxx') / hasAttribute('data-xxx')
 *     querySelector('[data-xxx]') / dataset.xxx
 *   两边都出现 → 已接线；只有渲染侧 → 嫌疑死按钮。
 *
 * 用法：node tools/audit-buttons.js   （只读，不改文件）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIRS = ['src/app', 'src/data'];

/* 这些属性是纯数据载体/给 CSS 用的，不算按钮，报告里单列，不混进「死按钮」 */
const KNOWN_NON_BUTTON = new Set([
  'mask', 'plmask', 'odname', 'oddate', 'wasclosed', 'showedit', 'navbar'
]);

function walk(dir) {
  const out = [];
  for (const f of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.js$/.test(f)) out.push(p);
  }
  return out;
}

const files = [];
for (const d of DIRS) {
  const abs = path.join(ROOT, d);
  if (fs.existsSync(abs)) files.push(...walk(abs));
}

const rendered = new Map();   // attr -> [file:line]
const referenced = new Set();

for (const file of files) {
  const code = fs.readFileSync(file, 'utf8');
  const rel = path.relative(ROOT, file);

  code.split(/\r?\n/).forEach((line, i) => {
    let m;
    const reRender = /\bdata-([a-zA-Z][a-zA-Z0-9_-]*)\s*=/g;
    while ((m = reRender.exec(line))) {
      const a = m[1];
      if (!rendered.has(a)) rendered.set(a, []);
      rendered.get(a).push(rel + ':' + (i + 1));
    }
    /* 选择器写法：[data-xxx] / [data-xxx="1"] */
    const reSel = /\[\s*data-([a-zA-Z][a-zA-Z0-9_-]*)/g;
    while ((m = reSel.exec(line))) referenced.add(m[1]);
    /* getAttribute / hasAttribute / removeAttribute */
    const reAttr = /(?:get|has|remove|set)Attribute\(\s*['"]data-([a-zA-Z][a-zA-Z0-9_-]*)/g;
    while ((m = reAttr.exec(line))) referenced.add(m[1]);
    /* dataset.xxx（驼峰） */
    const reData = /dataset\.([a-zA-Z][a-zA-Z0-9_]*)/g;
    while ((m = reData.exec(line))) referenced.add(m[1].replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()));
  });
}

const dead = [];
const nonButton = [];
for (const [attr, places] of [...rendered.entries()].sort()) {
  if (referenced.has(attr)) continue;
  if (KNOWN_NON_BUTTON.has(attr)) { nonButton.push(attr); continue; }
  dead.push({ attr, places });
}

console.log('渲染出的 data-* 属性：' + rendered.size + ' 个');
console.log('代码里被引用的：' + referenced.size + ' 个');
console.log('CSS/数据载体（忽略）：' + nonButton.join(', ') || '无');
console.log('');
if (!dead.length) { console.log('没有发现未接线的 data-*。'); process.exit(0); }

console.log('=== 未接线（点了很可能没反应）===');
for (const d of dead) {
  console.log('data-' + d.attr + '   ← ' + [...new Set(d.places)].slice(0, 4).join(' , '));
}
console.log('\n共 ' + dead.length + ' 个，需要人工确认是不是真按钮。');
