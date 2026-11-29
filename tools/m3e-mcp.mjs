#!/usr/bin/env node
/* 本地驱动 M3E Canvas 的 MCP 服务（stdio JSON-RPC），不依赖 WorkBuddy 侧配置。
 * 用法:
 *   node m3e-mcp.mjs list
 *   node m3e-mcp.mjs call <tool> [args.json | @args.json]
 *   M3E_CANVAS_URL=http://localhost:3000/ 控制链接前缀（默认取本机 3000 端口的画布）
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = process.env.M3E_SERVER || resolve(here, "../../WorkBuddy/2026-11-25-18-11-27/m3e-canvas/packages/mcp/dist/server.mjs");
const BASE = process.env.M3E_CANVAS_URL || "http://localhost:3000/";

const child = spawn(process.execPath, [SERVER], {
  env: { ...process.env, M3E_CANVAS_URL: BASE },
  stdio: ["pipe", "pipe", "inherit"],
});

let nextId = 1;
const pending = new Map();
let buf = "";

child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    const waiter = pending.get(msg.id);
    if (waiter) { pending.delete(msg.id); waiter(msg); }
  }
});

const send = (method, params, expectReply = true) => {
  const id = expectReply ? nextId++ : undefined;
  const payload = { jsonrpc: "2.0", method, ...(params ? { params } : {}), ...(expectReply ? { id } : {}) };
  child.stdin.write(JSON.stringify(payload) + "\n");
  if (!expectReply) return Promise.resolve(null);
  return new Promise((res, rej) => {
    pending.set(id, res);
    setTimeout(() => { if (pending.delete(id)) rej(new Error(`timeout: ${method}`)); }, 60000);
  });
};

const text = (reply) => {
  if (reply.error) return `ERR ${reply.error.code}: ${reply.error.message}`;
  return (reply.result?.content ?? []).map((c) => c.text ?? "").join("\n");
};

const [, , cmd, ...rest] = process.argv;

await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "xinghe-cli", version: "1.0.0" } });
await send("notifications/initialized", {}, false);

if (cmd === "list") {
  const r = await send("tools/list", {});
  for (const t of r.result.tools) console.log(`${t.name}  —  ${t.title}`);
} else if (cmd === "call") {
  const [tool, argFile] = rest;
  let args = {};
  if (argFile) {
    const raw = argFile.startsWith("@") ? readFileSync(argFile.slice(1), "utf8") : argFile;
    args = argFile.startsWith("{") ? JSON.parse(raw) : JSON.parse(readFileSync(argFile, "utf8"));
  }
  /* 设计文档可以直接当参数文件传：自动包成 {design: ...} */
  if (args && Array.isArray(args.frames) && !args.design) args = { design: args };
  const r = await send("tools/call", { name: tool, arguments: args });
  const body = text(r);
  console.log(body);
  if (r.result?.isError) process.exitCode = 2;
} else {
  console.log("用法: node m3e-mcp.mjs list | call <tool> <args.json>");
}

child.stdin.end();
setTimeout(() => process.exit(process.exitCode ?? 0), 100);
