/* ============================================================
 * 顶栏数据填充（2026-12-06）
 *
 * 顶栏（shell.html .topbar）显示：今天日期 / 星期 / 老师名。
 * 纯展示，无新功能；搜索按钮走已有的 data-skopen 委托。
 * 老师名在登录后由 boot 写入 S.teacherName，这里轮询补齐。
 * ============================================================ */
(function () {
  'use strict';
  var WK = '日一二三四五六';

  function fill() {
    var d = new Date();
    var dateEl = document.getElementById('tbDate');
    if (dateEl) dateEl.textContent = (d.getMonth() + 1) + '月' + d.getDate() + '日';
    var wkEl = document.getElementById('tbWk');
    if (wkEl) wkEl.textContent = '周' + WK[d.getDay()];
    var raw = '';
    try { raw = String(teacherName() || '').trim(); } catch (err) { raw = ''; }
    var nm = raw && !/^老师$/.test(raw) ? teacherLabel() : '';
    var nameEl = document.getElementById('tbName');
    if (nameEl) nameEl.textContent = nm;
    var avaEl = document.getElementById('tbAva');
    if (avaEl) avaEl.textContent = raw && !/^老师$/.test(raw) ? raw.slice(0, 1) : '师';
  }

  fill();
  /* S.teacherName 是登录后异步写入的，轮询补齐（最多约 24 秒） */
  var t = 0;
  var iv = setInterval(function () {
    fill();
    if (++t > 30) clearInterval(iv);
  }, 800);
})();
