  DB.configureAutoFill({
    verify: aiVerifyAutoFill,
    onResult: function (result) {
      S.studentAutoFill = S.studentAutoFill || {};
      S.studentAutoFill[result.studentId] = result;
      if (S.currentHash !== '#/student/' + result.studentId) return;
      var status = document.querySelector('[data-autofill-status]');
      if (status) status.textContent = studentAutoFillMessage(result);
      /* 核验在后台完成，输入期间只更新状态，避免重绘吞掉老师的草稿。 */
      var active = document.activeElement;
      if (!result.busy && result.count && !S.editingProfile && !S.weeklyForm && !S.recForm &&
          !S.recAi && !S.pasteOpen && !S.statusPanel &&
          !(active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) {
        renderStudent(result.studentId);
      }
    }
  });

  /* ---------- 登录页 ----------
   * 数据在云端，按账号隔离，所以进来先登录。
   * 输入框全程不重建：打字时只改状态，倒计时只改按钮文字，避免打断输入法。 */
  /* 登录态：mode=password 默认（手机号+密码），code=验证码（首次注册/忘记密码用）。
   * 密码只存在这个对象里用于提交，不写 localStorage、不回显。 */
  var loginState = { mode: 'password', purpose: 'login', phone: '', code: '',
    pwd1: '', pwd2: '', isNew: null, sending: false, err: '', sent: false, countdown: 0 };

  function setLoginErr(msg) {
    loginState.err = msg || '';
    var el = document.getElementById('lgErr');
    if (el) el.textContent = loginState.err;
  }

  function renderLogin() {
    var v = document.getElementById('view');
    var cd = loginState.countdown;
    var isCode = loginState.mode === 'code';
    /* 登录页不显示侧栏：那里的每一项点进去都会被门禁弹回来 */
    document.body.classList.add('login-mode');
    /* 左栏只在签名对照表里出现，不写死任何数据 —— 登录前没有数据可展示，
     * 硬塞「今天 3 节课」这种假数字，老师第一次打开就会觉得不靠谱。 */
    var hero = '' +
      '<div class="lg-hero">' +
        '<div>' +
          '<div class="lg-eyebrow">Xinghe · Intelligent Teacher Workbench</div>' +
          '<h1 class="lg-title">今天要做的，<em>一屏看完</em></h1>' +
          '<p class="lg-lead">课表、班级、学生、作业、周报都在一处。<br>' +
          '数据存在云端，换电脑、清缓存、换浏览器都能找回来。</p>' +
          '<ul class="lg-points">' +
            '<li><span><b>今日</b>：几节课、几件事、哪件该先做，同屏排开</span></li>' +
            '<li><span><b>升学与跟进</b>：还差多少人、哪个班拖后腿、今天该跟谁</span></li>' +
            '<li><span><b>课堂展示</b>：分组、点评、四维判档、反馈单一次导出</span></li>' +
          '</ul>' +
        '</div>' +
        '<div class="lg-foot">英语口语教学 · 教务处数据按账号隔离</div>' +
      '</div>';

    var h = '';
    h += '<div class="login-wrap">' + hero + '<div class="login-card">';
    h += '<h1 class="lg-h">欢迎回来</h1>';
    if (!isCode) {
      /* 默认：手机号 + 密码 —— 只有第一次（或忘记密码）才需要验证码 */
      h += '<p class="lg-s">用手机号和密码登录。第一次用请走验证码。</p>';
      h += '<div class="lg-fld"><label>手机号</label><div class="lg-row">' +
           '<input id="lgPhone" type="tel" inputmode="numeric" maxlength="11" placeholder="11 位手机号" value="' + esc(loginState.phone) + '">' +
           '</div></div>';
      h += '<div class="lg-fld"><label>密码</label><div class="lg-row">' +
           '<input id="lgPwd" type="password" autocomplete="current-password" placeholder="登录密码">' +
           '<button class="btn-primary" id="lgGoPw">登录</button>' +
           '</div></div>';
      h += '<div class="lg-err" id="lgErr">' + esc(loginState.err) + '</div>';
      h += '<div class="lg-row" style="margin-top:10px">' +
           '<button class="btn-ghost" id="lgToCode" style="font-size:15px">验证码登录 ›</button>' +
           '<button class="btn-ghost" id="lgToForgot" style="font-size:15px">忘记密码？重设 ›</button></div>';
      h += '<div class="lg-div">或者</div>';
      h += '<button class="btn-ghost" id="lgWb" style="width:100%;padding:10px;font-size:16px">使用 WorkBuddy 登录</button>';
      h += '<div class="lg-note">第一次用？点「验证码登录」，验证后设一个密码。忘了密码点「忘记密码」，验证后设个新的。</div>';
    } else {
      var forgot = loginState.purpose === 'forgot';
      h += '<p class="lg-s">' + (forgot ? '输入注册时的手机号，收验证码后设置一个新密码，之后就能用密码登录。' :
        '第一次用会注册并让你设一个密码；老手机号验证后直接进入。') + '</p>';
      h += '<div class="lg-fld"><label>手机号</label><div class="lg-row">' +
           '<input id="lgPhone" type="tel" inputmode="numeric" maxlength="11" placeholder="11 位手机号" value="' + esc(loginState.phone) + '">' +
           '<button class="btn-ghost" id="lgSend"' + (loginState.sending || cd > 0 ? ' disabled style="opacity:.5"' : '') + '>' +
           (cd > 0 ? (cd + ' 秒') : (loginState.sent ? '重发验证码' : '获取验证码')) + '</button>' +
           '</div></div>';
      if (forgot) {
        if (loginState.sent && loginState.isNew === false) {
          /* 已注册手机号：验证码 + 新密码两步完成重设 */
          h += '<div class="lg-fld"><label>验证码</label><div class="lg-row">' +
               '<input id="lgCode" type="text" inputmode="numeric" maxlength="6" placeholder="短信里的 6 位数字" value="' + esc(loginState.code) + '">' +
               '</div></div>';
          h += '<div class="lg-fld"><label>设置新密码（8 位以上，以后用它登录）</label><div class="lg-row">' +
               '<input id="lgPwd1" type="password" autocomplete="new-password" placeholder="至少 8 位">' +
               '</div></div>';
          h += '<div class="lg-fld"><label>再输一遍新密码</label><div class="lg-row">' +
               '<input id="lgPwd2" type="password" autocomplete="new-password" placeholder="两次要一样">' +
               '<button class="btn-primary" id="lgGo"' + (loginState.sent ? '' : ' disabled style="opacity:.5"') + '>重设密码并进入</button></div></div>';
        } else if (loginState.sent) {
          h += '<div class="lg-note">这个手机号还没注册过，点下面「返回密码登录」，用「验证码登录」注册。</div>';
        } else {
          h += '<div class="lg-note">验证码发出去后，这里会出现新密码输入框。</div>';
        }
      } else if (loginState.isNew === false) {
        /* 已注册的手机号：验证码验证后直接进入 */
        h += '<div class="lg-fld"><label>验证码</label><div class="lg-row">' +
             '<input id="lgCode" type="text" inputmode="numeric" maxlength="6" placeholder="短信里的 6 位数字" value="' + esc(loginState.code) + '">' +
             '<button class="btn-primary" id="lgGo"' + (loginState.sent ? '' : ' disabled style="opacity:.5"') + '>' +
             '登录</button></div></div>';
      } else {
        /* 新号码：验证码 + 设置密码，一次完成注册 */
        h += '<div class="lg-fld"><label>验证码</label><div class="lg-row">' +
             '<input id="lgCode" type="text" inputmode="numeric" maxlength="6" placeholder="短信里的 6 位数字" value="' + esc(loginState.code) + '">' +
             '</div></div>';
        h += '<div class="lg-fld"><label>设置密码（8 位以上，以后用它登录）</label><div class="lg-row">' +
             '<input id="lgPwd1" type="password" autocomplete="new-password" placeholder="至少 8 位">' +
             '</div></div>';
        h += '<div class="lg-fld"><label>再输一遍密码</label><div class="lg-row">' +
             '<input id="lgPwd2" type="password" autocomplete="new-password" placeholder="两次要一样">' +
             '<button class="btn-primary" id="lgGo"' + (loginState.sent ? '' : ' disabled style="opacity:.5"') + '>完成注册</button></div></div>';
      }
      h += '<div class="lg-err" id="lgErr">' + esc(loginState.err) + '</div>';
      h += '<div class="lg-row" style="margin-top:10px">' +
           '<button class="btn-ghost" id="lgBack" style="font-size:15px">‹ 返回密码登录</button></div>';
      h += '<div class="lg-div">或者</div>';
      h += '<button class="btn-ghost" id="lgWb" style="width:100%;padding:10px;font-size:16px">使用 WorkBuddy 登录</button>';
      h += '<div class="lg-note">' + (forgot ? '重设成功后会自动用新密码进入工作台。没收到短信就等倒计时结束重发。'
        : '没收到短信就等倒计时结束重发。') + '</div>';
    }
    h += '</div></div>';
    v.innerHTML = h;
    bindLogin();
  }

  function bindLogin() {
    var p = document.getElementById('lgPhone');
    var c = document.getElementById('lgCode');
    var pw = document.getElementById('lgPwd');
    var p1 = document.getElementById('lgPwd1');
    var p2 = document.getElementById('lgPwd2');
    if (p) p.addEventListener('input', function (e) { loginState.phone = e.target.value; });
    if (c) {
      c.addEventListener('input', function (e) { loginState.code = e.target.value; });
      c.addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });
    }
    if (pw) {
      pw.addEventListener('input', function (e) { loginState.pwd1 = e.target.value; });
      pw.addEventListener('keydown', function (e) { if (e.key === 'Enter') doPasswordLogin(); });
    }
    if (p1) p1.addEventListener('input', function (e) { loginState.pwd1 = e.target.value; });
    if (p2) {
      p2.addEventListener('input', function (e) { loginState.pwd2 = e.target.value; });
      p2.addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });
    }
    var sb = document.getElementById('lgSend');
    if (sb) sb.addEventListener('click', sendCode);
    var gb = document.getElementById('lgGo');
    if (gb) gb.addEventListener('click', doLogin);
    var gp = document.getElementById('lgGoPw');
    if (gp) gp.addEventListener('click', doPasswordLogin);
    var tc = document.getElementById('lgToCode');
    if (tc) tc.addEventListener('click', function () {
      loginState.mode = 'code'; loginState.purpose = 'login';
      loginState.isNew = null; loginState.sent = false;
      loginState.pwd1 = ''; loginState.pwd2 = ''; setLoginErr('');
      renderLogin();
    });
    var tf = document.getElementById('lgToForgot');
    if (tf) tf.addEventListener('click', function () {
      loginState.mode = 'code'; loginState.purpose = 'forgot';
      loginState.isNew = null; loginState.sent = false;
      loginState.pwd1 = ''; loginState.pwd2 = ''; setLoginErr('');
      renderLogin();
    });
    var bk = document.getElementById('lgBack');
    if (bk) bk.addEventListener('click', function () {
      loginState.mode = 'password'; loginState.purpose = 'login';
      loginState.isNew = null; loginState.sent = false;
      loginState.pwd1 = ''; loginState.pwd2 = ''; setLoginErr('');
      renderLogin();
    });
    var wb = document.getElementById('lgWb');
    if (wb) wb.addEventListener('click', doWorkBuddy);
    if (p && !loginState.phone) p.focus();
  }

  async function sendCode() {
    var phone = String(loginState.phone || '').trim();
    if (!/^1\d{10}$/.test(phone)) { setLoginErr('请输入正确的 11 位手机号'); return; }
    setLoginErr('');
    loginState.sending = true;
    var b = document.getElementById('lgSend');
    if (b) { b.disabled = true; b.textContent = '发送中…'; }
    var r = (loginState.purpose === 'forgot')
      ? await DB.sendPhoneResetCode(phone)
      : await DB.sendPhoneCode(phone);
    loginState.sending = false;
    if (!r.ok) { setLoginErr(r.error); renderLogin(); return; }
    loginState.sent = true;
    loginState.isNew = (r.isExistingUser === false);   /* 新号码 → 出现设密码框 */
    loginState.countdown = 60;
    renderLogin();
    toast('验证码已发送，看短信');
    var t = setInterval(function () {
      loginState.countdown -= 1;
      var bb = document.getElementById('lgSend');
      if (!bb) { clearInterval(t); return; }
      if (loginState.countdown <= 0) {
        clearInterval(t);
        loginState.countdown = 0;
        bb.textContent = '重发验证码'; bb.disabled = false; bb.style.opacity = '';
        return;
      }
      bb.textContent = loginState.countdown + ' 秒';
    }, 1000);
  }

  async function doLogin() {
    if (loginState.purpose === 'forgot') return doResetPassword();
    if (!loginState.sent) { setLoginErr('先点「获取验证码」'); return; }
    /* 新号码必须顺手把密码设了——以后就不用再收验证码 */
    var isNew = loginState.isNew !== false;
    var pwd = '';
    if (isNew) {
      pwd = String(loginState.pwd1 || '');
      if (pwd.length < 8) { setLoginErr('密码至少 8 位，以后就用它登录了'); return; }
      if (pwd !== String(loginState.pwd2 || '')) { setLoginErr('两次输入的密码不一样'); return; }
    }
    setLoginErr('登录中…');
    var r = await DB.verifyPhoneCode(loginState.code, { password: pwd });
    if (!r.ok) { setLoginErr(r.error); return; }
    await enterApp();
  }

  /* 忘记密码：验证码 + 新密码 → 重设 → 自动用新密码进入 */
  async function doResetPassword() {
    if (!loginState.sent) { setLoginErr('先点「获取验证码」'); return; }
    var pwd = String(loginState.pwd1 || '');
    if (pwd.length < 8) { setLoginErr('密码至少 8 位，重设以后就用它登录'); return; }
    if (pwd !== String(loginState.pwd2 || '')) { setLoginErr('两次输入的密码不一样'); return; }
    setLoginErr('重设密码中…');
    var r = await DB.resetPasswordByPhone(loginState.code, pwd);
    if (!r.ok) { setLoginErr(r.error); return; }
    loginState.pwd1 = ''; loginState.pwd2 = '';
    loginState.mode = 'password'; loginState.purpose = 'login';
    if (r.signedIn === false) {
      setLoginErr(r.hint || '密码已重设，请用新密码登录');
      renderLogin();
      return;
    }
    await enterApp();
  }

  /* ---------- 记住登录 ----------
   * 云 SDK 的登录态只在内存，刷新就没了，老师每天都要重新收验证码。
   * 这里把「手机号 + 密码」本机记一份（简单混淆，不是加密），
   * 下次打开自动静默登录；30 天或密码改了就失效，回到手动登录。 */
  var REMEMBER_KEY = 'cici_remember_login';
  var REMEMBER_DAYS = 30;
  function obf(s) {
    try { return btoa(unescape(encodeURIComponent(String(s)))).split('').reverse().join(''); } catch (e) { return String(s); }
  }
  function deobf(s) {
    try { return decodeURIComponent(escape(atob(String(s).split('').reverse().join('')))); } catch (e) { return String(s); }
  }
  function rememberGet() {
    try {
      var raw = localStorage.getItem(REMEMBER_KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || !/^1\d{10}$/.test(String(o.phone || '')) || !o.pwd) return null;
      if (!o.at || Date.now() - o.at > REMEMBER_DAYS * 86400000) { localStorage.removeItem(REMEMBER_KEY); return null; }
      return { phone: String(o.phone), pwd: deobf(o.pwd) };
    } catch (e) { return null; }
  }
  function rememberSet(phone, pwd) {
    try {
      localStorage.setItem(REMEMBER_KEY, JSON.stringify({ phone: String(phone), pwd: obf(pwd), at: Date.now() }));
    } catch (e) { /* 隐私模式写不进去就算了 */ }
  }
  function rememberClear() {
    try { localStorage.removeItem(REMEMBER_KEY); } catch (e) { /* 忽略 */ }
  }
  window.ciciForgetLogin = rememberClear;

  /* 云端认证网关背后的实例大半是坏的：实测单发只有约 20% 能通，
   * 失败要等网关 10 秒超时。两个对策：
   *   1) 并发抢答，谁先成功立刻返回，不等慢的那几路；
   *   2) 多轮，每轮 8 路。单轮成功 ≈83%，两轮 ≈97%。 */
  function isTransientErr(msg) {
    return /bad gateway|502|503|504|超时|timed? ?out|network|failed before a response|云服务没连上/i.test(String(msg || ''));
  }

  /* 第一个成功就 resolve；全失败 resolve(null)，不抛异常 */
  function firstOk(promises) {
    return new Promise(function (resolve) {
      var pending = promises.length;
      var settled = false;
      if (!pending) { resolve(null); return; }
      promises.forEach(function (p) {
        Promise.resolve(p).then(function (r) {
          if (settled) return;
          if (r && r.ok) { settled = true; resolve(r); return; }
          pending--;
          if (pending <= 0) { settled = true; resolve(null); }
        }, function () {
          if (settled) return;
          pending--;
          if (pending <= 0) { settled = true; resolve(null); }
        });
      });
    });
  }

  async function raceLogin(phone, pwd, rounds) {
    var last = { ok: false, error: '登录失败' };
    for (var round = 1; round <= (rounds || 2); round++) {
      if (round > 1) setLoginErr('服务有点慢，正在重试（' + round + '/' + rounds + '）…');
      var batch = [];
      var fatal = null;
      for (var i = 0; i < 8; i++) {
        batch.push(DB.signInWithPassword({ phone: phone, password: pwd }).then(function (r) {
          if (r && !r.ok && r.fatal && !fatal) fatal = r;
          return r;
        }));
      }
      var hit = await firstOk(batch);
      if (hit) return hit;
      batch = null;
      /* 账号不存在 / 密码错：这是确定结果，再重试 24 次只会让人以为卡死 */
      if (fatal) return { ok: false, error: fatal.error };
      last = { ok: false, error: 'bad gateway（云端认证暂不可用）' };
    }
    return last;
  }

  async function doPasswordLogin() {
    var phone = String(loginState.phone || '').trim();
    if (!/^1\d{10}$/.test(phone)) { setLoginErr('请输入正确的 11 位手机号'); return; }
    if (!loginState.pwd1) { setLoginErr('请输入密码'); return; }
    var pwd = loginState.pwd1;
    setLoginErr('登录中…');
    var r = await raceLogin(phone, pwd, 3);
    if (!r.ok) {
      setLoginErr(isTransientErr(r.error)
        ? '云端认证这会儿不稳定，再点一次「登录」通常就好了'
        : r.error);
      return;
    }
    /* 用密码登录成功才记住（验证码登录没有密码可存） */
    rememberSet(phone, pwd);
    loginState.pwd1 = ''; loginState.pwd2 = '';
    await enterApp();
  }

  /* 问问AI：Enter 发送，Shift+Enter 换行 */
  document.addEventListener('keydown', function (e) {
    if (!e.target || e.target.id !== 'aiInput') return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); aiSend(); }
  });

  /* 待办：快速添加表单 */
  document.addEventListener('submit', function (e) {
    if (!e.target || e.target.id !== 'tdForm') return;
    e.preventDefault();
    tdAddFromForm(e.target);
  });

  /* 兜底：任何处理器里抛的异常都不许静默消失。
   * 为什么必须加：页面的事件处理器全是委托的 async 函数，里面一句 TypeError
   * 就会变成 unhandled rejection —— 老师看到的是「点了没反应」，既没有 toast
   * 也没有报错弹窗，只能截图来问。2026-12-05 的「交接学生」就是这么漏的。
   * 现在至少会弹一句「操作没完成：xxx」，同时把完整堆栈留在控制台。 */
  var errToastAt = {};                 /* 同一条错误 5 秒内只弹一次，避免刷屏 */
  /* 断网/中断类的 rejection 不弹（切页时被取消的请求很常见），只留控制台 */
  var QUIET_ERR = /(abort|aborted|failed to fetch|networkerror|load failed|network request failed|请求失败)/i;
  function reportRuntimeError(kind, err) {
    var raw = (err && (err.message || err.reason && (err.reason.message || err.reason))) || '';
    var msg = String(raw || '未知错误').split('\n')[0].slice(0, 80);
    try {
      console.error('[' + kind + ']', err && (err.reason || err));
      /* 给冒烟测试留个标记：tools/smoke-buttons.js 靠它判断有没有真异常 */
      window.__ciciLastError = msg;
      window.__ciciLastErrorAt = Date.now();
    } catch (e) { /* 控制台不可用也继续 */ }
    if (QUIET_ERR.test(msg)) return;
    var now = Date.now();
    if (errToastAt[msg] && now - errToastAt[msg] < 5000) return;
    errToastAt[msg] = now;
    if (typeof toast === 'function') toast('操作没完成：' + msg, null, 'err');
  }
  window.addEventListener('unhandledrejection', function (e) {
    reportRuntimeError('unhandledRejection', e.reason);
    if (e.preventDefault) e.preventDefault();
  });
  window.addEventListener('error', function (e) {
    /* 资源加载失败（img/script 404）没有 message 上的业务含义，跳过 */
    if (!e || !e.message) return;
    reportRuntimeError('error', e.error || e.message);
  });

  if (window.__CICI_TEST) {
    window.__ciciLogin = loginState;
    window.__ciciAi = { state: aiState, render: renderAi, send: aiSend, addAttachments: aiAddAttachments, paste: aiComposerPaste, handleDroppedFiles: aiHandleDroppedFiles, removeAttachment: aiRemovePendingAttachment, confirm: aiConfirm, cancel: aiCancel, execRead: aiExecRead, execWrite: aiExecWrite, tools: AI_TOOLS, picker: aiExportPicker, undo: aiUndo, trim: aiTrimMessages, call: aiCallModel };
  }

  async function doWorkBuddy() {
    setLoginErr('');
    var r = await DB.signInWithWorkBuddy();
    if (!r.ok) { setLoginErr(r.error); return; }
    location.assign(r.url);        /* 必须同标签页跳转，换标签会丢 PKCE 凭证 */
  }

  /* 新部署（天关登录 + 容器 nginx 发静态文件）没有入口层注入 __TG_USER，
   * 原来的身份只能靠服务端替换 HTML。这里改成页面自己问网关要一次。
   * 拿到之后：提醒功能有 sub 可用，管理员判定认后端 role，不再查旧云表。 */
  async function loadIdentity() {
    try {
      var r = await fetch('/api/session', { credentials: 'same-origin' });
      if (!r.ok) return;                     /* 401 = 没登录，走登录页 */
      var j = await r.json();
      if (j && j.ok && j.user) {
        window.__TG_USER = j.user;
        S.isAdmin = !!j.user.is_admin;
        if (typeof updateAdminNav === 'function') updateAdminNav();
      }
    } catch (e) { /* 拿不到就保持原样，不影响使用 */ }
  }

  async function enterApp() {
    document.getElementById('view').innerHTML = '<div class="empty">正在读取云端数据…</div>';
    await DB.cloudBoot();
    var st0 = await DB.cloudState();
    S.cloudSignedIn = !!st0.signedIn;
    bindCloudState();
    if (!S.cloudSignedIn) {
      /* 生产环境不该出现登录页：容器 nginx 用 auth_request 挡着，页面能加载
       * 就说明门禁已经放行。真走到这里只有两种可能：
       *   1) 页面来自本地缓存（旧版），会话早就失效；
       *   2) 会话在页面加载后被清掉。
       * 两种情况都只能重新走一次天关。原来的手机号/密码登录在这个部署里
       * 已经是死代码（00-local-cloud.js 的 signInWithPassword 只查 session），
       * 摆在界面上只会让老师点了又点 —— 12-06 的「进不去」就是这么来的。
       * 本地开发（node platform/dev.js）没有天关，保留登录页。
       * 15 秒冷却：万一跳回天关后又没会话，别无限重定向，显示登录页让人看到状态。 */
      if (location.protocol === 'https:' && /singho-global\.com$/i.test(location.hostname)) {
        var GUARD = 'ciciTgRedirectAt';
        var last = 0;
        try { last = Number(sessionStorage.getItem(GUARD) || 0); } catch (e2) { last = 0; }
        if (!last || Date.now() - last > 15000) {
          try { sessionStorage.setItem(GUARD, String(Date.now())); } catch (e3) {}
          location.replace('/auth/login?return_to=/');
          return;
        }
      }
      renderLogin();
      return;
    }
    await loadIdentity();
    route();
    scheduleRemindSync();
    scheduleHandoffSync();
  }

  /* ---------- 同步状态 ---------- */
  function bindCloudState() {
    DB.onCloudChange(updateSyncUi);
    updateSyncUi();
  }

  /* 学生交接：登录后先自注册老师/班级目录，再每 20 秒查一次待接收交接单。
   * 接收方不点任何按钮，学生、信息表、对接表自动写进当前账号。 */
  var _handoffTimer = null;
  function scheduleHandoffSync() {
    try { DB.syncDirectory().catch(function () {}); } catch (e) {}
    /* 校区候选和管理员标识：登录后就读一次，打开设置页不用等 */
    (async function () {
      try {
        /* 管理员标识以后端 role 为准（loadIdentity 已写进 window.__TG_USER）；
         * 只有拿不到身份时才回退到旧的云端 admin_registry 查表。 */
        if (window.__TG_USER && typeof window.__TG_USER.is_admin === 'boolean') {
          S.isAdmin = !!window.__TG_USER.is_admin;
        } else {
          S.isAdmin = !!(await DB.isAdmin());
        }
        if (typeof updateAdminNav === 'function') updateAdminNav();
        var cr = await DB.listManagedCampuses();
        if (cr && cr.ok) S.campusOptions = cr.items;
        if (S.dataOpen && typeof renderAllModals === 'function') renderAllModals();
      } catch (e) { /* 读不到就用内置候选，不影响使用 */ }
    })();
    if (_handoffTimer) return;
    var run = async function () {
      if (!S.cloudSignedIn) return;
      try {
        var r = await DB.pollHandoffs();
        if (r && r.ok && r.applied) {
          toast('收到 ' + r.applied + ' 个转交学生：' + ((r.names || []).join('、')));
          var h = S.currentHash || '';
          if (h.indexOf('#/student') === 0 || h.indexOf('#/students') === 0) route(h);
        }
      } catch (e) { /* 交接失败不影响其它页面 */ }
    };
    setTimeout(run, 2000);
    _handoffTimer = setInterval(run, 20000);
  }

  /* 首次登录自动同步教务：老师刚进工作台还没有班级时，自动从教务拉班级 + 学生导入。
   * 只在「本地没有任何班级」时触发一次；已有班级的老师不打扰（他要点按钮才同步）。 */
  var _firstEduSynced = false;
  async function scheduleFirstEduSync() {
    if (_firstEduSynced) return;
    _firstEduSynced = true;
    try {
      var cls = await DB.listClasses();
      if (cls && cls.length) return;   /* 已有班级，不自动导入 */
      var r = await DB.eduSyncAll();
      if (r && r.ok && r.mode === 'full') {
        toast(r.message || '已从教务导入班级和学生');
        var h = S.currentHash || '';
        if (h === '#/' || h === '') route(h);   /* 刷新首页，让新导入的班级显示出来 */
      } else if (r && !r.ok) {
        /* 教务暂时拉不到（没准入 / 网络）不打扰，老师之后点「教务信息」按钮再试 */
      }
    } catch (e) { /* 首次同步失败静默，不打断老师 */ }
  }

  /* 进到工作台后，后台把当天数据推一份给微信提醒服务（30 分钟最多一次）。
   * 只排一次，避免来回导航反复排。 */
  var _remindSyncQueued = false;
  function scheduleRemindSync() {
    if (_remindSyncQueued) return;
    _remindSyncQueued = true;
    setTimeout(function () {
      try { if (window.ciciRemindAutoSync) window.ciciRemindAutoSync(); } catch (e) { /* 不影响使用 */ }
    }, 2500);
  }

  function updateSyncUi() {
    DB.cloudState().then(function (st) {
      S.cloudState = st;
      if (typeof st.signedIn === 'boolean') S.cloudSignedIn = st.signedIn;
      var el = document.getElementById('syncTxt');
      var dot = document.querySelector('.save-state .sd');
      if (!el) return;
      var txt = '本地已保存', color = '#4F785A';
      if (st.status === 'syncing') { txt = '同步中…'; color = '#C98A3F'; }
      else if (st.status === 'saved') { txt = '已保存到服务器'; color = '#4F785A'; }
      else if (st.status === 'nologin') { txt = '未登录'; color = '#9a8f80'; }
      else if (st.status === 'error') { txt = '没同步上（本机已存）'; color = '#C94B36'; }
      else if (st.status === 'init') { txt = '连接中…'; color = '#9a8f80'; }
      el.textContent = txt;
      el.title = st.error || '';
      if (dot) dot.style.background = color;
    });
  }

  /* ---------- 启动 ---------- */
  async function boot() {
    var v = document.getElementById('view');
    if (!window.WorkBuddyCloud) {
      v.innerHTML = '<div class="fatal"><b>云服务组件没加载上</b><br><br>' +
        '这个工作台的数据存在云端，需要联网才能用。<br>请检查网络后刷新页面。</div>';
      return;
    }
    /* 微信 / WorkBuddy 登录跳回来时地址栏带 code，先换凭证再进应用 */
    var cb = await DB.handleOAuthCallback();
    if (cb && cb.ok) {
      var u = new URL(location.href);
      ['code', 'state', 'provider'].forEach(function (k) { u.searchParams.delete(k); });
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    } else if (cb && cb.error) {
      toast(cb.error);
    }
    var st = await DB.cloudBoot();
    S.cloudSignedIn = !!st.signedIn;
    bindCloudState();
    /* 老师姓名要在渲染之前拿到：侧栏、首页问候、登录页标题都用它 */
    S.teacherName = await DB.getSetting('teacherName', '');
    applyTeacherName();
    if (!S.cloudSignedIn) {
      /* 本地视觉预览后门：?preview=1 时跳过登录，仅本地自查 UI 用（线上域名不生效） */
      var _h = location.hostname;
      if (/[?&]preview=1/.test(location.search) && (_h === '127.0.0.1' || _h === 'localhost')) { S.cloudSignedIn = true; route(); return; }
      /* 这台设备记住过账号：静默重登，别让老师每天重新收验证码 */
      var rem = rememberGet();
      if (rem) {
        v.innerHTML = '<div class="empty">正在自动登录…</div>';
        var autoOk = false;
        var autoErr = '';
        try {
          var lr = await raceLogin(rem.phone, rem.pwd, 3);
          autoOk = !!(lr && lr.ok);
          autoErr = (lr && lr.error) || '';
        } catch (e) { autoOk = false; autoErr = String(e && e.message || e); }
        if (autoOk) {
          var st2 = await DB.cloudBoot();
          S.cloudSignedIn = !!st2.signedIn;
          if (S.cloudSignedIn) {
            bindCloudState();
            S.teacherName = await DB.getSetting('teacherName', '');
            applyTeacherName();
            await loadIdentity();
            route();
            scheduleRemindSync();
    scheduleHandoffSync();
            scheduleFirstEduSync();
            return;
          }
        }
        /* 网关抖动导致自动登录失败：保留记住的账号，让老师手动点一下就行 */
        if (isTransientErr(autoErr)) { renderLogin(); return; }
        /* 密码改过 / 账号异常：清掉记忆，回到手动登录，避免每次卡在自动登录 */
        rememberClear();
      }
      renderLogin(); return;
    }
    /* 已登录直接进来的主路径：必须在这里拿身份，否则管理员判定又是旧逻辑 */
    await loadIdentity();
    route();
    scheduleRemindSync();
    scheduleHandoffSync();
    scheduleFirstEduSync();
  }

  /* 配色主题已于 2026-11-15 收敛为唯一主题（06-skin.css，鼠尾草×米白），
   * 旧的多主题切换逻辑整体移除；历史 localStorage 里的 cici_theme 惰性保留不影响。 */
  function bootTheme() {}
  bootTheme();

  /* 学生问卷填写页：链接带 ?form= 时直接走免登录填表流程，
   * 不初始化老师工作台（学生手机上不该见到任何老师数据）。
   * renderFormFill 在 18f-formfill.js 里，同一作用域直接可调。 */
  if (/[?&]form=/.test(location.search)) {
    renderFormFill();
  } else {
    /* 注意：不能写 .then(route)，会把 init 的返回值当 hash 传进去 */
    DB.init().then(boot).catch(function (err) {
      document.getElementById('view').innerHTML =
        '<div class="fatal"><b>启动失败：</b>' + esc(err && err.message ? err.message : String(err)) +
        '<br><br>刷新页面重试；一直不行就清一下浏览器数据。</div>';
    });
  }
