/* 每日微信提醒（服务端）
 *
 * 为什么放在服务端：老师手机锁屏、App 被杀、电脑关机，都不影响。
 * 每天到点由这里算一遍「今天要处理什么」，通过微信 ClawBot 发到老师微信。
 *
 * 四条设计原则：
 *   1) 规则不重写。2026-12-07 起直接用网页版 src/data/ 这一份源，
 *      不再复制副本 —— 以前 lib/cici-data/ 是快照，源改了副本跟不上，
 *      微信提醒和网页提醒条数对不上。现在用 vm 跑同一份代码，阈值天然一致。
 *   2) 收件人 = 老师自己的微信 ClawBot。老师扫码一次即绑定，
 *      不用注册第三方服务，也不挂个人微信机器人。
 *   3) 微信限制一条会话最多连发 10 条，老师回一句「1」额度重置。
 *      所以每条提醒末尾都会报「还剩几条可发 + 回复 1 重置」。
 *   4) 凭据最小化。只存 deviceKey 与通道标识；登录密码可选——填了就能每天拉到最新数据，
 *      不填就只用 App 最近一次同步的快照（加密存储，只在发提醒时用于登录）。
 *
 * 数据落盘：data/remind.json（原子写）+ data/remind.log（只记数量与错误，不记学生姓名）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

/* 新站点（星禾·教师智能工作台）的地址与分享码。
 * 分享码由发布环节决定，只在这里和 server.js 的保温请求里各写一处，换码时改这两处。 */
/* 2026-11-29：老云站点已停服，链接不能再指向它。生产由 docker compose 注入
 * REMIND_APP_URL（= 对外域名），本地默认回落到入口服务。 */
const APP_BASE = process.env.CICI_BASE || 'http://localhost:5173';
const APP_SHARE = process.env.CICI_SHARECODE || '';
const APP_URL = process.env.REMIND_APP_URL ||
  (APP_SHARE ? APP_BASE + '/?sharecode=' + APP_SHARE : APP_BASE + '/');
const CLOUD_ENDPOINT = process.env.CICI_ENDPOINT || APP_BASE;
const WEBAPP_KEY = process.env.CICI_WEBAPP_KEY ||
  'wbpk_7xslw7KdLVcVm637NSs99b_DbjzLJsdRe6dSZeNCNovjjyEkXYXZ1fA';

const DATA_DIR = process.env.REMIND_DATA_DIR || path.join(__dirname, '..', 'data');
const STATE_FILE = path.join(DATA_DIR, 'remind.json');
const LOG_FILE = path.join(DATA_DIR, 'remind.log');
const KEY_FILE = path.join(DATA_DIR, 'remind.key');

const MAX_SNAPSHOT_BYTES = 6 * 1024 * 1024;
/* 到点后仍然补发的窗口。
 * 150 分钟太短：容器被回收后，只有 06:00–08:30 之间被唤醒才会补发，
 * 老师 12 点才打开工作台就永远收不到（2026-11-26 事故）。
 * 现在放宽到 12 小时（06:00 的设置最晚 18:00 还能补），超过 30 分钟标「补发」。 */
const CATCHUP_MINUTES = Number(process.env.REMIND_CATCHUP_MINUTES || 720);
const LATE_MINUTES = Number(process.env.REMIND_LATE_MINUTES || 30);
const MAX_ATTEMPTS = 3;

/* 外部唤醒用的口令。它只能"催一次发送"，不能读任何数据；
 * 真正发什么、发不发，仍然由当天的时间点和 lastSentDate 决定。 */
const TICK_TOKEN = process.env.REMIND_TICK_TOKEN || 'xinghe-tick-20448';
function tickToken() { return TICK_TOKEN; }

/* ---------------- 存储 ---------------- */

let state = { version: 1, teachers: {} };
let lastTick = '';
let dataDirOk = true;

function ensureDir() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    return true;
  } catch (e) {
    dataDirOk = false;
    return false;
  }
}

function load() {
  ensureDir();
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const obj = JSON.parse(raw);
    if (obj && typeof obj === 'object' && obj.teachers) {
      state = { version: 1, teachers: obj.teachers };
    }
  } catch (e) {
    /* 首次运行或文件损坏：从空开始，App 下次打开会自动重新登记 */
  }
  return state;
}

function save() {
  if (!dataDirOk && !ensureDir()) return false;
  try {
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
    fs.renameSync(tmp, STATE_FILE);
    return true;
  } catch (e) {
    dataDirOk = false;
    log('保存提醒配置失败：' + errText(e));
    return false;
  }
}

function log(line) {
  lastTick = new Date().toISOString() + ' ' + line;
  if (!dataDirOk && !ensureDir()) return;
  try {
    const st = fs.statSync(LOG_FILE, { throwIfNoEntry: false });
    if (st && st.size > 512 * 1024) {
      const tail = fs.readFileSync(LOG_FILE, 'utf8').split('\n').slice(-200).join('\n');
      fs.writeFileSync(LOG_FILE, tail + '\n', 'utf8');
    }
    fs.appendFileSync(LOG_FILE, new Date().toISOString() + ' ' + line + '\n', 'utf8');
  } catch (e) { /* 日志失败不影响发送 */ }
}

function errText(e) {
  return String((e && e.message) || e || '未知错误').slice(0, 300);
}

/* 兼容 Node 16：没有 AbortSignal.timeout 时自己造一个 */
function timeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const ctrl = new AbortController();
  const t = setTimeout(function () { ctrl.abort(); }, ms);
  if (t && typeof t.unref === 'function') t.unref();
  return ctrl.signal;
}

/* ---------------- 密码加密（AES-256-GCM） ---------------- */

let cipherKey = null;
function getKey() {
  if (cipherKey) return cipherKey;
  ensureDir();
  try {
    const hex = fs.readFileSync(KEY_FILE, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(hex)) {
      cipherKey = Buffer.from(hex, 'hex');
      return cipherKey;
    }
  } catch (e) { /* 没有就生成 */ }
  cipherKey = crypto.randomBytes(32);
  try { fs.writeFileSync(KEY_FILE, cipherKey.toString('hex'), { mode: 0o600 }); } catch (e) { }
  return cipherKey;
}

function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return 'v1:' + iv.toString('base64') + ':' + c.getAuthTag().toString('base64') + ':' + enc.toString('base64');
}

