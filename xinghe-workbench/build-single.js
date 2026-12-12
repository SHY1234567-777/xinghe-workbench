/* 把 src/ 下的多文件打包成一个自包含的 index.html。
 *
 * 为什么必须全内联：发布后的站点只放行「带 sharecode 的根路径」，
 * 页面里任何额外的资源请求（cici-data.js、CDN 脚本、独立的 css）都会被 403，
 * 不打在一起就加载不出来。
 *
 * 拼接顺序 = 文件名排序（01-、02-…），所以改文件名等于改加载顺序，别乱改前缀。
 *
 * 用法：
 *   node build-single.js            构建（先跑回归测试，不过就停）
 *   node build-single.js --verify   构建后与基线逐字节比对
 *   node build-single.js --skip-tests   仅调试用：跳过测试，产物不可发布
 *
 * 2026-11-28：测试接入构建前检查。之前测试挂了照样能构建上线，
 * 结果 14 项失败被带上线两周没人发现。现在测试不过就不出产物。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = __dirname;
const OUT = 'index.html';
const BASE = '_baseline_index.html';

/* ---------- 构建前回归测试 ----------
 * 用 process.execPath 调脚本，不依赖 PATH 里有没有 node。
 * 测试脚本自己会打印通过/失败；这里只看退出码，失败就阻断构建。 */
const SKIP_TESTS = process.argv.includes('--skip-tests');
const TESTS = ['tools/test-db.js', 'tools/test-weekly-import-modal.js', 'tools/test-consult3-ui.js', 'tools/test-promotion-levels.js', 'tools/test-todo-20261114.js', 'tools/test-local-cloud-order.js', 'tools/test-handoff-directory.js', 'tools/test-lesson-autoadvance.js', 'tools/test-homework-roster.js', 'tools/test-attendance.js', 'tools/test-lesson-override.js', 'tools/test-plan-delete-rule-e2e.js', 'tools/test-term-numbers.js', 'tools/test-term-accounts.js', 'tools/test-ai-image-prompt.js', 'tools/test-ai-teacher-tools.js', 'tools/test-ai-composer.js'];

function runPreflight() {
  if (SKIP_TESTS) {
    console.log('[preflight] 跳过测试（--skip-tests）；此产物不可直接发布');
    return;
  }
  console.log('[preflight] 构建前回归测试开始');
  const failed = [];
  for (const t of TESTS) {
    const file = path.join(dir, t);
    if (!fs.existsSync(file)) {
      console.error('[preflight] 找不到测试脚本：' + t);
      failed.push(t);
      continue;
    }
    const r = spawnSync(process.execPath, [file], {
      cwd: dir, encoding: 'utf8', timeout: 120000
    });
    const tail = String(r.stdout || '').trim().split('\n').slice(-3).join(' | ');
    if (r.status === 0) {
      console.log('[preflight] PASS ' + t + '  ' + tail);
    } else {
      console.error('[preflight] FAIL ' + t + '（退出码 ' + r.status + '）');
      if (r.error) console.error('[preflight] ' + r.error.message);
      if (r.stderr) console.error(String(r.stderr).split('\n').slice(-8).join('\n'));
      failed.push(t);
    }
  }
  if (failed.length) {
    console.error('\n构建中止：以下测试没过，先修再构建 → ' + failed.join(', '));
    process.exit(1);
  }
  console.log('[preflight] 全部通过\n');
}

TESTS.push('tools/test-student-profile.js');
runPreflight();

const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\uFEFF/, '');

function readParts(sub) {
  const p = path.join(dir, sub);
  if (!fs.existsSync(p)) {
    console.error('找不到目录 ' + sub);
    process.exit(1);
  }
  return fs.readdirSync(p)
    .filter((f) => /\.(css|js)$/.test(f))
    .sort()
    .map((f) => ({ name: f, code: read(path.join(sub, f)) }));
}

/* ---------- 取料 ---------- */
const cssParts = readParts('src/styles');
const appParts = readParts('src/app');
const dataParts = readParts('src/data');
const sdk = read('cloud-sdk.js');

if (!cssParts.length) { console.error('src/styles 里没有 css'); process.exit(1); }
if (!appParts.length) { console.error('src/app 里没有 js'); process.exit(1); }
if (!dataParts.length) { console.error('src/data 里没有 js'); process.exit(1); }

const css = cssParts.map((p) => p.code).join('\n');
const app = appParts.map((p) => p.code).join('\n');
const data = dataParts.map((p) => p.code).join('\n');

