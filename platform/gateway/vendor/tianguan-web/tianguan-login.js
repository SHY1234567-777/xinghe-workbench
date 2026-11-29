/*!
 * 天关登录卡片 <tianguan-login>
 *
 * 嵌入登录用：放进 H5 页面、App 的网页视图或混合应用里，用户不跳转天关，
 * 登录名和密码交给本系统后端（过所 SDK 的 POST /auth/token），换回会话令牌。
 *
 *   <tianguan-login endpoint="/auth/token"></tianguan-login>
 *   <script src="tianguan-login.js"></script>
 *   <script>
 *     document.querySelector("tianguan-login").addEventListener("tianguan-login", (e) => {
 *       const { token, expiresIn, principal } = e.detail;  // 之后每个请求带 Authorization: Bearer <token>
 *     });
 *   </script>
 *
 * 属性
 *   endpoint     本系统后端的登录地址，默认 /auth/token
 *   recover-url  "忘记密码？"打开的地址，默认天关的重置密码页
 *   theme        light / dark，不填时跟随系统
 *
 * 样式可以用 CSS 变量微调：--tg-accent（主按钮）、--tg-radius（圆角）、--tg-font（字体）。
 * 卡片不保存令牌：存在哪里（内存、安全存储）由接入的应用决定。
 */
