'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const bundle = directory => fs.readdirSync(path.join(root, directory))
  .filter(file => /\.(js|css)$/.test(file)).sort()
  .map(file => read(directory + '/' + file)).join('\n');
const app = bundle('src/app').replace('DB.init().then(boot)',
  'DB.init().then(async function () { S.cloudSignedIn = true; await route(); window.testReady = true; })');
let html = read('src/shell.html').replace('@@CSS@@', () => bundle('src/styles')).replace('@@APP@@', () => app);
html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net[^\"]+"><\/script>/, '')
  .replace('<script src="cici-data-20261024.js"></script>', () => '<script>' + bundle('src/data') + '</script>');

const errors = [];
const virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', error => errors.push(error.message));
const dom = new JSDOM(html, {
  url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole,
  beforeParse(window) {
    window.fetch = () => Promise.reject(new Error('offline test'));
    window.matchMedia = () => ({ matches: false, addListener() {}, addEventListener() {} });
    window.ResizeObserver = class { observe() {} disconnect() {} };
    window.scrollTo = () => {};
    window.HTMLElement.prototype.scrollIntoView = function () { this.dataset.scrolled = 'true'; };
    window.confirm = () => true;
  }
});
const window = dom.window;
const document = window.document;
const DB = window.CiciDB;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate) {
  for (let i = 0; i < 150; i++) {
    if (await predicate()) return;
    await sleep(10);
  }
  throw new Error('页面未达到预期状态 ' + JSON.stringify(errors));
}
async function click(selector) {
  const element = document.querySelector(selector);
  assert.ok(element, '入口存在 ' + selector);
  element.click();
  await sleep(30);
}
async function newStudent(name, classId) {
  const result = await DB.createStudent({ name, enName: 'Test', classId });
  assert.ok(result.ok);
  return result.student.id;
}
const card = '速览｜意愿 中 ｜执行 部分到位\n【客观信息】\n学校：示例大学\n高考英语：108\n【困难与卡点】\n核心卡点：长句跟读跟不上\n【重点关注】\n1. 下次检查练习方法';