/* ---------- 检查：内联内容里不能出现 </script>，否则 HTML 提前闭合 ---------- */
[sdk, data, app].forEach((code, i) => {
  const who = ['cloud-sdk.js', 'src/data/*', 'src/app/*'][i];
  if (/<\/script>/i.test(code)) {
    console.error(who + ' 里含有 </script>，需要先转义再打包');
    process.exit(1);
  }
});

/* ---------- 装配 ---------- */
let html = read('src/shell.html');

if (html.indexOf('@@CSS@@') < 0) { console.error('shell.html 里没有 @@CSS@@ 占位'); process.exit(1); }
if (html.indexOf('@@APP@@') < 0) { console.error('shell.html 里没有 @@APP@@ 占位'); process.exit(1); }

html = html.replace('@@CSS@@', () => css);
html = html.replace('@@APP@@', () => app);

const CDN_TAG = '<script src="https://cdn.jsdelivr.net/npm/@tencent-ai/workbuddy-cloud-sdk@dev/lib/index.global.js"></script>';
const JS_TAG = '<script src="cici-data-20261024.js"></script>';

if (html.indexOf(CDN_TAG) < 0) { console.error('shell.html 里没找到 SDK 的 script 标签'); process.exit(1); }
if (html.indexOf(JS_TAG) < 0) { console.error('shell.html 里没找到数据层的 script 标签'); process.exit(1); }

/* 替换一律用函数形式。
 * 为什么：replace 的第二参数如果是字符串，里面的 $&、$1、$' 会被当成
 * 「匹配到的内容」展开。源码里正好有 '\\\\$&' 这种正则替换串，
 * 用字符串形式会把代码写坏，而且报错位置离现场很远，极难排查。 */
html = html.replace(CDN_TAG, () => '<script>/* 云服务 SDK（本地内联，不依赖 CDN 可用性） */\n' + sdk + '\n</script>');
html = html.replace(JS_TAG, () => '<script>\n' + data + '\n</script>');

if (!/<meta[^>]+charset=/i.test(html)) {
  html = html.replace(/<head>/i, '<head>\n<meta charset="utf-8">');
}

/* 构建号：本地版（老师电脑上的安装包）启动时拿它跟线上比，
 * 不一样就把页面换成线上最新那份 —— 这样网页改了不用再发安装包。 */
const BUILD_STAMP = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '.' + p(d.getHours()) + p(d.getMinutes());
})();
if (html.indexOf('@@BUILD@@') < 0) {
  console.warn('警告：shell.html 里没有 @@BUILD@@ 占位，构建号没写进去，本地版不会自动更新');
}
html = html.replace('@@BUILD@@', () => BUILD_STAMP);

const left = (html.match(/<script[^>]+src=/g) || []).length;
if (left) console.warn('警告：还有 ' + left + ' 个外链 script，发布后可能加载不到');

/* src/ 分片有的是 CRLF、有的是 LF，直接拼会产出混合换行，
 * 下次构建 diff 整片飘红，看不出真实改了什么。统一成 LF。 */
html = html.replace(/\r\n/g, '\n');

const outPath = path.join(dir, OUT);
fs.writeFileSync(outPath, html, 'utf8');

const size = fs.statSync(outPath).size;
console.log('已生成 ' + OUT + '（' + (size / 1024).toFixed(0) + ' KB）');
console.log('  CSS ' + cssParts.length + ' 段 / ' + css.split('\n').length + ' 行');
console.log('  数据 ' + dataParts.length + ' 段 / ' + data.split('\n').length + ' 行');
console.log('  JS  ' + appParts.length + ' 段 / ' + app.split('\n').length + ' 行');

/* ---------- 校验：与基线逐字节比对 ---------- */
if (process.argv.includes('--verify')) {
  const basePath = path.join(dir, BASE);
  if (!fs.existsSync(basePath)) {
    console.log('\n没有 ' + BASE + '，跳过比对');
    process.exit(0);
  }
  const base = fs.readFileSync(basePath, 'utf8');
  if (base === html) {
    console.log('\n逐字节一致，拆分没有改变任何内容。');
  } else {
    console.error('\n与基线不一致：' + base.length + ' vs ' + html.length);
    let i = 0;
    while (i < base.length && i < html.length && base[i] === html[i]) i += 1;
    const from = Math.max(0, i - 60);
    console.error('首个差异在第 ' + i + ' 字符附近：');
    console.error('基线: ' + JSON.stringify(base.slice(from, i + 60)));
    console.error('产物: ' + JSON.stringify(html.slice(from, i + 60)));
    process.exit(1);
  }
}