function decrypt(blob) {
  const parts = String(blob || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('凭据格式不对');
  const d = crypto.createDecipheriv('aes-256-gcm', getKey(), Buffer.from(parts[1], 'base64'));
  d.setAuthTag(Buffer.from(parts[2], 'base64'));
  return Buffer.concat([d.update(Buffer.from(parts[3], 'base64')), d.final()]).toString('utf8');
}

/* ---------------- 时间（固定北京时间，不依赖服务器时区） ---------------- */

const BJ_OFFSET = 8 * 3600 * 1000;

function beijingNow() {
  const d = new Date(Date.now() + BJ_OFFSET);
  /* 调试用：REMIND_NOW=13:00 可以把「现在」固定到某个时刻，用来验证到点逻辑 */
  const fake = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(process.env.REMIND_NOW || ''));
  if (fake) {
    const y = d.getUTCFullYear(), m = String(d.getUTCMonth() + 1).padStart(2, '0'), day = String(d.getUTCDate()).padStart(2, '0');
    return { date: y + '-' + m + '-' + day, hm: fake[0], minutes: Number(fake[1]) * 60 + Number(fake[2]) };
  }
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return { date: y + '-' + m + '-' + day, hm: hh + ':' + mm, minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

function toMinutes(hm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
}

function addDays(dateStr, n) {
  const d = new Date(String(dateStr) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + Number(n || 0));
  return d.toISOString().slice(0, 10);
}

/* 该日期所在自然周的周一（周日算上一周的末尾）。
 * 逾期只统计本周，更早的历史欠账不再往消息里塞。 */
function weekStart(dateStr) {
  const d = new Date(String(dateStr) + 'T00:00:00Z');
  const w = d.getUTCDay();               /* 0=周日 */
  return addDays(dateStr, -(w === 0 ? 6 : w - 1));
}

/* ---------------- 规则：直接跑网页版数据层 ---------------- */

let dataCode = null;
function loadDataCode() {
  if (dataCode) return dataCode;
  /* 数据层唯一来源：网页版 src/data/。副本已废弃（2026-12-07）。 */
  const dir = path.join(__dirname, '..', 'src', 'data');
  dataCode = fs.readdirSync(dir)
    .filter(function (f) { return f.endsWith('.js'); })
    .sort()
    .map(function (f) { return fs.readFileSync(path.join(dir, f), 'utf8'); })
    .join('\n');
  return dataCode;
}

async function withDb(payload, fn) {
  const store = new Map();
  const noop = function () {};
  const win = {
    localStorage: {
      getItem: function (k) { return store.has(k) ? store.get(k) : null; },
      setItem: function (k, v) { store.set(k, String(v)); },
      removeItem: function (k) { store.delete(k); }
    },
    fetch: function () { return Promise.reject(new Error('offline')); },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    console: console,
    navigator: { userAgent: 'cici-remind' },
    addEventListener: noop,
    removeEventListener: noop
  };
  win.window = win;
  const sandbox = {
    window: win,
    self: win,
    console: console,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    fetch: win.fetch,
    Promise: Promise,
    Date: Date,
    Math: Math,
    JSON: JSON,
    Object: Object,
    Array: Array,
    String: String,
    Number: Number,
    Boolean: Boolean,
    RegExp: RegExp,
    Error: Error,
    isFinite: isFinite,
    parseInt: parseInt,
    parseFloat: parseFloat
  };
  vm.createContext(sandbox);
  vm.runInContext(loadDataCode(), sandbox, { filename: 'src-data.js' });

  const DB = sandbox.window.CiciDB;
  if (!DB) throw new Error('数据层没有挂上 CiciDB');
  store.set('cici_workbench_v0', JSON.stringify(payload));
  await DB.init();
  return fn(DB);
}

async function computeAttention(payload) {
  return withDb(payload, async function (DB) {
    const t0 = beijingNow().date;
    /* 和 collectBoard 一样先补齐本周的例行待办。
     * 快照是浏览器导出的，可能还没生成「今天这条」（比如早睡），
     * 不补的话 attention 会以为今天一件事都没有。 */
    try { await DB.ensureRange(weekStart(t0), t0); } catch (e) { /* 生成失败就用现有数据 */ }
    const attention = await DB.attention();
    let teacherName = '';
    try { teacherName = await DB.getSetting('teacherName', ''); } catch (e) { teacherName = ''; }
    return { attention: attention, teacherName: teacherName };
  });
}

/* 今日待办清单（含逾期未做）。
 * 用数据层生成，是为了把「每周例行」「排课联动」的待办一起补齐；
 * 直接读 payload.tasks 会漏掉今天还没生成出来的例行。 */
async function collectPlan(payload, t0) {
  return withDb(payload, async function (DB) {
    const from = addDays(t0, -14);
    try { await DB.ensureRange(from, t0); } catch (e) { /* 生成失败就用现有数据 */ }
    let list = [];
    try { list = await DB.listTasks(from, t0); } catch (e) { list = []; }
    const out = [];
    (list || []).forEach(function (t) {
      if (!t || t.done) return;
      const st = String(t.status || '');
      if (st === 'skipped' || st === 'done' || st === 'completed') return;
      if (t.unconfirmed) return;
      if (String(t.tag || '') === '上课') return;
      const dd = String(t.due || t.date || '');
      if (dd && dd > t0) return;
      const time = /^([01]\d|2[0-3]):([0-5]\d)$/.test(String(t.time || '')) ? String(t.time) : '';
      out.push({
        id: String(t.id || ''), text: String(t.text || t.title || ''), time: time,
        date: dd, overdue: !!dd && dd < t0
      });
    });
    out.sort(function (a, b) {
      const at = a.time || '99:99', bt = b.time || '99:99';
      if (at !== bt) return at < bt ? -1 : 1;
      if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
      return String(a.text).localeCompare(String(b.text));
    });
    let teacherName = '';
    try { teacherName = await DB.getSetting('teacherName', ''); } catch (e) { teacherName = ''; }
    return { plan: out, teacherName: teacherName };
  });
}

/* 一次性算出「汇总」和「复盘」都要的信息，避免两次加载数据层：
 *   todayDone / todayLeft  今天已完成 / 今天没做
 *   weekLeft / weekDone    本周计划没做 / 已做
 *   overdueGroups          本周欠着的（按任务名聚合，例行任务不会刷屏）
 */
async function collectBoard(payload, t0) {
  return withDb(payload, async function (DB) {
    const isLesson = function (t) { return String((t && t.tag) || '') === '上课'; };
    const usable = function (t) { return t && !isLesson(t) && !t.unconfirmed; };
    const isDone = function (t) {
      const st = String((t && t.status) || '');
      return !!(t && t.done) || st === 'done' || st === 'completed';
    };
    const isSkip = function (t) { return String((t && t.status) || '') === 'skipped'; };
    const txt = function (t) { return String(t.text || t.title || '').trim(); };
    const tm = function (t) {
      return /^([01]\d|2[0-3]):([0-5]\d)$/.test(String(t.time || '')) ? String(t.time) : '';
    };
    const byTime = function (a, b) {
      const at = a.time || '99:99', bt = b.time || '99:99';
      if (at !== bt) return at < bt ? -1 : 1;
      return String(a.text).localeCompare(String(b.text));
    };

    try { await DB.ensureRange(weekStart(t0), t0); } catch (e) { /* 生成失败就用现有数据 */ }

    let todayAll = [];
    try { todayAll = (await DB.listTasks(t0, t0)) || []; } catch (e) { todayAll = []; }
    const today = todayAll.filter(usable);
    const todayDone = today.filter(isDone)
      .map(function (t) { return { text: txt(t), time: tm(t) }; }).sort(byTime);
    const skipped = today.filter(isSkip).length;
    const todayLeft = today.filter(function (t) { return !isDone(t) && !isSkip(t); })
      .map(function (t) { return { text: txt(t), time: tm(t) }; }).sort(byTime);

    /* 逾期只算本周（周一到昨天）：更早的历史欠账不再提，
     * 否则「早睡」这种例行任务会一天一条越堆越多，消息越看越烦。
     * 按任务名聚合，同一件事只占一行。 */
    let pastAll = [];
    try {
      const ws = weekStart(t0);
      if (ws < t0) pastAll = (await DB.listTasks(ws, addDays(t0, -1))) || [];
    } catch (e) { pastAll = []; }
    const gmap = {};
    pastAll.forEach(function (t) {
      if (!usable(t) || isDone(t) || isSkip(t)) return;
      const k = txt(t);
      if (!k) return;
      const d = String(t.due || t.date || '');
      if (!gmap[k]) gmap[k] = { text: k, count: 0, first: d, last: d };
      gmap[k].count++;
      if (d && (!gmap[k].first || d < gmap[k].first)) gmap[k].first = d;
      if (d && (!gmap[k].last || d > gmap[k].last)) gmap[k].last = d;
    });
    const overdueGroups = Object.keys(gmap).map(function (k) { return gmap[k]; })
      .sort(function (a, b) { return b.count - a.count; });
    const overdueCount = overdueGroups.reduce(function (s, x) { return s + x.count; }, 0);

    /* 本周计划（三层树，只取顶层，子项跟着父项走） */
    let weekItems = [];
    try {
      const wp = await DB.getWeekPlan();
      weekItems = ((wp && wp.items) || [])
        .filter(function (x) { return !x.parentId; })
        .sort(function (a, b) { return (a.order || 0) - (b.order || 0); })
        .map(function (x) { return { title: String(x.title || '').trim(), done: !!x.done }; })
        .filter(function (x) { return x.title; });
    } catch (e) { weekItems = []; }
    const weekDone = weekItems.filter(function (x) { return x.done; }).map(function (x) { return x.title; });
    const weekLeft = weekItems.filter(function (x) { return !x.done; }).map(function (x) { return x.title; });

    let teacherName = '';
    try { teacherName = await DB.getSetting('teacherName', ''); } catch (e) { teacherName = ''; }

    return {
      todayTotal: today.length,
      todayDoneCount: todayDone.length,
      todayDone: todayDone,
      skipped: skipped,
      todayLeft: todayLeft,
      overdueGroups: overdueGroups,
      overdueCount: overdueCount,
      weekTotal: weekItems.length,
      weekDoneCount: weekDone.length,
      weekDone: weekDone,
      weekLeft: weekLeft,
      teacherName: teacherName
    };
  });
}

/* ---------------- 云端登录 / 拉取（和网页、App 同一套协议） ---------------- */

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '').replace(/^0086/, '').replace(/^86(?=1\d{10}$)/, '');
  if (!/^1\d{10}$/.test(digits)) throw new Error('手机号不是 11 位');
  return digits;
}

async function signIn(phone, password) {
  const res = await fetch(CLOUD_ENDPOINT + '/.cloud/auth/v1/signin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-wb-webapp-access-key': WEBAPP_KEY },
    body: JSON.stringify({ username: '+86 ' + normalizePhone(phone), password: String(password) }),
    signal: timeoutSignal(30000)
  });
  const data = await res.json().catch(function () { return {}; });
  if (!res.ok || !data.access_token) {
    const msg = data.error_description || data.error || ('HTTP ' + res.status);
    if (/incorrect|invalid_grant/i.test(String(msg))) throw new Error('手机号或密码不对');
    throw new Error('登录失败：' + String(msg).slice(0, 120));
  }
  return data.access_token;
}

async function fetchPayload(accessToken) {
  const res = await fetch(CLOUD_ENDPOINT + '/.cloud/database/rest/workbench_data?select=payload&limit=1', {
    headers: { 'x-wb-webapp-access-key': WEBAPP_KEY, Authorization: 'Bearer ' + accessToken },
    signal: timeoutSignal(30000)
  });
  if (res.status === 401 || res.status === 403) throw new Error('登录失效（HTTP ' + res.status + '）');
  if (!res.ok) throw new Error('拉取数据失败（HTTP ' + res.status + '）');
  const rows = await res.json().catch(function () { return null; });
  if (!Array.isArray(rows) || !rows.length || !rows[0].payload) throw new Error('云端还没有数据');
  return rows[0].payload;
}

