/* Cici 老师工作台 —— 一个服务同时提供页面和语音转写接口
 *
 * 为什么合并：平台一个工作区只能发布一个应用，所以静态页和转写接口必须住在同一个服务里。
 * 好处是前端可以直接调 /asr（同源），不用处理跨域，也不用把服务地址写死在页面里。
 *
 * 安全要点：**绝不把整个目录当静态资源暴露**。
 * lib/config.js 里有腾讯云密钥，只允许下面 STATIC 白名单里的文件被访问。
 */
'use strict';

/* 固定北京时间：提醒按「今天/今天几点」判断，服务器时区可能是 UTC。
 * 必须在任何 Date 使用之前设置。 */
process.env.TZ = process.env.TZ || 'Asia/Shanghai';

const http = require('http');
const fs = require('fs');
const path = require('path');
const asr = require('./lib/asr');
const cfg = require('./lib/config');
const llm = require('./lib/llm');
const ai = require('./lib/ai');
const fileParse = require('./lib/file-parse');
const pageSync = require('./lib/page-sync');
const wechat = require('./lib/wechat');
const remind = require('./lib/remind');
const wechatInbound = require('./lib/wechat-inbound');

/* AI 精修：微信拉回来的周自评/信息表原文 → 按字段表抠值 + 按花名册对应学生。
 * 输入 kind=weekly|profile；fields=[{key,label}]；students=[{id,name,en_name}]；
 * items=[{id,senderName,raw}]。分批调用（每批 5 条），每条输出：
 *   { id, studentId(花名册里的 id 或 null), fields:{key:值}, note(一句话说明) }
 * 模型只做识别，绝不发明内容：原文里没有的字段留空。 */
async function refineItems(dsCfg, opts) {
  const fields = (opts.fields || []).filter(f => f && f.key && f.label);
  if (!fields.length) return { ok: false, message: '缺字段表' };
  const students = opts.students || [];
  const items = (opts.items || []).filter(x => x && x.raw);
  if (!items.length) return { ok: true, results: [] };
  const kindName = opts.kind === 'profile' ? '学生信息表' : '周自评';
  const roster = students.map(s => ({ id: s.id, name: s.name, en: s.en_name || '' }));
  const fieldList = fields.map(f => ({ key: f.key, label: f.label }));
  /* 老师自存的模板（AI 解读后的结构化描述）。有模板时优先按模板的字段/顺序/叫法对应，
   * 没有就退回字段表的 label+aliases。 */
  const tpl = String(opts.template || '').trim();
  let system = '你是学生' + kindName + '的录入助手。给你若干条学生通过微信发来的' + kindName +
    '原文，以及一张字段表和班级花名册。对每条原文做两件事：' +
    '1) 字段抽取：严格按字段表的 label 理解原文，把每个字段对应的原文内容抠出来。' +
    '学生写法很随意（emoji 开头、▫️/数字编号、一行多冒号、口语化），要按语义对应，不要死抠冒号。' +
    '原文里确实没有的字段就留空字符串，绝不编造。保留学生原话，不要改写、不要总结。' +
    '2) 对应学生：根据发送者微信昵称和原文标题里的名字，对应到花名册里的学生。' +
    '微信昵称常带装饰（如「懵逼的张小明—Quinn6.17」「愉悦的李小红Sira3.14」），真名嵌在里面，' +
    '花名册可能有全名（如「李心茹」）而昵称只有部分（如「示例同学」）。不确定就给 null，不要硬猜。' +
    '只输出 JSON：{"results":[{"id":"原文id","studentId":"花名册id或null","fields":{"字段key":"值"},"note":"一句话说明对应依据或哪里没看懂"}]}';
  if (tpl) {
    system += '\n\n【重要】老师自己提供了这个' + kindName + '的模板，学生的原文是按这个模板发的：\n' + tpl +
      '\n请优先按模板里的字段名、别名、顺序去对应；模板里某个字段的说法和上面字段表不一样时，以模板的说法为准去理解原文。';
  }
  const results = [];
  const CHUNK = 5;
  for (let i = 0; i < items.length; i += CHUNK) {
    const chunk = items.slice(i, i + CHUNK);
    const user = '字段表：' + JSON.stringify(fieldList) +
      '\n花名册：' + JSON.stringify(roster) +
      '\n\n原文（共 ' + chunk.length + ' 条）：\n' + chunk.map(m =>
        '【' + m.id + '】发送者：' + (m.senderName || '') + '\n' + String(m.raw).slice(0, 3000)
      ).join('\n\n');
    const r = await ai.chatRaw(dsCfg, system, user, 4000);
    if (!r.ok) return { ok: false, code: r.code, message: r.message, results: results };
    const arr = Array.isArray(r.data && r.data.results) ? r.data.results : [];
    arr.forEach(x => {
      if (!x || !x.id) return;
      const f = {};
      fields.forEach(fd => { f[fd.key] = String((x.fields && x.fields[fd.key]) || '').trim(); });
      results.push({ id: String(x.id), studentId: x.studentId ? String(x.studentId) : null, fields: f, note: String(x.note || '') });
    });
  }
  return { ok: true, results: results };
}

/* 接龙 AI 复核：把整张接龙原文交给模型，让它独立抠一遍「谁接了、打了几个表情」，
 * 前端拿它和本地解析结果对比，报出漏人/多人/状态不符，防止录错。 */
