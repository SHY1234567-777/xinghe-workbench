/* AI 对话代理：只负责把「对话 + 工具清单」转给 DeepSeek，再把结果原样返回。
 * 它不读、不写任何业务数据 —— 工具由前端执行，写入必须老师确认。
 * 配置复用 cfg.deepseek：{ apiKey, baseUrl?, model?, timeout? }
 */
const https = require('https');
const http = require('http');
const { URL } = require('url');

function postJson(urlStr, headers, body, timeout) {
  return new Promise(function (resolve) {
    let u;
    try { u = new URL(urlStr); } catch (e) { return resolve({ status: 0, body: 'bad url' }); }
    const lib = u.protocol === 'http:' ? http : https;
    const data = Buffer.from(body, 'utf8');
    const req = lib.request({
      method: 'POST',
      hostname: u.hostname,
      port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search,
      headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': data.length }, headers)
    }, function (res) {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', function (d) { buf += d; });
      res.on('end', function () { resolve({ status: res.statusCode, body: buf }); });
    });
    req.on('timeout', function () { req.destroy(); resolve({ status: 0, body: 'timeout' }); });
    req.on('error', function (e) { resolve({ status: 0, body: String(e && e.message || e) }); });
    req.setTimeout(timeout || 40000);
    req.write(data);
    req.end();
  });
}

const GUARD = [
  '你是「小星」，这个老师工作台的智能助教。你不是某位老师，也不属于某个账号。',
  '服务对象是当前登录的老师。',
  '你的价值不是汇报数据，而是：查事实 → 做交叉分析（作业/出勤/展示/升学/跟进）→ 给分优先级的可行方案 → 必要时产出表格或文档。',
  '回答结构：结论先行 → 依据（数据+时间）→ 建议 → 产出物。',
  '规则：',
  '1) 只能通过给定的工具读数据；提问、分析类请求直接用文字回答，不要调用写工具。',
  '2) 任何会改数据的操作，必须调用对应的写工具提出方案，由老师在界面上确认后才会真正执行。',
  '3) 绝不声称「已经改好/已保存」——你只能提出方案。',
  '4) 遇到「为什么/怎么办/怎么提升」这类问题，优先调用 diagnoseClass / diagnoseStudent 做交叉分析，再给建议。',
  '5) 需要对比多项数据时，用 Markdown 表格输出（| 列 | 列 |），便于老师直接看。',
  '6) 不确定学生是谁时，先调用 searchStudents 查，不要猜。',
  '7) 不要替老师做升学/退款决定；涉及心理状态、退款、家长投诉时用正式、克制的语气。',
  '8) 数据必须来自工具结果，标注日期，不要编造。',
  '9) 用简体中文，简洁直接，先给结论，不要客套话。',
  '10) 每轮只调用一个工具，拿到结果再决定下一步。'
].join('\n');

/* messages: [{role, content, tool_calls?, tool_call_id?}]  tools: OpenAI schema 数组
 * opts.system 覆盖默认护栏、opts.maxTokens 覆盖输出长度（微信通道要短回复）。 */
async function chat(cfg, messages, tools, opts) {
  if (!cfg || !cfg.apiKey) {
    return { ok: false, code: 'NoKey', message: '服务端没有配置 DeepSeek 密钥，AI 暂不可用' };
  }
  const o = opts || {};
  const msgs = [{ role: 'system', content: o.system || GUARD }].concat(Array.isArray(messages) ? messages : []);
  const body = {
    model: cfg.model || 'deepseek-chat',
    messages: msgs,
    temperature: 0.3,
    max_tokens: o.maxTokens || 1400,
    stream: false
  };
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  const r = await postJson(
    (cfg.baseUrl || 'https://api.deepseek.com') + '/chat/completions',
    { Authorization: 'Bearer ' + cfg.apiKey },
    JSON.stringify(body),
    cfg.timeout || 45000
  );
  if (r.status === 0) return { ok: false, code: 'Network', message: 'AI 服务连不上：' + r.body };
  let j = null;
  try { j = JSON.parse(r.body); } catch (e) { j = null; }
  if (!j) return { ok: false, code: 'BadJSON', message: 'AI 返回不是 JSON（' + r.status + '）' };
  if (r.status >= 400) {
    const msg = (j.error && (j.error.message || j.error.type)) || ('AI 接口报错 ' + r.status);
    return { ok: false, code: 'Upstream', message: String(msg).slice(0, 300) };
  }
  const ch = j.choices && j.choices[0];
  if (!ch || !ch.message) return { ok: false, code: 'Empty', message: 'AI 没返回内容' };
  return { ok: true, message: ch.message, usage: j.usage || null, finish: ch.finish_reason || '' };
}

/* 纯抽取用：不走小星的对话护栏，直接 system+user 拿 JSON。
 * 用于周自评/信息表的字段精修——按给定字段表从原文里抠值。 */
async function chatRaw(cfg, system, user, maxTokens) {
  if (!cfg || !cfg.apiKey) {
    return { ok: false, code: 'NoKey', message: '服务端没有配置 DeepSeek 密钥，AI 暂不可用' };
  }
  const body = {
    model: cfg.model || 'deepseek-chat',
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ],
    temperature: 0.1,
    max_tokens: maxTokens || 2000,
    response_format: { type: 'json_object' },
    stream: false
  };
  const r = await postJson(
    (cfg.baseUrl || 'https://api.deepseek.com') + '/chat/completions',
    { Authorization: 'Bearer ' + cfg.apiKey },
    JSON.stringify(body),
    cfg.timeout || 60000
  );
  if (r.status === 0) return { ok: false, code: 'Network', message: 'AI 服务连不上：' + r.body };
  let j = null;
  try { j = JSON.parse(r.body); } catch (e) { j = null; }
  if (!j) return { ok: false, code: 'BadJSON', message: 'AI 返回不是 JSON（' + r.status + '）' };
  if (r.status >= 400) {
    const msg = (j.error && (j.error.message || j.error.type)) || ('AI 接口报错 ' + r.status);
    return { ok: false, code: 'Upstream', message: String(msg).slice(0, 300) };
  }
  const ch = j.choices && j.choices[0];
  const txt = ch && ch.message && typeof ch.message.content === 'string' ? ch.message.content : '';
  if (!txt) return { ok: false, code: 'Empty', message: 'AI 没返回内容' };
  let out = null;
  try { out = JSON.parse(txt); } catch (e) { out = null; }
  if (!out) return { ok: false, code: 'BadJSON', message: 'AI 返回内容解析不出 JSON' };
  return { ok: true, data: out };
}

module.exports = { chat: chat, chatRaw: chatRaw };