/* ---------------- ClawBot 通道 ---------------- */
/*
 * 微信 ClawBot 硬限制（2026-11-25 实测）：
 *   一条 context_token 最多连发 10 条，第 11 条返回 ret=-2 prepare failed；
 *   老师每发来一条消息，context_token 刷新、额度重置为 10 条。
 * 所以每条提醒末尾都要让老师回一个「1」。
 */
/* 配置来源：环境变量 > config.local.js > 根目录 clawbot.config.json > data/clawbot.json
 * 线上部署会排除部分本地密钥文件，所以多留一层根目录的显式配置文件。 */
function loadClawBotConfig() {
  let c = {};
  try { c = require('./config.js') || {}; } catch (e) { c = {}; }
  let base = String(process.env.CICI_CLAWBOT_BASE || c.clawbotBase || '').replace(/\/+$/, '');
  let token = String(process.env.CICI_CLAWBOT_TOKEN || c.clawbotToken || '');
  if (base && token) return { base: base, token: token };
  const candidates = [
    path.join(__dirname, '..', 'clawbot.config.json'),
    path.join(DATA_DIR, 'clawbot.json')
  ];
  for (const fp of candidates) {
    try {
      const file = JSON.parse(fs.readFileSync(fp, 'utf8'));
      const b = String(file.base || '').replace(/\/+$/, '');
      const t = String(file.token || '');
      if (b && t) return { base: b, token: t };
    } catch (e) { /* 没有这个文件就跳过 */ }
  }
  return { base: base, token: token };
}

const CLAWBOT = loadClawBotConfig();
/* 查不到额度时的兜底尾巴：口径和上面一致，只是不报数字 */
const CLAWBOT_TAIL = '\n\n—— 回复 1 可重置消息额度';

/* 剩余可发条数的本地估算：tid -> { used, quota, at }
 * 通道服务每发一条会把 sentSinceCtx 加一，老师回一句话就清零。
 * 主动推送之间往往隔很久，这里缓存 20 秒只是为了同一分钟内连发几条时
 * 不重复打接口，而不是为了省那一次请求。 */
const quotaCache = new Map();
const QUOTA_TTL = 20000;

async function readQuota(tid) {
  const now = Date.now();
  const c = quotaCache.get(tid);
  if (c && now - c.at < QUOTA_TTL) return c;
  try {
    const s = await clawbotJson('/api/status?teacherId=' + encodeURIComponent(tid), null);
    if (s && s.ok !== false && Number(s.quota) > 0) {
      const rec = { used: Number(s.used) || 0, quota: Number(s.quota), at: now };
      quotaCache.set(tid, rec);
      return rec;
    }
  } catch (e) {
    /* 额度查不到也要照发：提醒本身比那条尾巴重要，尾巴降级成通用提示 */
  }
  return c || null;
}

function hasClawBot(rec) {
  return !!(CLAWBOT.base && CLAWBOT.token && rec && rec.clawbotId);
}

function hasChannel(rec) {
  return hasClawBot(rec);
}

function clawPlain(text) {
  /* ClawBot 只发纯文本，去掉 markdown 标记，避免老师看到一堆星号井号 */
  return String(text || '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`{1,3}([^`]*)`{1,3}/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '· ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/* 尾巴：告诉老师「还能收几条 + 怎么续」。
 * left 是这条发出去之后还剩几条；查不到额度（null）就走通用文案。
 * 微信的额度是「老师每发一句话重置 10 条」，不是按天算，所以数字必须自己报，
 * 老师不看的话发到第 11 条就会静默丢消息（2026-11-26 那次就是这么丢的）。 */
function tailText(left) {
  if (left === null || typeof left === 'undefined') return CLAWBOT_TAIL;
  if (left > 0) return '\n\n—— 还剩 ' + left + ' 条可发消息，回复 1 可重置';
  return '\n\n—— 本轮可发消息已用完，回复 1 可重置';
}

function withTail(text, left) {
  const t = String(text || '');
  if (/回复\s*1/.test(t)) return t;
  return t + tailText(left);
}

async function clawBot(tid, text) {
  const res = await fetch(CLAWBOT.base + '/api/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Cici-Token': CLAWBOT.token },
    body: JSON.stringify({ teacherId: tid, text: text }),
    signal: timeoutSignal(20000)
  });
  const data = await res.json().catch(function () { return {}; });
  if (!data.ok) {
    const reason = String(data.reason || '');
    const explain = {
      not_bound: '老师还没绑定微信，请在工作台里扫码绑定',
      not_activated: '老师还没给微信里的 bot 发过消息，先发一句「1」',
      quota_exhausted: '本轮 10 条已用完，要等老师回一句话才能继续发',
      session_expired: '微信会话过期，需要老师重新扫码绑定'
    }[reason];
    throw new Error(explain || ('ClawBot 发送失败：' + String(data.message || JSON.stringify(data)).slice(0, 140)));
  }
  return String(data.messageId || 'clawbot');
}

/* ---------------- 星使推送（优先通道） ----------------
 * 2026-12-10：推送优先走星使平台（经网关 /internal/push 转发，网关用天关服务令牌）。
 * 优点：平台背书 + 无限额（ClawBot 有「一条 context 10 条」的硬限制）。
 * 未开启（XINGSHI_PUSH_ENABLED 为空）或发送失败时，一律退回下面的 ClawBot 直连。 */
function xingshiPushEnabled() {
  const cfg = (function () { try { return require('./config.js') || {}; } catch (e) { return {}; } })();
  return String(process.env.XINGSHI_PUSH_ENABLED || cfg.xingshiPush || '').toLowerCase() === '1' ||
    String(process.env.XINGSHI_PUSH_ENABLED || cfg.xingshiPush || '').toLowerCase() === 'true';
}

async function xingshiPush(rec, text) {
  /* 星使按天关 sub 定位老师；没有 subject 就推不了，直接失败让上层退回 ClawBot。 */
  const subject = String(rec.subject || '').trim();
  if (!subject) return { ok: false, reason: 'no_subject' };
  const pushApi = (process.env.REMIND_PUSH_API || DATA_API.replace(/\/workbench$/, '/push'));
  const res = await fetch(pushApi, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-internal-token': DATA_TOKEN },
    body: JSON.stringify({
      subject: subject,
      text: String(text || '').slice(0, 1000),
      idempotency_key: 'remind-' + subject.slice(0, 8) + '-' + Date.now()
    }),
    signal: timeoutSignal(20000)
  });
  const data = await res.json().catch(function () { return {}; });
  if (res.ok && data && data.ok) return { ok: true, id: data.receipt_id || 'xingshi' };
  return { ok: false, reason: data.error || ('http ' + res.status) };
}

/* 唯一发送通道：微信 ClawBot。PushPlus 已于 2026-11-25 彻底移除。 */
async function sendVia(rec, title, content) {
  if (!hasClawBot(rec)) throw new Error('还没绑定微信，请先扫码绑定');
  const body = title ? (title + '\n' + content) : content;
  /* 先问通道「本轮已经发了几条」，再算这条发出去之后还剩几条。
   * 这条本身也占额度，所以要再减 1。 */
  const q = await readQuota(rec.clawbotId);
  const left = q ? Math.max(0, q.quota - q.used - 1) : null;
  let id;
  /* 星使优先：推送不带「回复 1 重置额度」尾巴（星使无 10 条限制）。 */
  if (xingshiPushEnabled() && rec.subject) {
    try {
      const r = await xingshiPush(rec, clawPlain(body));
      if (r.ok) {
        rec.lastChannel = 'xingshi';
        return r.id;
      }
      log('星使推送失败（' + (r.reason || '') + '），退回 ClawBot');
    } catch (e) {
      log('星使推送异常，退回 ClawBot：' + String(e && e.message || e).slice(0, 120));
    }
  }
  try {
    id = await clawBot(rec.clawbotId, withTail(clawPlain(body), left));
  } catch (e) {
    /* 发失败（多半是额度真的用完了）：把本地估算作废，下一条重新问通道 */
    quotaCache.delete(rec.clawbotId);
    throw e;
  }
  if (q) {
    quotaCache.set(rec.clawbotId, {
      used: Math.min(q.quota, q.used + 1), quota: q.quota, at: Date.now()
    });
  }
  rec.lastChannel = 'clawbot';
  return id;
}

/* ---------------- ClawBot 服务的服务端代理 ----------------
 * 浏览器不直接碰服务器密钥：前端只调工作台的 /api/clawbot，
 * 由这一层带上 X-Cici-Token 去访问通道服务。
 * teacherId 直接用 deviceKey（老师唯一标识，已经存在且格式合法）。
 */
/* 把通道服务返回的 /qr/xxx.png 换成本站可访问的 /api/clawbot/qr?key=xxx */
function fixQr(out) {
  if (out && out.qrcodeUrl) {
    const m = String(out.qrcodeUrl).match(/\/qr\/([0-9a-f]+)\.png/);
    out.qrcodeUrl = m ? ('/api/clawbot/qr?key=' + m[1]) : '';
  }
  return out;
}

