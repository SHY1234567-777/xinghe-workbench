const { chromium } = require('C:/Users/shiha/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const OUT = 'D:/AI/星禾教师工作台/docs/manual-shots';

/* ---------- 1. 数据脱敏：真实学生姓名 -> 通用示例姓名 ---------- */
const raw = JSON.parse(fs.readFileSync(path.join(OUT, '.rawdata.json'), 'utf8'));
const FAKE_CN = ['王梓萱','李子航','张欣怡','刘嘉豪','陈思远','杨雨桐','赵一鸣','黄若昕','周子墨','吴诗涵','徐嘉宁','孙浩宇','马晨曦','朱可欣','胡文博','郭雨欣','何俊熙','示例同学','林晓彤','罗天佑','郑安然','梁思琪','谢子睿','宋佳怡','唐雨泽','许欣恬','邓晨阳'];
const FAKE_EN = ['Ivy','Jimmy','Echo','Jason','Yuki','Kevin','Sherry','Tony','Lily','Eric','Cathy','Leo','Nina','Sam','Fiona','Hank','Iris','Judy','Kurt','Lucy','Mike','Nancy','Oscar','Penny','Ryan','Sunny','Tina'];
const map = new Map();
(raw.students || []).forEach((s, i) => {
  if (s.name) map.set(s.name, FAKE_CN[i % FAKE_CN.length]);
  if (s.en_name) map.set(s.en_name, FAKE_EN[i % FAKE_EN.length]);
});
function scrub(v) {
  if (typeof v === 'string') {
    let t = v;
    for (const [a, b] of map) { if (a && a.length >= 2) t = t.split(a).join(b); }
    t = t.replace(/1[3-9]\d{9}/g, '138****0000');
    t = t.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, 'example@example.com');
    return t;
  }
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = scrub(v[k]); return o; }
  return v;
}
const clean = scrub(raw);
if (clean.settings) clean.settings.teacherName = '星禾老师';
if (clean.settings) delete clean.settings.remindKey;
if (clean.meta) { clean.meta.lastBackupAt = null; clean.meta.backupCount = 1; }
fs.writeFileSync(path.join(OUT, '.cleandata.json'), JSON.stringify(clean));
console.log('scrubbed, students:', clean.students.length, 'name map:', map.size);

/* ---------- 2. 逐页截图 ---------- */
const PAGES = [
  ['01-login',    '',            '登录'],
  ['02-today',    '#/',          '今天'],
  ['03-teach',    '#/teach',     '教学'],
  ['04-schedule', '#/schedule',  '排课'],
  ['05-show',     '#/show',      '课堂展示'],
  ['06-students', '#/students',  '学生'],
  ['07-promo',    '#/promo',     '升学'],
  ['08-homework', '#/homework',  '作业'],
  ['09-report',   '#/report',    '复盘'],
  ['10-remind',   '#/remindpush','微信提醒'],
  ['11-ai',       '#/ai',        '问问AI']
];

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'zh-CN' });
  const cleanStr = fs.readFileSync(path.join(OUT, '.cleandata.json'), 'utf8');
  await ctx.addInitScript((d) => { try { localStorage.setItem('cici_workbench_v0', d); } catch (e) {} }, cleanStr);
  // 拦截所有云端请求：只做本地视觉预览，绝不写云端数据
  await ctx.route('**/.cloud/**', r => r.abort());
  const page = await ctx.newPage();

  for (const [name, hash, label] of PAGES) {
    const url = 'http://127.0.0.1:8848/' + (name === '01-login' ? '' : '?preview=1' + hash);
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(name === '01-login' ? 1200 : 2200);
      await page.addStyleTag({ content: '.save-state{visibility:hidden}' });
      await page.evaluate(() => { const e = document.getElementById('syncTxt'); if (e) e.textContent = '演示数据'; });
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(OUT, name + '.png') });
      const txt = (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 90);
      console.log('OK', name, label, '|', txt);
    } catch (e) { console.log('FAIL', name, e.message.slice(0, 100)); }
  }
  await browser.close();
})();
