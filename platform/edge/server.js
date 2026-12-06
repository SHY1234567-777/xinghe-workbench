/* 星禾·教师智能工作台 —— 5173 入口（本地开发 / 单机部署用）
 *
 * 它只做三件事，别往里加业务：
 *   1. 发页面：index.html 在发出去之前先问网关「这个人登录了吗」，没登录直接 302 到天关。
 *   2. 转接口：/auth、/agent、/api、/asr、/ai 原样转给网关（8000），Cookie 不动。
 *   3. 发静态：manifest、图标、sw.js。
 *
 * 为什么页面要在这一层拦：天关的会话是 HttpOnly Cookie，页面本身（1.5MB 单文件）没法自己验。
 * 交给服务端拦一次，前端代码一行都不用改；以后接 nginx 时用 auth_request 做同一件事。
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || '127.0.0.1';
const GATEWAY = (process.env.GATEWAY || 'http://127.0.0.1:8000').replace(/\/$/, '');
const STATIC_DIR = process.env.STATIC_DIR || path.resolve(__dirname, '..', '..', 'xinghe-workbench');

/* 只放行这些静态文件；目录里还有源码、密钥配置、备份页，绝不能整目录暴露 */
const STATIC = {
  '/manifest.json': 'manifest.json',
  '/sw.js': 'sw.js',
  '/icons/icon-192.png': 'icons/icon-192.png',
  '/icons/icon-512.png': 'icons/icon-512.png',
  '/icons/icon-maskable-512.png': 'icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png': 'icons/apple-touch-icon.png',
  '/favicon.ico': 'icons/workbench.ico'
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml'
};

/* 转给网关的路径。顺序无关，都是前缀匹配。 */
const PROXY_PREFIXES = ['/auth', '/agent', '/api', '/asr', '/ai', '/analyze', '/export'];

const cache = new Map();   /* 文件内容缓存，1.5MB 的页面每次都读盘太浪费 */

function readStatic(rel) {
  const abs = path.join(STATIC_DIR, rel);
  if (!abs.startsWith(STATIC_DIR)) return null;   /* 防目录穿越 */
  let stat;
  try { stat = fs.statSync(abs); } catch (e) { return null; }
  /* 按 mtime 判断要不要重读：改了 index.html 不用重启入口服务，刷新就生效 */
  const hit = cache.get(rel);
  if (hit && hit.mtimeMs === stat.mtimeMs) return hit;
  let buf;
  try { buf = fs.readFileSync(abs); } catch (e) { return null; }
  const ext = path.extname(abs).toLowerCase();
  const out = { buf: buf, type: MIME[ext] || 'application/octet-stream', gzip: null, mtimeMs: stat.mtimeMs };
  if (ext === '.html' || ext === '.js' || ext === '.json') {
    out.gzip = zlib.gzipSync(buf, { level: 6 });
    out.etag = '"' + require('crypto').createHash('sha1').update(buf).digest('hex').slice(0, 16) + '"';
  }
  cache.set(rel, out);
  return out;
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(function (part) {
    const i = part.indexOf('=');
    if (i < 0) return;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

/* 问网关：这个 Cookie 对应谁。返回 {status, body}，不抛异常。 */
function askSession(cookieHeader) {
  return new Promise(function (resolve) {
    const url = new URL(GATEWAY + '/api/session');
    const req = http.request({
      hostname: url.hostname, port: url.port, path: url.pathname,
      method: 'GET',
      headers: { 'cookie': cookieHeader || '', 'accept': 'application/json' },
      timeout: 8000
    }, function (res) {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', function (c) { data += c; });
      res.on('end', function () {
        let json = null;
        try { json = JSON.parse(data); } catch (e) {}
        resolve({ status: res.statusCode, json: json });
      });
    });
    req.on('timeout', function () { req.destroy(new Error('timeout')); });
    req.on('error', function () { resolve({ status: 0, json: null }); });
    req.end();
  });
}

function escapeJsonForScript(value) {
  return JSON.stringify(value).replace(/<\//g, '<\\/').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function sendPage(res, user) {
  const file = readStatic('index.html');
  if (!file) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('index.html 没找到：' + STATIC_DIR);
    return;
  }
  /* 把身份塞进页面，前端想用就有，不用再请求一次。
   * 插在 <head> 之后，保证在 app 脚本之前执行。
   * user 为 null 表示「匿名可看的页面」（学生问卷），不注入身份。 */
  const inject = '<script>window.__TG_USER=' + escapeJsonForScript(user || null) + ';</script>\n';
  let html = file.buf.toString('utf8');
  const at = html.indexOf('<head>');
  if (at >= 0) html = html.slice(0, at + 6) + '\n' + inject + html.slice(at + 6);
  const buf = Buffer.from(html, 'utf8');
  const gz = zlib.gzipSync(buf, { level: 6 });

  const accept = String(res.req.headers['accept-encoding'] || '');
  const useGzip = /\bgzip\b/.test(accept);
  const body = useGzip ? gz : buf;
  const head = {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  };
  if (useGzip) {
    head['Content-Encoding'] = 'gzip';
    head['Vary'] = 'Accept-Encoding';
  }
  res.writeHead(200, head);
  res.end(body);
}

function redirectToLogin(req, res) {
  const target = req.url || '/';
  const safe = target.startsWith('/') && !target.startsWith('//') ? target : '/';
  res.writeHead(302, {
    'Location': '/auth/login?return_to=' + encodeURIComponent(safe),
    'Cache-Control': 'no-store'
  });
  res.end();
}

function proxy(req, res) {
  const url = new URL(GATEWAY + req.url);
  const headers = Object.assign({}, req.headers);
  delete headers['host'];
  delete headers['connection'];

  const up = http.request({
    hostname: url.hostname,
    port: url.port,
    path: url.pathname + url.search,
    method: req.method,
    headers: headers,
    timeout: Number(process.env.PROXY_TIMEOUT || 300000)
  }, function (upRes) {
    const outHeaders = Object.assign({}, upRes.headers);
    delete outHeaders['transfer-encoding'];
    delete outHeaders['connection'];
    res.writeHead(upRes.statusCode, outHeaders);
    upRes.pipe(res);
  });

  up.on('timeout', function () {
    up.destroy(new Error('upstream timeout'));
  });
  up.on('error', function (e) {
    if (res.headersSent) { res.end(); return; }
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'GATEWAY_UNAVAILABLE', message: '网关连不上：' + e.message }));
  });
  req.pipe(up);
}