async function clawbotProxy(action, payload) {
  if (!CLAWBOT.base || !CLAWBOT.token) {
    return { ok: false, message: '这台服务器还没配置 ClawBot 通道' };
  }
  const tid = String(payload.teacherId || payload.deviceKey || '').trim();
  if (!/^[0-9a-zA-Z_-]{12,64}$/.test(tid)) return { ok: false, message: '设备标识不合法' };
  try {
    if (action === 'bind') {
      return fixQr(await clawbotJson('/api/bind/start', { teacherId: tid, teacherName: String(payload.teacherName || '').slice(0, 40) }));
    }
    if (action === 'bindstatus') {
      return fixQr(await clawbotJson('/api/bind/status?teacherId=' + encodeURIComponent(tid), null));
    }
    if (action === 'state') {
      return await clawbotJson('/api/status?teacherId=' + encodeURIComponent(tid), null);
    }
    return { ok: false, message: '不认识的动作：' + action };
  } catch (e) {
    return { ok: false, message: '连接通道服务失败：' + String(e && e.message || e).slice(0, 120) };
  }
}

async function clawbotJson(pathname, body) {
  const headers = { 'X-Cici-Token': CLAWBOT.token };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(CLAWBOT.base + pathname, {
    method: body ? 'POST' : 'GET',
    headers: headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: timeoutSignal(20000)
  });
  return await res.json().catch(function () { return { ok: false, message: '通道服务返回非 JSON' }; });
}

/* 二维码图片透传：返回 {buffer, type}，由 server.js 直接写二进制 */
async function clawbotQr(key) {
  if (!CLAWBOT.base || !CLAWBOT.token) throw new Error('还没配置 ClawBot 通道');
  if (!/^[0-9a-f]{8,32}$/.test(String(key || ''))) throw new Error('二维码标识不合法');
  const res = await fetch(CLAWBOT.base + '/qr/' + key + '.png', {
    headers: { 'X-Cici-Token': CLAWBOT.token },
    signal: timeoutSignal(20000)
  });
  if (!res.ok) throw new Error('二维码已刷新，请重试');
  const buf = Buffer.from(await res.arrayBuffer());
  return { buffer: buf, type: res.headers.get('content-type') || 'image/png' };
}

/* ---------------- 渲染 ---------------- */

const KIND_LABEL = {
  todo: '待办', class: '上课', hw: '作业', status: '升学停滞',
  profile: '信息没变更', hwdays: '作业偏少', showprog: '展示没提升'
};
/* 有时效的（今天/明天就得到点做） vs 能抽空跟进的 */
const URGENT_KINDS = { todo: 1, class: 1, hw: 1 };
const FOLLOW_KINDS = ['status', 'profile', 'hwdays', 'showprog'];

function nameOf(title) {
  return String(title || '').split(/[\s·]/)[0].slice(0, 8);
}

function render(attention, teacherName) {
  const items = Array.isArray(attention.items) ? attention.items : [];
  if (!items.length) return null;
  const today = attention.today || '';
  const who = teacherName || '星禾';

  const urgent = items.filter(function (x) { return URGENT_KINDS[x.kind]; })
    .sort(function (a, b) {
      const rank = { high: 0, mid: 1, low: 2 };
      return (rank[a.level] || 1) - (rank[b.level] || 1);
    });
  const follow = items.filter(function (x) { return !URGENT_KINDS[x.kind]; });

  const followGroups = [];
  FOLLOW_KINDS.forEach(function (k) {
    const g = follow.filter(function (x) { return x.kind === k; });
    if (g.length) followGroups.push({ kind: k, items: g });
  });
  const followNames = follow.length;

  const parts = [];
  parts.push('### ' + who + ' 工作台');
  const head = [today + ' ·'];
  if (urgent.length) head.push('**' + urgent.length + '** 项要做');
  if (followNames) head.push((urgent.length ? ' · ' : '') + '**' + followNames + '** 人待跟进');
  if (!urgent.length && !followNames) head.push('今天没有要处理的事项');
  parts.push(head.join(' '));
  parts.push('');

  if (urgent.length) {
    parts.push('**马上要做**');
    urgent.slice(0, 5).forEach(function (it) {
      const d = it.detail ? '（' + String(it.detail).replace(/\n/g, ' ').slice(0, 40) + '）' : '';
      parts.push('- ' + (it.level === 'high' ? '🔴 ' : '') + String(it.title || '').slice(0, 60) + d);
    });
    if (urgent.length > 5) parts.push('- 还有 ' + (urgent.length - 5) + ' 项');
    parts.push('');
  }

  if (followGroups.length) {
    parts.push('**要跟进**');
    followGroups.forEach(function (g) {
      const names = g.items.slice(0, 6).map(function (x) { return nameOf(x.title); }).filter(Boolean);
      const more = g.items.length > names.length ? ' 等 ' + g.items.length + ' 人' : '';
      parts.push('- ' + KIND_LABEL[g.kind] + ' ' + g.items.length + ' 人：' + names.join('、') + more);
    });
    parts.push('');
  }

  parts.push('[打开工作台](' + APP_URL + ')');

  const bits = [];
  if (urgent.length) bits.push(urgent.length + ' 项要做');
  if (followNames) bits.push(followNames + ' 人待跟进');

  return {
    title: who + ' 工作台 · ' + bits.join(' · '),
    content: parts.join('\n'),
    count: items.length
  };
}

/* ---------------- 今日待办 / 待办前提醒 的文案 ---------------- */

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function fmtDay(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return String(dateStr || '');
  const d = new Date(m[1] + '-' + m[2] + '-' + m[3] + 'T00:00:00Z');
  return Number(m[2]) + '月' + Number(m[3]) + '日 ' + (WEEK[d.getUTCDay()] || '');
}

/* 早上那条：今天星期几几号 + 今天要完成 + 本周要完成 + 本周欠着的汇总。
 * 「今天要完成」只放今天的，历史欠账按任务名聚合成一行，否则例行任务会把消息刷成 20 行。 */
