  /* ==================== 学生档案 ==================== */
  function fieldRow(f, val, editing) {
    var long = f.kind === 'long';
    var v = (val === undefined || val === null) ? '' : String(val);
    if (editing) {
      var input = long
        ? '<textarea class="ftextarea" data-fk="' + f.key + '">' + esc(v) + '</textarea>'
        : '<input class="finput" data-fk="' + f.key + '" value="' + esc(v) + '">';
      return '<div class="frow' + (long ? ' long' : '') + '"><span class="fk">' + esc(f.label) +
             (f.hint ? ' <span class="muted small">' + f.hint + '</span>' : '') +
             '</span><div class="fv">' + input + '</div></div>';
    }
    var disp;
    if (f.key === 'self_drive' && v) {
      disp = '<span class="drive"><b class="num">' + esc(v) + '</b><i style="--w:' + (Number(v) * 10) + '%"></i><span class="muted small">/ 10</span></span>';
    } else {
      disp = long && v.length > 120
        ? '<details class="profile-long"><summary>' + esc(v.slice(0, 100)) + '… <span>展开全文</span></summary><div>' + esc(v) + '</div></details>'
        : esc(v);
    }
    return '<div class="frow' + (long ? ' long' : '') + '"><span class="fk">' + esc(f.label) +
           '</span><div class="fv' + (v ? '' : ' nil') + '">' + (v ? disp : '—') + '</div></div>';
  }

  /* ==================== 学生对接表 ====================
   * 星一学员毕业后报星二 / 星二星三连报，这份表交给接手的老师。
   * 和别的表重号的字（学校 / 年级 / 专业 / 英文成绩 / 英文需求 / 单报连报 / 星一老师）
   * 自动带出来，标「自动·来源」；老师改了就以手填为准，清空退回自动值。 */
  function renderHandoffPane(d, ho) {
    if (!ho) return '<div class="empty-block">还没读到数据</div>';
    var h = '';
    h += '<div class="ho-bar">' +
         '<span class="ho-tip">交接给下一位老师用。带「自动」的是从别的表带出来的，可以直接改；<b>清空就退回自动值</b>。</span>' +
         '<span class="sp"></span>' +
         /* 跨老师交接：UI 口先留着，功能未做。
          * 和「复制交接单」的区别：复制是他自己发给同事，转交是系统内推给对方、
          * 对方在学生页收到后一键导入自己的班。 */
         '<button class="btn-ghost" data-hoassign="1" style="opacity:.6" ' +
         'title="学生毕业后换老师时用：把档案和这张对接表一起转给另一位老师（未开放）">转给其他老师</button>' +
         '<button class="btn-ghost" data-hocopy="1">复制交接单</button></div>';

    DB.HANDOFF_GROUPS.forEach(function (g) {
      var fs = DB.HANDOFF_FIELDS.filter(function (f) { return f.group === g.key; });
      h += '<section class="pgroup"><h3>' + esc(g.name) + '<span class="cnt">' + fs.length + ' 项</span></h3><div class="pgbody ho2">';
      fs.forEach(function (f) {
        if (f.kind === 'ok') {
          /* 练习方法：不参考任何别的表，老师自己按对 / 错 */
          var ov = ho.values[f.key] || '';
          h += '<div class="ho-row"><div class="ho-k">' + esc(f.label) + '</div><div class="ho-v">' +
               '<div class="okpick">' +
               '<button type="button" class="okbtn' + (ov === '√' ? ' on' : '') + '" data-hok="√">√ 对</button>' +
               '<button type="button" class="okbtn wrong' + (ov === '×' ? ' on' : '') + '" data-hok="×">× 错</button>' +
               '</div></div></div>';
          return;
        }
        var v = ho.values[f.key] || '';
        var src = ho.sources[f.key] || '';
        var srcTag = src === '手填' ? '<span class="ho-src mine">手填</span>'
                   : (src ? '<span class="ho-src auto" title="从「' + esc(src) + '」自动带出">自动·' + esc(src) + '</span>' : '');
        h += '<div class="ho-row"><div class="ho-k">' + esc(f.label) + '</div><div class="ho-v">';
        if (f.kind === 'select') {
          h += '<select class="ho-in" data-hofield="' + f.key + '"><option value="">—</option>' +
               f.options.map(function (o) {
                 return '<option' + (o === v ? ' selected' : '') + '>' + esc(o) + '</option>';
               }).join('') + '</select>';
        } else if (f.kind === 'long') {
          h += '<textarea class="ho-in ho-long" data-hofield="' + f.key + '" rows="2" placeholder="点这里填…">' + esc(v) + '</textarea>';
        } else {
          h += '<input class="ho-in" type="text" data-hofield="' + f.key + '" value="' + esc(v) + '" placeholder="点这里填…">';
        }
        h += srcTag + '</div></div>';
      });
      h += '</div></section>';
    });

    var refs = S.handoffRefs || [];
    if (refs.length) {
      h += '<section class="pgroup"><h3>参考资料<span class="cnt">最近 ' + refs.length + ' 条录音 / 聊天</span></h3><div class="pgbody">';
      refs.forEach(function (r) {
        h += '<div class="ho-ref"><span class="d">' + mdLabel(r.date) + '</span>' +
             '<span class="t">' + (r.type === 'voice' ? '录音' : (r.type === 'chat' ? '聊天' : '沟通')) + '</span>' +
             '<span class="b">' + esc(r.title || '') + (r.body ? ' · ' + esc(r.body) : '') + '</span></div>';
      });
      h += '<div class="hp-tip">这些是原始记录，需要的话手动摘进上面「性格心态 / 特殊情况」里，工作台不替你做判断。</div>';
      h += '</div></section>';
    }
    return h;
  }

  /* 统一入口：读对接表，并保证练习区至少有一行可编辑的空行。
   * 不这么做的话「加一行」会加在空数组里，看起来没反应。 */
  async function loadHandoff(id) {
    var ho0 = await DB.getHandoff(id);
    S.handoff = ho0;
    return ho0;
  }

  /* 只重绘对接表这一块，别整页刷新（会丢焦点） */
  async function refreshHandoffPane() {
    if (!S.pfId) return;
    await loadHandoff(S.pfId);
    var box = document.getElementById('hoPane');
    if (box) box.innerHTML = renderHandoffPane(null, S.handoff);
    var cnt = document.querySelector('[data-tab="handoff"] i');
    if (cnt) cnt.textContent = handoffFilled(S.handoff) + '/13';
  }

  function handoffFilled(ho) {
    var n = 0;
    DB.HANDOFF_FIELDS.forEach(function (f) {
      if (ho.values[f.key]) n++;
    });
    return n;
  }

  function renderInfoPane(d, editing) {
    var h = '';
    h += '<div class="addbar">';
    h += '<button class="btn-ghost" data-pasteopen="1">粘贴识别 · 一键导入</button>';
    h += '<button class="btn-ghost" data-afauto="1" title="别的表里已经写过、信息表还空着的字段，自动补上">从其它表自动补全</button>';
    h += '<span class="sp"></span>';
    h += '</div>';

    DB.PROFILE_GROUPS.forEach(function (g) {
      if (g.hidden) return;
      var fields = DB.PROFILE_FIELDS.filter(function (f) { return f.group === g.key; });
      h += '<section class="pgroup"><h3>' + esc(g.name) + '<span class="cnt">' + fields.length + ' 项</span></h3><div class="pgbody pf2">';
      var shown = editing ? fields : fields.filter(function (f) { return String(d.profile[f.key] || '').trim(); });
      shown.forEach(function (f) { h += fieldRow(f, d.profile[f.key], editing); });
      if (!editing) {
        var missing = fields.filter(function (f) { return !String(d.profile[f.key] || '').trim(); });
        if (missing.length) {
          h += '<details class="profile-missing"><summary>待补充 ' + missing.length + ' 项<span>' +
            missing.map(function (f) { return esc(f.label); }).join('、') + '</span></summary><div class="pf2">';
          missing.forEach(function (f) { h += fieldRow(f, '', false); });
          h += '</div><button class="btn-ghost" data-editpf="1">补充资料</button></details>';
        }
      }
      h += '</div></section>';
    });

    var sensFields = DB.PROFILE_FIELDS.filter(function (f) { return f.group === 'sensitive'; });
    h += '<details class="sensitive"' + (editing ? ' open' : '') + '><summary>敏感信息 · 心理疾病' +
         '<span class="warn">默认收起，不进列表、不进搜索</span></summary><div class="sb">';
    sensFields.forEach(function (f) {
      h += editing ? fieldRow(f, d.profile[f.key], true) : esc(d.profile[f.key] || '无');
    });
    h += '</div></details>';
    return h;
  }

  function renderWeeklyPane(weeklies) {
    var h = '';
    h += '<div class="addbar">';
    h += '<button class="btn-ghost" data-pasteweekly="1">粘贴识别周自评</button>';
    h += '<button class="btn-ghost" data-addweekly="1">手动写一条</button>';
    h += '<span class="sp"></span>';
    h += '<span class="tip">共 ' + weeklies.length + ' 周 · 一天可以录多条，按第几周往下排</span>';
    h += '</div>';

    var scored = weeklies.filter(function (w) { return w.score !== null; });
    if (scored.length) {
      var recent = scored.slice(0, 5).reverse();
      var avg = recent.reduce(function (a, w) { return a + w.score; }, 0) / recent.length;
      h += '<div class="trend"><span>口语努力打分</span>';
      h += '<span class="tv"><b>' + avg.toFixed(1) + '</b><span class="muted small">/ 10 均值</span></span>';
      h += '<span class="sep">|</span>';
      h += '<div class="dots">';
      recent.forEach(function (w, i) {
        h += '<i class="' + (i === recent.length - 1 ? 'cur' : '') + '" style="height:' + Math.max(3, w.score * 2.4) + 'px" title="第 ' + w.weekNo + ' 周 · ' + w.score + ' 分"></i>';
      });
      h += '</div><span class="muted small">最近 ' + recent.length + ' 周</span></div>';
    }

    if (S.weeklyForm) {
      var edW = S.weeklyEditId ? weeklies.filter(function (x) { return x.id === S.weeklyEditId; })[0] : null;
      var draft = edW ? edW.fields : (S.weeklyDraft || {});
      var nextNo = weeklies.length + 1;
      h += '<div class="recform"><div class="rf-row">' +
           '<span class="wk-new">' + (edW ? '正在修改 <b>第 ' + edW.weekNo + ' 周</b>'
                                            : '将存为 <b>第 ' + nextNo + ' 周</b>') + '</span>' +
           '<span class="tip" style="margin-left:auto">九项都填或只填几项都行</span></div>';
      DB.WEEKLY_FIELDS.forEach(function (f) {
        h += '<div style="margin-bottom:6px"><div class="fk small" style="margin-bottom:3px">' + esc(f.label) + '</div>' +
             '<textarea class="rf-body" data-wk="' + f.key + '" style="min-height:44px">' +
             (draft[f.key] ? esc(draft[f.key]) : '') + '</textarea></div>';
      });
      h += '<div class="rf-ops"><button class="c" data-cancelweekly="1">取消</button>' +
           '<button class="s" data-saveweekly="1">' + (edW ? '保存修改' : '保存这一周') + '</button></div></div>';
    }

    if (!weeklies.length) {
      h += '<div class="empty-block">还没有周自评<br>点上面「粘贴识别周自评」，把学生发来的那一段整段粘进来</div>';
    }

    weeklies.forEach(function (w, index) {
      if (S.weeklyForm && S.weeklyEditId === w.id) return;
      h += '<details class="wk student-record" data-source-id="' + esc(w.id) + '"' + (index === 0 ? ' open' : '') + '><summary class="wk-head">' +
           '<span class="wk-no">第 ' + w.weekNo + ' 周</span>';
      if (w.score !== null) {
        h += '<span class="wk-score"><b>' + w.score + '</b>/ 10</span>';
      } else {
        h += '<span class="wk-score muted">未打分</span>';
      }
      h += '<span class="small muted">' + esc(w.date || '') + '</span><span class="record-chevron">展开 / 收起</span></summary>';
      h += '<div class="wk-body"><div class="wk-ops"><button data-edweekly="' + w.id + '">编辑</button>' +
           '<button class="del" data-delweekly="' + w.id + '">删除</button></div>';
      DB.WEEKLY_FIELDS.forEach(function (f) {
        var v = w.fields[f.key];
        h += '<div class="wk-row' + (f.key === 'score' ? ' score' : '') + '"><span class="wk-k">' + esc(f.label) + '</span>' +
             '<span class="wk-v' + (v ? '' : ' muted') + '">' + (v ? esc(v) : '—') + '</span></div>';
      });
      h += '</div></details>';
    });
    return h;
  }

  function renderLogPane(recs, type) {
    var label = type === 'voice' ? '录音' : '聊天';
    var h = '<div class="logpane" data-droptab="' + type + '">';
    h += '<div class="addbar">';
    h += '<button class="btn-ghost" data-addlog="' + type + '">+ 新增一条' + label + '</button>';
    if (type === 'voice') h += '<button class="btn-ghost" data-recai="1">粘贴转写 / 拖文件 · 生成卡</button>';
    h += '<span class="sp"></span>';
    h += '<span class="tip" id="logMsg">' + esc(S.logMsg || '') + '</span>';
    h += '<span class="tip">共 ' + recs.length + ' 条 · 累积不覆盖</span>';
    h += '</div>';
    /* 拖拽提示常驻一条细线：这个能力不写出来没人会试。
     * 真正的接收区域是整个 .logpane，不只是这条提示。 */
    h += '<div class="logdrop-tip">' +
         '<b>把文件拖到这一页的任何位置</b>' +
         '<span>' + (type === 'voice'
           ? '音频自动转写并生成卡片，.txt / .md 转写稿直接读文字'
           : '音频自动转写成一条聊天记录，.txt / .md 直接读文字') +
         ' · mp3 / m4a / wav / aac，单次 40 分钟内</span></div>';

    if (S.recForm && S.recFormType === type) {
      var ed = S.editLogId ? recs.filter(function (x) { return x.id === S.editLogId; })[0] : null;
      /* 拖文件进来时正文已经读好了，放 S.logDraft 里带给新表单，
       * 否则重绘会把刚读到的文字冲掉（新建记录没有 ed 可读）。 */
      var draft = (!ed && S.logDraft) ? S.logDraft : null;
      h += '<div class="recform">' +
           '<div class="rf-row">' +
           '<input type="date" id="logDate" value="' + (ed ? ed.date : (draft && draft.date ? draft.date : DB.today())) + '">' +
           '<input class="title" id="logTitle" placeholder="一句话标题（可不填）" value="' + esc(ed ? ed.title : (draft ? draft.title : '')) + '">' +
           '</div>' +
           '<textarea class="rf-body" id="logBody" placeholder="把' + label + '内容整段粘进来，不限长度" style="min-height:110px">' + esc(ed ? ed.body : (draft ? draft.body : '')) + '</textarea>' +
           (type === 'chat' ? renderLogPhotoPicker() : '') +
           '<div class="rf-ops"><button class="c" data-cancellog="1">取消</button>' +
           '<button class="s" data-savelog="' + type + '">保存</button></div></div>';
    }

    /* 录音 → 卡片。统一走动态主题卡：AI 按这次录音内容自己决定写哪些字段，
     * 困难/卡点优先，不再区分首次建档 / 后续跟进。
     * 生成结果落在可编辑文本框里，老师确认/改完再保存，AI 不直接写库。 */
    if (type === 'voice' && S.recAi) {
      h += '<div class="recform">' +
           '<div class="rf-modes">' +
           '<span class="tip">AI 按这次录音自动整理：困难卡点优先，聊到什么写什么</span>' +
           '</div>' +
           '<div class="rf-row">' +
           '<input type="date" id="recAiDate" value="' + esc(S.recAiDate || DB.today()) + '">' +
           '<input class="title" id="recAiTitle" placeholder="标题" value="' + esc(S.recAiTitle || '') + '">' +
           '</div>' +
           '<textarea class="rf-body" id="recAiRaw" placeholder="把这段录音的转写整段粘进来（师生问答、学生自述都行），也可以直接把音频文件拖到这个页签" style="min-height:120px">' + esc(S.recAiRaw || '') + '</textarea>' +
           '<div class="rf-row" style="gap:10px;align-items:center;flex-wrap:wrap">' +
           '<label class="btn-ghost" style="cursor:pointer;margin:0" title="手机录的、腾讯会议录的都能传：mp3 / m4a / wav / aac（40 分钟内）">' +
           (S.recAiBusy ? '处理中…' : '上传录音') +
           '<input type="file" id="recAiFile" accept="audio/*,.m4a,.mp3,.wav,.aac,.ogg,.amr,.flac" style="display:none">' +
           '</label>' +
           '<span class="tip" id="recAiMsg">' + esc(S.recAiMsg || '也可以直接传录音，自动转写后接着生成') + '</span>' +
           '</div>' +
           '<div class="rf-ops"><button class="c" data-recaicancel="1">取消</button>' +
           '<button class="s" data-recaigen="1"' + (S.recAiBusy ? ' disabled style="opacity:.6"' : '') + '>' +
           (S.recAiBusy ? '识别中…' : '分析并生成') + '</button></div>' +
           (S.recAiError ? '<div class="tip" style="color:#c0392b;padding:6px 2px">' + esc(S.recAiError) + '</div>' : '') +
           (S.recAiBody
             ? '<div class="rf-row" style="margin-top:6px"><span class="tip">生成结果可直接修改，保存的就是下面这段</span></div>' +
               '<textarea class="rf-body" id="recAiBody" style="min-height:360px">' + esc(S.recAiBody) + '</textarea>' +
               '<div class="rf-ops"><button class="s" data-recaisave="1">保存到录音信息表</button></div>'
             : '') +
           '</div>';
    }

    if (!recs.length) {
      h += '<div class="empty-block">还没有' + label + '记录<br>点上面「新增一条' + label + '」，把内容粘进来就行</div>';
    }
    recs.forEach(function (r, index) {
      if (S.recForm && S.editLogId === r.id) return;
      h += '<details class="log student-record" data-source-id="' + esc(r.id) + '"' + (index === 0 ? ' open' : '') + '><summary class="log-top">' +
           '<span class="log-date num">' + r.date.replace(/-/g, '/') + '</span>' +
           '<span class="log-title">' + (r.title ? esc(r.title) : '<span class="muted">无标题</span>') + '</span>' +
           '<span class="record-chevron">展开 / 收起</span></summary>';
      var preview = String(r.body || '').split(/\r?\n/).filter(function (line) { return line.trim(); })[0] || '';
      h += '<p class="record-preview">' + esc(preview.slice(0, 120)) + (preview.length > 120 ? '…' : '') + '</p>' +
           '<div class="log-content"><div class="log-ops"><button data-edlog="' + r.id + '">编辑</button>' +
           '<button class="del" data-dellog="' + r.id + '">删除</button></div>' +
           (r.body ? '<div class="log-body">' + esc(r.body) + '</div>' : '') +
           logPhotoWallHtml(r.photos, r.id) +
           '</div></details>';
    });
    h += '</div>';
    return h;
  }

  /* 聊天记录照片墙：缩略图按比例显示，点开看原图 */
  function logPhotoWallHtml(photos, recId) {
    var ps = Array.isArray(photos) ? photos : [];
    if (!ps.length) return '';
    var h = '<div class="log-ph">';
    ps.forEach(function (p, i) {
      if (!p) return;
      if (p.pending) {
        h += '<div class="log-ph-item"><span class="log-ph-pending">待上传</span>' +
             '<span class="log-ph-x" data-logphdel="' + recId + ':' + i + '">×</span></div>';
      } else {
        var src = DB.apiPhotoUrl(p.thumb || p.path);
        h += '<div class="log-ph-item" data-logphview="' + esc(p.path) + '" title="点开看原图">' +
             '<img alt="照片" src="' + esc(src) + '">' +
             '<span class="log-ph-x" data-logphdel="' + recId + ':' + i + '">×</span></div>';
      }
    });
    h += '</div>';
    return h;
  }

  /* 上传若干照片到当前编辑草稿。只把路径放进 S.logPhotos，字节不进主数据。 */
  async function uploadLogPhotos(files, sid) {
    if (!Array.isArray(S.logPhotos)) S.logPhotos = [];
    for (var i = 0; i < files.length; i++) {
      S.logPhotos.push({ pending: true, at: Date.now() });
      refreshLogPhotoPicker();
      var up = await DB.todoUploadPhoto(files[i], { scope: 'chat' });
      S.logPhotos.pop();
      if (up.ok) {
        S.logPhotos.push(up.photo);
      } else {
        /* 传不上去：留占位，附字节到临时字段等补传（不进主数据，保存时剔除） */
        S.logPhotos.push({ pending: true, at: Date.now(), _blob: up.zip ? up.zip.blob : null });
      }
      refreshLogPhotoPicker();
    }
    var pend = S.logPhotos.filter(function (p) { return p && p.pending; }).length;
    if (pend) toast(pend + ' 张没传上去，联网后再试');
  }

  /* 只重画照片选择区，不重绘整个学生页——否则老师写了一半的正文会被冲掉 */
  function refreshLogPhotoPicker() {
    var host = document.getElementById('logPhotoPicker');
    if (host) host.outerHTML = renderLogPhotoPicker();
  }

  /* 原图查看器：独立容器，不用 15 弹层共用的 #modalRoot。 */
  function openPhotoViewer(path) {
    var url = DB.apiPhotoUrl(path);
    if (!url) return;
    var root = document.getElementById('photoViewerRoot');
    if (!root) return;
    root.innerHTML = '<button class="pv-close" data-pvclose="1" aria-label="关闭">×</button>' +
                     '<img src="' + esc(url) + '" alt="原图">' +
                     '<div class="pv-tip">点空白处或按 Esc 关闭</div>';
    root.classList.add('on');
    root.onclick = function (e) {
      if (e.target === root || (e.target && e.target.getAttribute && e.target.getAttribute('data-pvclose'))) {
        closePhotoViewer();
      }
    };
  }
  function closePhotoViewer() {
    var root = document.getElementById('photoViewerRoot');
    if (!root) return;
    root.classList.remove('on');
    root.innerHTML = '';
    root.onclick = null;
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closePhotoViewer();
  });

  /* 表单里的照片选择区：已选照片可删，可继续加 */
  function renderLogPhotoPicker() {
    var ps = Array.isArray(S.logPhotos) ? S.logPhotos : [];
    var h = '<div id="logPhotoPicker" style="margin:10px 0 4px"><div class="tip" style="font-size:13.5px;color:var(--ink-3);margin-bottom:6px">' +
            '照片（可拖到这一页，也可点下面的按钮加）</div><div class="log-ph">';
    ps.forEach(function (p, i) {
      var src = p.pending ? '' : DB.apiPhotoUrl(p.thumb || p.path);
      h += '<div class="log-ph-item">' +
           (p.pending ? '<span class="log-ph-pending">待上传</span>'
                      : '<img alt="照片" src="' + esc(src) + '">') +
           (p.pending && p._blob ? '<span class="log-ph-retry" data-logphretry="' + i + '">重试</span>' : '') +
           '<span class="log-ph-x" data-logphrm="' + i + '">×</span></div>';
    });
    h += '<div class="log-ph-add" data-logphadd="1">＋ 照片</div>' +
         '<input type="file" id="logPhotoInput" accept="image/*" multiple style="display:none">' +
         '</div></div>';
    return h;
  }

  /* 上传录音 → 转写 → 直接生成档案卡。
   * 转写复用课堂展示那套（decodeToPcm + transcribePcm），不动展示页状态；
   * 转写完自动接着识别，老师不用再点一次按钮。失败就停在原地面板里给提示。 */
  /* 这个学生现在算第几次录音 = 已有 voice 卡数 + 1。
   * prev 是最近一条录音/咨询卡，用来让 AI 写出「从什么变成什么」；
   * 没有它就只是重新描述一遍现状，不算跟进。 */
  async function logRoundInfo(sid) {
    var recs = await DB.listRecords(sid);
    var vn = 0;
    recs.forEach(function (r) { if (r.type === 'voice') vn += 1; });
    var latest = recs.filter(function (r) { return r.type === 'voice' || r.type === 'consult'; })[0];
    return { round: vn + 1, prev: latest ? String(latest.body || '') : '' };
  }

  function recAiTitleFor(mode, round) {
    return '学生录音信息归纳';
  }

  /* 上传/拖入录音 → 转写 → 生成动态主题卡。
   * 转写复用课堂展示那套（decodeToPcm + transcribePcm），不动展示页状态；
   * 转写完自动接着识别，老师不用再点一次按钮。失败就停在原地面板里给提示。 */
  async function recAiFromAudio(file, sid) {
    if (!sid) { toast('没认出是哪位学生，刷新页面再试'); return; }
    var info = await logRoundInfo(sid);
    S.recAi = true; S.recAiBusy = true; S.recAiError = ''; S.recAiBody = '';
    S.recAiDate = S.recAiDate || DB.today();
    S.recAiRound = info.round;
    if (!S.recAiTitle) S.recAiTitle = recAiTitleFor();
    S.recAiMsg = '正在读音频…';
    await renderStudent(sid);

    var tr = await transcribeFileToText(file, function (d, n) {
      S.recAiMsg = '转写中 ' + d + '/' + n + ' 段…';
      var el = document.getElementById('recAiMsg');
      if (el) el.textContent = S.recAiMsg;
    });

    if (!tr.ok) {
      S.recAiBusy = false; S.recAiMsg = '';
      S.recAiError = tr.msg || '转写失败';
      await renderStudent(sid);
      return;
    }

    S.recAiRaw = tr.text;
    S.recAiMsg = tr.msg + '，正在分析这次录音…';
    await renderStudent(sid);

    var gen = await aiGenLogCard(tr.text, {
      prev: info.prev,
      date: S.recAiDate
    });
    S.recAiBusy = false;
    if (!gen.ok) {
      S.recAiError = gen.message || '识别失败';
      await renderStudent(sid);
      return;
    }
    S.recAiBody = gen.body;
    S.recAiMsg = '';
    await renderStudent(sid);
    toast('转写完成，卡片已生成，检查一遍再保存');
  }

  /* ================= 拖文件进来 =================
   * 录音信息表和聊天记录两个页签都接，行为按页签分：
   *   录音页签：音频 → 转写 → 按当前模式生成卡；.txt/.md → 直接填进转写框
   *   聊天页签：音频 → 只转写，开一条聊天记录；.txt/.md → 直接开一条聊天记录
   * 用 document 委托，页面重绘不用重新绑定；只接管 .logpane 内的拖拽，
   * 其它区域（比如右侧 AI 侧栏）保持原样。 */
  var LOG_AUDIO_RE = /\.(mp3|m4a|wav|aac|ogg|amr|flac|webm|mp4|m4r|3gp)$/i;

  function logFileIsAudio(f) {
    var n = String((f && f.name) || '');
    if (/^audio\//.test(String((f && f.type) || ''))) return true;
    return LOG_AUDIO_RE.test(n);
  }

  var LOG_IMAGE_RE = /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/i;
  function logFileIsImage(f) {
    if (/^image\//.test(String((f && f.type) || ''))) return true;
    return LOG_IMAGE_RE.test(String((f && f.name) || ''));
  }

  /* 记事本存的文件常是 GBK，按 UTF-8 严格解会抛错，正好用来判断 */
  async function logReadTextFile(f) {
    var ab = await f.arrayBuffer();
    var txt = '';
    try { txt = new TextDecoder('utf-8', { fatal: true }).decode(ab); }
    catch (e1) {
      try { txt = new TextDecoder('gbk').decode(ab); }
      catch (e2) { txt = new TextDecoder('utf-8').decode(ab); }
    }
    return String(txt || '').replace(/\r/g, '').trim();
  }

  /* 聊天页签拖音频：只转写，不抽字段，转完开一条聊天记录让老师确认 */
  async function chatFromAudio(file, sid) {
    S.recForm = true; S.recFormType = 'chat'; S.editLogId = null;
    S.logMsg = '正在读音频…';
    S.logDraft = { date: DB.today(), title: '聊天录音转写', body: '' };
    await renderStudent(sid);

    var tr = await transcribeFileToText(file, function (d, n) {
      S.logMsg = '转写中 ' + d + '/' + n + ' 段…';
      var el = document.getElementById('logMsg');
      if (el) el.textContent = S.logMsg;
    });
    if (!tr.ok) {
      S.logMsg = '';
      S.logDraft = null; S.recForm = false;
      await renderStudent(sid);
      toast(tr.msg || '转写失败');
      return;
    }
    S.logDraft = { date: DB.today(), title: '聊天录音转写', body: tr.text };
    S.logMsg = tr.msg + '，检查一下再保存';
    await renderStudent(sid);
    toast('转写完成，检查一遍再保存');
  }

  async function logDropFiles(files, tab, sid) {
    var audio = [], texts = [], images = [];
    Array.prototype.forEach.call(files, function (f) {
      if (logFileIsAudio(f)) audio.push(f);
      else if (logFileIsImage(f)) images.push(f);
      else texts.push(f);
    });

    /* 照片：只有聊天记录页签收，且是追加到草稿，不冲掉正文 */
    if (images.length) {
      if (tab !== 'chat') { toast('照片请拖到「聊天记录」页签'); return; }
      /* 表单已经开着就别重绘，保住老师写了一半的正文 */
      if (!S.recForm || S.recFormType !== 'chat') {
        S.recForm = true; S.recFormType = 'chat'; S.editLogId = null;
        await renderStudent(sid);
      }
      if (!Array.isArray(S.logPhotos)) S.logPhotos = [];
      await uploadLogPhotos(images, sid);
      return;
    }

    /* 面板里已经有老师写了一半的东西，拖进来的会冲掉，先问一句 */
    var hasDraft = false;
    if (tab === 'voice') {
      var raEl = document.getElementById('recAiRaw');
      var rawNow = raEl ? String(raEl.value || '').trim() : String(S.recAiRaw || '').trim();
      hasDraft = !!(rawNow || String(S.recAiBody || '').trim());
    } else {
      var lbEl = document.getElementById('logBody');
      hasDraft = !!((lbEl && S.recForm && S.recFormType === 'chat' && String(lbEl.value || '').trim()) ||
                    (S.logDraft && String(S.logDraft.body || '').trim()));
    }
    if (hasDraft && !confirm('面板里已经有内容，用拖进来的文件替换掉？')) return;

    if (audio.length) {
      if (tab === 'voice') {
        if (audio.length > 1) toast('一次处理一段录音，先转第一段，剩下的转完再拖');
        await recAiFromAudio(audio[0], sid);
      } else {
        await chatFromAudio(audio[0], sid);
      }
      return;
    }

    if (!texts.length) { toast('只认音频和 .txt / .md 文本，其它格式先转一下'); return; }

    var txt = '';
    for (var i = 0; i < texts.length; i++) {
      var t = await logReadTextFile(texts[i]);
      if (t) txt += (txt ? '\n\n' : '') + t;
    }
    if (!txt) { toast('这个文件里没有文字'); return; }
    if (txt.length > 20000) txt = txt.slice(0, 20000);

    if (tab === 'voice') {
      var info = await logRoundInfo(sid);
      S.recAi = true;
      S.recAiRound = info.round;
      S.recAiDate = S.recAiDate || DB.today();
      S.recAiTitle = recAiTitleFor();
      S.recAiRaw = txt;
      S.recAiBody = ''; S.recAiError = ''; S.recAiBusy = false;
      S.recAiMsg = '已读入 ' + txt.length + ' 字，点「分析并生成」';
      await renderStudent(sid);
      toast('转写稿已读进来');
      return;
    }

    S.recForm = true; S.recFormType = 'chat'; S.editLogId = null;
    S.logDraft = {
      date: DB.today(),
      title: String(texts[0].name || '').replace(/\.[^.]+$/, ''),
      body: txt
    };
    S.logMsg = '已读入 ' + txt.length + ' 字，检查一下再保存';
    await renderStudent(sid);
    toast('已读入 ' + txt.length + ' 字');
  }

  function bindLogDrop() {
    if (window.__logDropBound) return;
    window.__logDropBound = 1;

    function paneOf(ev) {
      var t = ev.target;
      return (t && t.closest) ? t.closest('.logpane') : null;
    }

    document.addEventListener('dragover', function (e) {
      var pane = paneOf(e);
      if (!pane) return;
      var types = (e.dataTransfer && e.dataTransfer.types) || [];
      if (Array.prototype.indexOf.call(types, 'Files') < 0) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {}
      pane.classList.add('drop-hot');
    });

    document.addEventListener('dragleave', function (e) {
      var pane = paneOf(e);
      if (!pane) return;
      if (!pane.contains(e.relatedTarget)) pane.classList.remove('drop-hot');
    });

    document.addEventListener('drop', async function (e) {
      var pane = paneOf(e);
      if (!pane) return;
      e.preventDefault();
      pane.classList.remove('drop-hot');
      var files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) {
        /* 微信里直接拖消息气泡拿不到文件，只能拖「文件」图标或文件传输助手里的文件 */
        toast('没拿到文件。微信里请从聊天窗口的「文件」图标或「文件传输助手」拖，别拖消息气泡本身。');
        return;
      }
      var mh = /^#\/student\/([^\/?]+)/.exec(location.hash || '');
      var sid = mh ? decodeURIComponent(mh[1]) : '';
      if (!sid) { toast('没认出是哪位学生，刷新页面再试'); return; }
      await logDropFiles(files, pane.getAttribute('data-droptab') || 'voice', sid);
    });
  }

  function renderTimelinePane(logs) {
    var h = '';
    h += '<div class="pgroup"><h3>状态时间线<span class="cnt">' + logs.length + ' 次变更 · 不可编辑</span></h3><div class="pgbody">';
    if (!logs.length) {
      h += '<div class="muted small" style="padding:6px 0">开班至今未变更过状态</div>';
    } else {
      h += '<ul class="tl">';
      logs.forEach(function (l, i) {
        h += '<li class="tl-item' + (i === 0 ? ' now' : '') + '">' +
             '<div class="tl-date">' + l.at.replace(/-/g, '/') + '</div>' +
             '<div class="tl-txt"><span class="from">' + esc(l.from) + '</span>' +
             '<span class="arw">→</span><span class="to">' + esc(l.to) + '</span></div></li>';
      });
      h += '</ul>';
    }
    h += '</div></section>';
    return h;
  }

  /* ==================== 课堂考勤 ====================
   * 数据来自上课记录（课表里点一节课、勾「谁没来」）。
   * 只记缺席，不记到场，所以「没被勾」就等于到课。 */
  function renderAttendPane(att) {
    var h = '';
    if (!att.items.length) {
      return '<div class="empty-block">还没有课堂记录<br>去课表里点一节这班的课，勾「谁没来」，这里就会出现</div>';
    }
    h += '<div class="att-bar">' +
         '<span class="ab-k">应到 <b class="num">' + att.total + '</b> 次</span>' +
         '<span class="ab-k">到课 <b class="num">' + att.attended + '</b> 次</span>' +
         '<span class="ab-k">请假 <b class="num"' + (att.leave ? ' style="color:var(--warn)"' : '') + '>' + att.leave + '</b> 次</span>' +
         '<span class="ab-k">缺勤 <b class="num"' + (att.absent ? ' style="color:var(--danger)"' : '') + '>' + att.absent + '</b> 次</span>' +
         (att.rate === null ? ''
           : '<span class="ab-k" title="出勤率 = 到课 ÷（应到 − 请假），请假不参加计算">出勤率 <b class="num"' +
             (att.rate < 0.8 ? ' style="color:var(--danger)"' : (att.rate < 0.9 ? ' style="color:var(--warn)"' : '')) +
             '>' + pctNum(att.rate) + '%</b></span>') +
         (att.leave ? '<span class="ab-k muted">请假 ' + att.leave + ' 次未计入出勤率</span>' : '') +
         (att.otherAbsent ? '<span class="ab-k muted">另有 ' + att.otherAbsent + ' 次缺勤发生在此前的班</span>' : '') +
         '</div>';

    h += '<div class="att-list">';
    att.items.forEach(function (it) {
      var st = it.otherClass ? 'off' : it.state;
      var stTxt = st === 'leave' ? '请假' : (st === 'off' ? '缺勤' : '到课');
      if (it.otherClass) stTxt = '缺勤 · ' + esc(it.className);
      h += '<div class="att-row' + (st === 'off' ? ' off' : (st === 'leave' ? ' lea' : '')) + '">' +
           '<span class="att-date num">' + it.date.replace(/-/g, '/') +
           (it.time ? ' <em>' + esc(it.time) + '</em>' : '') + '</span>' +
           '<span class="att-no num">' + (it.seq ? '第 ' + it.seq + ' 节' : '—') + '</span>' +
           '<span class="att-st ' + (st === 'off' ? 'no' : (st === 'leave' ? 'lea' : 'ok')) + '">' + stTxt + '</span>' +
           (it.note ? '<span class="att-note">' + esc(it.note) + '</span>' : '') +
           '</div>';
    });
    h += '</div>';
    return h;
  }

  function studentSourceButton(tab, id, label) {
    return '<button class="student-source" data-tab="' + tab + '" data-source="' + esc(id || '') + '">' + esc(label) + ' ↗</button>';
  }

  function studentAutoFillMessage(result) {
    if (!result) return '保存后自动补全重合的空白字段';
    if (result.busy) return '正在核对并补全重合信息…';
    if (!result.ok) return '资料已保存，补全暂未完成，可点「从其它表自动补全」重试';
    if (result.count) return '已自动补全 ' + result.count + ' 项' + (result.fallback ? ' · 本次使用原文明确字段' : '');
    return '重合信息已核对';
  }

  function renderStudentOverview(d, weeklies, voices, chats, hw, att) {
    var latest = weeklies[0];
    var voice = voices[0];
    var focus = [];
    if (latest && latest.fields.hardest) {
      focus.push({ label: '本周练口语最吃力的地方', text: latest.fields.hardest,
        tab: 'weekly', id: latest.id, source: '第 ' + latest.weekNo + ' 周自评 · ' + latest.date });
    }
    if (voice) {
      var lines = String(voice.body || '').split(/\r?\n/);
      var section = '';
      var concerns = [];
      lines.forEach(function (line) {
        var title = line.trim().match(/^【(.+)】$/);
        if (title) { section = title[1]; return; }
        if ((section === '困难与卡点' || section === '重点关注') && line.trim()) concerns.push(line.trim());
      });
      if (concerns.length) focus.push({ label: '最近录音中的困难与重点关注', text: concerns.join('\n'),
        tab: 'voice', id: voice.id, source: '录音信息表 · ' + voice.date });
    }
    var h = '<div class="student-overview"><section class="student-card student-focus"><header><h2>当前关注</h2></header>';
    if (!focus.length) h += '<p class="student-empty">近期记录中还没有可展示的困难与重点关注。</p>';
    focus.forEach(function (item) {
      h += '<article class="student-focus-item"><h3>' + esc(item.label) + '</h3><p>' + esc(item.text) + '</p>' +
        studentSourceButton(item.tab, item.id, item.source) + '</article>';
    });
    h += '</section><section class="student-card student-performance"><header><h2>近期学习表现</h2></header><div class="student-metrics">';
    var range = hw.weeks && hw.weeks.length ? hw.weeks[0].weekStart + ' 至 ' + hw.weeks[hw.weeks.length - 1].weekEnd : '';
    var hwTone = hw.rate === null ? '--ink-3' : (hw.rate < 0.7 ? '--danger' : (hw.rate < 0.9 ? '--warn' : '--ok'));
    var attTone = att.rate === null ? '--ink-3' : (att.rate < 0.8 ? '--danger' : (att.rate < 0.9 ? '--warn' : '--ok'));
    h += '<div><span>近 4 周作业</span><strong style="color:var(' + hwTone + ')">' + (hw.rate === null ? '暂无记录' : pctNum(hw.rate) + '%') + '</strong><small>' +
      (hw.rate === null ? '' : '已完成 ' + hw.done + ' / ' + hw.total + ' 次<br>') + esc(range) + '</small></div>';
    h += '<div><span>课堂出勤</span><strong style="color:var(' + attTone + ')">' + (att.rate === null ? '暂无记录' : pctNum(att.rate) + '%') + '</strong><small>本班累计 · 到课 ' + att.attended +
      ' / ' + (att.total - att.leave) + ' 次' + (att.leave ? ' · 请假 ' + att.leave + ' 次' : '') + '</small>' + studentSourceButton('atten', '', '查看考勤') + '</div>';
    h += '<div><span>最近周自评</span><strong>' + (latest ? '第 ' + latest.weekNo + ' 周' : '尚未录入') + '</strong><small>' +
      (latest ? esc(latest.date) + (latest.score !== null ? ' · 努力打分 ' + latest.score + '/10' : '') : '') + '</small>' +
      studentSourceButton('weekly', latest ? latest.id : '', latest ? '查看自评' : '录入周自评') + '</div></div></section>';
    h += '<section class="student-card"><header><h2>英语基础与学习目标</h2>' + studentSourceButton('info', '', '完整信息表') + '</header>';
    var keys = ['gaokao_english', 'self_drive', 'english_history', 'why_oral', 'college_plan', 'breakthrough'];
    var fields = DB.PROFILE_FIELDS.filter(function (f) { return keys.indexOf(f.key) >= 0 && d.profile[f.key]; });
    if (!fields.length) h += '<p class="student-empty">还没有英语基础与学习目标资料。</p>';
    fields.forEach(function (f) {
      h += '<div class="student-background"><span>' + esc(f.label) + '</span><div>' + fieldRow(f, d.profile[f.key], false) + '</div></div>';
    });
    h += '</section><section class="student-card"><header><h2>最近记录</h2></header>';
    var recent = weeklies.map(function (w) {
      return { tab: 'weekly', id: w.id, date: w.date, title: '第 ' + w.weekNo + ' 周自评',
        body: w.fields.progress || w.fields.harvest || w.fields.heart || '' };
    }).concat(voices.concat(chats).map(function (r) {
      return { tab: r.type === 'voice' || r.type === 'consult' ? 'voice' : 'chat', id: r.id,
        date: r.date, title: r.title || r.typeName, body: r.body || '' };
    })).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); }).slice(0, 4);
    if (!recent.length) h += '<p class="student-empty">还没有周自评、录音或聊天记录。</p>';
    recent.forEach(function (r) {
      h += '<article class="student-recent"><div><span class="small muted">' + esc(r.date) + '</span><h3>' + esc(r.title) + '</h3></div><p>' +
        esc(r.body.slice(0, 120)) + (r.body.length > 120 ? '…' : '') + '</p>' +
        studentSourceButton(r.tab, r.id, r.tab === 'weekly' ? '周自评表' : (r.tab === 'voice' ? '录音信息表' : '聊天记录')) + '</article>';
    });
    return h + '</section></div>';
  }

  async function renderStudent(studentId) {
    var renderVersion = (S.studentRenderVersion || 0) + 1;
    S.studentRenderVersion = renderVersion;
    var d = await DB.getStudent(studentId);
    if (!d) { go('#/'); return; }
    var logs = await DB.listLogs(studentId);
    var recs = await DB.listRecords(studentId);
    var weeklies = await DB.listWeeklies(studentId);
    var hwStat = await DB.getStudentHomework(studentId, 4);

    var voices = recs.filter(function (r) { return r.type === 'voice' || r.type === 'consult'; });
    var chats = recs.filter(function (r) { return r.type === 'chat' || r.type === 'other'; });
    var editing = S.editingProfile;
    var tab = S.tab || 'overview';

    /* 课堂考勤：应到/到课/缺勤 + 明细，KPI 和考勤页签共用一份 */
    var attStat = await DB.studentAttendance(studentId);

    /* 对接表只在切到那个 tab 时才读，省一次计算 */
    S.pfId = studentId;
    if (tab === 'handoff') {
      await loadHandoff(studentId);
      /* 交接时最想知道最近聊过什么，放 3 条给老师参考（不自动写进字段，免得瞎编） */
      S.handoffRefs = recs.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 3);
    }
    var ho = S.handoff;

    var h = '';
    h += '<div class="crumb"><a href="#/" data-nav="#/">← 首页</a> · <a href="#/class/' + d.classId + '" data-nav="#/class/' + d.classId + '">' + esc(d.className) + '</a></div>';

    /* 顶部四件套（FR-2.4 / FR-S-1，第一屏可见） */
    h += '<div class="phead student-header">';
    h += '<h1>' + esc(d.name) + (d.enName ? '<em>' + esc(d.enName) + '</em>' : '') + '</h1>';
    h += stTags(d);
    /* 结课去向：只读展示。档案页的状态面板是「点一下立刻写库」的另一条路径，
     * 跟名单页的「暂存 → 确认改动」不兼容，所以这里不给编辑入口。 */
    if (d.classClosed && d.new2Text) {
      h += '<span class="fx fx-n2" title="结课去向">' + esc(d.new2Text) + '</span>';
    }
    /* 学校/专业/年级/已报级别：字段名始终显示，空值显示「未填」，一目了然。
     * 值从 d.profile / d.enrollLevel 实时读，学生信息一改这里就跟着变。 */
    var headTags = [
      '学校 ' + (d.profile.school ? esc(d.profile.school) : '未填'),
      '专业 ' + (d.profile.major ? esc(d.profile.major) : '未填'),
      '年级 ' + (d.profile.grade ? esc(d.profile.grade) : '未填'),
      '已报 ' + (d.enrollLevels && d.enrollLevels.length ? esc(DB.enrollLevelsLabel(d.enrollLevels)) : '未填')
    ];
    h += '<span class="tag">' + headTags.join(' · ') + '</span>';
    if (d.crossClass) h += '<span class="revtag">业绩归属 <b>' + esc(d.revenueClassName) + '</b></span>';
    h += '<span class="sp"></span>';
    h += '<div class="student-head-actions"><button class="btn-primary" data-status-panel="1">改状态</button>';
    if (tab === 'info') {
      h += '<button class="btn-ghost" data-editpf="1">' + (editing ? '退出编辑' : '编辑资料') + '</button>';
    }
    h += '<button class="btn-ghost danger" data-delstu="' + d.id + '" title="删除这个学生">删除</button>';
    h += '</div></div>';

    /* 资料完整度放在信息表入口，学习指标放在概览。 */
    var pfAll = DB.PROFILE_FIELDS.filter(function (f) { return f.group !== 'sensitive'; });
    var pfFilled = pfAll.filter(function (f) { return d.profile[f.key]; }).length;
    var pfTotal = pfAll.length;

    var attBase = attStat.total - attStat.leave;

    h += '<div class="tabs student-tabs">';
    h += '<button class="tab' + (tab === 'overview' ? ' on' : '') + '" data-tab="overview">学生概览</button>';
    h += '<button class="tab' + (tab === 'info' ? ' on' : '') + '" data-tab="info">信息表<i>' + pfFilled + '/' + pfTotal + '</i></button>';
    h += '<button class="tab' + (tab === 'weekly' ? ' on' : '') + '" data-tab="weekly">周自评表<i>' + weeklies.length + '</i></button>';
    h += '<button class="tab' + (tab === 'voice' ? ' on' : '') + '" data-tab="voice">录音信息表<i>' + voices.length + '</i></button>';
    h += '<button class="tab' + (tab === 'handoff' ? ' on' : '') + '" data-tab="handoff">学生对接表<i>' +
         (tab === 'handoff' ? handoffFilled(ho) + '/13' : '13 项') + '</i></button>';
    var extraTab = ['chat', 'atten', 'timeline'].indexOf(tab) >= 0;
    var extraLabel = { chat: '聊天记录', atten: '课堂考勤', timeline: '状态时间线' };
    h += '<details class="student-more"><summary class="tab' + (extraTab ? ' on' : '') + '">' +
      (extraTab ? extraLabel[tab] : '更多记录') + ' ▾</summary><div class="student-more-menu">';
    h += '<button class="tab' + (tab === 'chat' ? ' on' : '') + '" data-tab="chat">聊天记录<i>' + chats.length + '</i></button>';
    h += '<button class="tab' + (tab === 'atten' ? ' on' : '') + '" data-tab="atten">课堂考勤<i>' +
         (attStat.total ? attStat.attended + '/' + attBase : '0') + '</i></button>';
    h += '<button class="tab' + (tab === 'timeline' ? ' on' : '') + '" data-tab="timeline">状态时间线<i>' + logs.length + '</i></button>';
    h += '</div></details></div>';

    /* 状态切换面板：阶段按四组排，标记单独一行 */
    if (S.statusPanel) {
      var dfl = d.flags || {};
      h += '<div class="panel" style="background:#fff;border:1px solid var(--line);border-radius:8px;margin-bottom:12px;border-left:3px solid var(--brand)">';
      DB.STAGE_GROUPS.forEach(function (g) {
        if (g.name === '三咨') {
          var selected = d.consult3 || [];
          h += '<div class="prow"><span class="plabel">三咨</span>';
          DB.CONSULT3_OPTIONS.forEach(function (x) {
            var on = selected.indexOf(x) >= 0;
            h += '<button class="fb' + (on ? ' on' : '') + '" data-setc3="' + x + '" aria-pressed="' + on + '"' +
                 ' title="' + (x === '连报' ? '在星一阶段连续报了星二和星三' : x + '（可多选）') + '">' + x + (on ? ' ✓' : '') + '</button>';
          });
          h += '</div>';
          return;
        }
        h += '<div class="prow"><span class="plabel">' + esc(g.name) + '</span>';
        DB.STATUSES.forEach(function (st) {
          if (st.group !== g.name) return;
          h += '<button class="sbtn' + (st.id === d.statusId ? ' cur' : '') + '" data-k="' + st.key + '"' +
               ' data-setst="' + st.id + '">' + esc(st.short) + '</button>';
        });
        /* 二咨专属标记（确认成长）：跟在二咨阶段按钮后面，可与父母支持 / 不支持同时存在 */
        DB.FLAGS.forEach(function (f) {
          if (f.group !== g.name) return;
          var on = !!dfl[f.key];
          h += '<button class="fb' + (on ? ' on' : '') + '" data-setflag="' + f.key + '" data-val="' + (on ? '0' : '1') + '" title="' + esc(f.hint) + '">' + esc(f.name) + (on ? ' ✓' : '') + '</button>';
        });
        h += '</div>';
      });
      h += '<div class="prow"><span class="plabel">标记</span>';
      DB.FLAGS.forEach(function (f) {
        if (f.group) return;   /* 分组标记已放进对应阶段组，别在这里重复 */
        var on = !!dfl[f.key];
        h += '<button class="fb' + (on ? ' on' : '') + '" data-setflag="' + f.key + '" data-val="' + (on ? '0' : '1') + '" title="' + esc(f.hint) + '">' + esc(f.name) + (on ? ' ✓' : '') + '</button>';
      });
      h += '</div>';
      /* 升学时间：单报/连报必须填。快捷归期 + 具体日期选填。
       * 当老师正要点单报/连报（S.promotingTo），或当前已是单报/连报时展开。 */
      h += '<div class="pnote">' + esc(promotionDescription(d.promotion)) + '</div>';
      if (d.promotion && d.promotion.level === 1) {
        h += '<div class="prow"><span class="plabel">星三归属</span>' +
          '<button class="fb' + (d.promotion.prepaid ? ' on' : '') + '" data-prepaid="1">星一已提前报名</button>' +
          '<button class="fb' + (!d.promotion.prepaid ? ' on' : '') + '" data-prepaid="0">星二阶段报名</button></div>' +
          '<div class="hint">历史记录不完整时可在此修正；提前报名者不计星二升学率的分子、分母。</div>';
      }
      var isEnroll = d.promotion && d.promotion.enrolled;
      var wantPromote = (S.promotingTo === 3 || S.promotingTo === 2);
      if (isEnroll || wantPromote) {
        var curTerm = DB.currentTerm();
        var nextTerm = DB.nextTerm(curTerm);
        var selTerm = d.promotedTerm || curTerm;
        h += '<div class="prow prom-row" style="align-items:flex-start"><span class="plabel">升学时间</span><div style="display:flex;flex-direction:column;gap:6px;flex:1">';
        h += '<div style="display:flex;gap:6px;flex-wrap:wrap">';
        [curTerm, nextTerm].forEach(function (tg) {
          var rng = DB.termRange(tg);
          var on = (selTerm === tg);
          h += '<button class="fb' + (on ? ' on' : '') + '" data-promterm="' + tg + '" title="' + (rng ? esc(rng.start) + ' ~ ' + esc(rng.end) : '') + '">' + tg + (on ? ' ✓' : '') + '</button>';
        });
        h += '</div>';
        h += '<input type="date" id="promAt" value="' + esc(d.promotedAt || '') + '" style="max-width:180px" title="具体日期选填">';
        h += '<div class="hint">选「' + curTerm + '」或「' + nextTerm + '」快捷归期即可；要精确就再选日期。</div>';
        h += '</div></div>';
      }
      h += '<div class="pnote">三咨可多选；「连报」表示在星一阶段连续报了星二和星三。其他阶段单选；「确认成长」、市场连报和创客可与阶段同时存在。点一下即保存，改完点「确认改动」收起；记录写进「状态时间线」。</div>' +
           '<div class="pdone"><button class="btn-main" data-done="1">确认改动</button></div></div>';
    }

    if (editing && tab === 'info') {
      h += '<div class="editbar"><span class="et">正在编辑资料 · 改完点保存，空字段保存为「—」</span>' +
           '<button class="cancel" data-cancelpf="1">取消</button>' +
           '<button class="save" data-savepf="1">保存</button></div>';
    }

    var autoFillState = S.studentAutoFill && S.studentAutoFill[studentId];
    h += '<div class="student-autofill small muted" data-autofill-status>' + esc(studentAutoFillMessage(autoFillState)) + '</div>';
    h += '<div class="pane student-pane"' + (tab === 'handoff' ? ' id="hoPane"' : '') + '>';
    if (tab === 'overview') h += renderStudentOverview(d, weeklies, voices, chats, hwStat, attStat);
    else if (tab === 'info') h += renderInfoPane(d, editing);
    else if (tab === 'weekly') h += renderWeeklyPane(weeklies);
    else if (tab === 'atten') h += renderAttendPane(attStat);
    else if (tab === 'voice') h += renderLogPane(voices, 'voice');
    else if (tab === 'chat') h += renderLogPane(chats, 'chat');
    else if (tab === 'handoff') h += renderHandoffPane(d, ho);
    else h += renderTimelinePane(logs);
    h += '</div>';

    if (S.studentRenderVersion !== renderVersion || S.currentHash !== '#/student/' + studentId) return;
    document.getElementById('view').innerHTML = h;
    if (S.studentAutoFillId !== studentId) {
      S.studentAutoFillId = studentId;
      DB.autoFillStudent(studentId);
    }

    /* 拖拽是 document 级委托，只需绑一次；重绘不影响 */
    bindLogDrop();
    renderPasteModal(d);
    var pi = document.getElementById('pasteInput');
    if (pi) {
      pi.addEventListener('input', function (e) {
        S.pasteText = e.target.value;
        var c = document.getElementById('pmCount');
        if (c) c.textContent = '已粘贴 ' + S.pasteText.length + ' 字';
        var btn = document.querySelector('[data-dorec]');
        if (btn) btn.disabled = !S.pasteText.trim();
      });
    }
  }

