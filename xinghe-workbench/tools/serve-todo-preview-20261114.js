/* Isolated offline UI review. Never serves project files or loads cloud SDK. */
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.resolve(__dirname,'..');
const read = p => fs.readFileSync(path.join(root,p),'utf8');
const bundle = dir => fs.readdirSync(path.join(root,dir)).filter(f=>/\.(js|css)$/.test(f)).sort().map(f=>read(dir+'/'+f)).join('\n');
let app = bundle('src/app');
const original = 'DB.init().then(boot)';
if (!app.includes(original)) throw new Error('Boot hook changed');
app = app.replace(original, `DB.init().then(async function () {
  S.cloudSignedIn = true;
  await DB.addTask({title:'演示：准备本周教研',date:DB.today(),sourceKind:'routine',owner:'演示老师',nextStep:'整理课堂记录'});
  await DB.addTask({title:'演示：确认材料',date:DB.addDays(DB.today(),-40),due:DB.addDays(DB.today(),-2)});
  await DB.saveWeekPlan(DB.weekStart(DB.today()),[{id:'demo-plan',title:'演示：本周计划',done:false}]);
  route();
})`);
let html = read('src/shell.html').replace('@@CSS@@',()=>bundle('src/styles')).replace('@@APP@@',()=>app);
html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net[^\"]+"><\/script>/,'');
html = html.replace('<script src="cici-data-20261024.js"></script>',()=>'<script>'+bundle('src/data')+'</script>');
html = html.replace('<head>','<head><meta http-equiv="Content-Security-Policy" content="connect-src \'none\';">');
html = html.replace('<body>','<body><div style="padding:8px;text-align:center;background:#fff1cc;color:#514325">离线演示 · 虚构数据 · 不连接云端</div>');
http.createServer((req,res)=>{
 if(req.url.split('?')[0]!=='/') {res.writeHead(404);res.end();return;}
 res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end(html);
}).listen(58414,'127.0.0.1',()=>console.log('Isolated UI review: http://127.0.0.1:58414'));
