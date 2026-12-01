  /* ============================================================
   * 微信提醒设置（服务端定时推送）
   * 手机上改、电脑上改，都是同一条配置：deviceKey 存在 settings.remindKey，
   * 跟着数据一起同步，所以两个端看到的状态一致。
   * ============================================================ */
  function rpRand() {
    var a = new Uint8Array(16);
    var c = window.crypto || window.msCrypto;
    c.getRandomValues(a);
    return Array.prototype.map.call(a, function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  }

  async function rpKey() {
    var k = await DB.getSetting('remindKey', '');
    if (k) return k;
    k = rpRand();
    /* 写进数据里（跟着云端同步，手机 App 用同一个 key）。
     * 极端情况写不进去也不能把页面卡住，2 秒后先继续用这个 key。 */
    try {
      await Promise.race([
        DB.setSetting('remindKey', k),
        new Promise(function (r) { setTimeout(r, 2000); })
      ]);
    } catch (e) { /* 忽略，key 仍然本次可用 */ }
    return k;
  }

  async function rpPost(action, body, opt) {
    /* 分享码是老平台网关的通行证。2026-11-29 起工作台由自己的入口服务提供，
     * 不再需要它 —— 地址里恰好带着才顺手传下去，没有也照常请求。
     * （原来这里「没有分享码就直接拒绝」，在自建入口下会把所有提醒请求挡死。） */
    var sc = shareCode();
    var url = '/api/remind' + (sc ? '?sharecode=' + encodeURIComponent(sc) : '');
    var o = { action: action, deviceKey: await rpKey() };
    /* 迁到自建库后，提醒服务靠天关编号定位这个人的数据（入口层注入 window.__TG_USER） */
    if (window.__TG_USER && window.__TG_USER.sub) o.subject = window.__TG_USER.sub;
    Object.keys(body || {}).forEach(function (k) { o[k] = body[k]; });
    var ms = (opt && opt.timeout) || 15000;
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, ms);
    try {
      var res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-asr-token': ASR_TOKEN },
        body: JSON.stringify(o),
        signal: ctrl.signal
      });
      if (res.status === 404) {
        return { ok: false, message: '服务刚更新过，正在重启，刷新一下页面再试' };
      }
      if (res.status === 403) {
        return { ok: false, message: '分享码失效或缺失（403）。请从微信/聊天里那条完整链接重新打开工作台。' };
      }
      var j = await res.json().catch(function () { return null; });
      if (!j) return { ok: false, message: '服务没返回内容（' + res.status + '）' };
      return j;
    } catch (e) {
      if (e && e.name === 'AbortError') {
        return { ok: false, message: '请求超时（' + Math.round(ms / 1000) + ' 秒没响应），网络慢或上传的数据太大' };
      }
      return { ok: false, message: '连不上服务：' + (e && e.message || e) };
    } finally {
      clearTimeout(timer);
    }
  }

  /* ClawBot 绑定：只经由工作台后端代理，前端不碰通道密钥。
   * 本地版（127.0.0.1）没有平台网关，不带 sharecode 也能直连自己的服务。 */
  async function rpClawbot(action, body) {
    var sc = shareCode();
    var o = { action: action, deviceKey: await rpKey() };
    /* 迁到自建库后，提醒服务靠天关编号定位这个人的数据（入口层注入 window.__TG_USER） */
    if (window.__TG_USER && window.__TG_USER.sub) o.subject = window.__TG_USER.sub;
    Object.keys(body || {}).forEach(function (k) { o[k] = body[k]; });
    /* 平台每次发布都会重启容器，重启那几秒接口会回 404/502。
     * 不重试的话老师会看到「服务还是旧版」——功能其实是好的，只是那一刻没起来。 */
    var lastErr = '';
    for (var attempt = 0; attempt < 2; attempt++) {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 20000);
      try {
        var res = await fetch('/api/clawbot' + (sc ? ('?sharecode=' + encodeURIComponent(sc)) : ''), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-asr-token': ASR_TOKEN },
          body: JSON.stringify(o),
          signal: ctrl.signal
        });
        if (res.status === 404 || res.status === 502 || res.status === 503) {
          lastErr = 'restart';
          continue;
        }
        var j = await res.json().catch(function () { return null; });
        return j || { ok: false, message: '服务没返回内容（' + res.status + '）' };
      } catch (e) {
        lastErr = 'net';
      } finally {
        clearTimeout(timer);
      }
      if (attempt === 0) await new Promise(function (r) { setTimeout(r, 1200); });
    }
    return {
      ok: false,
      message: lastErr === 'restart'
        ? '服务刚更新过，正在重启，刷新一下页面再点一次就好'
        : '连不上服务，检查下网络再试'
    };
  }

  /* 二维码图片走 <img>，带不了请求头；线上靠 URL 上的分享码过网关 */
  function rpQrUrl(u) {
    if (!u) return '';
    var sc = shareCode();
    if (!sc) return u;
    return u + (u.indexOf('?') >= 0 ? '&' : '?') + 'sharecode=' + encodeURIComponent(sc);
  }

  /* 上传给服务端的数据要瘦身：老师数据里 pastes / aiAudit / packs 这些是大头，
   * 但「算今天要做什么」根本用不到。必须保留的：settings/classes/students/tasks
   * （attention 用）、templates/tombstones（生成例行待办用，删了会把已删的例行又生成出来）、
   * weekPlans（「本周要做 / 本周没做」的唯一数据源）。 */
  function rpSlim(dump) {
    if (!dump || typeof dump !== 'object') return dump;
    var out;
    try { out = JSON.parse(JSON.stringify(dump)); } catch (e) { return dump; }
    ['pastes', 'aiAudit', 'packs', 'showAudios', 'showRecords', 'plans', 'assessments', 'followups'].forEach(function (k) {
      delete out[k];
    });
    return out;
  }

  /* 本机记住 token：换页面/刷新不用重填。只存在这台电脑的浏览器里，不上传。 */
  var RP_TOKEN_LS = 'cici_rp_token';
  function rpTokenLocal() {
    try { return localStorage.getItem(RP_TOKEN_LS) || ''; } catch (e) { return ''; }
  }
  function rpTokenSave(t) {
    try { if (t) localStorage.setItem(RP_TOKEN_LS, t); } catch (e) { /* 隐私模式忽略 */ }
  }

  function rpOut(text) {
    var box = document.getElementById('rpOut');
    if (!box) return;
    box.style.display = 'block';
    box.textContent = text || '';
  }

  async function renderRemindPush() {
    var view = document.getElementById('view');
    view.innerHTML = '<div class="skel"><i></i><i></i><i></i></div>';
    try {
    var st = await rpPost('status', {});
    /* 已绑微信的，顺手问一下通道还剩几条额度；失败不影响页面 */
    var cbLeft = null;
    if (st && st.hasClawBot) {
      var cs = await rpClawbot('state', {});
      if (cs && cs.ok && typeof cs.quota === 'number') {
        cbLeft = Math.max(0, cs.quota - (Number(cs.used) || 0));
      }
    }
    var bound = !!st.bound;
    var on = bound && st.enabled;
    var time = st.time || '06:00';
    var scope = st.scope === 'all' ? 'all' : 'todo';
    var preOn = st.preEnabled !== false;
    var preMin = Number(st.preMinutes) || 60;
    var wrapOn = st.wrapEnabled !== false;
    var wrapTime = st.wrapTime || '21:00';

    var kv = '';
    if (bound) {
      kv += '<div class="rpk"><span>上次发送</span><b>' + esc(st.lastSentAt || '还没发过') +
        (st.lastCount ? ' · ' + st.lastCount + ' 件' : '') + '</b></div>';
      kv += '<div class="rpk"><span>下次发送</span><b>' + esc(st.nextAt || '-') + '</b></div>';
      kv += '<div class="rpk"><span>数据更新</span><b>' + esc(st.snapshotAt || (st.hasPassword ? '每天实时拉取' : '还没同步')) + '</b></div>';
      kv += '<div class="rpk"><span>登录密码</span><b' + (st.hasPassword ? ' class="rp-ok"' : '') + '>' +
        (st.hasPassword
          ? ('已接收 · ' + esc(st.passAt || '已保存') + '，服务端每天会用它拉数据')
          : '未设置（不填也能用）') + '</b></div>';
      if (st.lastError) kv += '<div class="rpk"><span>最近错误</span><b class="rp-err">' + esc(st.lastError) + '</b></div>';
    }

    var h = '';
    h += '<div class="pagehead"><div class="ph-txt"><h1>微信提醒</h1>' +
      '<span class="ph-sub">每天固定时间把今天要做的事发到你微信，手机不用开着</span></div>' +
      '<div class="ph-ops"><button class="btn-ghost" data-nav="#/remind">← 提醒中心</button></div></div>';

    /* ---------- 管理员：全站开关（2026-11-30） ----------
     * 关掉后提醒任务照跑但直接退出，不取数不发消息；老师绑定和数据都不动。
     * 非管理员、或本地模式下拿不到接口，这一块整段不出现。 */
    var isAdmin = !!(window.__TG_USER && window.__TG_USER.is_admin);
    var gwSwitch = null;
    if (isAdmin) {
      try {
        var swr = await fetch('/api/admin/config/wechat-reminder', { credentials: 'same-origin' });
        if (swr.ok) {
          var swj = await swr.json();
          if (swj && swj.ok) gwSwitch = !!swj.enabled;
        }
      } catch (e) { gwSwitch = null; }
    }

    /* ---------- 顶部状态条：一条说清现在是什么状态 ---------- */
    var stateTxt = !bound ? '未绑定微信' : (on ? '提醒已开启' : '提醒已暂停');
    var stateCls = (bound && on) ? 'on' : 'off';
    var stateSub = !bound
      ? '先扫码绑定，再在微信里给机器人发一句话'
      : (on
        ? ('每天 ' + esc(time) + ' 发汇总' + (preOn ? '，待办前 ' + preMin + ' 分钟再提醒' : '') +
           (wrapOn ? '，' + esc(wrapTime) + ' 发当日收尾' : ''))
        : '绑定还在，定时推送已暂停');
    h += '<div class="card rp-hero">' +
      '<div class="rp-hero-main">' +
        '<span class="rp-badge ' + stateCls + '">' + stateTxt + '</span>' +
        '<div class="rp-hero-txt"><b>每日提醒</b><span>' + stateSub + '</span></div>' +
      '</div>' +
      (isAdmin && gwSwitch !== null
        ? '<button class="' + (gwSwitch ? 'btn-ghost rp-danger' : 'btn-primary') +
          '" id="rpGlobalSw">' + (gwSwitch ? '关闭全站提醒' : '重新开启全站提醒') + '</button>'
        : '') +
      (isAdmin && gwSwitch === false
        ? '<div class="rp-warn">全站提醒已被管理员关闭，下面的发送设置暂不生效；重新开启后自动恢复。扫码绑定和微信对话不受影响。</div>'
        : '') +
      '</div>';

    h += '<div class="rp-grid">';

    /* ---------- 左：绑定微信 ---------- */
    var cb = st.hasClawBot;
    h += '<div class="card rp-card rp-bind' + (cb ? ' on' : '') + '">';
    h += '<div class="rp-card-h"><b>绑定微信</b><span>' + (cb ? '已绑定' : '未绑定') + '</span></div>';
    h += '<div id="rpBindBody">';
    if (cb) {
      h += kv;
      h += '<div class="rp-bind-tip">直接在微信里给机器人发消息，就能查学生、改状态、加待办。' +
        '改数据的操作会先让你确认，回「确认」才生效。</div>';
      h += '<div class="rp-btns"><button class="btn-ghost" id="rpTestCh">发条测试消息</button>' +
        '<button class="btn-ghost" id="rpRebind">重新绑定</button></div>';
    } else {
      h += '<div class="rp-bind-tip">不用注册账号，也不用复制 token。扫码后给机器人发一句话就完成。</div>';
      h += '<div class="rp-bind-tip rp-bind-extra">绑定后还能直接在微信里问：查学生情况、改升学状态、加待办。</div>';
      h += '<div class="rp-btns"><button class="btn-primary" id="rpBindStart">生成二维码</button></div>';
    }
    h += '</div></div>';

    h += '<div class="card rp-card">';
    h += '<div class="rp-card-h"><b>发送设置</b><span>改完点「保存设置」才生效</span></div>';
    h += '<div class="fld"><label>每天发送</label><input id="rpTime" type="time" value="' + esc(time) + '"></div>';
    h += '<div class="fld"><label>汇总内容</label><select id="rpScope">' +
      '<option value="todo"' + (scope === 'todo' ? ' selected' : '') + '>只发待办（今天到期 + 逾期）</option>' +
      '<option value="all"' + (scope === 'all' ? ' selected' : '') + '>全部事项（含上课 / 作业 / 升学）</option>' +
      '</select></div>';
    h += '<div class="fld"><label>待办前提醒</label><span class="rp-inline">' +
      '<label class="rp-check"><input id="rpPre" type="checkbox"' + (preOn ? ' checked' : '') + '> 提前</label>' +
      '<select id="rpMin">' +
      [15, 30, 60, 120].map(function (m) {
        return '<option value="' + m + '"' + (preMin === m ? ' selected' : '') + '>' +
          (m < 60 ? m + ' 分钟' : (m / 60) + ' 小时') + '</option>';
      }).join('') +
      '</select><span class="rp-dim">（只对填了时间的待办生效）</span></span></div>';
    h += '<div class="fld"><label>每日收尾</label><span class="rp-inline">' +
      '<label class="rp-check"><input id="rpWrap" type="checkbox"' + (wrapOn ? ' checked' : '') + '> 开启</label>' +
      '<input id="rpWrapTime" type="time" value="' + esc(wrapTime) + '">' +
      '<span class="rp-dim">（到点告诉你今天还剩什么、欠了什么）</span></span></div>';
    /* 密码不回显（安全），但可以用「登录工作台时记住的那个密码」自动填上，
     * 省得老师再输一次；已经存过密码的就不填，避免拿旧密码覆盖。 */
    var remLogin = null;
    try { if (typeof rememberGet === 'function') remLogin = rememberGet(); } catch (e) { remLogin = null; }
    var prefPass = (!(bound && st.hasPassword) && remLogin && remLogin.pwd) ? remLogin.pwd : '';
    h += '<div class="fld"><label>登录密码</label><input id="rpPass" type="password" autocomplete="off" value="' + esc(prefPass) + '" placeholder="' +
      (st.hasPassword ? '已保存，留空不改' : '可选：填了每天拉最新数据') + '"></div>';
    h += '<div class="rp-dim" style="margin:-4px 0 12px">' +
      (st.hasPassword
        ? '已经存好了，不用再填；只有你自己改了登录密码才需要重填。'
        : (prefPass
          ? '已自动填入你登录工作台用的密码，确认保存即可。'
          : '不填也能用：打开工作台时会把当天数据自动同步过去；一整天都不开才会用到密码。')) +
      '</div>';
    h += '<div class="fld"><label>每天推送</label><span class="rp-inline">' +
      '<label class="rp-check"><input id="rpOn" type="checkbox"' + (on || !bound ? ' checked' : '') + '> 开启</label>' +
      '</span></div>';
    h += '<div class="rp-btns">' +
      '<button class="btn-primary" id="rpSave">' + (bound ? '保存设置' : '开启并发送测试') + '</button>' +
      '<button class="btn-ghost" id="rpPreview">预览今日待办</button>' +
      '<button class="btn-ghost" id="rpPreviewWrap">预览收尾</button>' +
      (bound ? '<button class="btn-ghost rp-danger" id="rpOff">关闭提醒</button>' : '') +
      '</div>';
    h += '<div id="rpOut" class="rp-out" style="display:none"></div>';
    h += '</div>';
    h += '</div>';

    h += '<p class="rp-note">提醒走微信「ClawBot」发到你自己微信，是微信官方提供的通道，不挂机器人、不封号。' +
      '微信限制一条会话最多连发 10 条，所以每条提醒末尾都会请你回一个「1」，回了就能继续收。<br>' +
      '手机上可以在 App「更多 → 微信提醒」里改同一份设置。不填登录密码也能用：App 每次打开会自动同步数据；' +
      '填了密码，服务端每天发之前会拉一次最新数据。</p>';

    view.innerHTML = h;
    renderAllModals();

    /* 管理员全站开关：改完立刻重渲染，状态直接反映出来 */
    var gswBtn = document.getElementById('rpGlobalSw');
    if (gswBtn) gswBtn.addEventListener('click', async function () {
      var want = !gwSwitch;
      if (!want && !confirm('关闭后所有老师都收不到每日提醒。确认关闭？')) return;
      gswBtn.disabled = true;
      gswBtn.textContent = '正在保存…';
      try {
        var res = await fetch('/api/admin/config/wechat-reminder', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: want })
        });
        var j = await res.json().catch(function () { return null; });
        if (j && j.ok) { toast(want ? '已重新开启全站提醒' : '已关闭全站提醒'); await renderRemindPush(); }
        else { toast((j && (j.message || j.error)) || '保存失败'); gswBtn.disabled = false; }
      } catch (e) {
        toast('连不上服务：' + String((e && e.message) || e));
        gswBtn.disabled = false;
      }
    });

    /* ---------- 微信绑定（扫码 → 发一句话 → 自动落库） ---------- */
    var rpPollTimer = null;
    function rpStopPoll() {
      if (rpPollTimer) { clearInterval(rpPollTimer); rpPollTimer = null; }
    }
    async function rpFinishBind() {
      rpStopPoll();
      var passEl = document.getElementById('rpPass');
      var body = {
        clawbotId: await rpKey(),
        time: (document.getElementById('rpTime') || {}).value || '06:00',
        scope: (document.getElementById('rpScope') || {}).value || 'todo',
        preEnabled: !!(document.getElementById('rpPre') || {}).checked,
        preMinutes: +((document.getElementById('rpMin') || {}).value) || 60,
        wrapEnabled: !!(document.getElementById('rpWrap') || {}).checked,
        wrapTime: (document.getElementById('rpWrapTime') || {}).value || '21:00',
        enabled: true
      };
      if (passEl && passEl.value) body.password = passEl.value;
      var r = await rpPost('register', body);
      try { if (r.ok) localStorage.setItem('cici_rp_bound', '1'); } catch (e) { /* 隐私模式忽略 */ }
      await renderRemindPush();
      toast(r.ok ? '微信绑定成功，提醒会直接发给你' : (r.message || '绑上了，但设置没保存下来'));
    }
    function rpStartPoll() {
      rpStopPoll();
      rpPollTimer = setInterval(async function () {
        var img = document.getElementById('rpQr');
        if (!img) { rpStopPoll(); return; }
        var r = await rpClawbot('bindstatus', {});
        if (!r.ok) return;
        if (r.qrcodeUrl) {
          var want = rpQrUrl(r.qrcodeUrl);
          if (img.getAttribute('src') !== want) img.setAttribute('src', want);
        }
        if (r.activated) { rpStopPoll(); return rpFinishBind(); }
        var stEl = document.getElementById('rpQrSt');
        if (stEl) {
          stEl.textContent = (r.bindState === 'confirmed')
            ? '扫上了！现在去微信，给刚出现的 bot 发一句话（发「1」就行）'
            : '用微信扫码…码会自动换新，什么时候扫都行';
        }
      }, 2000);
    }
    async function rpShowQr() {
      var box = document.getElementById('rpBindBody');
      if (!box) return;
      box.innerHTML = '<div class="rp-dim">正在生成二维码…</div>';
      var r = await rpClawbot('bind', {});
      if (!r.ok) {
        box.innerHTML = '<div class="rp-err">' + esc(r.message || '二维码生成失败') + '</div>';
        return;
      }
      box.innerHTML =
        '<div class="rp-qr-wrap"><img id="rpQr" src="' + esc(rpQrUrl(r.qrcodeUrl)) + '" alt="绑定二维码"></div>' +
        '<div class="rp-qr-st" id="rpQrSt">用微信扫码，扫完给机器人发一句话</div>';
      rpStartPoll();
    }
    var bStart = document.getElementById('rpBindStart');
    if (bStart) bStart.addEventListener('click', rpShowQr);
    var bAgain = document.getElementById('rpRebind');
    if (bAgain) bAgain.addEventListener('click', rpShowQr);
    var bTestCh = document.getElementById('rpTestCh');
    if (bTestCh) bTestCh.addEventListener('click', async function () {
      bTestCh.disabled = true;
      bTestCh.textContent = '正在发送…';
      var r = await rpPost('testchannel', {}, { timeout: 25000 });
      bTestCh.disabled = false;
      bTestCh.textContent = '发条测试消息';
      toast(r.ok ? '已发送，去微信看看' : (r.message || '发送失败'));
    });

    document.getElementById('rpPreview').addEventListener('click', async function () {
      rpOut('正在算今天会发什么…');
      var r = await rpPost('preview', {});
      if (!r.ok) { rpOut(r.message || '算不出来'); return; }
      if (r.empty) { rpOut('今天没有待办，到点不会发消息。'); return; }
      rpOut((r.title ? '【' + r.title + '】\n\n' : '') + (r.content || ''));
    });

    document.getElementById('rpPreviewWrap').addEventListener('click', async function () {
      rpOut('正在算今天的收尾…');
      var r = await rpPost('preview', { what: 'wrap' });
      if (!r.ok) { rpOut(r.message || '算不出来'); return; }
      if (r.empty) { rpOut(r.message || '今天没有待办、也没有逾期，到点不会发收尾。'); return; }
      rpOut((r.title ? '【' + r.title + '】\n\n' : '') + (r.content || ''));
    });

    document.getElementById('rpSave').addEventListener('click', async function () {
      if (!bound) { toast('先点上面的「生成二维码」绑定微信'); return; }
      var btn = document.getElementById('rpSave');
      btn.disabled = true;
      btn.textContent = '正在设置…';
      var body = {
        time: document.getElementById('rpTime').value || '06:00',
        scope: document.getElementById('rpScope').value,
        preEnabled: document.getElementById('rpPre').checked,
        preMinutes: +document.getElementById('rpMin').value || 60,
        wrapEnabled: document.getElementById('rpWrap').checked,
        wrapTime: document.getElementById('rpWrapTime').value || '21:00',
        enabled: document.getElementById('rpOn').checked
      };
      if (pass) body.password = pass;
      /* ① 先保存设置：这一步最关键，不能被数据上传拖累（以前先传快照，快照一大就整条链断掉） */
      var r = await rpPost('register', body);
      if (!r.ok) {
        btn.disabled = false;
        btn.textContent = bound ? '保存设置' : '开启并发送测试';
        toast(r.message || '保存失败');
        rpOut('设置没保存成功：' + (r.message || '未知错误'));
        return;
      }

      /* ② 再把数据推给服务端：瘦身 + 限体积，超了就跳过，绝不阻断设置 */
      var note = '';
      try {
        var dump = await DB.exportAll();
        if (dump) {
          var slim = rpSlim(dump);
          var size = -1;
          try { size = JSON.stringify(slim).length; } catch (e2) { size = -1; }
          if (size < 0) {
            note = '设置已保存。数据太大没法上传快照，打开手机 App 会自动同步。';
          } else if (size > 3.5 * 1024 * 1024) {
            note = '设置已保存。数据有 ' + (size / 1024 / 1024).toFixed(1) + 'MB，太大没法上传快照。两个办法：① 填一次登录密码，服务端每天自己拉最新数据；② 打开手机 App 同步一次。';
          } else {
            var sr = await rpPost('sync', { payload: slim }, { timeout: 20000 });
            if (!sr.ok) note = '设置已保存，但快照没传上去（' + (sr.message || '') + '）。打开手机 App 会自动同步。';
          }
        }
      } catch (e) { /* 同步失败不影响设置 */ }

      /* ③ 测试推送 */
      var t = await rpPost('test', {}, { timeout: 25000 });
      btn.disabled = false;
      /* 用服务端返回的状态回话，别用本地猜测：老师需要「确认被接收了」 */
      var savedBits = ['设置已保存'];
      if (r.hasPassword) savedBits.push('登录密码已接收');
      if (token) savedBits.push('token 已更新');
      var savedNote = '✓ ' + savedBits.join(' · ') + (r.hasPassword && r.passAt ? '（' + r.passAt + '）' : '');
      /* 先重渲染（状态变了），再把测试结果写回结果框；反过来会被重渲染冲掉 */
      await renderRemindPush();
      if (t.ok) {
        toast(r.hasPassword ? '已保存，密码已接收；微信马上会收到测试消息' : '已保存；微信马上会收到测试消息');
        rpOut(savedNote + '\n\n' + (note ? note + '\n\n' : '') +
          (t.empty ? '今天没有待办，正式提醒也不会发。' : ((t.title ? '【' + t.title + '】\n\n' : '') + (t.content || ''))));
      } else {
        rpOut(savedNote + '\n\n' + (note ? note + '\n\n' : '') + '但测试消息没发出去：' + (t.message || '未知错误'));
      }
    });

    var off = document.getElementById('rpOff');
    if (off) off.addEventListener('click', async function () {
      if (!window.confirm('关闭后服务端会删除 token 和密码，之后不再发微信。确定吗？')) return;
      var r = await rpPost('unbind', {});
      if (!r.ok) { toast(r.message || '关闭失败'); return; }
      toast('已关闭');
      await renderRemindPush();
    });
    } catch (e) {
      view.innerHTML = '<div class="card" style="padding:16px;line-height:1.7"><b>这一页没加载出来</b><br>' +
        '<span class="rp-dim">' + esc(e && e.message ? e.message : String(e)) + '</span></div>';
    }
  }

  /* 打开工作台就顺手把当天数据推给提醒服务（30 分钟最多一次）。
   * 这样只要老师当天开过一次工作台（网页或 App），服务端拿到就是当天数据，
   * 不必非得填登录密码。 */
  var RP_SYNC_AT = 'cici_rp_sync_at';
  async function remindAutoSync() {
    var hasChannel = rpTokenLocal() !== '';
    if (!hasChannel) {
      try { hasChannel = localStorage.getItem('cici_rp_bound') === '1'; } catch (e) { hasChannel = false; }
    }
    if (!hasChannel) return;                        /* 没绑过微信提醒，不用同步 */
    var last = 0;
    try { last = Number(localStorage.getItem(RP_SYNC_AT) || 0) || 0; } catch (e) { last = 0; }
    if (Date.now() - last < 30 * 60 * 1000) return; /* 30 分钟内同步过 */
    var slim = null;
    try {
      var dump = await DB.exportAll();
      if (!dump) return;
      slim = rpSlim(dump);
    } catch (e) { return; }
    var size = -1;
    try { size = JSON.stringify(slim).length; } catch (e2) { size = -1; }
    if (size < 0 || size > 3.5 * 1024 * 1024) return;   /* 太大就别传，传了会被网关断开 */
    var r = await rpPost('sync', { payload: slim }, { timeout: 15000 });
    if (r && r.ok) {
      try { localStorage.setItem(RP_SYNC_AT, String(Date.now())); } catch (e3) { /* 忽略 */ }
    }
  }
  window.ciciRemindAutoSync = remindAutoSync;
