/* ============================================================
 * 页面角落图案（2026-12-06）
 *
 * 每个功能页一枚对应图案：今天=房子 教学=书 学生=人 升学=阶梯
 * 问卷=表单 作业=笔 复盘=折线 提醒=铃铛 管理=盾 AI=星。
 * 随 hash 路由切换；样式见 src/styles/28-page-motif.css
 * （z-index:-1，压在面板下层，不接触文字）。纯装饰，无逻辑。
 * ============================================================ */
(function () {
  'use strict';

  var SVGS = {
    today: '<path d="M8 22 24 8l16 14"/><path d="M12 20v14a2 2 0 0 0 2 2h20a2 2 0 0 0 2-2V20"/><path d="M20 36V26h8v10"/>',
    teach: '<path d="M24 12c-4-3-10-4-16-3v26c6-1 12 0 16 3 4-3 10-4 16-3V9c-6-1-12 0-16 3z"/><path d="M24 12v26"/>',
    students: '<circle cx="24" cy="15" r="8"/><path d="M8 42c0-9 7-14 16-14s16 5 16 14"/>',
    promo: '<path d="M6 42h36"/><path d="M10 42v-7h8v-8h8v-8h8v-7h8"/>',
    forms: '<rect x="10" y="7" width="28" height="35" rx="3"/><path d="M17 17h14M17 24h14M17 31h8"/>',
    homework: '<path d="M10 41h28"/><path d="M13 33 34 12l6 6-21 21h-6v-6z"/><path d="M31 15l6 6"/>',
    report: '<path d="M7 41h35"/><path d="M11 34l9-9 6 5 13-14"/><circle cx="11" cy="34" r="1.6"/><circle cx="20" cy="25" r="1.6"/><circle cx="26" cy="30" r="1.6"/><circle cx="39" cy="16" r="1.6"/>',
    remind: '<path d="M24 7a10 10 0 0 1 10 10c0 8 2.5 11 4.5 13.5h-29C11.5 28 14 25 14 17A10 10 0 0 1 24 7z"/><path d="M20 36a4.5 4.5 0 0 0 8 0"/>',
    admin: '<path d="M24 6l16 6v12c0 10-7 16.5-16 20.5C15 40.5 8 34 8 24V12l16-6z"/><path d="M17 24l5 5 9-10"/>',
    ai: '<path d="M24 6l5 13 13 5-13 5-5 13-5-13-13-5 13-5 5-13z"/>'
  };
  var WRAP = function (inner) {
    return '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" ' +
           'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
  };

  function key() {
    var h = location.hash || '#/';
    if (h.indexOf('#/teach') === 0 || h.indexOf('#/schedule') === 0 || h.indexOf('#/show') === 0) return 'teach';
    if (h.indexOf('#/students') === 0 || h.indexOf('#/student/') === 0) return 'students';
    if (h.indexOf('#/promo') === 0 || h.indexOf('#/follow') === 0) return 'promo';
    if (h.indexOf('#/forms') === 0 || h.indexOf('#/form/') === 0) return 'forms';
    if (h.indexOf('#/homework') === 0) return 'homework';
    if (h.indexOf('#/report') === 0) return 'report';
    if (h.indexOf('#/remind') === 0) return 'remind';
    if (h.indexOf('#/admin') === 0) return 'admin';
    if (h.indexOf('#/ai') === 0) return 'ai';
    return 'today';
  }

  function update() {
    var svg = WRAP(SVGS[key()] || SVGS.today);
    var el = document.getElementById('pageMotif');
    if (el) el.innerHTML = svg;
    /* 顶栏页签徽章：小尺寸同款图案，永远可见（角落水印可能被面板盖住） */
    var badge = document.getElementById('tbPageIcon');
    if (badge) badge.innerHTML = svg;
  }

  function boot() {
    if (document.getElementById('pageMotif')) return;
    var el = document.createElement('div');
    el.id = 'pageMotif';
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
    /* 顶栏徽章：插在老师名前面 */
    var topbar = document.querySelector('.topbar .tb-user');
    if (topbar && !document.getElementById('tbPageIcon')) {
      var badge = document.createElement('span');
      badge.className = 'tb-page';
      badge.id = 'tbPageIcon';
      badge.setAttribute('aria-hidden', 'true');
      badge.title = '当前页面';
      topbar.parentNode.insertBefore(badge, topbar);
    }
    update();
    window.addEventListener('hashchange', update);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