async function verifyJielong(dsCfg, opts) {
  const raw = String(opts.raw || '');
  if (!raw) return { ok: false, message: '缺接龙原文' };
  const local = (opts.local || []).map(x => ({ name: String(x.name || ''), marks: +x.marks || 0 }));
  const roster = (opts.students || []).map(s => ({ id: s.id, name: s.name, en: s.en_name || '' }));
  let system = '你是班级作业接龙的复核助手。给你一段微信接龙原文（学生按格式接龙，名字后面打表情表示完成了作业，' +
    '表情个数代表完成了几项），以及本地程序已经解析出的名单和本地解析出的表情数。请独立从原文重新抠一遍名单：' +
    '1) 每个接龙的人叫什么（去掉表情、去掉序号，保留学生名字原样）；2) 打了几个表情。' +
    '注意：有些名字后面带英文昵称或日期（如「心茹 Sira 3.14」），名字取其中像人名的部分，不确定就原样保留。' +
    '本地解析可能有漏（表情变体没认出来）、可能有错（把非表情字符当成表情），你以原文为准，不要迁就本地结果。' +
    '只输出 JSON：{"results":[{"name":"学生名","marks":表情个数,"note":"和本地解析不一致时一句话说明"}]}';
  const hwTpl = String(opts.template || '').trim();
  if (hwTpl) {
    system += '\n\n【重要】老师自己提供了作业接龙的模板/格式说明，学生是按这个格式接龙的：\n' + hwTpl +
      '\n请按这个说明判断「怎样算完成一项、打了几个标记、本次一共几项作业」，不要套用默认的「一个表情=完成一项」规则。';
  }
  const user = '花名册（仅供理解名字，不必一一对应）：' + JSON.stringify(roster) +
    '\n本地解析结果：' + JSON.stringify(local) +
    '\n\n接龙原文：\n' + raw.slice(0, 6000);
  const r = await ai.chatRaw(dsCfg, system, user, 4000);
  if (!r.ok) return { ok: false, code: r.code, message: r.message };
  const arr = Array.isArray(r.data && r.data.results) ? r.data.results : [];
  const results = arr.filter(x => x && x.name).map(x => ({
    name: String(x.name).trim(),
    marks: Math.max(0, +x.marks || 0),
    note: String(x.note || '')
  }));
  return { ok: true, results: results };
}

/* 老师自存模板的 AI 解读：把老师贴的「周自评/信息表/接龙表」模板原文，
 * 解读成一段结构化描述（字段叫什么、顺序、别名；接龙则描述完成标记方式）。
 * 这段描述存到 db.myTemplates.<kind>.parsed，抓取核对时作为 prompt 上下文。 */
async function parseTemplate(dsCfg, kind, raw) {
  const text = String(raw || '').trim();
  if (!text) return { ok: false, message: '模板原文是空的' };
  let system = '';
  if (kind === 'homework') {
    system = '你是老师工作台的模板解读助手。老师给你一段他发给学生的「作业接龙表」模板原文（含格式说明、' +
      '完成标记方式、任务项怎么写）。请把它读明白，输出一段给另一个 AI 复核助手看的、直白的中文格式说明，' +
      '重点讲清楚：1) 学生接龙时名字怎么写、用什么标记表示「完成了一项作业」（表情？数字？文字「完成」？）；' +
      '2) 一次接龙表里有几项作业、怎么从原文看出任务项；3) 有没有什么特殊格式（序号、@、日期）。' +
      '只输出 JSON 本体（第一个字符是 {，最后一个字符是 }），格式为 {"summary":"一段 200 字以内的格式说明"}';
  } else {
    const kindName = kind === 'profile' ? '学生信息表' : '周自评';
    system = '你是老师工作台的模板解读助手。老师给你一张他发给学生的「' + kindName +
      '」模板原文（学生按这个模板填内容）。请把模板里的字段读出来，按顺序整理成字段清单，' +
      '每个字段一行，写清楚：字段叫什么、可能有几种叫法（别名）、是选填还是必填、期望填什么类型的内容。' +
      '只输出 JSON 本体（第一个字符是 {，最后一个字符是 }），格式为 {"summary":"按顺序的字段清单，每行一个字段，用「字段名（别名）：说明」的格式"}';
  }
  const user = '模板原文如下：\n\n' + text.slice(0, 6000);
  /* 模板解读使用推理型模型时，1200 token 可能被内部推理耗尽，留不下最终 JSON。 */
  const r = await ai.chatRaw(dsCfg, system, user, 4000, 60000);
  if (!r.ok) return { ok: false, code: r.code, message: r.message };
  const summary = String((r.data && r.data.summary) || '').trim();
  if (!summary) return { ok: false, message: 'AI 没解读出内容，换个更完整的模板原文再试' };
  return { ok: true, parsed: summary };
}

const PORT = process.env.PORT || 8848;
/* 网关模式下只监听回环/容器内网：这个进程不做登录，绕过网关直连就能伪造身份头 */
const HOST = process.env.HOST || '0.0.0.0';

/* ---------- 网关模式（GATEWAY_MODE=1） ----------
 * 前面挂了 Python 天关网关时，本服务只接受网关转来的请求：
 *   - 必须带 x-internal-token（网关和本服务共享的口令），否则 401；
 *   - 身份从 x-tianguan-* 头读，姓名是 URL 编码的。
 * 不开启时行为完全不变，老的 8848 单进程部署照样能跑。 */
const GATEWAY_MODE = process.env.GATEWAY_MODE === '1';
const INTERNAL_TOKEN = process.env.INTERNAL_TOKEN || '';

function gatewayGate(req) {
  if (!GATEWAY_MODE) return null;
  if (INTERNAL_TOKEN && req.headers['x-internal-token'] !== INTERNAL_TOKEN) {
    return { error: 'UNAUTHENTICATED', message: '请通过工作台入口访问。' };
  }
  if (req.headers['x-tianguan-sub']) {
    let name = req.headers['x-tianguan-name'] || '';
    try { name = decodeURIComponent(name); } catch (e) { /* 保持原样 */ }
    req.tianguan = {
      subject: String(req.headers['x-tianguan-sub']),
      issuer: String(req.headers['x-tianguan-issuer'] || ''),
      name: name,
      actor: String(req.headers['x-tianguan-actor'] || '')
    };
  }
  return null;
}
/* 启动横幅：部署环境出问题时能一眼看出端口/时区/工作目录对不对 */
console.log('[boot] node=' + process.version + ' PORT=' + PORT + ' TZ=' + process.env.TZ + ' cwd=' + process.cwd());
const ROOT = __dirname;

/* 课堂展示反馈单模板（docxtemplater 占位符版）。惰性加载：
 * 模板或依赖缺失时导出接口返回 503，不拖垮 ASR / 分析。 */
let TPL_BUF = null;
let TPL_ERR = '';
try {
  TPL_BUF = fs.readFileSync(path.join(ROOT, 'templates', 'show-feedback-level.docx'));
} catch (e) { TPL_ERR = '反馈单模板没找到'; }
try {
  require('pizzip');
  require('docxtemplater');
} catch (e) { TPL_ERR = '导出依赖没装好：' + String(e && e.message || e); }

