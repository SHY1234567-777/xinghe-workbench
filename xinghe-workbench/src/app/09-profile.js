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
      disp = esc(v);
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
    h += '<span class="tip">自动把录音 / 周自评里已有的信息补进空白字段</span>';
    h += '</div>';

    DB.PROFILE_GROUPS.forEach(function (g) {
      if (g.hidden) return;
      var fields = DB.PROFILE_FIELDS.filter(function (f) { return f.group === g.key; });
      h += '<section class="pgroup"><h3>' + esc(g.name) + '<span class="cnt">' + fields.length + ' 项</span></h3><div class="pgbody pf2">';
      fields.forEach(function (f) { h += fieldRow(f, d.profile[f.key], editing); });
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

    weeklies.forEach(function (w) {
      if (S.weeklyForm && S.weeklyEditId === w.id) return;
      h += '<div class="wk"><div class="wk-head">' +
           '<span class="wk-no">第 ' + w.weekNo + ' 周</span>';
      if (w.score !== null) {
        h += '<span class="wk-score"><b>' + w.score + '</b>/ 10</span>';
      } else {
        h += '<span class="wk-score muted">未打分</span>';
      }
      h += '<div class="wk-ops"><button data-edweekly="' + w.id + '">编辑</button>' +
           '<button class="del" data-delweekly="' + w.id + '">删除</button></div></div>';
      h += '<div class="wk-body">';
      DB.WEEKLY_FIELDS.forEach(function (f) {
        var v = w.fields[f.key];
        h += '<div class="wk-row' + (f.key === 'score' ? ' score' : '') + '"><span class="wk-k">' + esc(f.label) + '</span>' +
             '<span class="wk-v' + (v ? '' : ' muted') + '">' + (v ? esc(v) : '—') + '</span></div>';
      });
      h += '</div></div>';
    });
    return h;
  }

  function renderLogPane(recs, type) {
    var label = type === 'voice' ? '录音' : '聊天';
    var h = '';
    h += '<div class="addbar">';
    h += '<button class="btn-ghost" data-addlog="' + type + '">+ 新增一条' + label + '</button>';
    if (type === 'voice') h += '<button class="btn-ghost" data-recai="1">粘贴转写 · 自动生成档案卡</button>';
    h += '<span class="sp"></span><span class="tip">共 ' + recs.length + ' 条 · 累积不覆盖</span>';
    h += '</div>';

    if (S.recForm && S.recFormType === type) {
      var ed = S.editLogId ? recs.filter(function (x) { return x.id === S.editLogId; })[0] : null;
      h += '<div class="recform">' +
           '<div class="rf-row">' +
           '<input type="date" id="logDate" value="' + (ed ? ed.date : DB.today()) + '">' +
           '<input class="title" id="logTitle" placeholder="一句话标题（可不填）" value="' + (ed ? esc(ed.title) : '') + '">' +
           '</div>' +
           '<textarea class="rf-body" id="logBody" placeholder="把' + label + '内容整段粘进来，不限长度" style="min-height:110px">' + (ed ? esc(ed.body) : '') + '</textarea>' +
           '<div class="rf-ops"><button class="c" data-cancellog="1">取消</button>' +
           '<button class="s" data-savelog="' + type + '">保存</button></div></div>';
    }

    /* 录音转写 → 档案卡：贴一段转写，按《录音信息表_识别与生成规则》抽字段并排版。
     * 生成结果落在可编辑文本框里，老师确认/改完再保存，AI 不直接写库。 */
    if (type === 'voice' && S.recAi) {
      h += '<div class="recform">' +
           '<div class="rf-row">' +
           '<input type="date" id="recAiDate" value="' + esc(S.recAiDate || DB.today()) + '">' +
           '<input class="title" id="recAiTitle" placeholder="标题" value="' + esc(S.recAiTitle || '星一方法测试录音信息归纳') + '">' +
           '</div>' +
           '<textarea class="rf-body" id="recAiRaw" placeholder="把这段录音的转写整段粘进来（师生问答、学生自述都行），点下面「识别并生成」" style="min-height:120px">' + esc(S.recAiRaw || '') + '</textarea>' +
           '<div class="rf-row" style="gap:10px;align-items:center;flex-wrap:wrap">' +
           '<label class="btn-ghost" style="cursor:pointer;margin:0" title="手机录的、腾讯会议录的都能传：mp3 / m4a / wav / aac（40 分钟内）">' +
           (S.recAiBusy ? '处理中…' : '上传录音') +
           '<input type="file" id="recAiFile" accept="audio/*,.m4a,.mp3,.wav,.aac,.ogg,.amr,.flac" style="display:none">' +
           '</label>' +
           '<span class="tip" id="recAiMsg">' + esc(S.recAiMsg || '也可以直接传录音，自动转写后接着生成') + '</span>' +
           '</div>' +
           '<div class="rf-ops"><button class="c" data-recaicancel="1">取消</button>' +
           '<button class="s" data-recaigen="1"' + (S.recAiBusy ? ' disabled style="opacity:.6"' : '') + '>' +
           (S.recAiBusy ? '识别中…' : '识别并生成') + '</button></div>' +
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
    recs.forEach(function (r) {
      if (S.recForm && S.editLogId === r.id) return;
      h += '<div class="log"><div class="log-top">' +
           '<span class="log-date num">' + r.date.replace(/-/g, '/') + '</span>' +
           '<span class="log-title">' + (r.title ? esc(r.title) : '<span class="muted">无标题</span>') + '</span>' +
           '<div class="log-ops"><button data-edlog="' + r.id + '">编辑</button>' +
           '<button class="del" data-dellog="' + r.id + '">删除</button></div></div>' +
           (r.body ? '<div class="log-body">' + esc(r.body) + '</div>' : '') +
           '</div>';
    });
    return h;
  }

  /* 上传录音 → 转写 → 直接生成档案卡。
   * 转写复用课堂展示那套（decodeToPcm + transcribePcm），不动展示页状态；
   * 转写完自动接着识别，老师不用再点一次按钮。失败就停在原地面板里给提示。 */
  async function recAiFromAudio(file, sid) {
    if (!sid) { toast('没认出是哪位学生，刷新页面再试'); return; }
    S.recAi = true; S.recAiBusy = true; S.recAiError = ''; S.recAiBody = '';
    S.recAiDate = S.recAiDate || DB.today();
    S.recAiTitle = S.recAiTitle || '星一方法测试录音信息归纳';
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
    S.recAiMsg = tr.msg + '，正在生成档案卡…';
    await renderStudent(sid);

    var gen = await aiGenLogCard(tr.text);
    S.recAiBusy = false;
    if (!gen.ok) {
      S.recAiError = gen.message || '识别失败';
      await renderStudent(sid);
      return;
    }
    S.recAiBody = gen.body;
    S.recAiMsg = '';
    await renderStudent(sid);
    toast('转写完成，档案卡已生成，检查一遍再保存');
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

  async function renderStudent(studentId) {
    var d = await DB.getStudent(studentId);
    if (!d) { go('#/'); return; }
    var logs = await DB.listLogs(studentId);
    var recs = await DB.listRecords(studentId);
    var weeklies = await DB.listWeeklies(studentId);
    var hwStat = await DB.getStudentHomework(studentId, 4);

    var voices = recs.filter(function (r) { return r.type === 'voice' || r.type === 'consult'; });
    var chats = recs.filter(function (r) { return r.type === 'chat' || r.type === 'other'; });
    var editing = S.editingProfile;
    var tab = S.tab || 'info';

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
    h += '<div class="phead">';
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
      '已报 ' + (d.enrollLevel ? esc(d.enrollLevel) : '未填')
    ];
    h += '<span class="tag">' + headTags.join(' · ') + '</span>';
    if (d.crossClass) h += '<span class="revtag">业绩归属 <b>' + esc(d.revenueClassName) + '</b></span>';
    h += '<span class="sp"></span>';
    h += '<button class="btn-primary" data-status-panel="1">改状态</button>';
    if (tab === 'info') {
      h += '<button class="btn-ghost" data-editpf="1">' + (editing ? '退出编辑' : '编辑资料') + '</button>';
    }
    h += '<button class="btn-ghost danger" data-delstu="' + d.id + '" title="删除这个学生">删除</button>';
    h += '</div>';

    /* 指标行：只留 4 个「每周都会看」的数。
     * 已报级别挪到页头那行文字里，当前状态上方已有状态标签 —— 两个都不重复占格子。 */
    var pfAll = DB.PROFILE_FIELDS.filter(function (f) { return f.group !== 'sensitive'; });
    var pfFilled = pfAll.filter(function (f) { return d.profile[f.key]; }).length;
    var pfTotal = pfAll.length;

    h += '<div class="kpis kpis-pf">';
    h += '<div class="kpi"><div class="k">周自评</div><div class="v num"' +
         (weeklies.length ? '' : ' style="color:var(--ink-4)"') + '>' + weeklies.length + '<small> 周</small></div></div>';
    var hwRate = hwStat.rate;
    h += '<div class="kpi"><div class="k">近 4 周作业</div><div class="v num" style="' +
         (hwRate === null ? 'font-size:18px;color:var(--ink-3)' :
          'color:' + (hwRate < 0.7 ? 'var(--danger)' : (hwRate < 0.9 ? 'var(--warn)' : 'var(--ok)'))) + '">' +
         (hwRate === null ? '—' : pctNum(hwRate) + '<small>%</small>') + '</div></div>';
    /* 课堂出勤：出勤率做主角，分子分母放在标签行里 —— 只看「缺 3 次」
     * 没法判断严重程度，不同开课频率的班不可比。
     * 分母用「应到 − 请假」：请假不计入出勤率，否则百分比和标签对不上。 */
    var attBase = attStat.total - attStat.leave;
    var attTone = attStat.rate === null ? 'font-size:18px;color:var(--ink-3)'
      : 'color:' + (attStat.rate < 0.8 ? 'var(--danger)' : (attStat.rate < 0.9 ? 'var(--warn)' : 'var(--ok)'));
    var attTitle = '到课 ' + attStat.attended + ' 次 · 请假 ' + attStat.leave + ' 次 · 缺勤 ' + attStat.absent + ' 次';
    if (attStat.leave) {
      attTitle += '\n出勤率 = 到课 ÷（应到 ' + attStat.total + ' − 请假 ' + attStat.leave + '），请假不参加计算';
    }
    if (attStat.otherAbsent) {
      attTitle += '\n另有 ' + attStat.otherAbsent + ' 次缺勤在此前的班（不计入这个率）';
    }
    h += '<div class="kpi"' + (attStat.total ? ' title="' + attTitle + '"' : '') + '>' +
         '<div class="k">课堂出勤 <span class="num muted">' +
         (attStat.total ? attStat.attended + '/' + attBase : '—') + '</span></div>' +
         '<div class="v num" style="' + attTone + '">' +
         (attStat.rate === null ? '—' : pctNum(attStat.rate) + '<small>%</small>') + '</div></div>';
    h += '<div class="kpi"><div class="k">资料</div><div class="v num" style="' +
         (pfFilled >= pfTotal ? 'color:var(--ok)' : '') + '">' + pfFilled + '<small>/' + pfTotal + ' 项</small></div></div>';
    h += '</div>';

    /* 四个表 + 时间线 */
    h += '<div class="tabs">';
    h += '<button class="tab' + (tab === 'info' ? ' on' : '') + '" data-tab="info">信息表<i>' + pfFilled + '/' + pfTotal + '</i></button>';
    h += '<button class="tab' + (tab === 'weekly' ? ' on' : '') + '" data-tab="weekly">周自评表<i>' + weeklies.length + '</i></button>';
    h += '<button class="tab' + (tab === 'voice' ? ' on' : '') + '" data-tab="voice">录音信息表<i>' + voices.length + '</i></button>';
    h += '<button class="tab' + (tab === 'chat' ? ' on' : '') + '" data-tab="chat">聊天记录<i>' + chats.length + '</i></button>';
    h += '<button class="tab' + (tab === 'atten' ? ' on' : '') + '" data-tab="atten">课堂考勤<i>' +
         (attStat.total ? attStat.attended + '/' + attBase : '0') + '</i></button>';
    h += '<button class="tab' + (tab === 'timeline' ? ' on' : '') + '" data-tab="timeline">状态时间线<i>' + logs.length + '</i></button>';
    h += '<button class="tab' + (tab === 'handoff' ? ' on' : '') + '" data-tab="handoff">学生对接表<i>' +
         (tab === 'handoff' ? handoffFilled(ho) + '/13' : '13 项') + '</i></button>';
    h += '</div>';

    /* 状态切换面板：阶段按四组排，标记单独一行 */
    if (S.statusPanel) {
      var dfl = d.flags || {};
      h += '<div class="panel" style="background:#fff;border:1px solid var(--line);border-radius:8px;margin-bottom:12px;border-left:3px solid var(--brand)">';
      DB.STAGE_GROUPS.forEach(function (g) {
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
      h += '</div><div class="pnote">阶段只能选一个；「确认成长」可与二咨任一阶段同时存在，市场连报和创客是通用标签、可跟任意阶段同时存在。点一下即选中，改完点「确认改动」才收起；记录写进「状态时间线」，不可删改。</div>' +
           '<div class="pdone"><button class="btn-main" data-done="1">确认改动</button></div></div>';
    }

    if (editing && tab === 'info') {
      h += '<div class="editbar"><span class="et">正在编辑资料 · 改完点保存，空字段保存为「—」</span>' +
           '<button class="cancel" data-cancelpf="1">取消</button>' +
           '<button class="save" data-savepf="1">保存</button></div>';
    }

    h += '<div class="pane"' + (tab === 'handoff' ? ' id="hoPane"' : '') + '>';
    if (tab === 'info') h += renderInfoPane(d, editing);
    else if (tab === 'weekly') h += renderWeeklyPane(weeklies);
    else if (tab === 'atten') h += renderAttendPane(attStat);
    else if (tab === 'voice') h += renderLogPane(voices, 'voice');
    else if (tab === 'chat') h += renderLogPane(chats, 'chat');
    else if (tab === 'handoff') h += renderHandoffPane(d, ho);
    else h += renderTimelinePane(logs);
    h += '</div>';

    document.getElementById('view').innerHTML = h;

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