function renderTodos(board, teacherName, t0, extra) {
  const who = teacherName || '星禾';
  const todayItems = board.todayLeft || [];
  const weekLeft = board.weekLeft || [];
  const over = board.overdueGroups || [];
  /* 「全部事项」多给的：上课、作业欠交、升学跟进这些非待办类提醒 */
  const others = ((extra && extra.items) || []).filter(function (x) { return x && x.kind !== 'todo'; });
  if (!todayItems.length && !weekLeft.length && !over.length && !others.length) return null;

  const parts = [];
  parts.push('### ' + who + ' 工作台');
  parts.push('**' + fmtDay(t0) + '** · 今天 ' + todayItems.length + ' 件');
  parts.push('');

  if (todayItems.length) {
    parts.push('**今天要完成**');
    todayItems.slice(0, 15).forEach(function (x) {
      parts.push('- ' + (x.time ? '**' + x.time + '** ' : '') + String(x.text).slice(0, 50));
    });
    if (todayItems.length > 15) parts.push('- 还有 ' + (todayItems.length - 15) + ' 件');
    parts.push('');
  } else {
    parts.push('今天没有排待办。');
    parts.push('');
  }

  if (weekLeft.length) {
    parts.push('**本周还要做**（已做 ' + (board.weekDoneCount || 0) + '/' + (board.weekTotal || 0) + '）');
    weekLeft.slice(0, 12).forEach(function (t) { parts.push('- ' + String(t).slice(0, 50)); });
    if (weekLeft.length > 12) parts.push('- 还有 ' + (weekLeft.length - 12) + ' 条');
    parts.push('');
  } else if (board.weekTotal) {
    parts.push('本周计划已全部完成。');
    parts.push('');
  }

  if (over.length) {
    parts.push('**本周还欠着（' + (board.overdueCount || 0) + ' 件）**');
    over.slice(0, 5).forEach(function (x) {
      const when = x.first ? '（' + String(x.first).slice(5) + (x.count > 1 ? ' 起' : '') + '）' : '';
      parts.push('- ' + String(x.text).slice(0, 30) + ' ×' + x.count + when);
    });
    if (over.length > 5) parts.push('- 还有 ' + (over.length - 5) + ' 类');
    parts.push('');
  }

  if (others.length) {
    /* 按类型聚合：16 个学生的「信息待更新」不该占 16 行，合成一行更好读 */
    const KIND_NAME = {
      class: '上课提醒', hw: '作业欠交', hwdays: '作业天数偏少',
      showprog: '展示档位没提升', status: '升学状态停着', profile: '信息待更新'
    };
    const grp = {};
    others.forEach(function (x) {
      const k = String(x.kind || 'other');
      if (!grp[k]) grp[k] = { n: 0, samples: [] };
      grp[k].n++;
      const who0 = String(x.title || '').split(/[\s（(]/)[0];
      if (grp[k].samples.length < 3 && who0 && grp[k].samples.indexOf(who0) < 0) grp[k].samples.push(who0);
    });
    parts.push('**其它提醒（' + others.length + ' 条）**');
    Object.keys(grp).forEach(function (k) {
      const it = grp[k];
      parts.push('- ' + (KIND_NAME[k] || k) + ' ' + it.n + ' 条' +
        (it.samples.length ? '（' + it.samples.join('、') + ' 等）' : ''));
    });
    parts.push('');
  }

  parts.push('[打开工作台](' + APP_URL + ')');

  const titleToday = todayItems.length
    ? ('今天 ' + todayItems.length + ' 件')
    : (others.length ? ('今天 ' + others.length + ' 条提醒') : '今天 0 件');
  return {
    title: who + ' · ' + titleToday + (weekLeft.length ? '，本周还有 ' + weekLeft.length + ' 件' : ''),
    content: parts.join('\n'),
    count: todayItems.length
  };
}

function renderPre(item, minutes) {
  return {
    title: minutes + ' 分钟后：' + String(item.text).slice(0, 28),
    content: '### 待办提醒\n' +
      '**' + item.time + '**  ' + item.text + '\n\n' +
      '还有 ' + minutes + ' 分钟，现在开始正好。\n\n' +
      '[打开工作台](' + APP_URL + ')'
  };
}

/* 晚上那条（复盘）：今日已完成 / 今日没做 / 本周没做，外加本周欠着的汇总。
 * 全空就不发，避免每天一条「今天没事」骚扰老师。 */
function renderWrap(w, teacherName, t0) {
  const who = teacherName || '星禾';
  const done = w.todayDone || [];
  const left = w.todayLeft || [];
  const weekLeft = w.weekLeft || [];
  const over = w.overdueGroups || [];
  if (!done.length && !left.length && !weekLeft.length && !over.length) return null;

  const parts = [];
  parts.push('### ' + who + ' 工作台 · 今日收尾');
  parts.push('**' + fmtDay(t0) + '**');
  parts.push('');

  if (done.length) {
    parts.push('**今日已完成（' + done.length + ' 件）**');
    done.slice(0, 12).forEach(function (x) { parts.push('- ' + String(x.text).slice(0, 50)); });
    if (done.length > 12) parts.push('- 还有 ' + (done.length - 12) + ' 件');
    parts.push('');
  }

  if (left.length) {
    parts.push('**今日没做（' + left.length + ' 件）**');
    left.slice(0, 12).forEach(function (x) {
      parts.push('- ' + (x.time ? '**' + x.time + '** ' : '') + String(x.text).slice(0, 50));
    });
    if (left.length > 12) parts.push('- 还有 ' + (left.length - 12) + ' 件');
    parts.push('');
  } else if (done.length) {
    parts.push('今天的活都干完了。');
    parts.push('');
  }

  if (weekLeft.length) {
    parts.push('**本周没做（' + weekLeft.length + ' 件）**');
    weekLeft.slice(0, 12).forEach(function (t) { parts.push('- ' + String(t).slice(0, 50)); });
    if (weekLeft.length > 12) parts.push('- 还有 ' + (weekLeft.length - 12) + ' 条');
    parts.push('');
  }

  if (over.length) {
    parts.push('**本周还欠着（' + (w.overdueCount || 0) + ' 件）**');
    over.slice(0, 5).forEach(function (x) {
      const when = x.first ? '（' + String(x.first).slice(5) + (x.count > 1 ? ' 起' : '') + '）' : '';
      parts.push('- ' + String(x.text).slice(0, 30) + ' ×' + x.count + when);
    });
    if (over.length > 5) parts.push('- 还有 ' + (over.length - 5) + ' 类');
    parts.push('');
  }

  parts.push('[打开工作台](' + APP_URL + ')');

  const rest = left.length + weekLeft.length;
  return {
    title: rest
      ? (who + ' · 今天还剩 ' + left.length + ' 件，本周还有 ' + weekLeft.length + ' 件')
      : (who + ' · 今天的活都干完了'),
    content: parts.join('\n'),
    count: rest
  };
}

/* ---------------- 取数据（本地库 → 老云端 → 快照） ---------------- */

/* 2026-11-29：WorkBuddy 云端托管停服，老师数据搬到自建库（网关的 SQLite）。
 * 这里优先走内网接口取实时数据；拿不到才退回早已失效的云端调用，最后退回快照。
 * 内部接口靠 INTERNAL_TOKEN 鉴权，路径在 /internal/ 下，外网到不了。 */
const DATA_API = process.env.REMIND_DATA_API || 'http://127.0.0.1:8000/internal/workbench';
const DATA_TOKEN = process.env.INTERNAL_TOKEN || '';

async function fetchLocalPayload(sub) {
  const url = DATA_API + (sub ? ('?sub=' + encodeURIComponent(sub)) : '');
  const res = await fetch(url, { headers: { 'x-internal-token': DATA_TOKEN } });
  if (!res.ok) throw new Error('本地数据接口 ' + res.status);
  const body = await res.json();
  if (!body.ok || !body.payload) throw new Error(body.error || '本地库里没有这份数据');
  return body.payload;
}

/* ---------------- 微信对话通道：取数 / 落盘 / 回复 ---------------- */

/* 网关的全局开关（管理员可一键关掉微信提醒）。
 * 读不到时按「开着」处理：接口挂了不该把老师原有的提醒悄悄停掉。 */
const CONFIG_API = process.env.REMIND_CONFIG_API ||
  DATA_API.replace(/\/workbench$/, '/config');
let switchCache = { at: 0, enabled: true };

async function reminderEnabled() {
  if (Date.now() - switchCache.at < 60000) return switchCache.enabled;
  try {
    const res = await fetch(CONFIG_API, { headers: { 'x-internal-token': DATA_TOKEN } });
    const body = await res.json();
    const enabled = !(body && body.reminder_enabled === false);
    switchCache = { at: Date.now(), enabled: enabled };
    return enabled;
  } catch (e) {
    return switchCache.enabled;
  }
}

/* 取一份最新的数据和它的版本号。
 * 写回时要带上这个版本号，防止老师在网页上同时改的时候互相覆盖。 */
async function fetchWorkbench(sub) {
  const url = DATA_API + (sub ? ('?sub=' + encodeURIComponent(sub)) : '');
  const res = await fetch(url, { headers: { 'x-internal-token': DATA_TOKEN } });
  const body = await res.json().catch(function () { return {}; });
  if (!res.ok || !body.ok || !body.payload) {
    throw new Error(body.error || ('本地数据接口 ' + res.status));
  }
  return { payload: body.payload, updatedAt: body.updated_at || '', sub: body.sub || sub || '' };
}

async function putWorkbench(sub, payload, expectedUpdatedAt) {
  const url = DATA_API + '?sub=' + encodeURIComponent(sub || '');
  const res = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'x-internal-token': DATA_TOKEN },
    body: JSON.stringify({ payload: payload, expected_updated_at: expectedUpdatedAt || '' })
  });
  const body = await res.json().catch(function () { return {}; });
  if (res.status === 409 || (body && body.conflict)) return { ok: false, conflict: true };
  if (!res.ok || !body.ok) throw new Error(body.error || ('保存失败 ' + res.status));
  return { ok: true, updatedAt: body.updated_at || '' };
}

/* 回复老师。不带「回复 1」尾巴 —— 那是提醒专属的。 */
async function sendRaw(tid, text) {
  if (!CLAWBOT.base || !CLAWBOT.token) throw new Error('这台服务器还没配置 ClawBot 通道');
  return await clawBot(tid, String(text || ''));
}

function teacherRecord(tid) {
  return state.teachers[String(tid || '')] || null;
}

/* 老绑定没带 subject 时的兜底：拿 deviceKey 反查天关编号。
 * 命中后顺手写回 remind.json，后面就不用每次都查。 */
const RESOLVE_API = process.env.REMIND_RESOLVE_API ||
  DATA_API.replace(/\/workbench$/, '/resolve');

async function resolveSubjectByKey(tid) {
  const key = String(tid || '').trim();
  if (!key) return '';
  try {
    const res = await fetch(RESOLVE_API + '?key=' + encodeURIComponent(key), {
      headers: { 'x-internal-token': DATA_TOKEN }
    });
    const body = await res.json().catch(function () { return {}; });
    if (!res.ok || !body.ok || !body.sub) return '';
    const rec = state.teachers[key];
    if (rec && !rec.subject) {
      rec.subject = String(body.sub).slice(0, 64);
      save();
    }
    return String(body.sub);
  } catch (e) {
    return '';
  }
}

async function loadPayload(rec, forceFresh) {
  let payload = null;
  let source = 'snapshot';
  let freshError = '';

  if (DATA_TOKEN) {
    try {
      /* rec.subject 是新字段（天关编号）；没绑的话不带，接口只在库里恰好一份数据时才给 */
      payload = await fetchLocalPayload(rec.subject || '');
      source = 'local';
    } catch (e) {
      freshError = errText(e);
      log('本地取数失败：' + freshError);
    }
  }

  if (!payload && rec.phone && rec.passEnc) {
    try {
      const token = await signIn(rec.phone, decrypt(rec.passEnc));
      payload = await fetchPayload(token);
      source = 'cloud';
      freshError = '';
    } catch (e) {
      freshError = errText(e);
      log('实时拉取失败，改用快照：' + freshError);
    }
  } else if (!payload && forceFresh && !freshError) {
    freshError = '没有可用的数据源，只能用最近一次同步的数据';
  }

  if (!payload) payload = rec.snapshot;
  if (!payload) {
    throw new Error(freshError || '还没有数据。打开 App 同步一次，或在提醒设置里填登录密码');
  }
  return { payload: payload, source: source, freshError: freshError };
}