/* 白名单：只有这些路径能被浏览器取到 */
const STATIC = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/manifest.json': 'manifest.json',
  '/sw.js': 'sw.js',
  '/icons/icon-192.png': 'icons/icon-192.png',
  '/icons/icon-512.png': 'icons/icon-512.png',
  '/icons/icon-maskable-512.png': 'icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png': 'icons/apple-touch-icon.png'
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

/* 启动时读进内存：部署会重启进程，所以改完页面重新发布即可生效 */
const cache = {};
const gzipCache = {};
function loadStatic() {
  Object.keys(STATIC).forEach(function (u) {
    try {
      cache[u] = fs.readFileSync(path.join(ROOT, STATIC[u]));
    } catch (e) {
      cache[u] = null;
    }
  });
}
loadStatic();

/* 预压缩 + ETag，只算一次；文件名变了（重新构建）就重新算 */
function buildGzipCache() {
  const crypto = require('crypto');
  const zlib = require('zlib');
  Object.keys(cache).forEach(function (u) {
    const buf = cache[u];
    if (!buf) { delete gzipCache[u]; return; }
    const etag = '"' + crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16) + '"';
    let packed = null;
    if (buf.length > 2048) {
      try { packed = zlib.gzipSync(buf, { level: 9 }); } catch (e) { packed = null; }
    }
    gzipCache[u] = packed ? { buffer: packed, etag: etag } : { buffer: buf, etag: etag, plain: true };
  });
}
buildGzipCache();

/* ---------- 页面自更新（本地版专用） ----------
 * 老师电脑上装的是解压包，页面是打进去的；网页一改就重发 54MB 安装包不现实。
 * 这里启动时去线上取一次页面：构建号不同就换掉（内存 + 本机文件），
 * 取不到（断网 / 被墙）就继续用本机那份，不影响使用。
 * 只换页面，不换 server.js / lib —— 后端逻辑变了仍然要发新包。
 *
 * 2026-11-29 容器化部署：镜像里的页面就是这份代码的页面，不该再被外部站点覆盖。
 * 设 CICI_PAGE_SYNC=0 关掉这条路径（生产容器默认关），本地解压包仍可开。 */
const PAGE_SYNC_ON = process.env.CICI_PAGE_SYNC !== '0';
const PAGE_URL = process.env.CICI_PAGE_URL || (cfg && cfg.pageUrl) ||
  'https://xinghe-workbench-20448.app.workbuddy.host/?sharecode=JTJCEA3UE7';

let pageState = { at: 0, ok: false, build: '', updatedAt: 0, count: 0, error: '' };

function localPageBuild() {
  const buf = cache['/index.html'];
  return buf ? pageSync.buildOf(buf.toString('utf8')) : '';
}

async function syncPage() {
  const local = localPageBuild();
  const r = await pageSync.fetchText(PAGE_URL, 15000);
  if (!r.ok) {
    pageState = Object.assign({}, pageState, { at: Date.now(), ok: false, build: local, error: r.error || '' });
    return pageState;
  }
  const remote = pageSync.buildOf(r.text);
  if (!remote) {
    /* 线上那份没写构建号（老版本部署的），不敢拿它覆盖本机 —— 可能是更旧的页面 */
    pageState = Object.assign({}, pageState, { at: Date.now(), ok: false, build: local, error: '线上页面没有构建号' });
    return pageState;
  }
  /* 构建号是 YYYYMMDD.HHmm，能直接比大小：只往新的换，绝不回退 */
  if (remote <= local) {
    pageState = Object.assign({}, pageState, { at: Date.now(), ok: true, build: local, error: '' });
    return pageState;
  }
  cache['/index.html'] = Buffer.from(r.text, 'utf8');
  buildGzipCache();
  try {
    fs.writeFileSync(path.join(ROOT, 'index.html'), r.text);
  } catch (e) {
    /* 装到只读目录时会失败；内存里已经是新的了，重启会退回旧版，不致命 */
  }
  pageState = { at: Date.now(), ok: true, build: remote, updatedAt: Date.now(), count: pageState.count + 1, error: '' };
  console.log('[page] 已同步线上页面：' + local + ' → ' + remote);
  return pageState;
}

/* 启动 2 秒后查一次（别跟首屏抢网络），之后每 30 分钟一次 */
if (PAGE_SYNC_ON) {
  setTimeout(function () { syncPage(); }, 2000);
  setInterval(function () { syncPage(); }, 30 * 60 * 1000);
} else {
  pageState = Object.assign({}, pageState, { ok: true, build: localPageBuild(), error: '页面同步已关闭（CICI_PAGE_SYNC=0）' });
}

/* ---------- 接口限流 ----------
 * 页面里那个 tk_ 口令是「门闩」不是安全边界（前端代码谁都能看），
 * 所以它挡不住有人拿去刷转写接口 —— ASR 按量计费，刷的是真金白银。
 * 这里按真实客户端 IP 做 60 秒窗口限流：
 *   /asr         每分钟 60 次   正常一次转写最多 24 段（40 分钟音频、3 段并发）
 *   /asr/status  每分钟 300 次  每段要轮询若干次
 * 阈值留足余量，只有明显异常的机器频率会被挡，正常老师碰不到。
 */
const RL_WINDOW = 60 * 1000;
const RL_LIMITS = { '/asr': 60, '/asr/status': 300 };
const rlBuckets = new Map();          /* key -> { ts, n } */

