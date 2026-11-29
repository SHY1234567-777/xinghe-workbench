/* 解析器校准装置：把 src/data 里的解析片段原样加载进 Node，喂真实样例。
 * 用法：node tests/run-calibration.js
 * 只读校准用，不进 build-single.js 的打包清单。 */
var fs = require('fs');
var path = require('path');
var ROOT = path.join(__dirname, '..');

function load(fragFiles, stubs) {
  var code = fragFiles.map(function (f) {
    return fs.readFileSync(path.join(ROOT, f), 'utf8');
  }).join('\n');
  var names = Object.keys(stubs);
  var fn = new Function(names.join(','), code + '\n;return {' +
    ['recognizeWith', 'parseHomeworkText', 'matchHomeworkNames', 'WEEKLY_FIELDS', 'PROFILE_FIELDS', 'parseWeeklyTitle', 'firstScore']
      .join(',') + '};');
  return fn.apply(null, names.map(function (k) { return stubs[k]; }));
}

var stubs = {
  db: { students: [], weeklies: [] },
  pad: function (n) { return (n < 10 ? '0' : '') + n; },
  addDays: function (d, n) { return d; },
  todayStr: function () { return '2026-11-14'; },
  weekStart: function (d) { return d; },
  statusAt: function () { return 0; },
  groupLogs: function () { return []; }
};

var env = load(['src/data/02-fields.js', 'src/data/03-parse-profile.js', 'src/data/04-weekly.js', 'src/data/06-parse-checkin.js'], stubs);

function showWeekly(file) {
  var text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  var t = env.parseWeeklyTitle(text);
  console.log('===== 周自评识别 =====');
  console.log('标题提取: name="' + t.name + '"  week=' + t.week);
  console.log('标题变体测试:');
  ['📌 Lily自评第一周', '张欣怡 周自评第2周', '小豪的第十二周自评', '10.周记-王建豪',
   '🏠 示例同学 David 第 3 周自评', '随手发的闲聊没有标题格式'].forEach(function (s) {
    var r2 = env.parseWeeklyTitle(s);
    console.log('  "' + s + '"  ->  name="' + r2.name + '" week=' + r2.week);
  });
  var r = env.recognizeWith(text, env.WEEKLY_FIELDS);
  console.log('===== 周自评识别 =====');
  console.log('stats:', JSON.stringify(r.stats));
  r.items.forEach(function (it) {
    console.log('  [' + it.confidence + '] ' + it.key + '  <-  ' + it.value.slice(0, 30).replace(/\n/g, ' '));
  });
  console.log('unmatched (' + r.unmatched.length + '):');
  r.unmatched.forEach(function (u) { console.log('  · ' + u.slice(0, 60)); });
}

function showProfile(file) {
  var text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  var r = env.recognizeWith(text, env.PROFILE_FIELDS);
  console.log('===== 信息表识别 =====');
  console.log('stats:', JSON.stringify(r.stats));
  r.items.forEach(function (it) {
    console.log('  [' + it.confidence + '] ' + it.key + '  <-  ' + it.value.slice(0, 30).replace(/\n/g, ' '));
  });
  console.log('unmatched (' + r.unmatched.length + '):');
  r.unmatched.forEach(function (u) { console.log('  · ' + u.slice(0, 60)); });
}

function showCheckin(file, students) {
  var text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  var p = env.parseHomeworkText(text);
  console.log('===== 接龙解析 =====');
  console.log('date:', p.date, ' dayNo:', p.dayNo, ' taskCount:', p.taskCount, ' quota:', p.quota);
  console.log('tasks (' + p.tasks.length + '):');
  p.tasks.forEach(function (t) { console.log('  - ' + t.slice(0, 50)); });
  var list = env.matchHomeworkNames(p, 'c0725', students, {}, null);
  console.log('entries (' + list.length + '):');
  list.forEach(function (e) {
    console.log('  ' + e.name + '  marks=' + e.marks + '/' + e.need +
      '  ' + e.status + (e.dup ? '  [重名取最大]' : '') +
      (e.studentId ? '  ->' + e.studentName : '  ->未匹配'));
  });
  console.log('ignored (' + p.ignored.length + '):', p.ignored.map(function (s) { return s.slice(0, 30); }).join(' | '));
  console.log('unparsed (' + p.unparsed.length + '):', p.unparsed.map(function (s) { return s.slice(0, 30); }).join(' | '));
}

/* 假学生库：接龙里的名字一半用简称，测包含匹配 */
var students = [
  { id: 's01', class_id: 'c0725', name: '曲措', en_name: '' },
  { id: 's02', class_id: 'c0725', name: '李心茹', en_name: '' },
  { id: 's03', class_id: 'c0725', name: '王建豪', en_name: '' },
  { id: 's04', class_id: 'c0725', name: '唐博', en_name: '' },
  { id: 's05', class_id: 'c0725', name: '项柳', en_name: '' },
  { id: 's06', class_id: 'c0725', name: '陈琛杰', en_name: '' },
  { id: 's07', class_id: 'c0725', name: '忠元', en_name: '' },
  { id: 's08', class_id: 'c0725', name: '煜欣', en_name: '' },
  { id: 's09', class_id: 'c0725', name: '生园', en_name: '' },
  { id: 's10', class_id: 'c0725', name: '皓然', en_name: '' },
  { id: 's11', class_id: 'c0725', name: '鹏飞', en_name: '' },
  { id: 's12', class_id: 'c0725', name: '刘凯', en_name: '' },
  { id: 's13', class_id: 'c0725', name: '承谦', en_name: '' },
  { id: 's14', class_id: 'c0725', name: '勉桥', en_name: '' },
  { id: 's15', class_id: 'c0725', name: '宇轩', en_name: '' },
  { id: 's16', class_id: 'c0725', name: '傲康', en_name: '' },
  { id: 's17', class_id: 'c0725', name: '张洲', en_name: '' },
  { id: 's18', class_id: 'c0725', name: '周坤', en_name: '' },
  { id: 's19', class_id: 'c0725', name: '文卓', en_name: '' },
  { id: 's20', class_id: 'c0725', name: '奥翔', en_name: '' },
  { id: 's21', class_id: 'c0725', name: '子钊', en_name: '' },
  { id: 's22', class_id: 'c0725', name: '楷松', en_name: '' },
  { id: 's23', class_id: 'c0725', name: '泽奥', en_name: '' },
  { id: 's24', class_id: 'c0725', name: '姗菊', en_name: '' },
  { id: 's25', class_id: 'c0725', name: '彦标', en_name: '' },
  { id: 's26', class_id: 'c0725', name: '一情', en_name: '' },
  { id: 's27', class_id: 'c0725', name: '祖翔', en_name: '' }
];

showWeekly('tests/sample-weekly.txt');
showProfile('tests/sample-profile.txt');
showCheckin('tests/sample-checkin.txt', students);
