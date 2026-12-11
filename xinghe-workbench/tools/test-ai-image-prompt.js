const assert = require('assert');
const http = require('http');
const ai = require('../lib/ai');

async function main() {
  const prompts = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const payload = JSON.parse(body);
      prompts.push(payload.messages[0].content[1].text);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '图片识别结果' } }] }));
    });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const cfg = {
      apiKey: 'test-key',
      baseUrl: 'http://127.0.0.1:' + server.address().port
    };
    const result = await ai.readImage(cfg, 'aGVsbG8=', 'image/png', '请读出图片上的数学题');
    assert.deepStrictEqual(result, { ok: true, text: '图片识别结果' });
    assert(prompts[0].includes('请读出图片上的数学题'));

    await ai.readImage(cfg, 'aGVsbG8=', 'image/png');
    assert(prompts[1].includes('主要内容'));
    assert(prompts[1].includes('表格'));
    console.log('PASS 图片识别会使用老师的要求，并支持无文字要求时的通用识图');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