/* ---------------- 组装每日汇总 ---------------- */

async function buildMessage(rec, forceFresh) {
  const loaded = await loadPayload(rec, forceFresh);
  const payload = loaded.payload;
  const t0 = beijingNow().date;
  const scope = rec.scope === 'all' ? 'all' : 'todo';

  const got = await collectPlan(payload, t0);
  rec.plan = got.plan;
  rec.planDate = t0;
  rec.planRefreshAt = Date.now();
  rec.planFailAt = 0;

  let teacherName = rec.teacherName || got.teacherName || '';
  let msg = null;
  /* 两条路径统一用同一套结构：今天要完成 + 本周还要做 + 本周还欠着。
   * 「全部事项」再多给一段上课 / 作业欠交 / 升学跟进这类提醒。
   * （之前 all 走的是提醒中心那套渲染，没有「本周」、也补不齐今天的例行待办） */
  const board = await collectBoard(payload, t0);
  teacherName = teacherName || board.teacherName || '';
  if (scope === 'all') {
    const r = await computeAttention(payload);
    teacherName = teacherName || r.teacherName;
    msg = renderTodos(board, teacherName, t0, r.attention);
  } else {
    msg = renderTodos(board, teacherName, t0);
  }

  save();
  return {
    msg: msg,
    plan: got.plan,
    source: loaded.source,
    stale: loaded.source === 'snapshot' ? (rec.snapshotAt || '') : '',
    freshError: loaded.freshError
  };
}

/* ---------------- 动作 ---------------- */

function maskToken(t) {
  const s = String(t || '');
  if (s.length <= 8) return s ? '****' : '';
  return s.slice(0, 4) + '****' + s.slice(-4);
}

