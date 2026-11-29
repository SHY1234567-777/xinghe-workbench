/* 大模型分析层（DeepSeek，OpenAI 兼容接口）
 *
 * 为什么需要它：老师说的是自然语言，规则只能抓关键词，抓不到的档位就空着。
 * 把原话交给模型，能真正读懂「台词基本能讲完整，但中间卡了几次」= 熟练度 B。
 *
 * 密钥只放在服务端 config.js 里，页面永远接触不到。
 */
'use strict';

const https = require('https');
const http = require('http');

function postJson(url, headers, body, timeout) {
  return new Promise(function (resolve) {
    let u = null;
    try { u = new URL(url); } catch (e) { resolve({ status: 0, body: 'bad url' }); return; }
    /* 按协议选模块：线上是 https，本地联调换成 http 也能跑 */
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search,
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
      timeout: timeout || 30000
    }, function (res) {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', function (d) { buf += d; });
      res.on('end', function () { resolve({ status: res.statusCode, body: buf }); });
    });
    req.on('timeout', function () { req.destroy(); resolve({ status: 0, body: 'timeout' }); });
    req.on('error', function (e) { resolve({ status: 0, body: String(e && e.message || e) }); });
    req.write(body);
    req.end();
  });
}

/* 模型有时会包一层 ```json，或者前后加一句话 —— 从里面把 JSON 抠出来 */
function extractJson(text) {
  let t = String(text || '').trim();
  if (!t) return null;
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) t = fence[1].trim();
  const s = t.indexOf('{');
  const e = t.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try { return JSON.parse(t.slice(s, e + 1)); } catch (err) { return null; }
}

