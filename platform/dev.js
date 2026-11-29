/* 本地开发一键启动：网关 8000 / 业务 5174 / 入口 5173
 *
 * 为什么要有这个脚本：三个进程、各自的环境变量不一样，手敲容易漏。
 * 这里从 platform/gateway/.env 读一次，把 INTERNAL_TOKEN 同时喂给网关和业务服务，
 * 保证两边一致（不一致就是 401，很难看出来）。
 *
 * 用法：node platform/dev.js
 * 停止：Ctrl+C（会一起杀掉三个子进程）
 */

'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const GATEWAY_DIR = path.join(__dirname, 'gateway');
const ENV_FILE = path.join(GATEWAY_DIR, '.env');

function readEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach(function (line) {
    const s = line.trim();
    if (!s || s.startsWith('#')) return;
    const i = s.indexOf('=');
    if (i < 0) return;
    out[s.slice(0, i).trim()] = s.slice(i + 1).trim();
  });
  return out;
}

const env = readEnv(ENV_FILE);
if (!env.INTERNAL_TOKEN) {
  console.error('platform/gateway/.env 里没有 INTERNAL_TOKEN，先把 .env.example 复制过去并填好。');
  process.exit(1);
}

const PY = process.platform === 'win32'
  ? path.join(GATEWAY_DIR, '.venv', 'Scripts', 'python.exe')
  : path.join(GATEWAY_DIR, '.venv', 'bin', 'python');

if (!fs.existsSync(PY)) {
  console.error('没找到虚拟环境：' + PY);
  console.error('先执行：cd platform/gateway && python -m venv .venv');
  process.exit(1);
}

const children = [];

function run(name, command, args, options) {
  const child = spawn(command, args, Object.assign({ stdio: ['ignore', 'pipe', 'pipe'] }, options));
  const prefix = '[' + name + '] ';
  const write = function (stream) {
    return function (chunk) {
      String(chunk).split(/\r?\n/).filter(Boolean).forEach(function (line) {
        console.log(prefix + line);
      });
    };
  };
  child.stdout.on('data', write());
  child.stderr.on('data', write());
  child.on('exit', function (code) {
    console.log(prefix + '退出，代码 ' + code);
    shutdown(code === 0 ? 0 : 1);
  });
  children.push(child);
  return child;
}

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  children.forEach(function (c) {
    try { c.kill(); } catch (e) { /* 已经退了 */ }
  });
  setTimeout(function () { process.exit(code || 0); }, 300);
}

process.on('SIGINT', function () { shutdown(0); });
process.on('SIGTERM', function () { shutdown(0); });

console.log('启动 网关 8000 …');
run('网关', PY, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8000'], {
  cwd: GATEWAY_DIR,
  env: Object.assign({}, process.env, env)
});

console.log('启动 业务 5174 …');
run('业务', process.execPath, [path.join(ROOT, 'xinghe-workbench', 'server.js')], {
  cwd: path.join(ROOT, 'xinghe-workbench'),
  env: Object.assign({}, process.env, env, {
    PORT: '5174',
    HOST: '127.0.0.1',
    GATEWAY_MODE: '1',
    INTERNAL_TOKEN: env.INTERNAL_TOKEN,
    REMIND_DATA_DIR: path.join(ROOT, 'xinghe-workbench', 'data'),
    REMIND_DATA_API: 'http://127.0.0.1:8000/internal/workbench',
    REMIND_APP_URL: 'http://localhost:5173/'
  })
});

console.log('启动 入口 5173 …');
run('入口', process.execPath, [path.join(__dirname, 'edge', 'server.js')], {
  cwd: __dirname,
  env: Object.assign({}, process.env, {
    PORT: '5173',
    HOST: '127.0.0.1',
    GATEWAY: 'http://127.0.0.1:8000',
    STATIC_DIR: path.join(ROOT, 'xinghe-workbench')
  })
});

setTimeout(function () {
  console.log('');
  console.log('打开：http://localhost:5173');
  console.log('没登录会被送到天关登录页；登录回调地址必须是 http://localhost:5173/auth/callback');
  console.log('');
}, 2500);
