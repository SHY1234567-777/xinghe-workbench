/*!
 * 天关登录按钮 <tianguan-button>
 *
 * 跳转登录用：放在业务系统的登录页上，点了跳到本系统后端的 /auth/login（过所 SDK 注册的地址），
 * 由 SDK 把人送到天关登录页，登录完回到本系统。前端不碰密钥和令牌。
 *
 *   <script src="/auth/assets/tianguan-button.js"></script>   过所 SDK 自带这个地址
 *   <tianguan-button return-to="/orders"></tianguan-button>
 *
 * 也可以当 ES 模块引入（Vue、React 等）：import "./tianguan-button.js"
 * 类型声明见同目录的 tianguan-button.d.ts。
 *
 * 属性
 *   href        本系统后端的登录入口，默认 /auth/login。前后端分开部署时写后端的完整地址
 *   return-to   登录后回到本系统的哪个页面，追加为 ?return_to=
 *   variant     solid（默认）/ outline
 *   size        sm（36）/ md（44，默认）/ lg（52）
 *   shape       rect（默认）/ pill
 *   block       撑满父元素的宽度
 *   icon-only   只显示天关标志（读屏软件仍读按钮文字）
 *   label       按钮文字，默认「使用天关登录」
 *   theme       light / dark，不填时跟随系统
 *
 * 事件
 *   tianguan-click  点击时发出，可以 preventDefault() 自己处理跳转（detail.href 是要去的地址），
 *                   之后调用 reset() 恢复按钮
 *
 * 样式变量  --tg-radius（圆角）、--tg-height（高度）、--tg-font（字体）。颜色不开放修改。
 */
