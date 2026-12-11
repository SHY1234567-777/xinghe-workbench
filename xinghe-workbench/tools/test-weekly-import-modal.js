/* 周自评预览保留旧结果时，刷新、加载和微信未就绪状态的回归验证。 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<div id="modalRoot"></div>', { runScripts: 'outside-only' });
const window = dom.window;
window.S = {};
window.DB = {
  getMyTemplates: () => ({}),
  weeklyFieldCount: fields => Object.keys(fields).length
};
window.esc = value => String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
window.anyModalOpen = () => !!(window.S.wkImp && window.S.wkImp.open);
window.eval(fs.readFileSync(path.join(__dirname, '../src/app/07-checkin.js'), 'utf8'));

function staleRows() {
  return Array.from({ length: 13 }, (_, index) => ({
    taken: index === 12,
    studentId: index === 12 ? 'student-12' : '',
    senderName: '测试学生',
    date: '2026-12-11',
    fields: { goal: '练习口语' },
    fieldList: [{ label: '目标' }],
    hitCount: 1,
    highCount: 1
  }));
}

try {
  for (const state of [
    { loading: true, status: { authorized: true } },
    { status: { authorized: false, driver: 'bridge' } },
    { error: '连不上本地小助手' },
    { notLocal: true }
  ]) {
    window.S.wkImp = { open: true, rows: staleRows(), ...state };
    window.renderWkModal();
    assert.ok(window.document.querySelector('[data-wkapply]').disabled);
    assert.ok(window.document.querySelector('.imp-foot').textContent.includes('将写入 0 条'));
    window.renderWkModal();
  }
  console.log('PASS 保留第 13 条匹配结果时，加载、未授权、连接失败和非本机状态可反复重绘');

  const rows = staleRows();
  rows.push({ ...rows[12], fields: { goal: '练习口语', progress: '完成练习' }, timeMs: 2 });
  window.S.wkImp = { open: true, status: { authorized: true }, rows };
  window.renderWkModal();
  assert.strictEqual(window.document.querySelector('[data-wkapply]').disabled, false);
  assert.ok(window.document.querySelector('.imp-foot').textContent.includes('将写入 1 条'));
  assert.ok(window.document.querySelector('tbody').textContent.includes('这条不写入'));
  console.log('PASS 微信恢复后正常预览，同学生同日多条仍只计最完整的一条');

  window.S.wkImp.open = false;
  window.renderWkModal();
  assert.strictEqual(window.document.getElementById('modalRoot').innerHTML, '');
  console.log('PASS 弹窗可关闭并清除遮罩');
} finally {
  dom.window.close();
}