function clientIp(req) {
  /* nginx 用 $remote_addr 强制覆盖 X-Real-IP，客户端自己带的会被冲掉，可以信 */
  const real = String(req.headers['x-real-ip'] || '').trim();
  if (real) return real;
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (xff) return xff;
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function rateLimited(req, url) {
  const limit = RL_LIMITS[url];
  if (!limit) return false;
  const key = clientIp(req) + '|' + url;
  const now = Date.now();
  let b = rlBuckets.get(key);
  if (!b || now - b.ts >= RL_WINDOW) {
    b = { ts: now, n: 1 };
    rlBuckets.set(key, b);
    /* 桶只增不减会一直涨内存：攒到一定量顺手扫掉过期的 */
    if (rlBuckets.size > 5000) {
      for (const [k, v] of rlBuckets) {
        if (now - v.ts >= RL_WINDOW) rlBuckets.delete(k);
      }
    }
    return false;
  }
  b.n += 1;
  return b.n > limit;
}

function sendJSON(res, status, obj, origin) {
  const body = JSON.stringify(obj);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  };
  if (origin && cfg.originAllowed(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  res.writeHead(status, headers);
  res.end(body);
}

/* 把腾讯云的错误码翻译成老师看得懂的话 */
function humanError(code, message) {
  if (!code) return message || '识别失败';
  if (code.indexOf('AuthFailure') === 0) return '密钥无效或权限不够，检查一下密钥和 QcloudASRFullAccess 策略';
  if (code === 'FailedOperation.ServiceNotOpened') return '语音识别服务还没开通，先去控制台点一下「立即开通」';
  if (code === 'RequestLimitExceeded') return '调用太频繁，等几秒再试';
  if (code === 'FailedOperation.TaskFailed') return '这段音频没识别出来，可能是没声音或太小';
  if (code === 'Timeout' || code === 'NetworkError') return '连不上腾讯云，检查网络后重试';
  if (code === 'StillRunning') return '识别还在跑，稍等几秒再试';
  return (message || code);
}

function readBody(req, limit) {
  return new Promise(function (resolve) {
    let size = 0;
    const chunks = [];
    req.on('data', function (c) {
      size += c.length;
      if (size > limit) {
        req.destroy();
        resolve({ ok: false, code: 'TooLarge', message: '这段录音太长了，请分段录' });
        return;
      }
      chunks.push(c);
    });
    req.on('end', function () { resolve({ ok: true, buf: Buffer.concat(chunks) }); });
    req.on('error', function (e) {
      resolve({ ok: false, code: 'BadRequest', message: String(e && e.message || e) });
    });
  });
}

const server = http.createServer(async function (req, res) {
  if (process.env.LOG_REQ === '1') console.log('[req] ' + req.method + ' ' + req.url);
  const origin = req.headers.origin || '';
  const url = (req.url || '/').split('?')[0];

  /* 网关模式：非网关转来的请求直接拒掉，连静态页也不给 */
  const gateDenied = gatewayGate(req);
  if (gateDenied) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(gateDenied));
    return;
  }

  if (req.method === 'OPTIONS') {
    const h = {
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type, x-asr-token',
      'Access-Control-Max-Age': '86400'
    };
    if (cfg.originAllowed(origin)) {
      h['Access-Control-Allow-Origin'] = origin;
      h['Vary'] = 'Origin';
    }
    res.writeHead(204, h);
    res.end();
    return;
  }

  if (url === '/health') {
    sendJSON(res, 200, {
      ok: true, service: 'cici-workbench', region: cfg.region,
      feedbackExport: !TPL_ERR,
      clawbot: remind.clawbotReady(),
      remind: remind.stats(),
      pageBuild: pageState.build || localPageBuild()
    }, origin);
    return;
  }

  /* 页面同步状态：想知道「本机这份是不是线上最新的」就访问这个 */
  if (req.method === 'GET' && url === '/page-version') {
    sendJSON(res, 200, {
      ok: true,
      build: pageState.build || localPageBuild(),
      lastCheckAt: pageState.at,
      lastUpdateAt: pageState.updatedAt,
      updateCount: pageState.count,
      error: pageState.error,
      source: PAGE_URL
    }, origin);
    return;
  }

  /* ---------- 外部唤醒（GET，给 cron / 心跳服务用） ----------
   * 这个应用跑在会被回收的容器里：没人访问就没有进程，进程内的定时器也就不会
   * 在 06:00 触发（2026-11-26 事故）。由外部每 5 分钟叫一次，醒来立刻按当天
   * 的时间点补一遍：每日汇总 / 任务前提醒 / 每日收尾。重复调用是安全的，
   * 发过的靠 lastSentDate / lastWrapDate / fired 去重。 */
  if (req.method === 'GET' && url === '/api/remind/tick') {
    const q = new URLSearchParams((req.url || '').split('?')[1] || '');
    if (String(q.get('token') || '') !== remind.tickToken()) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('forbidden');
      return;
    }
    try {
      const out = await remind.runDue(String(q.get('force') || '') === '1');
      sendJSON(res, 200, { ok: true, at: new Date().toISOString(), out: out }, origin);
    } catch (e) {
      sendJSON(res, 500, { ok: false, error: String((e && e.message) || e) }, origin);
    }
    return;
  }

  /* ---------- ClawBot 绑定二维码（GET，给 <img> 用，不能带鉴权头） ----------
   * key 是服务端生成的 16 位随机串，猜不到；图片本身不含敏感信息。 */
  if (req.method === 'GET' && url === '/api/clawbot/qr') {
    const q = new URLSearchParams((req.url || '').split('?')[1] || '');
    try {
      const img = await remind.clawbotQr(String(q.get('key') || ''));
      const h = {
        'Content-Type': img.type,
        'Content-Length': img.buffer.length,
        'Cache-Control': 'no-store'
      };
      if (cfg.originAllowed(origin)) {
        h['Access-Control-Allow-Origin'] = origin;
        h['Vary'] = 'Origin';
      }
      res.writeHead(200, h);
      res.end(img.buffer);
    } catch (e) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(String((e && e.message) || e));
    }
    return;
  }

  /* ---------- 微信对话入站（POST，只给 clawbot 服务调用） ----------
   * 和浏览器接口分开鉴权：调用方是服务器，没有 Origin，也不该带页面令牌。
   * 默认立刻回 202，真正的模型调用和回复放到后台跑，避免卡住 clawbot 的长轮询。
   * 排障时可以加 ?sync=1 同步等结果。 */
  if (req.method === 'POST' && url === '/api/wechat/inbound') {
    const want = String(process.env.WECHAT_INBOUND_TOKEN || '');
    if (!want) {
      sendJSON(res, 503, { ok: false, message: '还没配置 WECHAT_INBOUND_TOKEN' }, null);
      return;
    }
    if (String(req.headers['x-inbound-token'] || '') !== want) {
      sendJSON(res, 401, { ok: false, message: '令牌不对' }, null);
      return;
    }
    let ib = null;
    try {
      const raw = await readBody(req, 64 * 1024);
      if (!raw.ok) { sendJSON(res, 413, { ok: false, message: raw.message }, null); return; }
      ib = JSON.parse(raw.buf.toString('utf8') || '{}');
    } catch (e) {
      sendJSON(res, 400, { ok: false, message: '请求体不是 JSON' }, null);
      return;
    }
    const q = new URLSearchParams((req.url || '').split('?')[1] || '');
    const sync = String(q.get('sync') || '') === '1';
    const job = wechatInbound.handle({
      teacherId: String(ib.teacherId || ''),
      text: String(ib.text || ''),
      messageId: String(ib.messageId || '')
    }).catch(function (e) {
      console.error('[wechat-inbound] 处理失败：' + String((e && e.message) || e));
      return { ok: false, error: String((e && e.message) || e) };
    });
    if (sync) {
      const out = await job;
      sendJSON(res, 200, out, null);
    } else {
      sendJSON(res, 202, { ok: true, accepted: true }, null);
    }
    return;
  }

  /* ---------- 静态页 ---------- */
  if (req.method === 'GET' && STATIC[url]) {
    const buf = cache[url];
    if (!buf) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(STATIC[url] + ' 没打进来');
      return;
    }
    const ext = path.extname(STATIC[url]).toLowerCase();
    const gz = gzipCache[url];
    /* 单文件页面 1.1MB，不压缩 + no-cache 每次都完整重传，手机上是主要卡顿来源。
     * 这里做两件事：支持 gzip（约省 80%），以及 ETag 让二次打开直接 304。 */
    const etag = gz ? gz.etag : ('"' + buf.length + '"');
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { 'ETag': etag, 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    /* 只有真的压缩过（buffer 换了）才加 Content-Encoding，小文件原样发 */
    const useGzip = gz && gz.buffer !== buf && /\bgzip\b/.test(acceptEnc);
    const body = useGzip ? gz.buffer : buf;
    const head = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
      'ETag': etag
    };
    if (useGzip) {
      head['Content-Encoding'] = 'gzip';
      head['Vary'] = 'Accept-Encoding';
    }
    res.writeHead(200, head);
    res.end(body);
    return;
  }

  /* ---------- 语音转写 ---------- */
  if (url !== '/asr' && url !== '/asr/status' && url !== '/analyze' && url !== '/export/feedback' && url !== '/ai' && url !== '/ai/vision' && url !== '/ai/file' && url !== '/api/wechat' && url !== '/api/remind' && url !== '/api/clawbot' && url !== '/api/template/parse') {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('没有这个页面');
    return;
  }

  if (req.method !== 'POST') {
    sendJSON(res, 405, { ok: false, message: '只接受 POST' }, origin);
    return;
  }
  if (origin && !cfg.originAllowed(origin)) {
    sendJSON(res, 403, { ok: false, message: '不允许的来源' }, origin);
    return;
  }
  if (rateLimited(req, url)) {
    sendJSON(res, 429, { ok: false, code: 'TooMany', message: '请求太频繁，等一分钟再试' }, origin);
    return;
  }
  if (String(req.headers['x-asr-token'] || '') !== cfg.token) {
    sendJSON(res, 401, { ok: false, message: '令牌不对' }, origin);
    return;
  }

  /* 没配密钥就直说人话。否则腾讯云会回 AuthFailure.SignatureFailure，
   * 老师看到「签名失败」根本不知道是要填密钥。 */
  if ((url === '/asr' || url === '/asr/status') && (!cfg.secretId || !cfg.secretKey)) {
    sendJSON(res, 503, {
      ok: false, code: 'NoKey',
      message: '还没配语音识别密钥。打开 lib 文件夹，把 config.example.local.js 复制成 config.local.js 填好（见《安装说明.md》第三节）。不配也完全能用，手动打字录入就行。'
    }, origin);
    return;
  }
  /* DeepSeek 没配时同理：AI 精修走不通，但规则判档照常 */
  if ((url === '/ai' || url === '/analyze' || url === '/api/template/parse') && !cfg.deepseek.apiKey) {
    sendJSON(res, 503, {
      ok: false, code: 'NoKey',
      message: '还没配 AI 精修密钥，系统会用规则判档（照样能打分）。想开 AI 精修见《安装说明.md》第三节。'
    }, origin);
    return;
  }
  /* 视觉模型没配：发图片不可用，但粘贴文字照常 */
  if (url === '/ai/vision' && !cfg.vision.apiKey) {
    sendJSON(res, 503, {
      ok: false, code: 'NoVisionKey',
      message: '还没配视觉模型密钥。打开 lib 文件夹，把 config.example.local.js 复制成 config.local.js，填上 visionKey（通义千问，阿里云百炼申请）即可用「发图片」识别表格。'
    }, origin);
    return;
  }

  /* /ai/file 收的是 base64 文件，单独放大上限（20MB 原文件 ≈ 27MB base64）；
   * 其它请求保持原上限（音频 + 2MB 余量）。 */
  const bodyLimit = url === '/ai/file'
    ? 30 * 1024 * 1024
    : (cfg.maxAudioBytes + 2 * 1024 * 1024);
  const body = await readBody(req, bodyLimit);
  if (!body.ok) {
    sendJSON(res, 413, { ok: false, code: body.code, message: body.message }, origin);
    return;
  }

  let payload = null;
  try { payload = JSON.parse(body.buf.toString('utf8') || '{}'); } catch (e) { payload = null; }
  if (!payload) {
    sendJSON(res, 400, { ok: false, message: '请求体不是 JSON' }, origin);
    return;
  }

  /* ---------- 每日微信提醒（服务端定时） ----------
   * 一个端点 + action 分发：register / status / sync / preview / test / unbind。
   * 鉴权和 /asr 相同；老师之间用各自 App 生成的 deviceKey 隔离。 */
  if (url === '/api/remind') {
    let out = null;
    try {
      out = await remind.handle(String(payload.action || 'status'), payload);
    } catch (e) {
      out = { ok: false, message: '提醒服务出错：' + String(e && e.message || e) };
    }
    sendJSON(res, 200, out, origin);
    return;
  }

  /* ---------- ClawBot 绑定代理（前端不碰服务器密钥） ----------
   * action: bind / bindstatus / state；teacherId 就是 deviceKey。 */
  if (url === '/api/clawbot') {
    let out = null;
    try {
      out = await remind.clawbotProxy(String(payload.action || ''), payload);
    } catch (e) {
      out = { ok: false, message: 'ClawBot 代理出错：' + String((e && e.message) || e) };
    }
    sendJSON(res, 200, out, origin);
    return;
  }

  /* ---------- 本机微信微信数据（只读）：接龙/周自评批量导入的数据源 ----------
   * 一个 POST 端点 + action 分发，鉴权与 /analyze 相同。
   * 学生库不在这层碰：这里只回微信侧的结构化数据，匹配和落库都在前端。 */
  if (url === '/api/wechat') {
    const action = String(payload.action || '');
    let out = null;
    try {
      if (action === 'status') {
        const st = await wechat.authStatus();
        out = { ok: true, wechat: st };
        if (st.authorized) {
          const acc = await wechat.accounts();
          out.accounts = acc.ok ? acc.items : [];
        }
      } else if (action === 'login') {
        out = await wechat.loginStart();
      } else if (action === 'accounts') {
        out = await wechat.accounts();
      } else if (action === 'conversations') {
        if (!payload.accountId) out = { ok: false, message: '缺 accountId' };
        else out = await wechat.conversations(String(payload.accountId));
      } else if (action === 'jielong') {
        if (!payload.accountId || !payload.conversation) out = { ok: false, message: '缺 accountId 或 conversation' };
        else out = await wechat.pullJielong(String(payload.accountId), String(payload.conversation), Number(payload.hours) || 48);
      } else if (action === 'weekly') {
        if (payload.conversation) {
          if (!payload.accountId) out = { ok: false, message: '缺 accountId' };
          else out = await wechat.pullWeekly(String(payload.accountId), String(payload.conversation), Number(payload.hours) || 168);
        } else {
          if (!payload.accountId) out = { ok: false, message: '缺 accountId' };
          else out = await wechat.pullWeeklyDirect(String(payload.accountId), Number(payload.hours) || 168);
        }
      } else if (action === 'profile') {
        if (!payload.accountId) out = { ok: false, message: '缺 accountId' };
        else out = await wechat.pullProfileDirect(String(payload.accountId), Number(payload.hours) || 168);
      } else if (action === 'chatContacts') {
        /* 微信私聊联系人列表（收件箱缓存聚合），给问 AI 对应学生用 */
        if (!payload.accountId) out = { ok: false, message: '缺 accountId' };
        else out = await wechat.listChatContacts(String(payload.accountId));
      } else if (action === 'chatSearch') {
        /* 搜聊天原文：contact + hours + keyword，只在本地版可用 */
        if (!payload.accountId) out = { ok: false, message: '缺 accountId' };
        else out = await wechat.searchChatHistory(String(payload.accountId), {
          contact: payload.contact, keyword: payload.keyword,
          hours: Number(payload.hours) || 0, limit: Number(payload.limit) || 0
        });
      } else if (action === 'refine') {
        /* AI 精修：把原文 + 字段表 + 花名册交给模型，按字段抠值 + 对应学生 */
        if (String(payload.kind || '') === 'jielong') {
          out = await verifyJielong(cfg.deepseek, {
            raw: payload.raw,
            local: Array.isArray(payload.local) ? payload.local : [],
            students: Array.isArray(payload.students) ? payload.students : [],
            template: payload.template || ''
          });
        } else out = await refineItems(cfg.deepseek, {
          kind: String(payload.kind || 'weekly'),
          fields: Array.isArray(payload.fields) ? payload.fields : [],
          students: Array.isArray(payload.students) ? payload.students : [],
          items: Array.isArray(payload.items) ? payload.items : [],
          template: payload.template || ''
        });
      } else {
        out = { ok: false, message: '未知 action：' + action };
      }
    } catch (e) {
      out = { ok: false, code: 'WechatFail', message: '微信数据拉取失败：' + String(e && e.message || e) };
    }
    sendJSON(res, 200, out, origin);
    return;
  }

  /* 老师自存模板解读：把老师贴的周自评/信息表/接龙表模板原文交给模型，
   * 解读成结构化描述，前端存进 db.myTemplates 供抓取核对时当上下文。 */
  if (url === '/api/template/parse') {
    const kind = String(payload.kind || '');
    if (kind !== 'weekly' && kind !== 'profile' && kind !== 'homework') {
      sendJSON(res, 400, { ok: false, message: '模板类型不对' }, origin);
      return;
    }
    const out = await parseTemplate(cfg.deepseek, kind, payload.raw);
    sendJSON(res, 200, out, origin);
    return;
  }

  /* 大模型精修：把老师原话交给模型，读出档位和细节 */
  if (url === '/analyze') {
    const r = await llm.analyze(
      cfg.deepseek,
      String(payload.text || ''),
      Array.isArray(payload.students) ? payload.students : [],
      payload.rubric || {},
      String(payload.groupName || '')
    );
    if (!r.ok) {
      sendJSON(res, 200, { ok: false, code: r.code, message: r.message }, origin);
      return;
    }
    sendJSON(res, 200, { ok: true, data: r.data, usage: r.usage }, origin);
    return;
  }

  /* 视觉识别：前端把图片转 base64 发来，可附带老师的识别要求。
   * 这里只负责「看图识字」，不碰业务数据；识别出的文字由前端交回 DeepSeek 走现有流程。 */
  if (url === '/ai/vision') {
    const img = String(payload.image || '').replace(/^data:image\/[a-z]+;base64,/, '');
    if (!img) {
      sendJSON(res, 400, { ok: false, message: '没有图片内容' }, origin);
      return;
    }
    if (img.length > 6 * 1024 * 1024) {
      sendJSON(res, 413, { ok: false, message: '图片太大，压缩一下再发' }, origin);
      return;
    }
    const mime = String(payload.mime || 'image/png');
    const prompt = String(payload.prompt || '').slice(0, 4000);
    const r = await ai.readImage(cfg.vision, img, mime, prompt);
    if (!r.ok) {
      sendJSON(res, 200, { ok: false, code: 'Vision', message: r.message }, origin);
      return;
    }
    sendJSON(res, 200, { ok: true, text: r.text }, origin);
    return;
  }

  /* 文件解析（Excel/Word/CSV/TXT/MD）：前端把文件转 base64 发来，这里解析成文字。
   * 和 /ai/vision 一样，只负责「读出文字」，不碰业务数据；文字交回前端走现有 AI 流程。 */
  if (url === '/ai/file') {
    const b64 = String(payload.file || '').replace(/^data:[^;]+;base64,/, '');
    const fname = String(payload.name || '');
    if (!b64) {
      sendJSON(res, 400, { ok: false, message: '没有文件内容' }, origin);
      return;
    }
    if (b64.length > 27 * 1024 * 1024) {
      sendJSON(res, 413, { ok: false, message: '文件太大（超过 20MB），精简一下再发' }, origin);
      return;
    }
    const r = fileParse.parseFile(b64, fname);
    if (!r.ok) {
      sendJSON(res, 200, { ok: false, code: 'FileParse', message: r.message }, origin);
      return;
    }
    /* 文字太长会撑爆后面的 AI 对话（上限 4 万字），这里截断并提示 */
    let text = r.text;
    let truncated = false;
    if (text.length > 20000) { text = text.slice(0, 20000); truncated = true; }
    sendJSON(res, 200, { ok: true, text: text, truncated: truncated }, origin);
    return;
  }

  /* AI 对话（工具调用）：服务端只转发给模型，不读写任何业务数据。
   * 工具由前端执行，写操作必须老师在界面上确认后才落库。 */
  if (url === '/ai') {
    const msgs = Array.isArray(payload.messages) ? payload.messages : [];
    const tools = Array.isArray(payload.tools) ? payload.tools : [];
    if (!msgs.length) {
      sendJSON(res, 400, { ok: false, message: '没有对话内容' }, origin);
      return;
    }
    if (msgs.length > 40) {
      sendJSON(res, 400, { ok: false, message: '这轮对话太长了，开个新会话再问' }, origin);
      return;
    }
    let chars = 0;
    for (let i = 0; i < msgs.length; i++) chars += String(msgs[i] && msgs[i].content || '').length;
    if (chars > 40000) {
      sendJSON(res, 413, { ok: false, message: '这一轮内容太多，精简一下再发' }, origin);
      return;
    }
    const r = await ai.chat(cfg.deepseek, msgs, tools.slice(0, 24));
    if (!r.ok) {
      sendJSON(res, 200, { ok: false, code: r.code, message: r.message }, origin);
      return;
    }
    sendJSON(res, 200, { ok: true, message: r.message, usage: r.usage, finish: r.finish }, origin);
    return;
  }

  /* 课堂展示反馈单导出：拿模板渲染出 docx。学生数据只进内存渲染，不落盘、不打日志。 */
  if (url === '/export/feedback') {
    if (TPL_ERR || !TPL_BUF) {
      sendJSON(res, 503, { ok: false, code: 'NoTemplate', message: TPL_ERR || '模板没准备好' }, origin);
      return;
    }
    const members = Array.isArray(payload.members) ? payload.members : [];
    if (members.length > 5) {
      sendJSON(res, 422, { ok: false, code: 'TooManyMembers', message: '反馈单最多 5 人，这一组请先拆组再导出' }, origin);
      return;
    }
    const PizZip = require('pizzip');
    const Docxtemplater = require('docxtemplater');
    const TIER = { A: 'A 优', B: 'B 良', C: 'C 合格', F: 'F 不合格' };
    const tier = v => (TIER[String(v || '').toUpperCase()] || '');
    /* 拼非空字段；全空返回 '' */
    const joinNZ = arr => arr.filter(function (x) { return x && String(x).trim(); })
      .map(function (x) { return String(x).trim(); }).join('；');
    const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n || 200);

    const data = {
      class_name: str(payload.className, 60),
      lesson_topic: str(payload.lessonTopic, 120),
      assessment_no: payload.assessmentNo != null && Number(payload.assessmentNo) >= 1
        ? String(Number(payload.assessmentNo)) : '',
      group_name: str(payload.groupName, 60),
      teacher_name: str(payload.teacherName, 40),
      group_highlight: str(payload.groupEval && payload.groupEval.highlight, 400),
      group_issue: str(payload.groupEval && payload.groupEval.issue, 400),
      year: '', month: '', day: ''
    };
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(payload.date || ''));
    if (dm) { data.year = dm[1]; data.month = dm[2]; data.day = dm[3]; }

    for (let i = 0; i < 5; i++) {
      const mem = members[i] || null;
      const m = 'm' + (i + 1), dn = 'd' + (i + 1);
      if (!mem) {
        /* 没那么多人：整行留空（nullGetter 也会兜底） */
        data[m + '_name'] = data[m + '_script'] = data[m + '_fluency'] = '';
        data[m + '_english'] = data[m + '_stage'] = data[m + '_overall'] = data[m + '_remark'] = '';
        data[dn + '_name'] = data[dn + '_pron'] = data[dn + '_sound'] = '';
        data[dn + '_intonation_rhythm'] = data[dn + '_stage'] = '';
        continue;
      }
      const sc = mem.scores || {};
      const dt = mem.details || {};
      /* 语法准确度：模板没有单独的列，并入备注末尾，不加前缀 */
      const remark = joinNZ([str(mem.remarks), str(dt.grammar)]);
      data[m + '_name'] = str(mem.name, 40);
      data[m + '_script'] = tier(sc.script);
      data[m + '_fluency'] = tier(sc.fluency);
      data[m + '_english'] = tier(sc.english);
      data[m + '_stage'] = tier(sc.stage);
      data[m + '_overall'] = tier(sc.overall);
      data[m + '_remark'] = remark;
      data[dn + '_name'] = str(mem.name, 40);
      data[dn + '_pron'] = str(dt.pron);
      data[dn + '_sound'] = str(dt.sound);
      data[dn + '_intonation_rhythm'] = joinNZ([str(dt.intonation), str(dt.rhythm)]);
      data[dn + '_stage'] = str(dt.stage);
    }

    try {
      const zip = new PizZip(TPL_BUF);
      const doc = new Docxtemplater(zip, {
        paragraphLoop: true, linebreaks: true,
        nullGetter: function () { return ''; }
      });
      doc.render(data);
      const out = doc.getZip().generate({ type: 'nodebuffer' });
      /* 文件名：星一课堂展示反馈单_班级_组名_日期.docx（ASCII 兜底 + RFC5987 中文） */
      const safe = s => String(s || '').replace(/[\r\n<>:"/\\|?*]/g, '').trim() || '-';
      const cn = '星一课堂展示反馈单_' + safe(data.class_name) + '_' + safe(data.group_name) + '_' + safe(payload.date) + '.docx';
      const ascii = 'feedback_' + Date.now() + '.docx';
      const hdr = {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Length': out.length,
        'Cache-Control': 'no-store',
        'Content-Disposition': 'attachment; filename="' + ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(cn).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
      };
      if (origin && cfg.originAllowed(origin)) {
        hdr['Access-Control-Allow-Origin'] = origin;
        hdr['Vary'] = 'Origin';
      }
      res.writeHead(200, hdr);
      res.end(out);
    } catch (e) {
      sendJSON(res, 500, { ok: false, code: 'RenderFail', message: '渲染反馈单失败：' + String(e && e.message || e) }, origin);
    }
    return;
  }

  if (url === '/asr/status') {
    const st = await asr.describeTaskStatus({
      secretId: cfg.secretId, secretKey: cfg.secretKey, region: cfg.region,
      taskId: Number(payload.taskId)
    });
    if (!st.ok) {
      sendJSON(res, 502, { ok: false, code: st.code, message: humanError(st.code, st.message) }, origin);
      return;
    }
    sendJSON(res, 200, {
      ok: st.status === 2,
      status: st.status,
      text: st.cleanText,
      durationSec: st.audioDuration,
      code: st.status === 3 ? 'TaskFailed' : (st.status === 2 ? '' : 'StillRunning'),
      message: st.status === 3 ? humanError('TaskFailed', st.errorMsg) : ''
    }, origin);
    return;
  }

  const b64 = String(payload.audio || '');
  if (!b64) {
    sendJSON(res, 400, { ok: false, message: '没有音频数据' }, origin);
    return;
  }
  let audio = null;
  try { audio = Buffer.from(b64, 'base64'); } catch (e) { audio = null; }
  if (!audio || !audio.length) {
    sendJSON(res, 400, { ok: false, message: '音频数据解不开' }, origin);
    return;
  }
  if (audio.length > cfg.maxAudioBytes) {
    sendJSON(res, 413, { ok: false, code: 'TooLong', message: '这一段太大了，请分段' }, origin);
    return;
  }

  const r = await asr.waitTask({
    secretId: cfg.secretId, secretKey: cfg.secretKey, region: cfg.region,
    audio: audio,
    engine: String(payload.engine || '16k_zh'),
    hotwords: payload.hotwords ? String(payload.hotwords) : '',
    speakers: !!payload.speakers,
    maxWait: cfg.maxWait
  });

  if (!r.ok) {
    sendJSON(res, 502, {
      ok: false, code: r.code, taskId: r.taskId || null,
      message: humanError(r.code, r.message)
    }, origin);
    return;
  }

  sendJSON(res, 200, {
    ok: true,
    text: r.text,
    rawText: r.rawText || '',
    durationSec: r.durationSec || 0,
    taskId: r.taskId
  }, origin);
});

