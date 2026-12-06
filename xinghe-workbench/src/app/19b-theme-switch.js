/* ============================================================
 * 主题切换（2026-12-06）
 *
 * 四套莫兰迪主题：竹露青提(默认) / 春莓序曲 / 紫薯奶方 / 鲸落于海。
 * 机制：点色点 → body[data-theme] → CSS 变量整体换肤（见
 * src/styles/23~26-theme-*.css）。不碰任何业务逻辑。
 * 选择存 localStorage('xinghe_theme')，刷新后保持。
 * 入口：侧栏底部一排色点（桌面端）。侧栏由登录后的渲染逻辑生成，
 * 所以这里轮询等它出现再注入。
 * ============================================================ */
(function () {
  'use strict';
  var KEY = 'xinghe_theme';
  var THEMES = [
    ['zhuliu', '竹露青提 · 宣纸案头', '#66944F'],
    ['chunmei', '春莓序曲 · 奶油软糖', '#CD6F6F'],
    ['zishu', '紫薯奶方 · 雾紫书房', '#8671AC'],
    ['jingluo', '鲸落于海 · 清爽工作板', '#44649F']
  ];

  /* 尽早恢复上次选择：JS 在 body 末尾执行，body 已存在 */
  var saved = 'zhuliu';
  try { saved = localStorage.getItem(KEY) || 'zhuliu'; } catch (err) { /* 隐私模式等 */ }
  if (saved && saved !== 'zhuliu' && THEMES.some(function (t) { return t[0] === saved; })) {
    document.body.setAttribute('data-theme', saved);
  }

  function markSelected(bar, theme) {
    var dots = bar.querySelectorAll('.theme-dot');
    for (var i = 0; i < dots.length; i++) {
      var t = THEMES[i][0];
      var on = t === theme;
      dots[i].style.boxShadow = on
        ? '0 0 0 2px var(--card), 0 0 0 3.5px ' + THEMES[i][2]
        : 'none';
    }
  }

  function build() {
    var foot = document.querySelector('.side-foot');
    if (!foot || foot.querySelector('.theme-sw')) return false;
    var bar = document.createElement('div');
    bar.className = 'theme-sw';
    bar.style.cssText = 'display:flex;align-items:center;gap:8px;padding:4px 12px 2px;';

    var label = document.createElement('span');
    label.textContent = '主题';
    label.style.cssText = 'font-size:11px;color:var(--ink-3);letter-spacing:1px;flex:none;';
    bar.appendChild(label);

    THEMES.forEach(function (t) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'theme-dot';
      b.title = t[1];
      b.setAttribute('aria-label', '切换主题：' + t[1]);
      b.style.cssText =
        'width:15px;height:15px;border-radius:50%;border:1px solid rgba(0,0,0,.18);' +
        'cursor:pointer;background:' + t[2] + ';padding:0;flex:none;transition:box-shadow .15s;';
      b.addEventListener('click', function () {
        try { localStorage.setItem(KEY, t[0]); } catch (err) { /* 忽略 */ }
        if (t[0] === 'zhuliu') document.body.removeAttribute('data-theme');
        else document.body.setAttribute('data-theme', t[0]);
        markSelected(bar, t[0]);
      });
      bar.appendChild(b);
    });

    markSelected(bar, saved);
    foot.appendChild(bar);
    return true;
  }

  /* 侧栏是登录后由渲染逻辑生成的：轮询等它出现（最多 30 秒） */
  var tries = 0;
  var iv = setInterval(function () {
    if (build()) { clearInterval(iv); }
    else if (++tries > 60) { clearInterval(iv); }
  }, 500);
})();
