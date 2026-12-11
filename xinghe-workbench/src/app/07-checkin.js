  /* ==================== 接龙表导入弹层 ==================== */
  /* 按当前作业项数重算每一行：已提交数 ≥ 项数 → 完成；少于 → 未完成。
   * 多出来的表情按无效处理（不额外加分），只记在 extra 里提醒核对。 */
  function recomputeImpRows() {
    var need = Math.max(1, +S.impTaskCount || 1);
    (S.impRows || []).forEach(function (r) {
      var m = +r.marks || 0;
      r.need = need;
      r.done = m >= need;
      r.extra = Math.max(0, m - need);
    });
  }

  /* 接龙表自动 AI 核对：识别/选表后，若开关开启且有模板，把原文交给模型按模板重抠，
   * 自动修正本地解析的表情数、补上漏掉的人，再重算完成状态。 */
  async function runJielongAutoCheck() {
    if (!S.impPreview || !S.impRows || !S.impRows.length) return;
    var tpls = DB.getMyTemplates ? DB.getMyTemplates() : {};
    var tplText = (tpls.homework && tpls.homework.parsed) || (tpls.homework && tpls.homework.raw) || '';
    if (!tplText) return;   /* 没存模板不动，回退默认 */
    if (S.impAiBusy) return;
    S.impAiBusy = true; S.impAiNote = '';
    renderImportModal();
    var roster0 = (await DB.listStudents(S.hwClass) || []).map(function (s) {
      return { id: s.id, name: s.name, en_name: s.en_name || '' };
    });
    var vr = await DB.wechatJielongVerify(
      S.impText || '',
      S.impRows.filter(function (r) { return r.tableName; })
        .map(function (r) { return { name: r.tableName, marks: r.marks }; }),
      roster0,
      tplText
    );
    S.impAiBusy = false;
    if (!vr.ok || !vr.results) {
      S.impAiNote = '⚠ AI 智能核对没跑成：' + (vr.message || '服务不可用') + '。已按默认规则呈现，可稍后手动「AI 重新核对」。';
      renderImportModal();
      return;
    }
    var need = Math.max(1, +S.impTaskCount || 1);
    var fixedMarks = 0, added = 0;
    /* 先建一张「本地名字 → 行」的索引，按包含关系匹配 */
    var idx = {};
    S.impRows.forEach(function (r) {
      if (!r.tableName) return;
      idx[r.tableName] = r;
    });
    vr.results.forEach(function (a) {
      var nm = String(a.name || '').trim();
      var am = Math.max(0, +a.marks || 0);
      if (!nm) return;
      var hit = null;
      var keys = Object.keys(idx);
      for (var ki = 0; ki < keys.length; ki++) {
        var k = keys[ki];
        if (k.indexOf(nm) >= 0 || nm.indexOf(k) >= 0) { hit = idx[k]; break; }
      }
      if (hit) {
        if ((+hit.marks || 0) !== am) {
          hit.marks = am;
          hit.aiRefined = true;
          fixedMarks += 1;
        }
      } else {
        /* AI 看到但本地没识别到的人：追加一行，名字匹配学生（能对上就对上，对不上留空让老师指） */
        var stu = null;
        for (var si = 0; si < roster0.length; si++) {
          var s = roster0[si];
          if (s.name === nm || (s.name && nm.indexOf(s.name) >= 0) || (nm.indexOf(s.name) >= 0)) { stu = s; break; }
        }
        S.impRows.push({
          tableName: nm, studentId: stu ? stu.id : null, done: am >= need,
          marks: am, need: need, extra: Math.max(0, am - need), dup: false,
          reason: '', aiRefined: true
        });
        added += 1;
      }
    });
    recomputeImpRows();
    var parts = [];
    if (fixedMarks) parts.push('修正 <b>' + fixedMarks + '</b> 人表情数');
    if (added) parts.push('补上 <b>' + added + '</b> 个本地漏掉的人');
    S.impAiNote = parts.length
      ? '✓ AI 智能核对完成：' + parts.join('、') + '。改动已标出，请过目后写入。'
      : '✓ AI 智能核对完成：和本地解析一致，可以放心写入。';
    renderImportModal();
  }

  /* 数据源未就绪时的提示。两种源说两种话，别让老师看到对不上的按钮：
   *   bridge（默认）：读这台电脑登录的微信，不需要扫码；
   *   hongyan（备用）：扫码授权一次。 */
  function wxNotReadyHtml(st, refreshAttr, openAttr, err) {
    var s = st || {};
    if (s.driver === 'bridge') {
      var msg = s.message || err || '';
      return '<div style="font-size:15px;line-height:1.7">' +
        '<div>这个功能读的是<b>这台电脑上登录的微信</b>，不需要扫码授权。</div>' +
        '<div style="margin-top:6px">读不到时按顺序检查：<br>' +
        '① 微信在这台电脑上登录着（没登录就没有数据可读）；<br>' +
        '② 双击工作台目录里的 <b>tools\\setup-wechat.bat</b>，装过一次读取环境；<br>' +
        '③ 微信刚做过大版本升级时，可能要等读取库跟进。</div>' +
        (msg ? '<div class="imp-warn">⚠ ' + esc(msg) + '</div>' : '') +
        '<div style="margin-top:8px"><button class="btn-primary" ' + refreshAttr + '="1">重试</button>' +
        '<button class="btn-ghost" ' + openAttr + '="1">收起</button></div></div>';
    }
    if (err) return '<div class="imp-warn">⚠ ' + esc(err) + '</div>';
    return '';
  }

  /* ---------- 微信群拉取（本机微信）面板的状态装载 ----------
   * 群与班级的对应关系记在 localStorage：这次选过「0725 班 → Cici0725群」，
   * 下次打开导入弹层就自动选上。 */
  function fmtWxShort(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    return (d.getMonth() + 1) + '.' + d.getDate() + ' ' + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
  }
  function wxGroupKey(classId) { return 'cici_wxgroup_' + (classId || 'default'); }
  function rememberWxGroup(classId, conv) {
    try { localStorage.setItem(wxGroupKey(classId), conv || ''); } catch (e) {}
  }
  function recallWxGroup(classId) {
    try { return localStorage.getItem(wxGroupKey(classId)) || ''; } catch (e) { return ''; }
  }
  /* 班级名 ↔ 群名。真实群名很少正好等于「1011班」，常见是
   * 「什么什么的1011班」「1011班上课群」「1011 集训营」——所以按包含关系打分：
   *   群名 == 班级名           100
   *   群名包含完整班级名        80
   *   群名包含数字且带「班」     70
   *   群名只包含数字            60
   * 返回按可信度排好的候选，由调用方决定「直接选中」还是「让老师选」：
   * 有多个同样像的群时宁可让老师点一下，也不要默默选错群。 */
  function guessWxGroupCandidates(convList, className) {
    var name = String(className || '').trim();
    if (!name || !convList || !convList.length) return [];
    var dm = /(\d{3,4})/.exec(name);
    var key = dm ? dm[1] : '';
    var out = [];
    convList.forEach(function (c, i) {
      var cn = String((c && c.name) || '');
      if (!cn) return;
      var score = 0;
      if (cn === name) score = 100;
      else if (cn.indexOf(name) >= 0) score = 80;
      else if (key && cn.indexOf(key) >= 0) {
        score = 60;
        if (new RegExp(key + '\\s*班').test(cn)) score = 70;
      }
      if (score > 0) out.push({ conv: c, score: score, len: cn.length, idx: i });
    });
    out.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (a.len !== b.len) return a.len - b.len;   /* 名字越短装饰越少，越像正主 */
      return a.idx - b.idx;
    });
    return out;
  }

  async function loadWxStatus() {
    if (!S.wxImp) S.wxImp = { open: true, hours: 48 };
    if (!DB.wechatLocal()) {
      S.wxImp.loading = false; S.wxImp.notLocal = true; S.wxImp.error = '';
      renderImportModal();
      return;
    }
    S.wxImp.loading = true; S.wxImp.error = '';
    S.wxImp.notLocal = false;
    renderImportModal();
    var st = await DB.wechatStatus();
    S.wxImp.loading = false;
    if (!st.ok) {
      S.wxImp.error = st.message || '连不上微信数据服务';
      renderImportModal();
      return;
    }
    S.wxImp.status = st.wechat || { authorized: false };
    S.wxImp.accounts = st.accounts || [];
    if (S.wxImp.accounts.length && !S.wxImp.accountId) S.wxImp.accountId = S.wxImp.accounts[0].account_id;
    if (S.wxImp.status.authorized) await loadWxConvs();
    renderImportModal();
  }

  async function loadWxConvs() {
    if (!S.wxImp.accountId) return;
    var cv = await DB.wechatConversations(S.wxImp.accountId);
    if (!cv.ok) {
      S.wxImp.error = cv.message || (cv.error && cv.error.message) || '拉群列表失败';
      renderImportModal();
      return;
    }
    S.wxImp.convs = cv.items || [];
    if (!S.wxImp.conv) {
      var clsName = '';
      try { var ci = await DB.getClass(S.hwClass); if (ci) clsName = ci.name || ''; } catch (e2) {}
      var recalled = recallWxGroup(S.hwClass);
      /* 群名很少正好等于「1011班」，常见是「什么什么的1011班」：按包含关系打分，
       * 把像的群排到最前面；只有明显唯一时才自动选中，多个同样像就让老师点。 */
      var cands = guessWxGroupCandidates(S.wxImp.convs, clsName);
      if (cands.length) {
        var candIds = {};
        cands.forEach(function (x) { candIds[x.conv.username] = 1; });
        var rest = S.wxImp.convs.filter(function (c) { return !candIds[c.username]; });
        S.wxImp.convs = cands.map(function (x) { return x.conv; }).concat(rest);
      }
      S.wxImp.guessNote = '';
      if (recalled && recordExists(S.wxImp.convs, recalled)) {
        S.wxImp.conv = recalled;
      } else if (cands.length === 1) {
        S.wxImp.conv = cands[0].conv.username;
        S.wxImp.guessNote = '已自动选中「' + cands[0].conv.name + '」，不对就从下拉里换';
      } else if (cands.length > 1 && cands[0].score > cands[1].score) {
        S.wxImp.conv = cands[0].conv.username;
        S.wxImp.guessNote = '已自动选中「' + cands[0].conv.name + '」；另有 ' + (cands.length - 1) + ' 个群也像，选错了请换';
      } else if (cands.length > 1) {
        S.wxImp.guessNote = '有 ' + cands.length + ' 个群都像「' + clsName + '」，请手动选一个（已排在最前面）';
      }
    }
    renderImportModal();
  }

  function recordExists(list, id) {
    return (list || []).some(function (c) { return c.username === id; });
  }

  /* ---------- 周自评批量导入（私聊） ---------- */

  async function loadWkStatus() {
    if (!S.wkImp) S.wkImp = { open: true, hours: 24 };
    if (!DB.wechatLocal()) {
      S.wkImp.loading = false; S.wkImp.notLocal = true; S.wkImp.error = '';
      renderWkModal();
      return;
    }
    S.wkImp.loading = true; S.wkImp.error = '';
    S.wkImp.notLocal = false;
    renderWkModal();
    var st = await DB.wechatStatus();
    S.wkImp.loading = false;
    if (!st.ok) {
      S.wkImp.error = st.message || '连不上微信数据服务';
      renderWkModal();
      return;
    }
    S.wkImp.status = st.wechat || { authorized: false };
    S.wkImp.accounts = st.accounts || [];
    if (S.wkImp.accounts.length && !S.wkImp.accountId) S.wkImp.accountId = S.wkImp.accounts[0].account_id;
    /* 班级选择：默认落在学生信息页当前选的班 */
    if (!S.wkImp.classId) S.wkImp.classId = S.stuClass || 'all';
    try {
      var classes = await DB.listClasses();
      S.wkImp.classList = classes.map(function (c) { return { id: c.id, name: c.name }; });
    } catch (e2) { S.wkImp.classList = S.wkImp.classList || []; }
    renderWkModal();
  }

  async function loadWkRows() {
    if (!DB.wechatLocal()) {
      S.wkImp.loading = false; S.wkImp.notLocal = true; S.wkImp.error = '';
      renderWkModal();
      return;
    }
    S.wkImp.loading = true; S.wkImp.error = ''; S.wkImp.pulled = false;
    renderWkModal();
    var r = await DB.wechatWeeklyPreview(S.wkImp.accountId, S.wkImp.hours, S.wkImp.classId || '');
    S.wkImp.loading = false;
    if (!r.ok) {
      S.wkImp.error = r.message || '拉取失败';
      renderWkModal();
      return;
    }
    S.wkImp.rows = r.rows;
    S.wkImp.roster = r.roster || [];
    S.wkImp.pulled = true;
    /* 学生下拉：全部班的都列出来（手动兜底时可能要指到别的班） */
    try {
      var classes = await DB.listClasses();
      var clsName = {};
      classes.forEach(function (c) { clsName[c.id] = c.name; });
      S.wkImp.classList = classes.map(function (c) { return { id: c.id, name: c.name }; });
      S.wkImp.allStudents = (await DB.listAllStudents())
        .map(function (s) { return { id: s.id, name: s.name, classId: s.class_id, cls: clsName[s.class_id] || '' }; });
    } catch (e2) {
      S.wkImp.allStudents = [];
    }
    renderWkModal();
    /* 开关开启 → 拉取完自动按「我的模板」做 AI 智能核对，改完再呈现 */
    if (S.wkImp.autoCheck) await runWkAutoCheck();
  }

  /* 周自评自动 AI 核对：对全部行按老师存的模板重抠字段 + 对应学生。
   * 手动「AI 精修」只挑识别差的，这里是对所有行整批核对（老师要的是"自动读完并改好"）。 */
  async function runWkAutoCheck() {
    var wk = S.wkImp;
    if (!wk || !wk.rows || !wk.rows.length) return;
    var tpls = DB.getMyTemplates ? DB.getMyTemplates() : {};
    var tplText = (tpls.weekly && tpls.weekly.parsed) || (tpls.weekly && tpls.weekly.raw) || '';
    if (!tplText) return;   /* 没存模板就不动，回退默认 */
    wk.aiBusy = true; wk.aiNote = '';
    renderWkModal();
    var wstus = (wk.allStudents || []).map(function (s) { return { id: s.id, name: s.name, en_name: '' }; });
    var wfl = (DB.WEEKLY_FIELDS || []).map(function (f) { return { key: f.key, label: f.label }; });
    var witems = wk.rows.map(function (r) {
      return { id: r.msgId, senderName: r.senderName, raw: String(r.raw || '').slice(0, 3000) };
    });
    var wrr = await DB.wechatRefine('weekly', wfl, witems, wstus, tplText);
    wk.aiBusy = false;
    if (!wrr.ok) {
      wk.aiNote = 'AI 智能核对没跑成：' + (wrr.message || '');
    } else {
      var byId = {};
      (wrr.results || []).forEach(function (x) { byId[x.id] = x; });
      var fixedF = 0, fixedM = 0, changedV = 0;
      wk.rows.forEach(function (r) {
        var x = byId[r.msgId];
        if (!x) return;
        var newFields = {}, newFl = [];
        wfl.forEach(function (f) {
          var v = String((x.fields && x.fields[f.key]) || '').trim();
          if (v) { newFields[f.key] = v; newFl.push({ key: f.key, label: f.label, value: v, confidence: 'high' }); }
        });
        /* 记录字段级改动：原来有值、AI 给出不同值，算"改了一处" */
        var oldKeys = Object.keys(r.fields || {});
        oldKeys.forEach(function (k) {
          if (newFields[k] && newFields[k] !== String(r.fields[k] || '')) changedV += 1;
        });
        if (Object.keys(newFields).length > oldKeys.length) fixedF += 1;
        if (!r.studentId && x.studentId) {
          var wst = (wk.allStudents || []).filter(function (s) { return s.id === x.studentId; })[0];
          if (wst) { r.studentId = wst.id; r.studentName = wst.name; r.classId = wst.classId; r.taken = true; fixedM += 1; }
        }
        if (newFl.length) {
          r.fields = newFields; r.fieldList = newFl;
          r.hitCount = newFl.length; r.highCount = newFl.length;
          r.aiRefined = true; r.aiNote = x.note || '';
        }
      });
      wk.aiNote = 'AI 智能核对完成：补全字段 ' + fixedF + ' 条、修正 ' + changedV + ' 处、新对应 ' + fixedM + ' 人';
    }
    renderWkModal();
  }

  /* 查一下"要写入的这一天"是不是已经有记录，好提前警告覆盖 */
  async function refreshImpDateState() {    S.impDateExists = false;
    S.impDateAbsent = 0;
    S.impBeforeOpen = false;
    S.impOpenDate = '';
    var d = S.impDate;
    if (!d || !S.hwClass) return;
    try {
      var day = await DB.getHomeworkDay(S.hwClass, d);
      if (day && day.exists) {
        S.impDateExists = true;
        S.impDateAbsent = day.absentCount || 0;
      }
    } catch (e) { /* 查不到就当没有，导入时还会再拦一次 */ }
    try {
      var info = await DB.getClass(S.hwClass);
      if (info && info.openDate) {
        S.impOpenDate = info.openDate;
        S.impBeforeOpen = d < info.openDate;
      }
    } catch (e2) {}
  }

  function renderImportModal() {
    var root = document.getElementById('modalRoot');
    if (!S.impOpen) {
      if (root && typeof anyModalOpen === 'function' && !anyModalOpen()) root.innerHTML = '';
      return;
    }
    var pv = S.impPreview;
    var rows = S.impRows || [];
    var h = '';

    h += '<div class="pmask" data-mask="1"><div class="impmodal">';
    h += '<div class="pm-head"><b>导入接龙表</b>' +
         '<span class="muted small">把微信里那一段整段粘进来，名字后面有表情的算完成</span>' +
         '<span class="sp"></span><button class="x" data-impclose="1">×</button></div>';

    h += '<div class="imp-body">';

    /* ⓪ 从微信群拉取（本机微信） */
    var wx = S.wxImp || {};
    if (!wx.open) {
      h += '<div class="imp-sec" style="background:#f6faff;border-color:#cfe0f5">' +
           '<div class="t"><span class="n">★</span>从微信群拉取' +
           '<button class="btn-primary" data-wxopen="1" style="margin-left:12px">展开</button>' +
           '<span class="muted small" style="margin-left:10px">自动读取群里最新一天的接龙，老师确认后再写入</span></div></div>';
    }
    if (wx.open) {
      h += '<div class="imp-sec" style="background:#f6faff;border-color:#cfe0f5">';
      h += '<div class="t"><span class="n">★</span>从微信群拉取 <span class="muted small">自动读取群里最新一天的接龙，老师确认后再写入</span></div>';
      if (wx.loading) {
        h += '<div style="padding:14px;font-size:15px" class="muted">正在读微信…</div>';
      } else if (wx.notLocal) {
        h += '<div style="font-size:15px;line-height:1.8">' +
             '<div>⚠ 微信拉取只能在<b>本地版</b>用：这个功能读的是「这台电脑」上登录的微信，你现在打开的是线上版，这台服务器上没有微信可读。</div>' +
             '<div style="margin-top:6px">在装了微信的电脑上双击工作台文件夹里的 <b>start-workbench.bat</b> 启动本地版（地址 <b>http://127.0.0.1:8848</b>），再用这个功能。</div>' +
             '</div>';
      } else if (wx.status && wx.status.authorized) {
        var accOpts = (wx.accounts || []).map(function (a) {
          return '<option value="' + esc(a.account_id) + '"' + (a.account_id === wx.accountId ? ' selected' : '') + '>' + esc(a.wechat_name || a.account_id) + '</option>';
        }).join('');
        h += '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:15px">' +
             (wx.accounts && wx.accounts.length > 1 ? '<select data-wxacc="1">' + accOpts + '</select>' : '') +
             '<select data-wxconv="1" style="max-width:280px">' +
             '<option value="">— 选群 —</option>' +
             (wx.convs || []).map(function (c) {
               return '<option value="' + esc(c.username) + '"' + (c.username === wx.conv ? ' selected' : '') + '>' + esc(c.name) + '</option>';
             }).join('') + '</select>' +
             '<select data-wxhours="1">' +
             [24, 48, 96, 168].map(function (h2) {
               return '<option value="' + h2 + '"' + (h2 === wx.hours ? ' selected' : '') + '>' + (h2 >= 24 ? (h2 / 24) + ' 天内' : h2 + ' 小时') + '</option>';
             }).join('') + '</select>' +
             '<button class="btn-primary" data-wxpull="1">拉取并识别</button>' +
             '<button class="btn-ghost" data-wxopen="1">收起</button>' +
             '</div>';
        if (wx.error) h += '<div class="imp-warn">⚠ ' + esc(wx.error) + '</div>';
        if (wx.guessNote) h += '<div class="muted small" style="margin-top:6px">' + esc(wx.guessNote) + '</div>';
        if (wx.note) h += '<div class="muted small" style="margin-top:6px">' + esc(wx.note) + '</div>';

        /* 拉到了好几天的接龙表（跨天很常见）：先让老师选是哪天的表，再进核对 */
        if (wx.pulled && (wx.tables || []).length) {
          h += '<div style="margin-top:10px"><div class="t" style="font-size:15px;margin-bottom:6px">群里认出 <b>' +
               wx.tables.length + '</b> 张接龙表，先选要录入哪一天的：</div>';
          wx.tables.forEach(function (tb, ti) {
            var mainD = tb.date ? mdLabel(tb.date) : '日期没认出';
            var dlab = mainD + (tb.dayNo !== null && tb.dayNo !== undefined ? ' · 第 ' + tb.dayNo + ' 天' : '');
            var meta = tb.repostCount + ' 条转发 · 最新接龙 ' + fmtWxShort(tb.lastTimeMs) +
              (tb.latestTaskCount ? ' · 已有 ' + tb.reposts[tb.reposts.length - 1].entries.length + ' 人' : '');
            h += '<div style="border:1px solid #dbe6f3;border-radius:8px;padding:8px 10px;margin-top:6px;background:#fff">' +
                 '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:15px">' +
                 '<b>' + esc(dlab) + '</b>' +
                 (tb.dateMismatch ? '<span class="twarn">日期有分歧：' + tb.dateCandidates.map(function (c) { return mdLabel(c.date) + '×' + c.count; }).join('、') + '</span>' : '') +
                 '<span class="sp"></span>' +
                 '<button class="btn-primary" data-wxtable="' + ti + '">用这张表</button>' +
                 '<button class="btn-ghost" data-wxraw="' + ti + '">' + (wx.rawOpen === ti ? '收起原文' : '看原文') + '</button>' +
                 '</div>' +
                 '<div class="muted small" style="margin-top:3px">' + esc(meta) + '</div>';
            if (wx.rawOpen === ti) {
              h += '<pre style="white-space:pre-wrap;background:#f7f9fb;border:1px solid #e3eaf2;border-radius:6px;padding:8px;font-size:14.5px;max-height:220px;overflow:auto;margin-top:6px">' + esc(String(wx.tables[ti].raw || '').slice(0, 3000)) + '</pre>';
            }
            h += '</div>';
          });
          h += '</div>';
        }
        if (wx.pulled && !(wx.tables || []).length) {
          h += '<div class="muted small" style="margin-top:8px">这个时间范围里没认出接龙表。可以放宽时间范围再试，或者用下面的粘贴导入。</div>';
        }
      } else {
        h += wxNotReadyHtml(wx.status, 'data-wxrefresh', 'data-wxopen', wx.error);
      }
      h += '</div>';
    }

    /* ① 粘贴 */
    h += '<div class="imp-sec"><div class="t"><span class="n">1</span>粘贴接龙表原文</div>';
    h += '<textarea id="impText" placeholder="🚩语言9个月掌握计划之🚩&#10;🚢好习惯养成-第 14 天&#10;10.24&#10;[太阳]泛听两段音频…&#10;曲措 心茹[偷笑]&#10;建豪  唐博&#10;…&#10;收到回复：">' + esc(S.impText || '') + '</textarea>';
    h += '<div style="display:flex;align-items:center;gap:10px;margin-top:8px">' +
         '<button class="btn-primary" data-impparse="1">识别</button>' +
         '<span class="muted small" id="impCount">' + (S.impText || '').length + ' 字</span></div>';
    /* AI 智能核对开关：识别/选表后自动按「我的接龙模板」核对并修正。 */
    var hwTpl0 = (DB.getMyTemplates && DB.getMyTemplates().homework) || {};
    var hwHasTpl0 = !!(hwTpl0.raw && String(hwTpl0.raw).trim());
    h += '<div style="display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap;font-size:14.5px">' +
         '<label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:var(--ink)">' +
         '<input type="checkbox" data-wxautocheck="1"' + (S.impAutoCheck ? ' checked' : '') + '> AI 智能核对' +
         '</label>' +
         '<span class="muted small">' +
         (hwHasTpl0
           ? '识别后自动按你存的接龙模板核对并修正（补漏、改标记），再呈现'
           : '还没存接龙模板，去「设置与数据 → 我的模板」存一个，就能自动核对') +
         '</span></div>';
    h += '</div>';

    if (!pv) {
      h += '<div class="sres-none" style="padding:26px;font-size:15px">' +
           '粘好原文点「识别」，会先给你看一遍结果，确认没问题再写入。<br>' +
           '<span class="small">不会自动覆盖：确认前随时可以取消</span></div>';
    } else {
      h += '<div class="imp-sec"><div class="t"><span class="n">2</span>核对识别结果</div>';

      /* 本次作业项数：解析出来的为准，老师可以在这儿改，改完下面的判定立刻重算 */
      var need = Math.max(1, +S.impTaskCount || 1);
      /* 重名行只展示不统计，否则一个人会被算两次 */
      var doneN = rows.filter(function (r) { return r.done && r.studentId && !r.dup; }).length;
      var missN = rows.filter(function (r) { return !r.done && r.studentId && !r.dup; }).length;
      var partN = rows.filter(function (r) { return !r.done && r.studentId && !r.dup && (+r.marks || 0) > 0; }).length;

      h += '<div class="imp-taskrow">' +
           '<span class="tl">本次作业项数</span>' +
           '<input type="number" class="tcnum" id="impTaskCount" min="1" max="12" value="' + need + '"' +
           ' data-imptask="1">' +
           '<span class="th">原文里「打 1 个 / 打 2 个…表情」是累积口径：交 N 个 = 完成 N 项。所以交够 <b>项数</b> 才算全完成，少一个都算未完成；多交的按无效处理。</span>' +
           (pv.taskCount ? (pv.taskCount === need ? '<span class="tok">已从原文认出 ' + pv.taskCount + ' 项</span>'
                                                 : '<span class="twarn">原文认出 ' + pv.taskCount + ' 项，已改成 ' + need + ' 项</span>')
                         : '<span class="twarn">原文没认出作业项，先按 1 项算，请手动改</span>') +
           '</div>';

    /* 微信导入的日期确认区：学生复制粘贴常把日期搞错，必须让老师过目 */
    if (pv.wechat) {
      var wc = pv.wechat;
      h += '<div class="imp-warn" style="background:#fffaf0;border-color:#f0dfc0">' +
           '本结果从微信群自动合并：<b>' + wc.repostCount + '</b> 条转发，其中 <b>' + wc.ownCount +
           '</b> 条按学生自己的转发为准。' +
           (wc.dateMismatch
             ? '⚠ 群里出现过多个日期（' + wc.dateCandidates.map(function (c) { return mdLabel(c.date) + '×' + c.count; }).join('、') +
               '），学生复制粘贴常带错日期，<b>写入前请确认下面选的日期是对的</b>。'
             : '群里日期统一是 ' + mdLabel(wc.dateCandidates.length ? wc.dateCandidates[0].date : (pv.date || '')) + '，仍请过目。') +
           '</div>';

      /* 原文核对：合并用的是最新一条转发（最全），老师可以展开看原文 */
      h += '<div style="margin:6px 0">' +
           '<button class="btn-ghost" data-impraw="1">' + (S.impRawOpen ? '收起接龙原文' : '查看接龙原文') + '</button>' +
           '<span class="muted small" style="margin-left:8px">原文以群里最新一条转发为准（它包含之前所有人的状态）</span></div>';
      if (S.impRawOpen) {
        h += '<pre style="white-space:pre-wrap;background:#f7f9fb;border:1px solid #e3eaf2;border-radius:6px;padding:9px;font-size:14.5px;max-height:260px;overflow:auto;margin-bottom:8px">' + esc(S.impText || '(空)') + '</pre>';
      }

      /* AI 复核：模型独立重抠一遍，和本地解析对比，报差异 */
      h += '<div style="display:flex;align-items:center;gap:9px;margin:6px 0 10px;flex-wrap:wrap">' +
           '<button class="btn-ghost" data-wxaicheck="1"' + (S.impAiBusy ? ' disabled' : '') + '>' +
           (S.impAiBusy ? 'AI 复核中…' : '🜲 AI 重新核对一遍') + '</button>' +
           '<span class="muted small">把原文交给模型独立重抠名单，和上面的解析结果对比，防止漏人/错标</span></div>';
      if (S.impAiNote) {
        /* 内容在 18-events.js 组装时已对学生名做过 esc，这里原样放（含 <b>/<br> 标记） */
        h += '<div class="imp-warn" style="background:#f3fbf6;border-color:#cdeadb">' + S.impAiNote + '</div>';
      }
    }

      /* 写入日期：解析出来就填上，解析不出来必须手选。
       * 绝不静默回退成"当前选中日期"——那样两张表会偷偷写到同一天，后一张覆盖前一张。 */
      var putDate = S.impDate || '';
      h += '<div class="imp-taskrow imp-daterow">' +
           '<span class="tl">写入日期</span>' +
           '<input type="date" id="impDate" class="tcdate" value="' + esc(putDate) + '">' +
           '<span class="th">这天的作业记到哪一天。识别不出日期时必须手选，否则不让你导入。</span>' +
           (!pv.date ? '<span class="twarn">原文没认出日期，请手动选</span>'
                     : (putDate === pv.date ? '<span class="tok">已从原文认出 ' + mdLabel(pv.date) + '</span>'
                                            : '<span class="twarn">原文是 ' + mdLabel(pv.date) + '，已手动改成 ' + (putDate ? mdLabel(putDate) : '空') + '</span>')) +
           '</div>';

      /* 该日期已有记录：明确警告，导入会整体覆盖 */
      if (S.impDateExists && putDate) {
        h += '<div class="imp-warn">⚠ ' + mdLabel(putDate) + ' 这天已经录过了（未交 ' + S.impDateAbsent +
             ' 人），再导入会把这天的记录整体覆盖掉。</div>';
      }
      /* 日期早于开班日期：多半是选错了，提醒一句（不是错误，仍可导） */
      if (S.impBeforeOpen && putDate) {
        h += '<div class="imp-warn">ℹ ' + mdLabel(putDate) + ' 早于这个班的开班日期（' + mdLabel(S.impOpenDate) +
             '）。确认一下日期有没有选错，导进来还是能看到的。</div>';
      }

      h += '<div class="imp-sum">' +
           '<span>日期 <b style="font-size:15.5px">' + (putDate ? mdLabel(putDate) : '未选') + '</b>' +
           (pv.dayNo ? '<span class="m"> · 第 ' + pv.dayNo + ' 天</span>' : '') + '</span>' +
           '<span class="m">表里 ' + rows.length + ' 人</span>' +
           '<span class="m">本班应交 ' + pv.rosterSize + ' 人</span>' +
           '<span>已完成 <b>' + doneN + '</b></span>' +
           '<span>未完成 <b style="color:var(--danger)">' + missN + '</b>' +
           (partN ? '<span class="m">（其中 ' + partN + ' 人只交了一部分）</span>' : '') + '</span>' +
           '</div>';

      /* 对应关系要按「当前」rows 算，不能沿用识别那一刻的结果 */
      var mappedIds = {};
      rows.forEach(function (r) { if (r.studentId) mappedIds[r.studentId] = 1; });
      var mappedCount = Object.keys(mappedIds).length;
      var unmapped = rows.filter(function (r) { return !r.studentId; }).length;
      var freeSlots = pv.roster.length - mappedCount;
      var notInTable = pv.roster.filter(function (st) { return !mappedIds[st.id]; });

      var dupNames = {};
      rows.forEach(function (r) { dupNames[r.tableName] = (dupNames[r.tableName] || 0) + 1; });
      var dupList = Object.keys(dupNames).filter(function (k) { return dupNames[k] > 1; });

      if (unmapped && freeSlots > 0) {
        h += '<div class="imp-warn">⚠ 有 <b>' + unmapped + '</b> 个名字还没指定是谁' +
             '<button data-impmapall="1">按顺序全部对应</button></div>';
      } else if (unmapped && freeSlots <= 0) {
        h += '<div class="imp-warn">ℹ 表里有 <b>' + unmapped + '</b> 个名字在本班找不到人（班里的人都已对应完），' +
             '可能是已退款或转班的，这些不会导入</div>';
      } else {
        h += '<div class="imp-sum" style="background:#fbfbff;border-color:#dfe6f8">' +
             '名字都对应上了。确认后会记住这次的昵称，下次自动认。</div>';
      }
      if (dupList.length) {
        h += '<div class="imp-warn">⚠ 表里有重名：<b>' + dupList.map(function (k) { return k + '（' + dupNames[k] + ' 次）'; }).join('、') +
             '</b>，按<b>表情最多的那次</b>算，另一次只显示不重复统计</div>';
      }
      if (notInTable.length) {
        h += '<div class="imp-warn">ℹ 班里有 <b>' + notInTable.length + '</b> 人没出现在表里（' +
             notInTable.slice(0, 6).map(function (x) { return x.name; }).join('、') +
             (notInTable.length > 6 ? ' 等' : '') + '），导入后会被当作已交</div>';
      }

      /* 表格：表里的名字 / 对应学生 / 作业项 / 已提交 / 完成状态 / 原因 */
      h += '<table class="imptable"><thead><tr>' +
           '<th style="width:100px">表里的名字</th><th style="width:170px">对应学生</th>' +
           '<th style="width:62px">作业项</th><th style="width:76px">已提交</th>' +
           '<th style="width:112px">完成状态</th><th>没交的原因（可留空）</th>' +
           '</tr></thead><tbody>';
      rows.forEach(function (r, i) {
        var m = +r.marks || 0;
        var cls3 = (r.dup ? 'dup' : (!r.studentId ? 'miss' : (!r.done ? 'miss' : '')));
        var over = (+r.extra || 0) > 0;
        h += '<tr class="' + cls3 + (r.aiRefined ? ' airefined' : '') + '">';
        h += '<td class="nm3">' + esc(r.tableName) +
             (r.aiRefined ? ' <span class="ai-tag" title="AI 智能核对改过">AI 已改</span>' : '') + '</td>';
        h += '<td><select data-impsel="' + i + '" class="' + (r.studentId ? '' : 'none') + '">' +
             '<option value="">— 未对应 —</option>' +
             pv.roster.map(function (st) {
               return '<option value="' + st.id + '"' + (st.id === r.studentId ? ' selected' : '') + '>' + esc(st.name) + '</option>';
             }).join('') + '</select></td>';
        h += '<td class="ctr num">' + need + ' 项</td>';
        h += '<td class="ctr"><b class="num"' + (m >= need ? ' style="color:var(--ok)"' : (m ? ' style="color:var(--warn)"' : '')) + '>' + m + '</b>' +
             (over ? '<em class="over">多 ' + r.extra + '</em>' : '') + '</td>';
        h += '<td><button class="stbtn' + (r.done ? '' : ' no') + '" data-impst="' + i + '">' +
             (r.done ? '✓ 已完成' : (m ? '✗ 差 ' + (need - m) + ' 个' : '✗ 未完成')) +
             '<em class="num">' + m + '/' + need + '</em></button></td>';
        h += '<td><input data-impreason="' + i + '" value="' + esc(r.reason || '') + '"' +
             (r.done ? ' disabled placeholder="已完成，不用填"' : ' placeholder="比如：说社团太忙 / 忘记带书"') + '></td>';
        h += '</tr>';
      });
      h += '</tbody></table>';

      if (pv.ignored && pv.ignored.length) {
        h += '<div class="imp-un"><b style="color:var(--ink-2)">没算进名单的行（标题、任务、口号）</b><br>' +
             pv.ignored.map(function (x) { return esc(x); }).join('<br>') + '</div>';
      }
      h += '</div>';
    }

    h += '</div>';

    h += '<div class="imp-foot">' +
         (rows.length ? '<span class="note">会覆盖 ' + (pv.date || '').replace(/-/g, '/') + ' 这天的记录</span>' : '<span class="note"></span>') +
         '<span class="sp"></span>' +
         '<button class="btn-ghost" data-impclose="1">取消</button>' +
         '<button class="btn-primary' + (S.impOverArm ? ' danger' : '') + '" data-impapply="1"' +
         ((rows.length && (S.impDate || '')) ? '' : ' disabled style="opacity:.4"') + '>' +
         (S.impDateExists ? (S.impOverArm ? '确认覆盖这天' : '覆盖导入') : '确认导入') + '</button>' +
         '</div>';

    h += '</div></div>';
    root.innerHTML = h;

    var ta = document.getElementById('impText');
    if (ta) {
      ta.addEventListener('input', function (e) {
        S.impText = e.target.value;
        var c = document.getElementById('impCount');
        if (c) c.textContent = S.impText.length + ' 字';
      });
    }

    /* 手改作业项数：用 change 而不是 input，避免边打边重渲染（也会打断中文输入法） */
    var tc = document.getElementById('impTaskCount');
    if (tc) {
      tc.addEventListener('change', function () {
        var nv = parseInt(tc.value, 10);
        if (isNaN(nv) || nv < 1) nv = 1;
        if (nv > 12) nv = 12;
        S.impTaskCount = nv;
        recomputeImpRows();
        renderImportModal();
        var ti = document.getElementById('impTaskCount');
        if (ti) ti.focus();
      });
    }

    /* 手改写入日期 */
    var di = document.getElementById('impDate');
    if (di) {
      di.addEventListener('change', async function () {
        S.impDate = di.value || '';
        S.impOverArm = false;
        await refreshImpDateState();
        renderImportModal();
      });
    }

    /* 微信面板的三个下拉：账号 / 群 / 时间范围（select 走 change，不走 click） */
    var wxAcc = document.querySelector('[data-wxacc]');
    if (wxAcc) wxAcc.addEventListener('change', function () {
      S.wxImp.accountId = wxAcc.value; S.wxImp.convs = null; S.wxImp.conv = '';
      loadWxConvs();
    });
    var wxConv = document.querySelector('[data-wxconv]');
    if (wxConv) wxConv.addEventListener('change', function () {
      S.wxImp.conv = wxConv.value;
      rememberWxGroup(S.hwClass, wxConv.value);
    });
    var wxHours = document.querySelector('[data-wxhours]');
    if (wxHours) wxHours.addEventListener('change', function () {
      S.wxImp.hours = +wxHours.value || 48;
    });
    var impAuto = document.querySelector('[data-wxautocheck]');
    if (impAuto) impAuto.addEventListener('change', function () { S.impAutoCheck = impAuto.checked; });
  }

  /* ==================== 周自评批量导入弹层（本机微信） ==================== */

  function renderWkModal() {
    var root = document.getElementById('modalRoot');
    if (!S.wkImp || !S.wkImp.open) {
      /* 关闭时也要把画面清掉，不然弹层会一直挂在屏幕上（按钮看起来像点不动） */
      if (root && typeof anyModalOpen === 'function' && !anyModalOpen()) root.innerHTML = '';
      return;
    }
    var w = S.wkImp;
    var dupBest = {};
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="impmodal">';
    h += '<div class="pm-head"><b>从微信拉周自评</b>' +
         '<span class="muted small">自动读学生私聊发来的周自评，对应到人，确认后再写入</span>' +
         '<span class="sp"></span><button class="x" data-wkclose="1">×</button></div>';
    h += '<div class="imp-body" style="padding:14px 16px">';

    if (w.loading) {
      h += '<div style="padding:20px;font-size:15px" class="muted">' + esc(w.aiBusy ? 'AI 正在逐条精修，别关窗口…' : '正在读微信、翻聊天记录…第一次慢（十几秒到一分钟），之后都是秒级') + '</div>';
    } else if (w.notLocal) {
      h += '<div style="font-size:15px;line-height:1.8">' +
           '<div>⚠ 微信拉取只能在<b>本地版</b>用：这个功能读的是「这台电脑」上登录的微信，你现在打开的是线上版，这台服务器上没有微信可读。</div>' +
           '<div style="margin-top:6px">在装了微信的电脑上双击工作台文件夹里的 <b>start-workbench.bat</b> 启动本地版（地址 <b>http://127.0.0.1:8848</b>），再用这个功能。</div>' +
           '</div>';
    } else if (w.status && w.status.authorized) {
      var accOpts = (w.accounts || []).map(function (a) {
        return '<option value="' + esc(a.account_id) + '"' + (a.account_id === w.accountId ? ' selected' : '') + '>' + esc(a.wechat_name || a.account_id) + '</option>';
      }).join('');
      var clsOpts = '<option value="all">全部班级</option>' +
        (w.classList || []).map(function (c) {
          return '<option value="' + esc(c.id) + '"' + (c.id === w.classId ? ' selected' : '') + '>' + esc(c.name) + '</option>';
        }).join('');
      var wkOpts = '<option value="">周次：按顺序自动排</option>' +
        (function () {
          var s = '';
          for (var k = 1; k <= 30; k++) s += '<option value="' + k + '"' + (w.weekNo === k ? ' selected' : '') + '>就当第 ' + k + ' 周</option>';
          return s;
        })();
      h += '<div style="display:flex;gap:8px;align-items:center;font-size:15px;flex-wrap:wrap">' +
           '<select data-wkcls="1" style="max-width:150px">' + clsOpts + '</select>' +
           (w.accounts && w.accounts.length > 1 ? '<select data-wkacc="1">' + accOpts + '</select>' : '') +
           '<select data-wkhours="1">' +
           [24, 72, 168].map(function (h2) {
             return '<option value="' + h2 + '"' + (h2 === w.hours ? ' selected' : '') + '>' + (h2 / 24) + ' 天内</option>';
           }).join('') + '</select>' +
           '<button class="btn-primary" data-wkpull="1">拉取周自评</button>' +
           '<span class="muted" style="font-size:14.5px">第一次拉慢，之后秒级增量</span>' +
           '</div>';
      /* AI 智能核对开关：开启后本次拉取完自动按「我的模板」核对并修正，再呈现。
       * 没存模板时提示先去「设置与数据 → 我的模板」存。 */
      var wkTpl = (DB.getMyTemplates && DB.getMyTemplates().weekly) || {};
      var wkHasTpl = !!(wkTpl.raw && String(wkTpl.raw).trim());
      h += '<div style="display:flex;gap:8px;align-items:center;font-size:14.5px;margin-top:8px;flex-wrap:wrap">' +
           '<label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:var(--ink)">' +
           '<input type="checkbox" data-wkautocheck="1"' + (w.autoCheck ? ' checked' : '') + '> AI 智能核对' +
           '</label>' +
           '<span class="muted small">' +
           (wkHasTpl
             ? '开启后本次拉取完自动按你存的周自评模板核对并修正，再呈现'
             : '还没存周自评模板，去「设置与数据 → 我的模板」存一个，就能自动核对') +
           '</span></div>';
      if (w.rows && w.rows.length) {
        h += '<div style="display:flex;gap:8px;align-items:center;font-size:15px;margin-top:8px;flex-wrap:wrap">' +
             '<select data-wkweek="1">' + wkOpts + '</select>' +
             '<span class="muted small">选了周次，这批写入时就都按这一周算（改日期只影响排序参考）</span>' +
             '</div>';
      }
      if (w.error) h += '<div class="imp-warn">⚠ ' + esc(w.error) + '</div>';

      var rows = w.rows || [];
      if (rows.length) {
        var selN = rows.filter(function (r) { return r.taken && r.studentId; }).length;
        var noN = rows.filter(function (r) { return !r.studentId; }).length;
        h += '<div class="imp-sum" style="margin-top:10px">' +
             '<span>拉到 <b>' + rows.length + '</b> 条周自评</span>' +
             '<span>已对应 <b>' + selN + '</b> 人</span>' +
             (noN ? '<span class="m">⚠ <b style="color:var(--warn)">' + noN + '</b> 条暂未匹配到学生（已检查表单姓名、微信备注和会话名），手动指定或取消勾选</span>' : '') +
             '</div>';
        /* 换过班之后花名册是本班的：直接告诉老师谁没交 */
        if (w.classId && w.classId !== 'all' && w.roster && w.roster.length) {
          var gotIds = {};
          rows.forEach(function (r) { if (r.taken && r.studentId) gotIds[r.studentId] = 1; });
          var missing = w.roster.filter(function (s) { return !gotIds[s.id]; });
          h += '<div class="muted small" style="margin-top:6px;line-height:1.8">' +
               '本班 ' + w.roster.length + ' 人，拉到 ' + (w.roster.length - missing.length) + ' 人。' +
               (missing.length
                 ? '<b style="color:var(--warn)">没找到周自评（' + missing.length + ' 人）：</b>' +
                   missing.map(function (s) { return esc(s.name); }).join('、')
                 : '<b style="color:var(--ok)">本班全员都拉到了 ✓</b>') +
               '</div>';
        }
        h += '<div style="margin-top:8px"><button class="btn-ghost" data-wkai="1"' + (w.aiBusy ? ' disabled style="opacity:.5"' : '') + '>✨ AI 精修（识别差/没对应上的重新抠一遍）</button>' +
             (w.aiNote ? '<span class="muted small" style="margin-left:8px">' + esc(w.aiNote) + '</span>' : '') +
             '</div>';
        h += '<div class="imp-warn" style="background:#fffaf0;border-color:#f0dfc0">⚠ 日期默认按「消息发出的那天」算。学生标题里写的周数（第 N 周）只做参考，实际周次以你上面选的为准（不选就按写入顺序自动排）。</div>';
        /* 同一个学生同一天发了几条 → 提前标出哪条会被写入（字段最全、打平取发得晚的），跟落库规则一致 */
        (function () {
          var g = {};
          rows.forEach(function (r, i) {
            if (!r.taken || !r.studentId) return;
            var k = r.studentId + '|' + r.date;
            var n = (typeof DB.weeklyFieldCount === 'function') ? DB.weeklyFieldCount(r.fields) : (r.fieldList || []).length;
            if (!g[k]) { g[k] = { i: i, n: n, t: r.timeMs || 0 }; return; }
            if (n > g[k].n || (n === g[k].n && (r.timeMs || 0) >= g[k].t)) g[k] = { i: i, n: n, t: r.timeMs || 0 };
          });
          Object.keys(g).forEach(function (k) { dupBest[g[k].i] = 1; });
        })();
        h += '<table class="imptable"><thead><tr>' +
             '<th style="width:34px"></th><th>发送者 → 对应学生</th><th style="width:120px">写入日期</th>' +
             '<th style="width:90px">识别情况</th></tr></thead><tbody>';
        rows.forEach(function (r, i) {
          var fc = r.highCount + '/' + r.hitCount;
          var fcCls = r.hitCount === 0 ? '' : (r.highCount >= r.hitCount * 0.6 ? ' style="color:var(--ok)"' : ' style="color:var(--warn)"');
          h += '<tr class="' + (r.studentId ? '' : 'miss') + (r.aiRefined ? ' airefined' : '') + '">';
          h += '<td><input type="checkbox" data-wkchk="' + i + '"' + (r.taken ? ' checked' : '') + '></td>';
          h += '<td><div class="small muted">' + esc(r.senderName) +
               (r.titleName && r.titleName !== r.senderName ? ' · 标题：' + esc(r.titleName) : '') +
               ' · ' + esc(r.date) +
               (r.aiRefined ? ' <span class="ai-tag">AI 已改</span>' : '') +
               '</div>' +
               '<select data-wksel="' + i + '" class="' + (r.studentId ? '' : 'none') + '">' +
               '<option value="">— 未对应 —</option>' +
               (S.wkImp.allStudents || []).map(function (st) {
                 return '<option value="' + st.id + '"' + (st.id === r.studentId ? ' selected' : '') + '>' + esc(st.name) + (st.cls ? '（' + esc(st.cls) + '）' : '') + '</option>';
               }).join('') + '</select>' +
               (r.aiNote ? '<div class="muted" style="font-size:14px;margin-top:2px">' + esc(r.aiNote) + '</div>' : '') +
               (r.taken && r.studentId && !dupBest[i] ? '<div style="font-size:14px;margin-top:2px;color:var(--warn)">同一天发了几条，将只写更全的那条，这条不写入</div>' : '') +
               (r.taken && r.studentId && r.existsWeek
                 ? '<div class="muted" style="font-size:14px;margin-top:2px">该日期已录过 · 现在第 ' + r.existsWeek + ' 周' +
                   (w.weekNo && w.weekNo !== r.existsWeek ? '，写入时会<b>挪到第 ' + w.weekNo + ' 周</b>' : '，写入时会跳过（重复）') +
                   '</div>'
                 : '') +
               '</td>';
          h += '<td><input type="date" data-wkdate="' + i + '" value="' + esc(r.date) + '"></td>';
          h += '<td class="small"><b' + fcCls + '>' + fc + '</b> 字段高置信<br><span class="muted">' +
               r.fieldList.slice(0, 3).map(function (f) { return esc(f.label.slice(0, 8)); }).join('、') +
               (r.fieldList.length > 3 ? ' 等' : '') + '</span></td>';
          h += '</tr>';
        });
        h += '</tbody></table>';
        if (w.dupNote) h += '<div class="muted small" style="margin-top:8px">' + esc(w.dupNote) + '</div>';
      } else if (w.pulled) {
        h += '<div class="sres-none" style="padding:20px">这个时间范围里没拉到周自评。可以放宽到 7 天再试。</div>';
      }
    } else {
      h += wxNotReadyHtml(w.status, 'data-wkrefresh', 'data-wkopen', w.error);
    }
    h += '</div>';
    var rows2 = (w.status && w.status.authorized ? (w.rows || []) : []).filter(function (r, i) {
      return r.taken && r.studentId && dupBest[i];
    });
    h += '<div class="imp-foot">' +
         '<span class="note">将写入 ' + rows2.length + ' 条（同日多条只写最全的一条；已录过的会按周次自动去重或挪周）</span>' +
         '<span class="sp"></span>' +
         '<button class="btn-ghost" data-wkclose="1">取消</button>' +
         '<button class="btn-primary" data-wkapply="1"' + (rows2.length ? '' : ' disabled style="opacity:.4"') + '>确认写入</button>' +
         '</div>';
    h += '</div></div>';
    root.innerHTML = h;

    var acc = document.querySelector('[data-wkacc]');
    if (acc) acc.addEventListener('change', function () { S.wkImp.accountId = acc.value; });
    var hrs = document.querySelector('[data-wkhours]');
    if (hrs) hrs.addEventListener('change', function () { S.wkImp.hours = +hrs.value || 72; });
    var wcls = document.querySelector('[data-wkcls]');
    if (wcls) wcls.addEventListener('change', async function () {
      S.wkImp.classId = wcls.value || 'all';
      if (S.wkImp.rows && S.wkImp.rows.length) {
        /* 已经拉到的不用重新拉微信，本地换个班重新对应一遍 */
        var rm = await DB.wechatRematch(S.wkImp.rows, S.wkImp.classId);
        if (rm.ok) { S.wkImp.rows = rm.rows; S.wkImp.roster = rm.roster || S.wkImp.roster; }
      }
      renderWkModal();
    });
    var wwk = document.querySelector('[data-wkweek]');
    if (wwk) wwk.addEventListener('change', function () { S.wkImp.weekNo = +wwk.value || 0; });

    document.querySelectorAll('[data-wkchk]').forEach(function (el) {
      el.addEventListener('change', function () {
        var r = S.wkImp.rows[+el.getAttribute('data-wkchk')];
        if (r) r.taken = el.checked;
        renderWkModal();
      });
    });
    document.querySelectorAll('[data-wksel]').forEach(function (el) {
      el.addEventListener('change', function () {
        var r = S.wkImp.rows[+el.getAttribute('data-wksel')];
        if (!r) return;
        r.studentId = el.value || null;
        var st = (S.wkImp.allStudents || []).filter(function (x) { return x.id === el.value; })[0];
        r.studentName = st ? st.name : '';
        r.classId = st ? st.classId : '';
        renderWkModal();
      });
    });
    document.querySelectorAll('[data-wkdate]').forEach(function (el) {
      el.addEventListener('change', function () {
        var r = S.wkImp.rows[+el.getAttribute('data-wkdate')];
        if (r) r.date = el.value || '';
      });
    });
    var wkAuto = document.querySelector('[data-wkautocheck]');
    if (wkAuto) wkAuto.addEventListener('change', function () { S.wkImp.autoCheck = wkAuto.checked; });
  }

  /* ==================== 信息表批量导入弹层（本机微信） ====================
   * 跟周自评同一套路：拉私聊 → 识别 → 按班对应 → 预览确认 → 批量落库。
   * 差别：没有周次选择；落库走 applyRecognition（只补空字段，不覆盖已填的）。 */

  async function loadPfStatus() {
    if (!S.pfImp) S.pfImp = { open: true, hours: 72 };
    if (!DB.wechatLocal()) {
      S.pfImp.loading = false; S.pfImp.notLocal = true; S.pfImp.error = '';
      renderPfModal();
      return;
    }
    S.pfImp.loading = true; S.pfImp.error = '';
    S.pfImp.notLocal = false;
    renderPfModal();
    var st = await DB.wechatStatus();
    S.pfImp.loading = false;
    if (!st.ok) {
      S.pfImp.error = st.message || '连不上微信数据服务';
      renderPfModal();
      return;
    }
    S.pfImp.status = st.wechat || { authorized: false };
    S.pfImp.accounts = st.accounts || [];
    if (S.pfImp.accounts.length && !S.pfImp.accountId) S.pfImp.accountId = S.pfImp.accounts[0].account_id;
    if (!S.pfImp.classId) S.pfImp.classId = S.stuClass || 'all';
    try {
      var classes = await DB.listClasses();
      S.pfImp.classList = classes.map(function (c) { return { id: c.id, name: c.name }; });
    } catch (e2) { S.pfImp.classList = S.pfImp.classList || []; }
    renderPfModal();
  }

  async function loadPfRows() {
    if (!DB.wechatLocal()) {
      S.pfImp.loading = false; S.pfImp.notLocal = true; S.pfImp.error = '';
      renderPfModal();
      return;
    }
    S.pfImp.loading = true; S.pfImp.error = ''; S.pfImp.pulled = false;
    renderPfModal();
    var r = await DB.wechatProfilePreview(S.pfImp.accountId, S.pfImp.hours, S.pfImp.classId || '');
    S.pfImp.loading = false;
    if (!r.ok) {
      S.pfImp.error = r.message || '拉取失败';
      renderPfModal();
      return;
    }
    S.pfImp.rows = r.rows;
    S.pfImp.roster = r.roster || [];
    S.pfImp.pulled = true;
    try {
      var classes = await DB.listClasses();
      var clsName = {};
      classes.forEach(function (c) { clsName[c.id] = c.name; });
      S.pfImp.classList = classes.map(function (c) { return { id: c.id, name: c.name }; });
      S.pfImp.allStudents = (await DB.listAllStudents())
        .map(function (s) { return { id: s.id, name: s.name, classId: s.class_id, cls: clsName[s.class_id] || '' }; });
    } catch (e2) {
      S.pfImp.allStudents = [];
    }
    renderPfModal();
    if (S.pfImp.autoCheck) await runPfAutoCheck();
  }

  /* 信息表自动 AI 核对：对全部行按老师存的信息表模板重抠字段 + 对应学生。 */
  async function runPfAutoCheck() {
    var pf = S.pfImp;
    if (!pf || !pf.rows || !pf.rows.length) return;
    var tpls = DB.getMyTemplates ? DB.getMyTemplates() : {};
    var tplText = (tpls.profile && tpls.profile.parsed) || (tpls.profile && tpls.profile.raw) || '';
    if (!tplText) return;
    pf.aiBusy = true; pf.aiNote = '';
    renderPfModal();
    var pstus = (pf.allStudents || []).map(function (s) { return { id: s.id, name: s.name, en_name: '' }; });
    var pfl = (DB.PROFILE_FIELDS || []).map(function (f) { return { key: f.key, label: f.label }; });
    var pitems = pf.rows.map(function (r) {
      return { id: r.msgId, senderName: r.senderName, raw: String(r.raw || '').slice(0, 3000) };
    });
    var prr = await DB.wechatRefine('profile', pfl, pitems, pstus, tplText);
    pf.aiBusy = false;
    if (!prr.ok) {
      pf.aiNote = 'AI 智能核对没跑成：' + (prr.message || '');
    } else {
      var byId = {};
      (prr.results || []).forEach(function (x) { byId[x.id] = x; });
      var fixedF = 0, fixedM = 0, changedV = 0;
      pf.rows.forEach(function (r) {
        var x = byId[r.msgId];
        if (!x) return;
        var newFields = {}, newFl = [];
        pfl.forEach(function (f) {
          var v = String((x.fields && x.fields[f.key]) || '').trim();
          if (v) { newFields[f.key] = v; newFl.push({ key: f.key, label: f.label, value: v, confidence: 'high' }); }
        });
        var oldKeys = Object.keys(r.fields || {});
        oldKeys.forEach(function (k) {
          if (newFields[k] && newFields[k] !== String(r.fields[k] || '')) changedV += 1;
        });
        if (Object.keys(newFields).length > oldKeys.length) fixedF += 1;
        if (!r.studentId && x.studentId) {
          var pst = (pf.allStudents || []).filter(function (s) { return s.id === x.studentId; })[0];
          if (pst) { r.studentId = pst.id; r.studentName = pst.name; r.classId = pst.classId; r.taken = true; fixedM += 1; }
        }
        if (newFl.length) {
          r.fields = newFields; r.fieldList = newFl;
          r.hitCount = newFl.length; r.highCount = newFl.length;
          r.aiRefined = true; r.aiNote = x.note || '';
        }
      });
      pf.aiNote = 'AI 智能核对完成：补全字段 ' + fixedF + ' 条、修正 ' + changedV + ' 处、新对应 ' + fixedM + ' 人';
    }
    renderPfModal();
  }

  function renderPfModal() {
    var root = document.getElementById('modalRoot');
    if (!S.pfImp || !S.pfImp.open) {
      if (root && typeof anyModalOpen === 'function' && !anyModalOpen()) root.innerHTML = '';
      return;
    }
    var w = S.pfImp;
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="impmodal">';
    h += '<div class="pm-head"><b>从微信拉信息表</b>' +
         '<span class="muted small">自动读学生私聊发来的信息表，对应到人，确认后再写入</span>' +
         '<span class="sp"></span><button class="x" data-pfclose="1">×</button></div>';
    h += '<div class="imp-body" style="padding:14px 16px">';

    if (w.loading) {
      h += '<div style="padding:20px;font-size:15px" class="muted">' + esc(w.aiBusy ? 'AI 正在逐条精修，别关窗口…' : '正在读微信、翻聊天记录…第一次慢（十几秒到一分钟），之后都是秒级') + '</div>';
    } else if (w.notLocal) {
      h += '<div style="font-size:15px;line-height:1.8">' +
           '<div>⚠ 微信拉取只能在<b>本地版</b>用：这个功能读的是「这台电脑」上登录的微信，你现在打开的是线上版，这台服务器上没有微信可读。</div>' +
           '<div style="margin-top:6px">在装了微信的电脑上双击工作台文件夹里的 <b>start-workbench.bat</b> 启动本地版（地址 <b>http://127.0.0.1:8848</b>），再用这个功能。</div>' +
           '</div>';
    } else if (w.status && w.status.authorized) {
      var accOpts = (w.accounts || []).map(function (a) {
        return '<option value="' + esc(a.account_id) + '"' + (a.account_id === w.accountId ? ' selected' : '') + '>' + esc(a.wechat_name || a.account_id) + '</option>';
      }).join('');
      var clsOpts = '<option value="all">全部班级</option>' +
        (w.classList || []).map(function (c) {
          return '<option value="' + esc(c.id) + '"' + (c.id === w.classId ? ' selected' : '') + '>' + esc(c.name) + '</option>';
        }).join('');
      h += '<div style="display:flex;gap:8px;align-items:center;font-size:15px;flex-wrap:wrap">' +
           '<select data-pfcls="1" style="max-width:150px">' + clsOpts + '</select>' +
           (w.accounts && w.accounts.length > 1 ? '<select data-pfacc="1">' + accOpts + '</select>' : '') +
           '<select data-pfhours="1">' +
           [24, 72, 168, 336].map(function (h2) {
             return '<option value="' + h2 + '"' + (h2 === w.hours ? ' selected' : '') + '>' + (h2 / 24) + ' 天内</option>';
           }).join('') + '</select>' +
           '<button class="btn-primary" data-pfpull="1">拉取信息表</button>' +
           '<span class="muted" style="font-size:14.5px">第一次拉慢，之后秒级增量</span>' +
           '</div>';
      var pfTpl = (DB.getMyTemplates && DB.getMyTemplates().profile) || {};
      var pfHasTpl = !!(pfTpl.raw && String(pfTpl.raw).trim());
      h += '<div style="display:flex;gap:8px;align-items:center;font-size:14.5px;margin-top:8px;flex-wrap:wrap">' +
           '<label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:var(--ink)">' +
           '<input type="checkbox" data-pfautocheck="1"' + (w.autoCheck ? ' checked' : '') + '> AI 智能核对' +
           '</label>' +
           '<span class="muted small">' +
           (pfHasTpl
             ? '开启后本次拉取完自动按你存的信息表模板核对并修正，再呈现'
             : '还没存信息表模板，去「设置与数据 → 我的模板」存一个，就能自动核对') +
           '</span></div>';
      if (w.error) h += '<div class="imp-warn">⚠ ' + esc(w.error) + '</div>';

      var rows = w.rows || [];
      if (rows.length) {
        var selN = rows.filter(function (r) { return r.taken && r.studentId; }).length;
        var noN = rows.filter(function (r) { return !r.studentId; }).length;
        h += '<div class="imp-sum" style="margin-top:10px">' +
             '<span>拉到 <b>' + rows.length + '</b> 份信息表</span>' +
             '<span>已对应 <b>' + selN + '</b> 人</span>' +
             (noN ? '<span class="m">⚠ <b style="color:var(--warn)">' + noN + '</b> 条认不出是谁，手动指定或取消勾选</span>' : '') +
             '</div>';
        if (w.classId && w.classId !== 'all' && w.roster && w.roster.length) {
          var gotIds = {};
          rows.forEach(function (r) { if (r.taken && r.studentId) gotIds[r.studentId] = 1; });
          var missing = w.roster.filter(function (s) { return !gotIds[s.id]; });
          h += '<div class="muted small" style="margin-top:6px;line-height:1.8">' +
               '本班 ' + w.roster.length + ' 人，拉到 ' + (w.roster.length - missing.length) + ' 份。' +
               (missing.length
                 ? '<b style="color:var(--warn)">还没交（' + missing.length + ' 人）：</b>' +
                   missing.map(function (s) { return esc(s.name); }).join('、')
                 : '<b style="color:var(--ok)">本班全员都拉到了 ✓</b>') +
               '</div>';
        }
        h += '<div style="margin-top:8px"><button class="btn-ghost" data-pfai="1"' + (w.aiBusy ? ' disabled style="opacity:.5"' : '') + '>✨ AI 精修（识别差/没对应上的重新抠一遍）</button>' +
             (w.aiNote ? '<span class="muted small" style="margin-left:8px">' + esc(w.aiNote) + '</span>' : '') +
             '</div>';
        h += '<div class="imp-warn" style="background:#fffaf0;border-color:#f0dfc0">写入时只补学生档案里<b>空着的字段</b>，已填过的不会覆盖。</div>';
        h += '<table class="imptable"><thead><tr>' +
             '<th style="width:34px"></th><th>发送者 → 对应学生</th><th style="width:110px">发送日期</th>' +
             '<th style="width:90px">识别情况</th></tr></thead><tbody>';
        rows.forEach(function (r, i) {
          var fc = r.highCount + '/' + r.hitCount;
          var fcCls = r.hitCount === 0 ? '' : (r.highCount >= r.hitCount * 0.6 ? ' style="color:var(--ok)"' : ' style="color:var(--warn)"');
          h += '<tr class="' + (r.studentId ? '' : 'miss') + (r.aiRefined ? ' airefined' : '') + '">';
          h += '<td><input type="checkbox" data-pfchk="' + i + '"' + (r.taken ? ' checked' : '') + '></td>';
          h += '<td><div class="small muted">' + esc(r.senderName) + ' · ' + esc(r.date) +
               (r.aiRefined ? ' <span class="ai-tag">AI 已改</span>' : '') + '</div>' +
               '<select data-pfsel="' + i + '" class="' + (r.studentId ? '' : 'none') + '">' +
               '<option value="">— 未对应 —</option>' +
               (S.pfImp.allStudents || []).map(function (st) {
                 return '<option value="' + st.id + '"' + (st.id === r.studentId ? ' selected' : '') + '>' + esc(st.name) + (st.cls ? '（' + esc(st.cls) + '）' : '') + '</option>';
               }).join('') + '</select>' +
               (r.aiNote ? '<div class="muted" style="font-size:14px;margin-top:2px">' + esc(r.aiNote) + '</div>' : '') +
               '</td>';
          h += '<td class="small muted">' + esc(r.date) + '</td>';
          h += '<td class="small"><b' + fcCls + '>' + fc + '</b> 字段高置信</td>';
          h += '</tr>';
        });
        h += '</tbody></table>';
      } else if (w.pulled) {
        h += '<div class="sres-none" style="padding:20px">这个时间范围里没拉到信息表。学生还没开始交的话，过几天再拉。</div>';
      }
    } else {
      h += wxNotReadyHtml(w.status, 'data-pfrefresh', 'data-pfopen', w.error);
    }
    h += '</div>';
    var rows2 = (S.pfImp.rows || []).filter(function (r) { return r.taken && r.studentId; });
    h += '<div class="imp-foot">' +
         '<span class="note">将写入 ' + rows2.length + ' 份档案（只补空字段）</span>' +
         '<span class="sp"></span>' +
         '<button class="btn-ghost" data-pfclose="1">取消</button>' +
         '<button class="btn-primary" data-pfapply="1"' + (rows2.length ? '' : ' disabled style="opacity:.4"') + '>确认写入</button>' +
         '</div>';
    h += '</div></div>';
    root.innerHTML = h;

    var acc = document.querySelector('[data-pfacc]');
    if (acc) acc.addEventListener('change', function () { S.pfImp.accountId = acc.value; });
    var hrs = document.querySelector('[data-pfhours]');
    if (hrs) hrs.addEventListener('change', function () { S.pfImp.hours = +hrs.value || 168; });
    var pcls = document.querySelector('[data-pfcls]');
    if (pcls) pcls.addEventListener('change', async function () {
      S.pfImp.classId = pcls.value || 'all';
      if (S.pfImp.rows && S.pfImp.rows.length) {
        var rm = await DB.wechatRematch(S.pfImp.rows, S.pfImp.classId);
        if (rm.ok) { S.pfImp.rows = rm.rows; S.pfImp.roster = rm.roster || S.pfImp.roster; }
      }
      renderPfModal();
    });

    document.querySelectorAll('[data-pfchk]').forEach(function (el) {
      el.addEventListener('change', function () {
        var r = S.pfImp.rows[+el.getAttribute('data-pfchk')];
        if (r) r.taken = el.checked;
        renderPfModal();
      });
    });
    document.querySelectorAll('[data-pfsel]').forEach(function (el) {
      el.addEventListener('change', function () {
        var r = S.pfImp.rows[+el.getAttribute('data-pfsel')];
        if (!r) return;
        r.studentId = el.value || null;
        var st = (S.pfImp.allStudents || []).filter(function (x) { return x.id === el.value; })[0];
        r.studentName = st ? st.name : '';
        r.classId = st ? st.classId : '';
        renderPfModal();
      });
    });
    var pfAuto = document.querySelector('[data-pfautocheck]');
    if (pfAuto) pfAuto.addEventListener('change', function () { S.pfImp.autoCheck = pfAuto.checked; });
  }

  function renderExportModal() {
    var root = document.getElementById('modalRoot');
    if (!S.exportOpen || !S.hwWeek) {
      if (root && typeof anyModalOpen === 'function' && !anyModalOpen()) root.innerHTML = '';
      return;
    }
    var txt = S.exportText || '';
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="pmodal" style="width:min(700px,100%);max-height:86vh">';
    h += '<div class="pm-head"><b>导出周报</b>' +
         '<span class="muted small">可以直接粘进汇报表，或下载 CSV</span>' +
         '<span class="sp"></span><button class="x" data-closeexport="1">×</button></div>';
    h += '<div class="pm-right" style="padding:14px 16px">';
    h += '<textarea class="exbox" id="exText" style="min-height:300px" readonly>' + esc(txt) + '</textarea>';
    h += '</div>';
    h += '<div class="pm-foot">' +
         '<span class="note">共 ' + S.hwWeek.perStudent.filter(function (p) { return p.absentDays.length > 0; }).length + ' 人有未交记录</span>' +
         '<span class="sp"></span>' +
         '<button class="btn-ghost" data-closeexport="1">关闭</button>' +
         '<button class="btn-ghost" data-expcsv="1">下载 CSV</button>' +
         '<button class="btn-primary" data-expcopy="1">复制文本</button>' +
         '</div>';
    h += '</div></div>';
    root.innerHTML = h;
  }

  /* 导出周报文本 */
  function buildWeeklyReport(week) {
    var L = [];
    L.push(week.className + ' 作业周报（' + week.weekStart.replace(/-/g, '.') + ' – ' + week.weekEnd.replace(/-/g, '.') + '）');
    L.push('');
    L.push('应完成人次：' + week.total);
    L.push('实际完成：' + week.done);
    L.push('完成率：' + pct(week.rate));
    L.push('已录入天数：' + week.recordedDays + ' 天' +
           (week.missingDays.length ? '（未录入：' + week.missingDays.map(mdLabel).join('、') + '，未计入）' : ''));
    L.push('');
    var bad = week.perStudent.filter(function (p) { return p.absentDays.length > 0; });
    if (!bad.length) {
      L.push('未交名单：无，全员全勤');
    } else {
      L.push('未交名单（' + bad.length + ' 人）：');
      bad.forEach(function (p) {
        var line = '  ' + p.name + '（' + p.absentDays.length + ' 天）：' + p.absentDays.map(mdLabel).join('、');
        var whys = [];
        (p.reasons || []).forEach(function (x) { if (whys.indexOf(x.reason) < 0) whys.push(x.reason); });
        if (whys.length) line += '　原因：' + whys.join('；');
        L.push(line);
      });
    }
    return L.join('\n');
  }