function fmtHM(min) {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

/* 「下次发送」到底该显示哪一条：汇总 / 收尾 / 任务前提醒，取最近的那个。
 * 以前只算汇总，所以早上发过之后，21:00 的收尾明明还没发，却显示「明天 06:00」。
 * 2026-11-26 反馈修正。 */
function nextSendLabel(rec, now) {
  if (!rec.enabled || !hasChannel(rec)) return '';
  const cands = [];

  const due = toMinutes(rec.time);
  if (due >= 0) {
    if (rec.lastSentDate !== now.date) {
      cands.push({
        m: Math.max(due, now.minutes),
        s: now.minutes > due + 5 ? '待补发 · 汇总' : '今天 ' + rec.time + ' · 汇总'
      });
    } else {
      cands.push({ m: due + 1440, s: '明天 ' + rec.time + ' · 汇总' });
    }
  }

  if (rec.wrapEnabled !== false) {
    const w = toMinutes(rec.wrapTime || '21:00');
    if (w >= 0) {
      if (rec.lastWrapDate !== now.date) {
        cands.push({
          m: Math.max(w, now.minutes),
          s: now.minutes > w + 5 ? '待补发 · 收尾' : '今天 ' + (rec.wrapTime || '21:00') + ' · 收尾'
        });
      } else {
        cands.push({ m: w + 1440, s: '明天 ' + (rec.wrapTime || '21:00') + ' · 收尾' });
      }
    }
  }

  const pre = Number(rec.preMinutes) || 60;
  if (rec.preEnabled !== false && rec.planDate === now.date && Array.isArray(rec.plan)) {
    rec.plan.forEach(function (it) {
      if (!it || !it.time || it.overdue) return;
      const t = toMinutes(it.time) - pre;
      if (t < now.minutes) return;
      if (rec.fired && rec.fired[it.id + '|' + now.date]) return;
      const nm = String(it.text || '').trim().slice(0, 8);
      cands.push({
        m: t,
        s: '今天 ' + fmtHM(t) + ' · ' + (nm ? nm + '前 ' + pre + ' 分钟' : '任务前提醒')
      });
    });
  }

  if (!cands.length) return '';
  cands.sort(function (a, b) { return a.m - b.m; });
  return cands[0].s;
}

function publicStatus(rec) {
  if (!rec) return { ok: true, bound: false };
  const now = beijingNow();
  return {
    ok: true,
    bound: true,
    enabled: !!rec.enabled,
    time: rec.time,
    scope: rec.scope === 'all' ? 'all' : 'todo',
    preEnabled: rec.preEnabled !== false,
    preMinutes: Number(rec.preMinutes) || 60,
    wrapEnabled: rec.wrapEnabled !== false,
    wrapTime: rec.wrapTime || '21:00',
    lastWrapDate: rec.lastWrapDate || '',
    lastWrapAt: rec.lastWrapAt || '',
    planDate: rec.planDate || '',
    planCount: Array.isArray(rec.plan) ? rec.plan.length : 0,
    hasToken: hasChannel(rec),
    tokenMasked: maskToken(rec.pushToken),
    clawbotId: rec.clawbotId || '',
    hasClawBot: hasClawBot(rec),
    channel: rec.lastChannel || '',
    lastChannel: rec.lastChannel || '',
    hasPassword: !!rec.passEnc,
    passAt: rec.passAt || '',
    phoneMasked: rec.phone ? String(rec.phone).replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') : '',
    teacherName: rec.teacherName || '',
    lastSentDate: rec.lastSentDate || '',
    lastSentAt: rec.lastSentAt || '',
    lastCount: rec.lastCount || 0,
    lastError: rec.lastError || '',
    lastCheckAt: rec.lastCheckAt || '',
    snapshotAt: rec.snapshotAt || '',
    today: now.date,
    nextAt: nextSendLabel(rec, now)
  };
}

function bad(msg) { return { ok: false, message: msg }; }

function validKey(k) { return /^[0-9a-zA-Z_-]{12,64}$/.test(String(k || '')); }

async function handle(action, body) {
  const act = String(action || 'status');
  const key = String(body.deviceKey || '');
  if (!validKey(key)) return bad('缺少设备标识（deviceKey）');

  if (act === 'register') {
    const clawbotId = String(body.clawbotId || '').trim();
    const old = state.teachers[key];
    if (!clawbotId && !(old && old.clawbotId)) {
      return bad('先扫码绑定微信，提醒只能发到已绑定的微信');
    }
    if (clawbotId && !/^[0-9a-zA-Z_-]{4,64}$/.test(clawbotId)) {
      return bad('ClawBot 标识格式不对');
    }
    const time = String(body.time || '06:00');
    if (toMinutes(time) < 0) return bad('时间格式要是 07:30 这样');

    let rec = state.teachers[key];
    const isNew = !rec;
    if (!rec) rec = { createdAt: new Date().toISOString() };

    if (!isNew && rec.time !== time) rec.lastSentDate = '';
    if (body.enabled === false) rec.enabled = false;
    else rec.enabled = true;
    rec.time = time;
    rec.scope = String(body.scope || rec.scope || 'todo') === 'all' ? 'all' : 'todo';
    rec.preEnabled = body.preEnabled === false ? false : true;
    const pm = Number(body.preMinutes);
    rec.preMinutes = (pm >= 5 && pm <= 480) ? Math.round(pm) : (Number(rec.preMinutes) || 60);
    /* 每日收尾（闭环）：默认开，时间默认 21:00；只有 body 明确传 false 才关 */
    if (body.wrapEnabled === false) rec.wrapEnabled = false;
    else if (body.wrapEnabled === true) rec.wrapEnabled = true;
    else if (typeof rec.wrapEnabled === 'undefined') rec.wrapEnabled = true;
    const wt = String(body.wrapTime || rec.wrapTime || '21:00');
    rec.wrapTime = toMinutes(wt) >= 0 ? wt : (rec.wrapTime || '21:00');
    if (clawbotId) rec.clawbotId = clawbotId;
    if (body.teacherName) rec.teacherName = String(body.teacherName).slice(0, 40);
    /* 天关编号：迁到自建库后用它定位这个人的数据，比手机号密码可靠 */
    if (body.subject) rec.subject = String(body.subject).slice(0, 64);
    if (body.phone) {
      try { rec.phone = normalizePhone(body.phone); } catch (e) { return bad(errText(e)); }
    }
    if (typeof body.password === 'string' && body.password) {
      if (body.password.length < 6) return bad('密码太短');
      rec.passEnc = encrypt(body.password);
      rec.passAt = beijingNow().date + ' ' + beijingNow().hm;
    }
    rec.lastError = '';
    rec.attemptDate = '';
    rec.attempts = 0;
    state.teachers[key] = rec;
    save();
    log('登记提醒：' + key.slice(0, 6) + '… ' + time + (rec.passEnc ? ' 实时' : ' 快照'));
    return Object.assign({ message: '已开启' }, publicStatus(rec));
  }

  /* 只写微信绑定，不动其他设置（绑定时不该把老师调好的时间/开关冲掉） */
  if (act === 'bindclawbot') {
    const cid = String(body.clawbotId || '').trim();
    if (!/^[0-9a-zA-Z_-]{4,64}$/.test(cid)) return bad('绑定标识格式不对');
    let r0 = state.teachers[key];
    if (!r0) {
      r0 = { createdAt: new Date().toISOString(), enabled: false, time: '06:00' };
      state.teachers[key] = r0;
    }
    r0.clawbotId = cid;
    /* 微信通道靠天关编号定位这个人的数据。
     * 提醒关掉以后老师不会再走 register，所以绑定这一步就必须记住 subject。 */
    if (body.subject) r0.subject = String(body.subject).slice(0, 64);
    r0.lastError = '';
    save();
    log('绑定微信：' + key.slice(0, 6) + '…');
    return Object.assign({ ok: true, message: '微信已绑定' }, publicStatus(r0));
  }

  const rec = state.teachers[key];
  if (act === 'status') return publicStatus(rec);

  /* 同步允许在登记之前：App 每次打开都会推一份快照，
   * 老师之后才去「微信提醒」里贴 token，这时快照已经在了。 */
  if (act === 'sync') {
    const payload = body.payload;
    if (!payload || typeof payload !== 'object') return bad('没有数据');
    const size = Buffer.byteLength(JSON.stringify(payload));
    if (size > MAX_SNAPSHOT_BYTES) return bad('数据太大，同步失败');
    let target = rec;
    if (!target) {
      target = { createdAt: new Date().toISOString(), enabled: false, time: '07:30', pushToken: '' };
      state.teachers[key] = target;
    }
    target.snapshot = payload;
    target.snapshotAt = beijingNow().date + ' ' + beijingNow().hm;
    save();
    return { ok: true, message: '已同步', snapshotAt: target.snapshotAt };
  }

  if (!rec) return bad('还没有开启提醒');

  /* 通道自检：不依赖业务数据，只验证「能不能把消息送到老师微信」。
   * 前端绑定完成后的「发条测试消息」用的就是它。 */
  if (act === 'testchannel') {
    try {
      const id = await sendVia(rec, '', '【星禾·教师智能工作台】这是一条测试消息，收到说明微信提醒通道已打通。');
      rec.lastError = '';
      rec.lastCheckAt = beijingNow().date + ' ' + beijingNow().hm;
      save();
      return { ok: true, message: '已发送，去微信看看', messageId: id, channel: rec.lastChannel || '' };
    } catch (e) {
      rec.lastError = errText(e);
      save();
      return bad('发送失败：' + rec.lastError);
    }
  }

  if (act === 'preview') {
    /* what=wrap 预览每日收尾，其余预览早上那条汇总 */
    if (String(body.what || '') === 'wrap') {
      const loaded = await loadPayload(rec, false);
      const today = beijingNow().date;
      const board = await collectBoard(loaded.payload, today);
      const msg = renderWrap(board, rec.teacherName || board.teacherName, today);
      if (!msg) {
        return { ok: true, empty: true, kind: 'wrap', message: '今天没有待办、也没有逾期，到点不会发收尾', source: loaded.source };
      }
      return { ok: true, kind: 'wrap', title: msg.title, content: msg.content, count: msg.count, source: loaded.source, freshError: loaded.freshError };
    }
    const r = await buildMessage(rec, false);
    if (!r.msg) return { ok: true, empty: true, message: '今天没有要处理的事项（到点不会发消息）', source: r.source };
    return { ok: true, title: r.msg.title, content: r.msg.content, count: r.msg.count, source: r.source, stale: r.stale, freshError: r.freshError };
  }

  if (act === 'test') {
    const r = await buildMessage(rec, true);
    if (!r.msg) {
      return { ok: true, empty: true, message: '今天没有要处理的事项，正式提醒也不会发（避免骚扰）', source: r.source };
    }
    try {
      const code = await sendVia(rec, r.msg.title, r.msg.content);
      rec.lastError = '';
      rec.lastCheckAt = beijingNow().date + ' ' + beijingNow().hm;
      save();
      log('测试推送成功：' + key.slice(0, 6) + '… ' + code);
      return { ok: true, message: '已发到你微信，去看 ClawBot 里那条消息', title: r.msg.title, content: r.msg.content, count: r.msg.count, source: r.source, stale: r.stale, freshError: r.freshError };
    } catch (e) {
      rec.lastError = errText(e);
      save();
      log('测试推送失败：' + rec.lastError);
      return bad(rec.lastError);
    }
  }

  if (act === 'unbind') {
    delete state.teachers[key];
    save();
    log('关闭提醒：' + key.slice(0, 6) + '…');
    return { ok: true, message: '已关闭，凭据已删除' };
  }

  return bad('未知操作：' + act);
}

/* ---------------- 定时发送 ---------------- */

let running = false;

/* 待办清单缓存：每天第一次用到时刷新，实时模式每 3 小时再刷新一次。
 * 失败后 10 分钟内不再重试，避免每分钟登录一次云端。 */
async function ensurePlan(rec, now, force) {
  const stale = !Array.isArray(rec.plan) || rec.planDate !== now.date;
  /* 清单必须够新：老师 10:00 加一条 11:00 的待办，靠 3 小时的缓存会漏掉「开始前提醒」，
   * 「下次发送」也会显示错。改成 10 分钟一刷；没填密码时刷的是本地快照，不花钱。 */
  const ttl = Number(process.env.REMIND_PLAN_TTL_MIN || 10) * 60 * 1000;
  const old = Date.now() - (rec.planRefreshAt || 0) > ttl;
  /* 客户端每次保存/打开都会推一份新快照，快照一变就立刻重算 */
  const snapshotNewer = !!rec.snapshotAt && rec.snapshotAt !== rec.planSnapshotAt;
  const need = stale || snapshotNewer || old;
  if (!need) return rec.plan || [];
  if (!force) {
    if (stale && now.minutes < 5 * 60) return rec.plan || [];
    if (rec.planFailAt && Date.now() - rec.planFailAt < 10 * 60 * 1000) return rec.plan || [];
  }
  try {
    const loaded = await loadPayload(rec, false);
    const t0 = beijingNow().date;
    const got = await collectPlan(loaded.payload, t0);
    rec.plan = got.plan;
    rec.planDate = t0;
    rec.planRefreshAt = Date.now();
    rec.planSnapshotAt = rec.snapshotAt || '';
    rec.planFailAt = 0;
    if (!rec.teacherName && got.teacherName) rec.teacherName = got.teacherName;
    save();
  } catch (e) {
    rec.planFailAt = Date.now();
    save();
    log('刷新待办清单失败：' + errText(e));
  }
  return rec.plan || [];
}

function pruneFired(rec, today) {
  const keep = {};
  const yesterday = addDays(today, -1);
  Object.keys(rec.fired || {}).forEach(function (k) {
    const d = k.split('|')[1] || '';
    if (d === today || d === yesterday) keep[k] = rec.fired[k];
  });
  rec.fired = keep;
}

/* 每个待办前 N 分钟的单条提醒 */
async function runPreReminders(rec, key, now) {
  if (rec.preEnabled === false) return 0;
  if (now.minutes < 5 * 60 || now.minutes > 23 * 60) return 0;

  const plan = await ensurePlan(rec, now, false);
  if (!plan.length) return 0;

  const pre = Number(rec.preMinutes) || 60;
  let sent = 0;
  pruneFired(rec, now.date);

  for (let i = 0; i < plan.length; i++) {
    const item = plan[i];
    /* 逾期任务不提醒：那些是历史欠账，按 22:30 这种时间去提醒「60 分钟后」毫无意义，还会刷屏 */
    if (!item.time || item.overdue) continue;
    const target = toMinutes(item.time) - pre;
    if (target < 0) continue;
    /* 给 8 分钟窗口：发布重启、上一分钟正忙都能补上，又不会下午才提醒上午的事 */
    if (now.minutes < target || now.minutes > target + 8) continue;

    const fk = item.id + '|' + now.date;
    if (rec.fired && rec.fired[fk]) continue;

    const msg = renderPre(item, pre);
    try {
      await sendVia(rec, msg.title, msg.content);
      rec.fired[fk] = now.hm;
      rec.lastError = '';
      save();
      sent++;
      log('待办前提醒：' + key.slice(0, 6) + '… ' + item.time + ' ' + pre + ' 分钟前');
    } catch (e) {
      rec.preFail = rec.preFail || {};
      rec.preFail[fk] = (rec.preFail[fk] || 0) + 1;
      if (rec.preFail[fk] >= 3) rec.fired[fk] = now.hm + '!';
      rec.lastError = errText(e);
      save();
      log('待办前提醒失败：' + rec.lastError);
    }
  }
  return sent;
}

async function runDue(force) {
  if (running) return { checked: 0, sent: 0, pre: 0, wrap: 0 };
  running = true;
  const now = beijingNow();
  let checked = 0;
  let sent = 0;
  let pre = 0;
  let wrap = 0;
  try {
    /* 管理员全局关闭后，这里直接退出：不取数、不发消息、不改任何老师记录。
     * 定时任务照跑，只是空转，随时可以重新打开。 */
    if (!(await reminderEnabled())) {
      return { checked: 0, sent: 0, pre: 0, wrap: 0, disabled: true };
    }
    const keys = Object.keys(state.teachers);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const rec = state.teachers[key];
      if (!rec || !rec.enabled || !hasChannel(rec)) continue;

      /* 1) 每日汇总 */
      if (rec.lastSentDate !== now.date) {
        const due = toMinutes(rec.time);
        const dueOk = force || (due >= 0 && now.minutes >= due && now.minutes <= due + CATCHUP_MINUTES &&
          !(rec.attemptDate === now.date && (rec.attempts || 0) >= MAX_ATTEMPTS));
        if (dueOk) {
          checked++;
          try {
            const r = await buildMessage(rec, false);
            if (!r.msg) {
              rec.lastSentDate = now.date;
              rec.lastCheckAt = now.date + ' ' + now.hm;
              rec.lastCount = 0;
              rec.lastError = '';
              save();
              log('今日待办为空，跳过：' + key.slice(0, 6) + '…');
            } else {
              /* 晚于设定时间 30 分钟以上才发出去的，标题上标「补发」，
               * 老师一眼能看出这条不是准点推的 */
              const late = now.minutes - due;
              const title = late > LATE_MINUTES ? '（补发）' + r.msg.title : r.msg.title;
              const code = await sendVia(rec, title, r.msg.content);
              rec.lastSentDate = now.date;
              rec.lastSentAt = now.date + ' ' + now.hm;
              rec.lastCheckAt = rec.lastSentAt;
              rec.lastCount = r.msg.count;
              rec.lastLate = late > LATE_MINUTES ? late : 0;
              rec.lastError = '';
              rec.attemptDate = '';
              rec.attempts = 0;
              save();
              sent++;
              log('已推送 ' + r.msg.count + ' 件待办（' + r.source + '）：' + key.slice(0, 6) + '… ' + code);
            }
          } catch (e) {
            rec.lastError = errText(e);
            rec.attemptDate = now.date;
            rec.attempts = (rec.attempts || 0) + 1;
            rec.lastCheckAt = now.date + ' ' + now.hm;
            save();
            log('汇总推送失败（第 ' + rec.attempts + ' 次）：' + rec.lastError);
          }
        }
      }

      /* 2) 待办前 N 分钟 */
      try {
        pre += await runPreReminders(rec, key, now);
      } catch (e) {
        log('待办前提醒异常：' + errText(e));
      }

      /* 3) 每日收尾（闭环）：今天几点告诉老师还剩什么 */
      if (rec.wrapEnabled !== false && rec.lastWrapDate !== now.date) {
        const wDue = toMinutes(rec.wrapTime || '21:00');
        const wOk = force || (wDue >= 0 && now.minutes >= wDue && now.minutes <= wDue + CATCHUP_MINUTES &&
          !(rec.wrapAttemptDate === now.date && (rec.wrapAttempts || 0) >= MAX_ATTEMPTS));
        if (wOk) {
          checked++;
          try {
            const loaded = await loadPayload(rec, false);
            const board = await collectBoard(loaded.payload, now.date);
            const msg = renderWrap(board, rec.teacherName || board.teacherName, now.date);
            if (!msg) {
              rec.lastWrapDate = now.date;
              save();
              log('今日收尾无内容，跳过：' + key.slice(0, 6) + '…');
            } else {
              const code = await sendVia(rec, msg.title, msg.content);
              rec.lastWrapDate = now.date;
              rec.lastWrapAt = now.date + ' ' + now.hm;
              rec.wrapAttemptDate = '';
              rec.wrapAttempts = 0;
              rec.lastError = '';
              save();
              wrap++;
              log('已推送今日收尾（今日剩 ' + board.todayLeft.length + '，本周剩 ' + board.weekLeft.length + '）：' + key.slice(0, 6) + '… ' + code);
            }
          } catch (e) {
            rec.lastError = errText(e);
            rec.wrapAttemptDate = now.date;
            rec.wrapAttempts = (rec.wrapAttempts || 0) + 1;
            save();
            log('收尾推送失败（第 ' + rec.wrapAttempts + ' 次）：' + rec.lastError);
          }
        }
      }
    }
  } finally {
    running = false;
  }
  return { checked: checked, sent: sent, pre: pre, wrap: wrap };
}