function buildPrompt(text, students, rubric, groupName) {
  const dims = (rubric && rubric.dimensions) || [];
  const details = (rubric && rubric.details) || [];
  const criteria = (rubric && rubric.criteria) || {};
  const desc = (rubric && rubric.tierDesc) || {};
  const groups = (rubric && rubric.groupFields) || [];

  /* 每个维度、每一档的具体标准，照《等级评定标准》原文喂给模型。
   * 这里必须用 criteria（维度×档位的细则），不能只用 tierDesc ——
   * tierDesc 是四档的总口径（「有让人记得住的亮点」这种），
   * 单靠它，模型不知道「剧本内容」的 A 和「舞台表现力」的 A 差在哪。 */
  const dimLines = dims.map(function (d) {
    const one = criteria[d.key] || {};
    const lines = [];
    ['A', 'B', 'C', 'F'].forEach(function (t) {
      const txt = one[t] || (d.desc && d.desc[t]) || desc[d.key + '.' + t] || '';
      if (txt) lines.push('    ' + t + '：' + txt);
    });
    return '- ' + d.key + '（' + (d.name || d.short) + '）' + (lines.length ? '\n' + lines.join('\n') : '');
  }).join('\n');

  /* 四档的总口径，帮模型把握尺度 */
  const tierLines = ['A', 'B', 'C', 'F'].map(function (t) {
    return desc[t] ? ('- ' + t + '：' + desc[t]) : '';
  }).filter(Boolean).join('\n');

  const detLines = details.map(function (x) {
    return '- ' + x.key + '（' + x.name + '）';
  }).join('\n');

  const grpLines = groups.map(function (x) {
    return '- ' + x.key + '（' + x.name + '）';
  }).join('\n');

  const stuLines = (students || []).map(function (s) {
    return '- id=' + s.id + ' 中文名=' + (s.name || '') + ' 英文名=' + (s.enName || '');
  }).join('\n');

  const out = {
    scores: {}, details: {}, comments: {}, group: {}
  };
  (students || []).forEach(function (s) {
    out.scores[s.id] = { script: 'A', fluency: 'B', english: 'C', stage: 'C' };
    out.details[s.id] = { pron: '发音问题比较明显', sound: '连读和爆破不太行', intonation: '', grammar: '', rhythm: '', stage: '全程看稿' };
    out.comments[s.id] = '这次剧本自己加了例子，结构很清楚；下次把连读和爆破练熟，上台试着多看观众。';
  });
  out.group = { highlight: '剧本有自己的例子', issue: '英文音变和舞台都偏弱', practice1: '每天 5 分钟 th 音最小对立对', practice2: '脱稿对着镜子讲一遍，不看稿' };

  return [
    '你是英语口语老师的助手。老师刚口头点评了' + (groupName || '一组') + '的学生，请严格按下面的《星一展示考核等级评定标准》把话里的评价整理成结构化结果。',
    '',
    '【学生名单】',
    stuLines,
    '',
    '【老师的原话】',
    String(text || '').slice(0, 3000),
    '',
    '【评档总口径】',
    tierLines || '- A 优 / B 良 / C 合格 / F 不合格（需重新考核）',
    '',
    '【四个维度：每一档的具体标准】',
    dimLines,
    '',
    '【细节问题项（只摘原话里的短句）】',
    detLines,
    '',
    '【整组评价项（这一组共用一份）】',
    grpLines,
    '',
    '【规则】',
    '1. 只给原话里确实评价过的维度打档；没提到就留空字符串，绝对不要猜。',
    '2. 判档必须逐条对照上面该维度的档位标准，不要凭整体印象。',
    '3. A 的门槛是「有让人记得住的亮点」。老师只说「不错 / 挺好 / 还行 / 没问题」但没讲出具体好在哪，最多给 B。',
    '4. F 只在老师明确表达「不合格 / 没准备 / 答不上来 / 要重考」时给，不要因为某一项弱就给 F。',
    '5. 两位学生被一起点评（「你们两个都」「都」）时，两人填相同档。',
    '6. 细节问题只摘原话里的短句（20 字以内），原话没提到就留空。不要自己编。',
    '7. 寄语（comments）用第二人称对学生说，一句话、具体到这次的表现，禁止「继续加油」「表现不错」这类空话；只能基于原话和已判的档位来写。',
    '8. 下一步练习（practice）要写到能直接照做的程度，例如「每天 5 分钟 th 音最小对立对」，不要写「多练发音」。',
    '9. 只输出 JSON，不要任何解释文字，不要 markdown 代码块。',
    '',
    '【输出格式】',
    JSON.stringify(out)
  ].join('\n');
}

async function analyze(cfg, text, students, rubric, groupName) {
  if (!cfg || !cfg.apiKey) {
    return { ok: false, code: 'NoKey', message: '还没配置大模型密钥' };
  }
  const prompt = buildPrompt(text, students, rubric, groupName);
  const body = JSON.stringify({
    model: cfg.model || 'deepseek-chat',
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.1,
    max_tokens: 1200,
    stream: false
  });
  const r = await postJson(
    (cfg.baseUrl || 'https://api.deepseek.com') + '/chat/completions',
    { Authorization: 'Bearer ' + cfg.apiKey },
    body,
    cfg.timeout || 28000
  );
  if (r.status === 0) {
    return { ok: false, code: 'Network', message: r.body === 'timeout' ? '大模型响应超时' : ('连不上大模型：' + r.body) };
  }
  let json = null;
  try { json = JSON.parse(r.body); } catch (e) { json = null; }
  if (r.status !== 200 || !json) {
    const msg = (json && json.error && json.error.message) || ('大模型返回 ' + r.status);
    return { ok: false, code: 'Upstream', message: msg };
  }
  const content = json.choices && json.choices[0] && json.choices[0].message
    ? json.choices[0].message.content : '';
  const data = extractJson(content);
  if (!data) return { ok: false, code: 'BadJson', message: '大模型输出不是 JSON' };
  return {
    ok: true,
    data: data,
    usage: json.usage || null
  };
}

module.exports = { analyze: analyze, buildPrompt: buildPrompt, extractJson: extractJson };
