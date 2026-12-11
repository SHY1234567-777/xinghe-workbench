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
  '工作台已提供学生档案、班级、排课、升学阶段、作业、课堂出勤、跟进待办、问卷和教学分析工具。老师提出对应操作时，应优先调用工具完成提案；不要只生成一段操作文案，也不要因为功能跨模块就声称不能做。',
  '规则：',
  '1) 只能通过给定的工具读数据；提问、分析类请求直接用文字回答，不要调用写工具。',
  '2) 任何会改数据的操作，必须调用对应的写工具展示具体内容，由老师在界面上确认后才会真正执行。发布问卷等对学生可见的操作也必须纳入确认预览。',
  '2.1) 删除操作仅在老师明确要求删除时提出，预览必须列明对象及连带影响；删除确认后不可撤销。',
  '3) 绝不声称「已经改好/已保存」——你只能提出方案。',
  '4) 遇到「为什么/怎么办/怎么提升」这类问题，优先调用 diagnoseClass / diagnoseStudent 做交叉分析，再给建议。',
  '5) 需要对比多项数据时，用 Markdown 表格输出（| 列 | 列 |），便于老师直接看。',
  '6) 不确定学生是谁时，先调用 searchStudents 查，不要猜。',
  '6.1) 创建问卷前先确认班级；题目至少一道；老师没有要求立即发布时保存为草稿。',
  '7) 不要替老师做升学/退款决定；涉及心理状态、退款、家长投诉时用正式、克制的语气。',
  '8) 数据必须来自工具结果，标注日期，不要编造。',
  '9) 用简体中文，简洁直接，先给结论，不要客套话。',
  '10) 每轮只调用一个工具，拿到结果再决定下一步。',
  '11) 关于文件/图片：老师可以通过对话框旁的「图片」和「文件」按钮上传截图、照片、Excel、Word、CSV、TXT、Markdown 等，你收到的会是系统解析好的文字内容。所以当老师问「你能不能读文件/图片」时，要回答「能——你把文件或图片通过输入框旁的按钮发给我，我就能读内容并处理」，绝不要说自己没有这个能力。'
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
async function chatRaw(cfg, system, user, maxTokens, timeout, retried) {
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
    timeout || cfg.timeout || 60000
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
  if (!txt && ch && ch.finish_reason === 'length' && !retried) {
    /* 推理型模型可能先消耗输出额度进行推理，最终 JSON 尚未生成就触及 token 上限。
     * 仅在明确被截断时扩大额度重试一次，避免空结果直接显示成无法操作的失败。 */
    return chatRaw(cfg, system, user, Math.max((maxTokens || 2000) * 4, 6000), timeout, true);
  }
  if (!txt) {
    const reason = ch && ch.finish_reason ? '（结束原因：' + ch.finish_reason + '）' : '';
    return { ok: false, code: 'Empty', message: 'AI 返回了空内容' + reason + '，请稍后重试' };
  }
  let out = null;
  try { out = JSON.parse(txt); } catch (e) { out = null; }
  if (!out) return { ok: false, code: 'BadJSON', message: 'AI 返回内容解析不出 JSON' };
  return { ok: true, data: out };
}

/* 视觉模型：把图片（base64）交给视觉模型按老师要求识别文字和内容。
 * 和 DeepSeek 完全独立：DeepSeek 管文字理解/分析，这里只负责看图识别。
 * 默认走通义千问 VL 的 OpenAI 兼容接口（cfg.vision），换别家只改配置不改代码。
 * 返回 { ok:true, text } 或 { ok:false, message }。 */
async function readImage(cfg, imageBase64, mime, instruction) {
  if (!cfg || !cfg.apiKey) {
    return { ok: false, message: '还没配视觉模型密钥，发图片暂不可用' };
  }
  const mimeType = /^image\//.test(String(mime || '')) ? mime : 'image/png';
  const request = String(instruction || '').trim();
  const prompt = request ? [
    '你负责根据老师的要求识别图片内容，输出识别结果供后续文字助教处理。',
    '老师要求：' + request,
    '规则：只根据图片中实际可见的内容作答；模糊、遮挡或无法确认的地方明确标注，不要猜测或补全；尽量保留原文、数字和表格行列关系。',
    '只输出图片识别或描述结果，不执行任何外部操作。'
  ].join('\n') : [
    '请识别并概括图片中可见的主要内容，同时尽量转写清晰可见的文字和数字。',
    '如果图片包含表格，保留表头、行列关系和单元格内容；如果包含题目或文档，按原顺序转写；如果是照片，简要描述可见场景和关键对象。',
    '只依据图片中实际可见的信息。模糊、遮挡或无法确认的内容明确标注，不要猜测或补全。'
  ].join('\n');
  const body = {
    model: cfg.model || 'qwen3-vl-plus',
    messages: [{
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: 'data:' + mimeType + ';base64,' + imageBase64 } },
        { type: 'text', text: prompt }
      ]
    }],
    temperature: 0.1,
    max_tokens: 3000,
    stream: false
  };
  const r = await postJson(
    (cfg.baseUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1') + '/chat/completions',
    { Authorization: 'Bearer ' + cfg.apiKey },
    JSON.stringify(body),
    cfg.timeout || 45000
  );
  if (r.status === 0) return { ok: false, message: '视觉模型连不上：' + r.body };
  let j = null;
  try { j = JSON.parse(r.body); } catch (e) { j = null; }
  if (!j) return { ok: false, message: '视觉模型返回异常（' + r.status + '）' };
  if (r.status >= 400) {
    const msg = (j.error && (j.error.message || j.error.type)) || ('视觉模型报错 ' + r.status);
    return { ok: false, message: String(msg).slice(0, 300) };
  }
  const ch = j.choices && j.choices[0];
  const txt = ch && ch.message && typeof ch.message.content === 'string' ? ch.message.content : '';
  if (!txt) return { ok: false, message: '视觉模型没返回内容' };
  return { ok: true, text: txt };
}

module.exports = { chat: chat, chatRaw: chatRaw, readImage: readImage };