const server = http.createServer(function (req, res) {
  const pathname = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && STATIC[pathname]) {
    const file = readStatic(STATIC[pathname]);
    if (!file) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('没有这个文件');
      return;
    }
    const etag = file.etag || ('"' + file.buf.length + '"');
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { 'ETag': etag, 'Cache-Control': 'public, max-age=300' });
      res.end();
      return;
    }
    const accept = String(req.headers['accept-encoding'] || '');
    const useGzip = file.gzip && /\bgzip\b/.test(accept);
    const body = useGzip ? file.gzip : file.buf;
    const head = {
      'Content-Type': file.type,
      'Content-Length': body.length,
      'Cache-Control': 'public, max-age=300',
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

  if (PROXY_PREFIXES.some(function (p) { return pathname === p || pathname.startsWith(p + '/'); })) {
    proxy(req, res);
    return;
  }

  /* 页面只有两个入口：/ 和 /index.html（应用内部用 hash 路由）。
   * 别的路径一律 404 —— 不要把 /internal、/foo 这种当成页面发出去，
   * 那会把「接口不存在」伪装成「登录页」，排障时看不出来。 */
  const wantsPage = req.method === 'GET' && (pathname === '/' || pathname === '/index.html');
  if (wantsPage) {
    /* 例外：学生填问卷的链接（?form=…）必须能匿名打开 —— 学生没有天关账号。
     * 只放行页面本身，问卷数据仍受「问卷开着 + 口令对得上」约束。 */
    if (/[?&]form=/.test(req.url || '')) {
      sendPage(res, null);
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    if (!cookies.tg_session) {
      redirectToLogin(req, res);
      return;
    }
    askSession(req.headers.cookie).then(function (r) {
      if (r.status === 401) { redirectToLogin(req, res); return; }
      if (r.status === 0 || r.status === 503) {
        res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><meta charset="utf-8"><title>暂时不可用</title>' +
          '<body style="font-family:system-ui;padding:15vh 20px;text-align:center">' +
          '<h1 style="font-size:22px">网关暂时连不上</h1><p>稍后刷新；一直这样就把网关进程起来（端口 8000）。</p>');
        return;
      }
      if (r.status !== 200 || !r.json || !r.json.user) {
        res.writeHead(r.status || 500, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><meta charset="utf-8"><title>进不去</title>' +
          '<body style="font-family:system-ui;padding:15vh 20px;text-align:center">' +
          '<h1 style="font-size:22px">' + ((r.json && r.json.message) || '没有进入本系统的权限') + '</h1>' +
          '<p><a href="/auth/login">换一个账号登录</a></p>');
        return;
      }
      sendPage(res, r.json.user);
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('没有这个页面');
});

server.listen(PORT, HOST, function () {
  console.log('[edge] http://' + HOST + ':' + PORT + '  → 网关 ' + GATEWAY);
  console.log('[edge] 静态目录 ' + STATIC_DIR);
});
