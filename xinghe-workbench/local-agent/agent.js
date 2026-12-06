/* 本地小助手 · 只做一件事：把「这台电脑上微信的数据」交给页面
 *
 * 为什么需要它：微信数据在老师自己的电脑上，服务器读不到，容器也读不到。
 * 所以页面（在服务器）用跨域请求打到本机的 127.0.0.1:8848，由这里读取后返回。
 *   https 页面访问 http://127.0.0.1 不算混合内容 —— 浏览器把 localhost 当可信源。
 *
 * 三条安全边界：
 *   1. 只监听 127.0.0.1，外网连不上（不能改成 0.0.0.0）
 *   2. 只允许 config.json 里列出的来源调用（其他网站读不到你的微信）
 *   3. 要带约定的 x-asr-token
 *
 * 用法：node local-agent/agent.js   或双击「启动本地助手.bat」
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const wechat = require('../lib/wechat.js');

const PORT = Number(process.env.AGENT_PORT || 8848);
const HOST = '127.0.0.1';
const TOKEN = process.env.AGENT_TOKEN || 'tk_cfa84e25526639c20c93e5cb7f472af4';

/* ---------- 允许哪些页面调用 ---------- */

const CONFIG_FILE = path.join(__dirname, 'config.json');
const DEFAULT_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'null'                       /* 双击本地文件打开时的来源 */
];

function loadOrigins() {
  const list = DEFAULT_ORIGINS.slice();
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    (cfg.allowedOrigins || []).forEach(function (o) {
      const v = String(o || '').trim().replace(/\/$/, '');
      if (v && list.indexOf(v) < 0) list.push(v);
    });
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[警告] config.json 解析失败，只用默认来源：' + e.message);
  }
  return list;
}

let ALLOWED = loadOrigins();

function originOk(origin) {
  if (!origin) return false;
  return ALLOWED.indexOf(String(origin).replace(/\/$/, '')) >= 0;
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type, x-asr-token',
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin'
  };
}

function send(res, code, body, origin) {
  const text = JSON.stringify(body);
  const headers = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text)
  }, origin ? corsHeaders(origin) : {});
  res.writeHead(code, headers);
  res.end(text);
}

/* ---------- 微信动作分发（和 server.js 的 /api/wechat 保持一致）---------- */

async function handleWechat(payload) {
  const action = String(payload.action || '');
  try {
    if (action === 'status') {
      const st = await wechat.authStatus();
      const out = { ok: true, wechat: st };
      if (st.authorized) {
        const acc = await wechat.accounts();
        out.accounts = acc.ok ? acc.items : [];
      }
      return out;
    }
    if (action === 'login') return await wechat.loginStart();
    if (action === 'accounts') return await wechat.accounts();
    if (action === 'conversations') {
      if (!payload.accountId) return { ok: false, message: '缺 accountId' };
      return await wechat.conversations(String(payload.accountId));
    }
    if (action === 'jielong') {
      if (!payload.accountId || !payload.conversation) return { ok: false, message: '缺 accountId 或 conversation' };
      return await wechat.pullJielong(String(payload.accountId), String(payload.conversation), Number(payload.hours) || 48);
    }
    if (action === 'weekly') {
      if (!payload.accountId) return { ok: false, message: '缺 accountId' };
      if (payload.conversation) {
        return await wechat.pullWeekly(String(payload.accountId), String(payload.conversation), Number(payload.hours) || 168);
      }
      return await wechat.pullWeeklyDirect(String(payload.accountId), Number(payload.hours) || 168);
    }
    if (action === 'profile') {
      if (!payload.accountId) return { ok: false, message: '缺 accountId' };
      return await wechat.pullProfileDirect(String(payload.accountId), Number(payload.hours) || 168);
    }
    if (action === 'chatContacts') {
      if (!payload.accountId) return { ok: false, message: '缺 accountId' };
      return await wechat.listChatContacts(String(payload.accountId));
    }
    if (action === 'chatSearch') {
      if (!payload.accountId) return { ok: false, message: '缺 accountId' };
      return await wechat.searchChatHistory(String(payload.accountId), {
        contact: payload.contact, keyword: payload.keyword,
        hours: Number(payload.hours) || 0, limit: Number(payload.limit) || 0
      });
    }
    if (action === 'refine') {
      /* 精修要调大模型，那是服务器的事，不该经过本机 */
      return { ok: false, code: 'NotLocal', message: 'refine 请直接请求服务器' };
    }
    return { ok: false, message: '未知 action：' + action };
  } catch (e) {
    return { ok: false, code: 'WechatFail', message: '微信数据拉取失败：' + String((e && e.message) || e) };
  }
}

/* ---------- HTTP ---------- */

const server = http.createServer(function (req, res) {
  const origin = req.headers.origin;

  if (req.method === 'OPTIONS') {
    if (!originOk(origin)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('来源不在白名单');
      return;
    }
    res.writeHead(204, corsHeaders(origin));
    res.end();
    return;
  }

  const url = String(req.url || '').split('?')[0];

  if (url === '/health') {
    /* 页面用它判断小助手在不在，不需要白名单（不含任何数据） */
    const py = wechat._findPython();
    send(res, 200, { ok: true, agent: true, port: PORT, python: !!py }, originOk(origin) ? origin : null);
    return;
  }

  if (url !== '/api/wechat') {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('本地小助手只提供 /api/wechat 和 /health');
    return;
  }

  if (req.method !== 'POST') {
    send(res, 405, { ok: false, message: '只接受 POST' }, originOk(origin) ? origin : null);
    return;
  }
  if (!originOk(origin)) {
    console.warn('[拒绝] 来源不在白名单：' + origin + '（要放行就加进 local-agent/config.json）');
    send(res, 403, { ok: false, message: '来源不在白名单：' + origin }, null);
    return;
  }
  if (String(req.headers['x-asr-token'] || '') !== TOKEN) {
    send(res, 401, { ok: false, message: '令牌不对' }, origin);
    return;
  }

  let body = '';
  req.on('data', function (d) {
    body += d;
    if (body.length > 8 * 1024 * 1024) { try { req.destroy(); } catch (e) {} }
  });
  req.on('end', async function () {
    let payload = {};
    try { payload = JSON.parse(body || '{}'); } catch (e) {
      send(res, 400, { ok: false, message: '请求体不是 JSON' }, origin);
      return;
    }
    const t0 = Date.now();
    const out = await handleWechat(payload);
    console.log('[请求] ' + String(payload.action || '?') + '  ' + (Date.now() - t0) + 'ms  ' + (out && out.ok ? 'ok' : 'fail'));
    send(res, 200, out, origin);
  });
  req.on('error', function () {
    send(res, 400, { ok: false, message: '请求被中断' }, origin);
  });
});

server.listen(PORT, HOST, function () {
  console.log('');
  console.log('  星禾·教师智能工作台 · 本地小助手');
  console.log('  地址：http://' + HOST + ':' + PORT);
  console.log('  微信环境：' + (wechat._findPython() ? '已就绪' : '未安装（双击 tools\\setup-wechat.bat 装一次）'));
  console.log('  允许的页面来源：');
  ALLOWED.forEach(function (o) { console.log('    - ' + o); });
  console.log('');
  console.log('  这个窗口不要关，关了页面就读不到微信数据了。');
  console.log('');
});

process.on('SIGINT', function () {
  console.log('\n本地小助手已停止。');
  process.exit(0);
});
