/* 生成本地助手用的解析器快照 lib/_parser-snapshot.js
 *
 * 为什么需要：老师电脑上的本地助手包（%LOCALAPPDATA%\XingheAgent）只带
 * lib/wechat.js，没有 src/data。wechat.js 原来死读 src/data/*.js 必报
 * ENOENT（2026-12-11 实测）。改为读这份快照，快照内容由本脚本从事实源
 * src/data 自动生成，避免手工拷贝导致两份代码漂移。
 *
 * 改了解析器（src/data/02、03、04、06 任一片）后，重新跑本脚本，再把
 * 生成的 lib/_parser-snapshot.js 一起打进本地助手包发给老师。
 *
 * 用法：node tools/build-parser-snapshot.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FILES = ['src/data/02-fields.js', 'src/data/03-parse-profile.js',
  'src/data/04-weekly.js', 'src/data/06-parse-checkin.js'];
const OUT = path.join(ROOT, 'lib', '_parser-snapshot.js');

let code;
try {
  code = FILES.map(f => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n')
    .replace(/(?:\r?\n)+$/, '') + '\n';
} catch (e) {
  console.error('读取解析器源文件失败：' + e.message);
  process.exit(1);
}

/* 快照必须是能被 new Function 直接执行的裸脚本：确认关键符号都在 */
['function recognizeWith', 'function parseHomeworkText', 'function parseWeeklyTitle',
  'var PROFILE_FIELDS', 'var WEEKLY_FIELDS'].forEach(function (k) {
  if (code.indexOf(k) < 0) {
    console.error('快照里缺少关键定义：' + k + '，中止生成');
    process.exit(1);
  }
});

/* 自检：用和 wechat.js 相同的壳跑一遍，确认能导出、能解析 */
try {
  const fn = new Function('db', 'pad', 'addDays', 'todayStr', 'weekStart', code +
    ';return { parseHomeworkText: parseHomeworkText, recognizeWith: recognizeWith, parseWeeklyTitle: parseWeeklyTitle, WEEKLY_FIELDS: WEEKLY_FIELDS, PROFILE_FIELDS: PROFILE_FIELDS };');
  const P = fn({}, n => (n < 10 ? '0' : '') + n, d => d, () => '1970-01-01', d => d);
  if (!P.PROFILE_FIELDS.length || !P.WEEKLY_FIELDS.length) throw new Error('字段表为空');
} catch (e) {
  console.error('快照自检失败：' + e.message);
  process.exit(1);
}

const header = '/* 本地助手解析器快照 · 由 tools/build-parser-snapshot.js 自动生成，请勿手改。\n' +
  ' * 事实源：src/data/{02-fields,03-parse-profile,04-weekly,06-parse-checkin}.js\n' +
  ' * 改解析器后重跑本脚本，再把本文件一起打进本地助手包。\n' +
  ' */\n';
fs.writeFileSync(OUT, header + code, 'utf8');
console.log('已生成 ' + path.relative(ROOT, OUT) + '（' + (Buffer.byteLength(code) / 1024).toFixed(1) + ' KB 解析代码）');
