/* 页面同步：本地版启动时把线上那一份取回来。
 *
 * 为什么要有这个：老师电脑上装的是解压包，页面（index.html）是打进去的。
 * 网页一改就得重新发 54MB 的安装包，谁也受不了。
 * 这里让本地服务自己去线上拉页面：构建号不同就换掉，拉不到就继续用本机那份。
 *
 * 只换页面，不换 server.js / lib —— 后端逻辑变了还是得发新包，但那种改动很少。
 */
'use strict';

const https = require('https');
const http = require('http');
const zlib = require('zlib');
const { URL } = require('url');

/** GET 一个文本页面。不抛异常，失败用 { ok:false, error } 表达。 */
function fetchText(urlStr, timeout) {
  return new Promise(function (resolve) {
    let u;
    try { u = new URL(urlStr); } catch (e) { return resolve({ ok: false, error: '地址不合法' }); }
    const lib = u.protocol === 'http:' ? http : https;
    let done = false;
    const finish = function (v) { if (!done) { done = true; resolve(v); } };
    const req = lib.get({
      hostname: u.hostname,
      port: u.port || undefined,
      path: u.pathname + u.search,
      headers: {
        'User-Agent': 'xinghe-workbench-local',
        'Accept': 'text/html',
        'Accept-Encoding': 'gzip'
      }
    }, function (res) {
      const chunks = [];
      res.on('data', function (d) { chunks.push(d); });
      res.on('end', function () {
        let buf = Buffer.concat(chunks);
        const enc = String(res.headers['content-encoding'] || '');
        if (enc.indexOf('gzip') >= 0) {
          try { buf = zlib.gunzipSync(buf); } catch (e) { /* 原样用 */ }
        }
        if (res.statusCode !== 200) {
          return finish({ ok: false, status: res.statusCode, error: 'HTTP ' + res.statusCode });
        }
        finish({ ok: true, text: buf.toString('utf8'), size: buf.length });
      });
    });
    req.on('error', function (e) { finish({ ok: false, error: String(e && e.message || e) }); });
    req.setTimeout(timeout || 15000, function () { req.destroy(); finish({ ok: false, error: '超时' }); });
  });
}

/** 从页面里取构建号，取不到返回空串。 */
function buildOf(html) {
  const m = /<meta\s+name="app-build"\s+content="([^"]*)"/i.exec(String(html || ''));
  return m ? m[1].trim() : '';
}

module.exports = { fetchText: fetchText, buildOf: buildOf };