(() => {
  "use strict";
  if (typeof window === "undefined" || !window.customElements || customElements.get("tianguan-button")) return;

  const LOGO = `<svg class="logo" viewBox="0 0 230 230" aria-hidden="true" focusable="false">
    <path class="l" d="M0 0H63.6L104.8 41.2A45 45 0 0 1 115 56.8A45 45 0 0 0 115 89.2A45 45 0 0 1 89.2 115A45 45 0 0 0 56.8 115A45 45 0 0 1 41.2 104.8L0 63.6Z"/><path class="r" d="M0 0H63.6L104.8 41.2A45 45 0 0 1 115 56.8A45 45 0 0 0 115 89.2A45 45 0 0 1 89.2 115A45 45 0 0 0 56.8 115A45 45 0 0 1 41.2 104.8L0 63.6Z" transform="rotate(90 115 115)"/><path class="l" d="M0 0H63.6L104.8 41.2A45 45 0 0 1 115 56.8A45 45 0 0 0 115 89.2A45 45 0 0 1 89.2 115A45 45 0 0 0 56.8 115A45 45 0 0 1 41.2 104.8L0 63.6Z" transform="rotate(180 115 115)"/><path class="r" d="M0 0H63.6L104.8 41.2A45 45 0 0 1 115 56.8A45 45 0 0 0 115 89.2A45 45 0 0 1 89.2 115A45 45 0 0 0 56.8 115A45 45 0 0 1 41.2 104.8L0 63.6Z" transform="rotate(270 115 115)"/></svg>`;

  const DARK = `
  --solid-bg: #f4f6fb; --solid-bg-hover: #ffffff; --solid-ink: #141a2e; --solid-logo-l: #172d78; --solid-logo-r: #f0b130;
  --outline-bg: transparent; --outline-bg-hover: rgba(255,255,255,.06); --outline-line: #343c4d; --outline-ink: #e7e9ef;
  --outline-logo-l: #f4f6fb; --outline-logo-r: #f0b130; --focus: #9db4f5;`;

  const CSS = `
:host {
  --solid-bg: #172d78; --solid-bg-hover: #0f1f57; --solid-ink: #ffffff; --solid-logo-l: #ffffff; --solid-logo-r: #f0b130;
  --outline-bg: #ffffff; --outline-bg-hover: #f8f9fb; --outline-line: #d3d8e3; --outline-ink: #141a2e;
  --outline-logo-l: #172d78; --outline-logo-r: #f0b130; --focus: #2f55c8;
  display: inline-block; vertical-align: middle; -webkit-tap-highlight-color: transparent;
}
:host([block]) { display: block; }
:host([hidden]) { display: none; }
:host([theme="dark"]) {${DARK} }
@media (prefers-color-scheme: dark) { :host(:not([theme="light"])) {${DARK} } }
a {
  --h: var(--tg-height, 44px);
  box-sizing: border-box; display: flex; align-items: center; justify-content: center; gap: 10px;
  width: 100%; height: var(--h); min-width: var(--h); padding: 0 calc(var(--h) * .42);
  border: 1px solid transparent; border-radius: var(--tg-radius, 8px);
  background: var(--solid-bg); color: var(--solid-ink);
  font: 500 15px/1 var(--tg-font, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif);
  letter-spacing: .02em; text-decoration: none; white-space: nowrap; cursor: pointer; user-select: none;
  transition: background-color .15s ease, border-color .15s ease, transform .1s ease;
}
a:hover { background: var(--solid-bg-hover); }
a:active { transform: translateY(1px); }
a:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.logo { width: 20px; height: 20px; flex: none; }
.l { fill: var(--solid-logo-l); } .r { fill: var(--solid-logo-r); }

:host([variant="outline"]) a { background: var(--outline-bg); border-color: var(--outline-line); color: var(--outline-ink); }
:host([variant="outline"]) a:hover { background: var(--outline-bg-hover); }
:host([variant="outline"]) .l { fill: var(--outline-logo-l); }
:host([variant="outline"]) .r { fill: var(--outline-logo-r); }

:host([size="sm"]) a { --h: var(--tg-height, 36px); gap: 8px; font-size: 14px; }
:host([size="sm"]) .logo { width: 16px; height: 16px; }
:host([size="lg"]) a { --h: var(--tg-height, 52px); gap: 12px; font-size: 16px; }
:host([size="lg"]) .logo { width: 24px; height: 24px; }
:host([shape="pill"]) a { border-radius: 999px; }
:host([icon-only]) a { width: var(--h); padding: 0; }
:host([icon-only]) .text { display: none; }

/* 跳转中：标志换成转圈，防止连点 */
.spin { display: none; width: 18px; height: 18px; flex: none; box-sizing: border-box; border-radius: 50%;
  border: 2px solid currentColor; border-right-color: transparent; opacity: .8; animation: s .7s linear infinite; }
:host([loading]) a { cursor: default; }
:host([loading]) .logo { display: none; }
:host([loading]) .spin { display: block; }
@keyframes s { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { a { transition: none; } .spin { animation-duration: 2s; } }
`;

  class TianguanButton extends HTMLElement {
    static get observedAttributes() {
      return ["href", "return-to", "label", "loading"];
    }

    constructor() {
      super();
      const root = this.attachShadow({ mode: "open" });
      root.innerHTML = `<style>${CSS}</style><a part="button">${LOGO}<span class="spin" aria-hidden="true"></span><span class="text"></span></a>`;
      this._a = root.querySelector("a");
      this._text = root.querySelector(".text");
      this._a.addEventListener("click", (e) => this._click(e));
      // 从天关登录页按"返回"回来时（页面从缓存里恢复），按钮不能一直转圈
      this._onShow = (e) => {
        if (e.persisted) this.reset();
      };
    }

    connectedCallback() {
      this._render();
      window.addEventListener("pageshow", this._onShow);
    }

    disconnectedCallback() {
      window.removeEventListener("pageshow", this._onShow);
    }

    attributeChangedCallback() {
      this._render();
    }

    // 属性也能用驼峰名读写（Vue、React 按属性传值时用得上）
    get href() {
      return this.getAttribute("href") || "/auth/login";
    }
    set href(value) {
      value ? this.setAttribute("href", value) : this.removeAttribute("href");
    }
    get returnTo() {
      return this.getAttribute("return-to") || "";
    }
    set returnTo(value) {
      value ? this.setAttribute("return-to", value) : this.removeAttribute("return-to");
    }
    get label() {
      return this.getAttribute("label") || "使用统一认证登录";
    }
    set label(value) {
      value ? this.setAttribute("label", value) : this.removeAttribute("label");
    }

    /** 点击后要去的地址：href 加上 ?return_to=。 */
    get target() {
      if (!this.returnTo) return this.href;
      const url = new URL(this.href, location.href);
      url.searchParams.set("return_to", this.returnTo);
      return url.origin === location.origin ? url.pathname + url.search : url.href;
    }

    /** 恢复成可以点的样子（preventDefault 后自己处理跳转失败时调用）。 */
    reset() {
      this.removeAttribute("loading");
    }

    _render() {
      const busy = this.hasAttribute("loading");
      this._a.href = this.target;
      this._text.textContent = this.label;
      this._a.setAttribute("aria-label", this.label);
      busy ? this._a.setAttribute("aria-busy", "true") : this._a.removeAttribute("aria-busy");
      busy ? this._a.setAttribute("aria-disabled", "true") : this._a.removeAttribute("aria-disabled");
    }

    _click(e) {
      if (this.hasAttribute("loading")) {
        e.preventDefault();
        return;
      }
      // 用新标签页、新窗口打开时照常交给浏览器，本页的按钮不转圈
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      const proceed = this.dispatchEvent(
        new CustomEvent("tianguan-click", {
          bubbles: true,
          composed: true,
          cancelable: true,
          detail: { href: this.target },
        }),
      );
      if (!proceed) {
        e.preventDefault();
        return;
      }
      this.setAttribute("loading", "");
    }
  }

  customElements.define("tianguan-button", TianguanButton);
})();