server.on('error', function (e) {
  console.error('[boot] 监听失败 ' + HOST + ':' + PORT + ' -> ' + ((e && e.code) || '') + ' ' + ((e && e.message) || e));
  process.exit(1);
});

server.listen(PORT, HOST, function () {
  console.log('cici-workbench listening on ' + HOST + ':' + PORT + ' (node ' + process.version + ')');
  /* 提醒定时器只在云端跑：三端共用云端一份状态、一个定时器（2026-11-26）。
   * 本地安装包由 run-server.cmd 设 CICI_SCHEDULER=0 关掉，否则老师电脑上会
   * 按自己那份（空的或旧的）remind.json 再算再发一遍，状态和行为对不上。
   * 线上托管环境不设这个变量，行为不变。 */
  if (process.env.CICI_SCHEDULER === '0') {
    console.log('[remind] 本地模式：定时器已关闭，提醒由云端统一发送');
  } else {
    try { remind.startScheduler(); } catch (e) {
      console.error('提醒定时器启动失败：' + String(e && e.message || e));
    }
  }
  /* 认证容器保温：云端 signin 是冷启动容器，闲置几分钟后头一两次请求必 502
   * （实测第 3 次才恢复）。每 3 分钟叫一次，老师登录时它就是热的。
   * 只在托管环境跑（平台会注入 PORT），本地不打扰线上。 */
  if (process.env.CICI_KEEPAUTH !== '0' && process.env.PORT) {
    var keepKey = '';
    try {
      var cloudSrc = fs.readFileSync(path.join(ROOT, 'src/data/10-cloud.js'), 'utf8');
      keepKey = (cloudSrc.match(/wbpk_[A-Za-z0-9_]+/) || [''])[0];
    } catch (e) { keepKey = ''; }
    if (keepKey) {
      var keepBase = process.env.CICI_BASE || 'https://xinghe-workbench-20448.app.workbuddy.host';
      var keepShare = process.env.CICI_SHARECODE || 'JTJCEA3UE7';
      var warmAuth = function () {
        var u = keepBase + '/.cloud/auth/v1/signin?sharecode=' + keepShare;
        fetch(u, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-wb-webapp-access-key': keepKey },
          body: JSON.stringify({ username: '+86 10000000000', password: 'keepalive' })
        }).then(function (r) {
          if (process.env.LOG_REQ === '1') console.log('[keepauth] ' + r.status);
        }).catch(function () { /* 叫不醒就算了，不影响业务 */ });
      };
      setTimeout(warmAuth, 3000);
      setInterval(warmAuth, 3 * 60 * 1000);
      console.log('[keepauth] 认证保温已启动（每 3 分钟）');
    }
  }
});
