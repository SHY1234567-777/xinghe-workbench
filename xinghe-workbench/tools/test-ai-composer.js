'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const bundle = directory => fs.readdirSync(path.join(root, directory))
  .filter(file => /\.(js|css)$/.test(file))
  .sort()
  .map(file => read(directory + '/' + file))
  .join('\n');

const app = bundle('src/app').replace(
  'DB.init().then(boot)',
  'DB.init().then(async function () { S.cloudSignedIn = true; S.isAdmin = true; await route(); window.testReady = true; })'
);
let html = read('src/shell.html').replace('@@CSS@@', () => bundle('src/styles')).replace('@@APP@@', () => app);
html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net[^\"]+"><\/script>/, '');
html = html.replace('<script src="cici-data-20261024.js"></script>', () => '<script>' + bundle('src/data') + '</script>');

const errors = [];
const virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', error => errors.push(error.message));
const dom = new JSDOM(html, {
  url: 'http://localhost/',
  runScripts: 'dangerously',
  pretendToBeVisual: true,
  virtualConsole: virtualConsole,
  beforeParse(window) {
    window.__CICI_TEST = true;
    window.fetch = () => Promise.reject(new Error('offline test'));
    window.matchMedia = () => ({ matches: false, addListener() {}, addEventListener() {} });
    window.ResizeObserver = class { observe() {} disconnect() {} };
    window.scrollTo = () => {};
    window.alert = () => {};
    window.confirm = () => true;
  }
});

const window = dom.window;
const document = window.document;
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function waitFor(predicate) {
  for (let i = 0; i < 100; i++) {
    if (await predicate()) return;
    await sleep(20);
  }
  throw new Error('页面未达到预期状态');
}

async function main() {
  try {
    await waitFor(() => window.testReady && window.__ciciAi);
    await window.__ciciAi.render();
    let input = document.getElementById('aiInput');
    input.value = '请结合图片和文件回答';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));

    const image = new window.File(['image bytes'], '作业截图.png', { type: 'image/png' });
    const documentFile = new window.File(['document bytes'], '说明.txt', { type: 'text/plain' });
    window.__ciciAi.addAttachments([image, documentFile]);
    await waitFor(() => window.__ciciAi.state().pendingAttachments.length === 2);
    await window.__ciciAi.render();
    assert.strictEqual(window.__ciciAi.state().msgs.length, 0, '选附件后没有自动发送');
    assert.strictEqual(document.querySelectorAll('.ai-attachment').length, 2, '图片和文档都显示在输入框上方');
    assert.strictEqual(document.getElementById('aiInput').value, '请结合图片和文件回答', '添加附件时保留已写内容');

    window.__ciciAi.removeAttachment(1);
    await waitFor(() => window.__ciciAi.state().pendingAttachments.length === 1);
    window.__ciciAi.addAttachments([documentFile]);
    await waitFor(() => window.__ciciAi.state().pendingAttachments.length === 2);

    input = document.getElementById('aiInput');
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    let prevented = false;
    const pastedImage = new window.File(['pasted bytes'], '剪贴板图片.png', { type: 'image/png' });
    window.__ciciAi.paste({
      clipboardData: {
        items: [{ getAsFile: () => pastedImage }],
        getData: () => '补充粘贴文字'
      },
      target: input,
      preventDefault() { prevented = true; }
    });
    await waitFor(() => window.__ciciAi.state().pendingAttachments.length === 3);
    assert.ok(prevented, '粘贴图片由输入区接收');
    assert.ok(document.getElementById('aiInput').value.includes('补充粘贴文字'), '图片剪贴板里的文字也保留');

    const droppedFile = new window.File(['drop bytes'], '拖入.md', { type: 'text/plain' });
    window.__ciciAi.handleDroppedFiles([droppedFile]);
    await waitFor(() => window.__ciciAi.state().pendingAttachments.length === 4);
    assert.strictEqual(window.__ciciAi.state().msgs.length, 0, '拖入附件后没有自动发送');

    window.__ciciAi.removeAttachment(3);
    await waitFor(() => window.__ciciAi.state().pendingAttachments.length === 3);
    const requests = [];
    window.fetch = async (url, options) => {
      const body = options && options.body ? JSON.parse(options.body) : {};
      requests.push({ url: String(url), body });
      if (String(url).includes('/vision')) return { json: async () => ({ ok: true, text: '识别到图片内容' }) };
      if (String(url).includes('/file')) return { json: async () => ({ ok: true, text: '读取到文档内容' }) };
      return { text: async () => JSON.stringify({ ok: true, message: { content: '已根据附件处理' } }) };
    };

    input = document.getElementById('aiInput');
    input.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await window.__ciciAi.send();
    await waitFor(() => !window.__ciciAi.state().busy && window.__ciciAi.state().msgs.some(message => message.role === 'assistant'));

    const modelRequest = requests.find(request => request.url === 'ai');
    assert.ok(modelRequest, '点击发送后才请求对话模型');
    const userMessage = modelRequest.body.messages.find(message => message.role === 'user');
    assert.ok(userMessage.content.includes('请结合图片和文件回答'));
    assert.ok(userMessage.content.includes('识别到图片内容'));
    assert.ok(userMessage.content.includes('读取到文档内容'));
    assert.strictEqual(window.__ciciAi.state().pendingAttachments.length, 0, '发送成功后清空待发送附件');

    const oldMessageCount = window.__ciciAi.state().msgs.length;
    window.fetch = async (url, options) => ({ json: async () => ({ ok: false, message: '文件解析失败' }) });
    const failedFile = new window.File(['broken bytes'], '重试.txt', { type: 'text/plain' });
    window.__ciciAi.addAttachments([failedFile]);
    await waitFor(() => window.__ciciAi.state().pendingAttachments.length === 1);
    input = document.getElementById('aiInput');
    input.value = '失败后请保留这句话';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    await window.__ciciAi.send();
    assert.strictEqual(window.__ciciAi.state().pendingAttachments.length, 1, '读取失败后附件仍可重试');
    assert.strictEqual(document.getElementById('aiInput').value, '失败后请保留这句话', '读取失败后保留文字');
    assert.strictEqual(window.__ciciAi.state().msgs.length, oldMessageCount, '附件失败时不提交不完整请求');
    assert.deepStrictEqual(errors, [], '输入流程未触发运行时错误');
    console.log('PASS 图片、文档、剪贴板与拖放附件可统一暂存，显式发送后合并文字处理');
  } finally {
    dom.window.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
