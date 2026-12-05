/* 死调用审计：找出「处理器写了，但调用的方法根本不存在」的情况。
 *
 * 这类 bug 和前端的 data-* 漏接不一样：按钮点了会进处理器，然后在 await 处
 * 抛 TypeError，因为是 async 函数，异常变成 unhandled rejection —— 界面完全没反应，
 * 控制台不点开也看不到。2026-12-05 的「交接学生」就是这个类型。
 *
 * 检查内容：
 *   1. DB.xxx(  —— xxx 是否在 src 里定义过（方法名/属性名都算）
 *   2. FM.xxx(  —— 同上
 *   3. cloud.database.from(...).m(  —— m 是否在查询构造器里实现
 *
 * 用法：node tools/audit-calls.js   （只读）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function walk(dir, out) {
  for (const f of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else if (/\.js$/.test(f)) out.push(p);
  }
  return out;
}

const files = walk(path.join(ROOT, 'src'), []);
const all = files.map((f) => ({ file: f, rel: path.relative(ROOT, f), code: fs.readFileSync(f, 'utf8') }));
const everything = all.map((x) => x.code).join('\n');

/* 查询构造器实现的方法（从 00-local-cloud.js 里 var api = { ... } 那段抓） */
const cloudSrc = fs.readFileSync(path.join(ROOT, 'src', 'data', '00-local-cloud.js'), 'utf8');
const builderBlock = /var api = \{([\s\S]*?)\n    \};\n    return api;/.exec(cloudSrc);
const builderMethods = new Set();
if (builderBlock) {
  const re = /^\s{6}([a-zA-Z][a-zA-Z0-9_]*)\s*:/gm;
  let m;
  while ((m = re.exec(builderBlock[1]))) builderMethods.add(m[1]);
} else {
  console.error('没能解析出查询构造器的方法列表');
}

let problems = 0;

function definedSomewhere(name) {
  /* 方法定义有以下几种写法，命中任一就算「有定义」：
   *   name(...) {     /  name: function  /  name: async  /  name: (...) =>  */
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    '(^|[^\\w.])' + esc + '\\s*(?::\\s*(?:async\\s*)?(?:function|\\())|' +
    '(^|[^\\w.])' + esc + '\\s*\\(\\s*[\\w\\s,{)\\]]*\\s*\\)\\s*\\{|' +
    '(^|[^\\w.])' + esc + '\\s*:\\s*[A-Za-z_$][\\w$.]*\\s*[,}]',
    'm'
  );
  return re.test(everything);
}

/* ---------- 1 / 2：DB 与 FM 的调用 ---------- */
for (const ns of ['DB', 'FM']) {
  const missing = new Map();
  for (const { rel, code } of all) {
    const re = new RegExp('\\b' + ns + '\\.([a-zA-Z_$][\\w$]*)\\s*\\(', 'g');
    let m;
    while ((m = re.exec(code))) {
      const name = m[1];
      if (definedSomewhere(name)) continue;
      if (!missing.has(name)) missing.set(name, []);
      missing.get(name).push(rel);
    }
  }
  if (missing.size) {
    problems += missing.size;
    console.log('=== ' + ns + '.xxx( 找不到定义 ===');
    for (const [name, places] of missing) {
      console.log('  ' + ns + '.' + name + '(  ← ' + [...new Set(places)].join(', '));
    }
    console.log('');
  } else {
    console.log(ns + ': 调用全部有定义');
  }
}

/* ---------- 3：查询构造器链式方法 ---------- */
const KNOWN_ON_BUILDER = new Set([...builderMethods, 'maybeSingle', 'single', 'then', 'catch']);
const badChain = new Map();
for (const { rel, code } of all) {
  const re = /\.from\([^)]*\)([\s\S]{0,400}?)\n/g;
  let m;
  while ((m = re.exec(code))) {
    const chain = m[1];
    const reM = /\.([a-zA-Z][\w]*)\s*\(/g;
    let mm;
    while ((mm = reM.exec(chain))) {
      const name = mm[1];
      if (KNOWN_ON_BUILDER.has(name)) continue;
      /* 链尾可能已经 await 出结果再调别的，只记前 3 个不认识的方法，避免噪声 */
      if (!badChain.has(name)) badChain.set(name, []);
      badChain.get(name).push(rel);
    }
  }
}
const suspicious = [...badChain.entries()].filter(([n]) => !['select', 'eq', 'order', 'limit', 'insert', 'upsert', 'update', 'delete'].includes(n));
if (suspicious.length) {
  console.log('=== 查询构造器上可能不存在的方法 ===');
  for (const [n, places] of suspicious) console.log('  .' + n + '(  ← ' + [...new Set(places)].slice(0, 3).join(', '));
  problems += suspicious.length;
} else {
  console.log('查询构造器：链式方法全部已实现');
}

console.log('\n查询构造器已实现：' + [...builderMethods].join(', '));
if (problems) { console.log('\n共 ' + problems + ' 处待确认'); process.exit(1); }
console.log('\n没有发现死调用。');