function startScheduler() {
  load();
  const tick = function () {
    runDue(false).catch(function (e) { log('定时检查失败：' + errText(e)); });
  };
  setInterval(tick, 60 * 1000);
  setTimeout(tick, 15 * 1000);
  log('提醒定时器已启动，共 ' + Object.keys(state.teachers).length + ' 位老师');
}

function stats() {
  const keys = Object.keys(state.teachers);
  const now = beijingNow();
  const active = keys.filter(function (k) {
    const r = state.teachers[k];
    return r && r.enabled && hasChannel(r);
  }).length;
  const preOn = keys.filter(function (k) {
    const r = state.teachers[k];
    return r && r.enabled && hasChannel(r) && r.preEnabled !== false;
  }).length;
  const wrapOn = keys.filter(function (k) {
    const r = state.teachers[k];
    return r && r.enabled && hasChannel(r) && r.wrapEnabled !== false;
  }).length;
  return {
    teachers: keys.length,
    active: active,
    preReminders: preOn,
    wrapReminders: wrapOn,
    dataDirWritable: dataDirOk,
    today: now.date,
    now: now.hm,
    lastTick: lastTick,
    /* 每条记录只露前 6 位，够对上人、不够还原；用来远程判断"到底发没发"。
     * 2026-11-26 事故复盘最缺的就是这几个字段。 */
    detail: keys.slice(0, 20).map(function (k) {
      const r = state.teachers[k] || {};
      return {
        who: k.slice(0, 6) + '…',
        enabled: !!r.enabled,
        time: r.time || '',
        wrapTime: r.wrapTime || '',
        preMinutes: Number(r.preMinutes) || 60,
        lastSentAt: r.lastSentAt || '',
        lastWrapAt: r.lastWrapAt || '',
        lastLate: r.lastLate || 0,
        snapshotAt: r.snapshotAt || '',
        hasPass: !!r.passEnc,
        lastError: String(r.lastError || '').slice(0, 80)
      };
    })
  };
}

/* ---------------- 本地自检：node lib/remind.js --file=xx.json --dry ---------------- */

if (require.main === module) {
  (async function () {
    const fileArg = (process.argv.find(function (a) { return a.startsWith('--file='); }) || '').split('=')[1];
    const dry = process.argv.includes('--dry');
    const wantPlan = process.argv.includes('--plan');
    load();
    let payload = null;
    if (fileArg) payload = JSON.parse(fs.readFileSync(path.resolve(fileArg), 'utf8'));

    if (!payload) {
      const key = Object.keys(state.teachers)[0];
      if (!key) throw new Error('还没有登记任何老师');
      const rec = state.teachers[key];
      if (wantPlan) {
        const got = await collectPlan(rec.snapshot || (await loadPayload(rec, true)).payload, beijingNow().date);
        console.log(JSON.stringify(got.plan, null, 2));
        return;
      }
      const r = await buildMessage(rec, true);
      if (!r.msg) { console.log('今天没有待办。'); return; }
      console.log('标题：' + r.msg.title + '\n');
      console.log(r.msg.content);
      if (!dry) {
        const code = await sendVia(rec, r.msg.title, r.msg.content);
        console.log('\n已发送，流水号 ' + code);
      }
      return;
    }

    const t0 = beijingNow().date;
    const got = await collectPlan(payload, t0);
    if (wantPlan) { console.log(JSON.stringify(got.plan, null, 2)); return; }
    const scope = process.argv.includes('--all') ? 'all' : 'todo';
    /* 和 buildMessage 走同一条路：renderTodos 吃的是 collectBoard 的结果，
     * 直接喂 collectPlan 的数组会永远打印「今天没有待办」，排障时极易误判。 */
    const board = await collectBoard(payload, t0);
    const msg = scope === 'all'
      ? renderTodos(board, got.teacherName, t0, (await computeAttention(payload)).attention)
      : renderTodos(board, got.teacherName, t0);
    if (!msg) { console.log('今天没有待办。'); return; }
    console.log('标题：' + msg.title + '\n');
    console.log(msg.content);
  })().catch(function (e) {
    console.error('失败：' + errText(e));
    process.exit(1);
  });
}

module.exports = {
  handle: handle,
  startScheduler: startScheduler,
  runDue: runDue,
  stats: stats,
  load: load,
  buildMessage: buildMessage,
  collectPlan: collectPlan,
  collectBoard: collectBoard,
  computeAttention: computeAttention,
  renderTodos: renderTodos,
  renderPre: renderPre,
  renderWrap: renderWrap,
  tickToken: tickToken,
  nextSendLabel: nextSendLabel,
  clawbotProxy: clawbotProxy,
  clawbotQr: clawbotQr,
  clawbotReady: function () { return !!(CLAWBOT.base && CLAWBOT.token); },
  /* 微信对话通道 */
  teacherRecord: teacherRecord,
  resolveSubjectByKey: resolveSubjectByKey,
  fetchWorkbench: fetchWorkbench,
  putWorkbench: putWorkbench,
  sendRaw: sendRaw,
  reminderEnabled: reminderEnabled
};