(() => {
  "use strict";
  if (customElements.get("tianguan-login")) return;

  const RECOVER = "https://idaas.xinghexingsui.com/recover";

  const LOGO = `<svg viewBox="6 6 52 52" aria-hidden="true" focusable="false">
    <path class="l" d="M32 8A24 24 0 0 0 32 56V42H40V22H32Z" transform="translate(-1.4 0)"/>
    <path class="r" d="M32 8A24 24 0 0 1 32 56V42H40V22H32Z" transform="translate(1.4 0)"/></svg>`;
  const EYE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>`;
  const EYE_OFF = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.6A9.7 9.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.7M6.4 6.9A16.6 16.6 0 0 0 2.5 12S6 18.5 12 18.5a9.4 9.4 0 0 0 4.2-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>`;
  const ALERT = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.2v.3"/></svg>`;

  const CSS = `
:host {
  --page: #f2f4f5; --surface: #fff; --surface-2: #f7f8f9; --line: #e4e8eb; --line-strong: #d0d7dc;
  --ink: #16202a; --ink-2: #505c66; --ink-3: #87929a; --bad: #b5412e; --focus: #2f6290;
  --logo-l: #132133; --logo-r: #c23b2a;
  --accent: var(--tg-accent, #b5412e); --accent-deep: color-mix(in srgb, var(--accent) 85%, #000);
  --radius: var(--tg-radius, 12px);
  --hei: var(--tg-font, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif);
  --song: "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", STSong, SimSun, serif;
  display: block; max-width: 400px; color: var(--ink); font: 15px/1.6 var(--hei);
  -webkit-text-size-adjust: 100%;
}
:host([hidden]) { display: none; }
@media (prefers-color-scheme: dark) {
  :host(:not([theme="light"])) {
    --surface: #141f2c; --surface-2: #182434; --line: #233243; --line-strong: #2f4256;
    --ink: #e6ecef; --ink-2: #a5b2bc; --ink-3: #74838f; --bad: #ec8775; --focus: #8cb7e3;
    --logo-l: #f6f9f9; --logo-r: #e36a58; --accent: var(--tg-accent, #c9533e);
  }
}
:host([theme="dark"]) {
  --surface: #141f2c; --surface-2: #182434; --line: #233243; --line-strong: #2f4256;
  --ink: #e6ecef; --ink-2: #a5b2bc; --ink-3: #74838f; --bad: #ec8775; --focus: #8cb7e3;
  --logo-l: #f6f9f9; --logo-r: #e36a58; --accent: var(--tg-accent, #c9533e);
}
* { box-sizing: border-box; }
.card {
  background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 32px 28px 24px; box-shadow: 0 1px 2px rgba(16, 28, 42, .04), 0 12px 32px -18px rgba(16, 28, 42, .18);
}
.brand { display: flex; align-items: center; gap: 12px; margin-bottom: 28px; }
.brand svg { width: 40px; height: 40px; flex: none; }
.brand .l { fill: var(--logo-l); } .brand .r { fill: var(--logo-r); }
.brand b { display: block; font: 700 21px/1.2 var(--song); letter-spacing: 5px; }
.brand span { display: block; margin-top: 3px; font-size: 13px; color: var(--ink-3); letter-spacing: 1px; }
form { display: grid; gap: 16px; margin: 0; }
label { display: block; margin-bottom: 6px; font-size: 14px; color: var(--ink-2); }
.field { position: relative; }
input {
  width: 100%; height: 44px; padding: 0 14px; border: 1px solid var(--line-strong); border-radius: 8px;
  background: var(--surface); color: var(--ink); font: 16px/1.2 var(--hei); outline: none;
  transition: border-color .15s, box-shadow .15s; -webkit-appearance: none; appearance: none;
}
input::placeholder { color: var(--ink-3); }
input:focus { border-color: var(--focus); box-shadow: 0 0 0 3px color-mix(in srgb, var(--focus) 20%, transparent); }
input[aria-invalid="true"] { border-color: var(--bad); }
.field input[type="password"], .field input.revealable { padding-right: 46px; }
.reveal {
  position: absolute; right: 4px; top: 4px; width: 36px; height: 36px; display: grid; place-items: center;
  border: 0; border-radius: 6px; background: none; color: var(--ink-3); cursor: pointer;
}
.reveal:hover { color: var(--ink-2); }
.reveal:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.reveal svg, .error svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.error {
  display: flex; gap: 8px; align-items: flex-start; margin: 0; padding: 10px 12px; border-radius: 8px;
  background: color-mix(in srgb, var(--bad) 9%, var(--surface)); color: var(--bad); font-size: 14px; line-height: 1.5;
}
.error svg { flex: none; margin-top: 1px; }
.error[hidden] { display: none; }
button.submit {
  position: relative; height: 46px; margin-top: 8px; border: 0; border-radius: 8px; cursor: pointer;
  background: var(--accent); color: #fff; font: 600 16px/1 var(--hei); letter-spacing: 2px;
  transition: background .15s, transform .05s;
}
button.submit:hover { background: var(--accent-deep); }
button.submit:active { transform: translateY(1px); }
button.submit:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
button.submit[aria-busy="true"] { cursor: progress; color: transparent; }
button.submit[aria-busy="true"]::after {
  content: ""; position: absolute; inset: 0; margin: auto; width: 18px; height: 18px; border-radius: 50%;
  border: 2px solid rgba(255,255,255,.35); border-top-color: #fff; animation: spin .7s linear infinite;
}
@keyframes spin { to { transform: rotate(1turn); } }
@media (prefers-reduced-motion: reduce) { button.submit[aria-busy="true"]::after { animation-duration: 2s; } }
.foot { display: flex; justify-content: flex-end; margin-top: 18px; }
.foot a { color: var(--ink-3); font-size: 13px; text-decoration: none; }
.foot a:hover { color: var(--ink-2); text-decoration: underline; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
@media (max-width: 360px) { .card { padding: 26px 20px 20px; } }
`;

  class TianguanLogin extends HTMLElement {
    static get observedAttributes() { return ["recover-url"]; }

    constructor() {
      super();
      const root = this.attachShadow({ mode: "open" });
      root.innerHTML = `<style>${CSS}</style>
<div class="card" part="card">
  <div class="brand">${LOGO}<div><b>天关</b><span>星禾星穗统一登录</span></div></div>
  <form novalidate>
    <div>
      <label for="u">登录名</label>
      <input id="u" name="username" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="254" required>
    </div>
    <div>
      <label for="p">密码</label>
      <div class="field">
        <input id="p" name="password" type="password" autocomplete="current-password" maxlength="256" required>
        <button class="reveal" type="button" aria-label="显示密码" aria-pressed="false">${EYE}</button>
      </div>
    </div>
    <p class="error" role="alert" hidden>${ALERT}<span></span></p>
    <button class="submit" type="submit">登录</button>
  </form>
  <div class="foot"><a class="recover" href="${RECOVER}" target="_blank" rel="noopener">忘记密码？</a></div>
  <span class="sr" aria-live="polite"></span>
</div>`;
      this._form = root.querySelector("form");
      this._user = root.getElementById("u");
      this._pass = root.getElementById("p");
      this._error = root.querySelector(".error");
      this._submit = root.querySelector(".submit");
      this._live = root.querySelector(".sr");
      const reveal = root.querySelector(".reveal");
      reveal.addEventListener("click", () => {
        const show = this._pass.type === "password";
        this._pass.type = show ? "text" : "password";
        reveal.innerHTML = show ? EYE_OFF : EYE;
        reveal.setAttribute("aria-label", show ? "隐藏密码" : "显示密码");
        reveal.setAttribute("aria-pressed", String(show));
        this._pass.focus();
      });
      this._form.addEventListener("submit", (e) => { e.preventDefault(); this.submit(); });
      for (const input of [this._user, this._pass]) {
        input.addEventListener("input", () => { input.removeAttribute("aria-invalid"); });
      }
    }

    connectedCallback() { this._syncRecover(); }
    attributeChangedCallback() { this._syncRecover(); }

    _syncRecover() {
      const link = this.shadowRoot.querySelector(".recover");
      link.href = this.getAttribute("recover-url") || RECOVER;
    }

    /** 清空并聚焦登录名，用于退出后回到登录卡片。 */
    reset() {
      this._form.reset();
      this._showError("");
      this._user.focus();
    }

    /** 显示一条错误（例如应用自己的校验结果）。空字符串表示清除。 */
    showError(message) { this._showError(message); }

    async submit() {
      if (this._submit.getAttribute("aria-busy") === "true") return;
      const username = this._user.value.trim();
      const password = this._pass.value;
      if (!username || !password) {
        const empty = !username ? this._user : this._pass;
        empty.setAttribute("aria-invalid", "true");
        empty.focus();
        return this._showError(!username ? "请填写登录名。" : "请填写密码。");
      }
      this._busy(true);
      let response, body = null;
      try {
        response = await fetch(this.getAttribute("endpoint") || "/auth/token", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ username, password }),
          credentials: "omit",
          cache: "no-store",
        });
        body = await response.json().catch(() => null);
      } catch (_) {
        this._busy(false);
        return this._showError("连不上服务器，请检查网络后重试。");
      }
      this._busy(false);
      if (!response.ok || !body || !body.token) {
        const message = (body && body.message) || "登录没有完成，请稍后再试。";
        if (body && body.error === "LOGIN_FAILED") {
          this._pass.value = "";
          this._pass.setAttribute("aria-invalid", "true");
          this._pass.focus();
        }
        this.dispatchEvent(new CustomEvent("tianguan-login-error", {
          detail: { status: response.status, error: body && body.error, message }, bubbles: true, composed: true,
        }));
        return this._showError(message);
      }
      this._pass.value = "";
      this._showError("");
      this._live.textContent = "登录成功";
      this.dispatchEvent(new CustomEvent("tianguan-login", {
        detail: { token: body.token, expiresIn: body.expires_in, principal: body.principal },
        bubbles: true, composed: true,
      }));
    }

    _busy(on) {
      this._submit.setAttribute("aria-busy", String(on));
      this._submit.disabled = on;
      this._live.textContent = on ? "正在登录" : "";
    }

    _showError(message) {
      this._error.hidden = !message;
      this._error.querySelector("span").textContent = message;
    }
  }

  customElements.define("tianguan-login", TianguanLogin);
})();
