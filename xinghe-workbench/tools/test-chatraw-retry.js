const assert = require('assert');
const http = require('http');
const ai = require('../lib/ai');

async function main() {
  const limits = [];
  let calls = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      limits.push(JSON.parse(body).max_tokens);
      calls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (calls === 1) {
        res.end(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }));
      } else {
        res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"summary":"模板字段说明"}' } }] }));
      }
    });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await ai.chatRaw({
      apiKey: 'test-key',
      baseUrl: 'http://127.0.0.1:' + server.address().port
    }, 'system', 'template', 150, 1000);
    assert.deepStrictEqual(result, { ok: true, data: { summary: '模板字段说明' } });
    assert.deepStrictEqual(limits, [150, 6000]);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