async function main() {
  try {
    await waitFor(() => window.testReady);
    const cls = await DB.createClass({ name: '学生页验证班', openDate: '2026-12-01', level: 'star1' });
    assert.ok(cls.ok);
    const classId = cls.class.id;
    const sid = await newStudent('页面测试学生', classId);
    await DB.updateProfile(sid, { school: '手填大学', why_oral: '希望用英语交流。'.repeat(30), mental_health: '敏感测试内容' });
    const record = await DB.addRecord(sid, { type: 'voice', title: '第一次沟通', date: '2026-12-10', body: card });
    const firstWeekly = await DB.addWeekly(sid, { fields: { hardest: '第一周困难', score: '7分，继续练习', next: '每周目标不应变成长期目标' }, date: '2026-12-05' });
    const latestWeekly = await DB.addWeekly(sid, { fields: { hardest: '考试周时间不够', score: '8分，练习更认真' }, date: '2026-12-12' });
    await DB.autoFillStudent(sid);
    let student = await DB.getStudent(sid);
    assert.strictEqual(student.profile.school, '手填大学');
    assert.strictEqual(student.profile.gaokao_english, '108');
    assert.ok(!student.profile.breakthrough, 'low 置信度保持原规则');
    assert.strictEqual((await DB.listRecords(sid))[0].body, card, '原始录音全文保留');
    const handoff = await DB.getHandoff(sid);
    assert.strictEqual(handoff.values.school, '手填大学');
    assert.strictEqual(handoff.values.english_score, '108');
    assert.ok(!handoff.values.practice_result, '练习方法仍由老师判断');
    const saved = JSON.parse(await DB.exportJSON());
    assert.ok(saved.autofills.some(entry => entry.items.some(item => item.key === 'gaokao_english' && item.source.includes('录音'))));
    console.log('PASS 自动补空、保留已有值、低置信度排除、原文与来源留痕、对接原规则');

    document.querySelector('#view').innerHTML = '<button data-nav="#/student/' + sid + '">学生</button>';
    await click('#view [data-nav]');
    await waitFor(() => document.querySelector('.student-overview'));
    assert.ok(document.querySelector('.student-focus').textContent.includes('考试周时间不够'));
    assert.ok(document.querySelector('.student-focus').textContent.includes('长句跟读跟不上'));
    assert.ok(!document.querySelector('#view').textContent.includes('敏感测试内容'));
    await click('[data-tab="weekly"][data-source="' + latestWeekly.id + '"]');
    assert.strictEqual(document.querySelector('[data-source-id="' + latestWeekly.id + '"]').open, true);
    assert.strictEqual(document.querySelector('[data-source-id="' + firstWeekly.id + '"]').open, false);
    assert.strictEqual(document.querySelector('[data-source-id="' + latestWeekly.id + '"]').dataset.scrolled, 'true');
    await click('[data-addweekly]');
    assert.strictEqual(document.querySelectorAll('[data-wk]').length, DB.WEEKLY_FIELDS.length);
    document.querySelector('[data-wk="hardest"]').value = '新录入的自评';
    await click('[data-saveweekly]');
    assert.strictEqual((await DB.listWeeklies(sid))[0].fields.hardest, '新录入的自评');
    await click('[data-tab="voice"]');
    assert.ok(document.querySelector('[data-recai]'));
    assert.strictEqual(document.querySelector('.log-body').textContent, card);
    await click('[data-edlog="' + record.id + '"]');
    assert.strictEqual(document.querySelector('#logBody').value, card);
    document.querySelector('#logTitle').value = '修改录音标题';
    await click('[data-savelog]');
    assert.strictEqual((await DB.listRecords(sid))[0].title, '修改录音标题');
    await click('[data-tab="info"]');
    assert.ok(document.querySelector('.profile-missing'));
    assert.ok(document.querySelector('.profile-long'));
    await click('[data-editpf]');
    assert.strictEqual(document.querySelectorAll('[data-fk]').length, DB.PROFILE_FIELDS.length);
    document.querySelector('[data-fk="major"]').value = '英语专业';
    await click('[data-savepf]');
    assert.strictEqual((await DB.getStudent(sid)).profile.major, '英语专业');
    await click('[data-tab="handoff"]');
    assert.strictEqual(document.querySelector('[data-hofield="major"]').value, '英语专业');
    await click('[data-tab="chat"]');
    assert.ok(document.querySelector('[data-addlog="chat"]'));
    console.log('PASS 概览来源跳转、三表独立录入编辑、往期折叠、全文和对接同步');

    const draftSid = await newStudent('草稿保护测试', classId);
    document.querySelector('#view').innerHTML = '<button data-nav="#/student/' + draftSid + '">学生</button>';
    await click('#view [data-nav]');
    await click('[data-tab="info"]');
    let finishRequest;
    window.fetch = () => new Promise(resolve => {
      finishRequest = () => resolve({ text: async () => JSON.stringify({
        ok: true, message: { content: '{"ok":[0,1]}' }
      }) });
    });
    await DB.addRecord(draftSid, { type: 'voice', title: '后台核验材料', body: card });
    await waitFor(() => finishRequest);
    await click('[data-editpf]');
    const draftInput = document.querySelector('[data-fk="major"]');
    draftInput.value = '尚未保存的专业';
    draftInput.focus();
    finishRequest();
    await waitFor(async () => (await DB.getStudent(draftSid)).profile.school === '示例大学');
    assert.strictEqual(document.querySelector('[data-fk="major"]'), draftInput);
    assert.strictEqual(draftInput.value, '尚未保存的专业');
    window.fetch = () => Promise.reject(new Error('offline test'));
    await click('[data-cancelpf]');
    console.log('PASS 后台核验完成保留正在编辑的表单和未保存草稿');

    const delayedSid = await newStudent('并发测试', classId);
    let finishVerify;
    let verifyStarted = false;
    DB.configureAutoFill({ verify: () => {
      verifyStarted = true;
      return new Promise(resolve => { finishVerify = resolve; });
    } });
    await DB.addRecord(delayedSid, { type: 'voice', title: '并发材料', body: card });
    await waitFor(() => verifyStarted);
    await DB.updateProfile(delayedSid, { school: '核验期间手填' });
    finishVerify({ ok: true, kept: [0, 1] });
    await waitFor(async () => (await DB.getStudent(delayedSid)).profile.gaokao_english === '108');
    assert.strictEqual((await DB.getStudent(delayedSid)).profile.school, '核验期间手填');

    const rejectedSid = await newStudent('核验拒绝测试', classId);
    DB.configureAutoFill({ verify: async () => ({ ok: true, kept: [] }) });
    await DB.addRecord(rejectedSid, { type: 'voice', title: '拒绝材料', body: card });
    await DB.autoFillStudent(rejectedSid);
    assert.ok(!(await DB.getStudent(rejectedSid)).profile.school);

    const staleSid = await newStudent('材料更新测试', classId);
    let releaseStale;
    let staleStarted = false;
    DB.configureAutoFill({ verify: () => {
      staleStarted = true;
      return new Promise(resolve => { releaseStale = resolve; });
    } });
    const staleRecord = await DB.addRecord(staleSid, { type: 'voice', title: '旧材料', body: card });
    await waitFor(() => staleStarted);
    await DB.deleteRecord(staleRecord.id);
    releaseStale({ ok: true, kept: [0, 1] });
    await DB.autoFillStudent(staleSid);
    assert.ok(!(await DB.getStudent(staleSid)).profile.school, '删除原文后不写入过期候选');

    DB.configureAutoFill({ verify: async () => ({ ok: false }) });
    const fallbackSid = await newStudent('离线测试', classId);
    await DB.addRecord(fallbackSid, { type: 'voice', title: '离线材料', body: card + '\n为什么学：想交流' });
    await DB.autoFillStudent(fallbackSid);
    student = await DB.getStudent(fallbackSid);
    assert.strictEqual(student.profile.school, '示例大学');
    assert.ok(!student.profile.why_oral, 'AI 失败时 medium 候选保持空白');
    console.log('PASS 核验拒绝、并发手填保护、原文删除保护、AI 失败降级沿用原规则');
    assert.deepStrictEqual(errors, []);
  } finally {
    dom.window.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
