  /* ==================== 建班 / 加人 / 数据 弹层 ==================== */
  /* 学期下拉选项：当前学期 + 下一个学期，带区间说明，让老师知道每个学期对应什么时间段。
   * 默认选中第一个（当前学期）。 */
  function termOptions(selected) {
    var cur = DB.currentTerm();
    var nxt = DB.nextTerm(cur);
    var tags = [cur, nxt].filter(function (t) { return t; });
    if (!tags.length) tags = ['2026秋', '2027春'];
    var html = '';
    tags.forEach(function (t) {
      var rng = DB.termRange(t);
      var label = rng ? (t + '（' + rng.start.replace(/-/g, '/') + ' ~ ' + rng.end.replace(/-/g, '/') + '）') : t;
      html += '<option value="' + t + '"' + (t === selected ? ' selected' : '') + '>' + esc(label) + '</option>';
    });
    return html;
  }

  /* 6 个弹层共用一个容器：只有全部关着才清空，否则互相误清 */
  function anyModalOpen() {
    return S.newClassOpen || S.newStuOpen || S.dataOpen || !!S.hoOpen ||
           S.impOpen || S.exportOpen || !!S.delStu || !!S.delCls || !!S.dateEdit ||
           !!S.schEdit || !!S.lessonRec || !!S.promo || !!S.planDraft ||
           !!S.lessonEdit || !!S.lessonAdd || !!S.todoCell || !!S.eduOpen || !!S.cjOpen ||
           !!(S.wkImp && S.wkImp.open) || !!(S.pfImp && S.pfImp.open) || !!S.termEdit;
  }

  function renderAllModals() {
    renderNewClassModal();
    renderNewStuModal();
    renderDataModal();
    renderEduModal();
    renderDeleteModal();
    renderOpenDateModal();
    renderTermModal();
    renderScheduleModal();
    renderLessonModal();
    renderPromoteModal();
    renderPlanModal();
    renderPlanEditPanel();
    renderLessonEditModal();
    renderLessonAddModal();
    renderWkModal();
    renderPfModal();
    renderHandoffModal();
    renderChengjiangModal();
    var root = document.getElementById('modalRoot');
    if (root && !anyModalOpen()) root.innerHTML = '';
  }

  function renderEduModal() {
    var root = document.getElementById('modalRoot');
    if (!S.eduOpen) return;

    /* 冲突确认态：有需要老师拍板的项时优先渲染确认列表 */
    if (S.eduConflict) {
      renderEduConflict(root);
      return;
    }

    var snap = (DB.getEduSnapshot().classes) || [];
    var syncAt = DB.getEduSnapshot().at || '';
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(720px,100%)">';
    h += '<div class="pm-head"><b>教务信息</b><span class="muted small">' +
         (snap.length ? '已同步 ' + snap.length + ' 个班的课次' : '还没有同步过') +
         (syncAt ? ' · ' + syncAt : '') +
         '</span><span class="sp"></span>' +
         '<button class="btn-ghost" data-edusyncnow="1">' + (S.eduSyncing ? '同步中…' : '立即同步') + '</button>' +
         '<button class="x" data-closeedu="1">×</button></div>';
    h += '<div class="fb-body" style="max-height:62vh;overflow:auto">';

    if (!snap.length) {
      h += '<div class="empty" style="padding:28px 16px">还没有从教务同步过数据。<br>点右上角「立即同步」拉取班级和学生，并同步课次。</div>';
    } else {
      snap.forEach(function (c) {
        h += '<div class="edu-cls">';
        h += '<div class="edu-cls-head">' +
             '<b>' + esc(c.name) + '</b>' +
             '<span class="muted small">已上 ' + (c.lesson_done == null ? '—' : c.lesson_done) +
             (c.lesson_total != null ? ' / ' + c.lesson_total : '') + ' 课</span>' +
             '</div>';
        h += '</div>';
      });
    }
    h += '<div class="edu-hint">同步会拉取教务里你的班级和学生。班级名用开班日期（入班日期）自动命名；有同名或新增时，会先弹窗让你确认。</div>';
    h += '</div></div></div>';
    root.innerHTML = h;
  }

  /* 冲突确认：列出教务与本地对不上的项，老师逐项决定导入还是跳过 */
  function renderEduConflict(root) {
    var cf = S.eduConflict;
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(680px,100%)">';
    h += '<div class="pm-head"><b>同步需要确认</b><span class="muted small">这些改动不会自动覆盖，请确认怎么处理</span>' +
         '<span class="sp"></span><button class="x" data-closeedu="1">×</button></div>';
    h += '<div class="fb-body" style="max-height:62vh;overflow:auto">';
    h += '<div class="edu-hint">每个重复的学生/班级都列出来了。默认「导入」，可单独改成「跳过」。</div>';

    var hasItem = false;
    /* 重复班级：同名/日期相近但 edu_class_id 没对上 → 关联（补锚点，不改名） */
    (cf.duplicateClasses || []).forEach(function (d, i) {
      hasItem = true;
      var closeTxt = d.close ? '（日期很接近）' : '';
      h += '<div class="edu-cf" data-cf="dc" data-i="' + i + '">' +
           '<span class="edu-cf-txt">班级「' + esc(d.edu && d.edu.name || '') + '」和本地班「' + esc(d.local && d.local.name || '') + '」' + closeTxt + '是同一个吗？关联后只建立对应，不改名、不覆盖。</span>' +
           '<span class="edu-cf-act"><button class="tinybtn on" data-cfset="import">关联</button>' +
           '<button class="tinybtn" data-cfset="skip">跳过</button></span></div>';
    });
    /* 重复学生：同名但 edu_id 没对上 → 关联（补锚点，不覆盖学生信息） */
    (cf.duplicateStudents || []).forEach(function (d, i) {
      hasItem = true;
      h += '<div class="edu-cf" data-cf="ds" data-i="' + i + '">' +
           '<span class="edu-cf-txt">学生「' + esc(d.edu && d.edu.name || '') + '」本地已有同名，是同一个吗？关联后只建立对应，不覆盖已有信息。</span>' +
           '<span class="edu-cf-act"><button class="tinybtn on" data-cfset="import">关联</button>' +
           '<button class="tinybtn" data-cfset="skip">跳过</button></span></div>';
    });
    /* 新增班级 */
    (cf.newClasses || []).forEach(function (ec, i) {
      hasItem = true;
      h += '<div class="edu-cf" data-cf="nc" data-i="' + i + '">' +
           '<span class="edu-cf-txt">教务有本地没有的班级「' + esc(ec.name || '') + '」（' + ((ec.students || []).length) + ' 人），要导入吗？</span>' +
           '<span class="edu-cf-act"><button class="tinybtn on" data-cfset="import">导入</button>' +
           '<button class="tinybtn" data-cfset="skip">跳过</button></span></div>';
    });
    /* 新增学生 */
    (cf.newStudents || []).forEach(function (d, i) {
      hasItem = true;
      h += '<div class="edu-cf" data-cf="ns" data-i="' + i + '">' +
           '<span class="edu-cf-txt">教务有本地没有的学生「' + esc(d.edu && d.edu.name || '') + '」，要导入吗？</span>' +
           '<span class="edu-cf-act"><button class="tinybtn on" data-cfset="import">导入</button>' +
           '<button class="tinybtn" data-cfset="skip">跳过</button></span></div>';
    });

    if (!hasItem) {
      h += '<div class="empty" style="padding:20px">没有需要确认的项。</div>';
    }
    h += '</div>';
    h += '<div class="pm-foot">' +
         '<button class="btn-ghost" data-closeedu="1">取消</button>' +
         '<button class="btn-primary" data-educonfirm="1">确认</button></div>';
    h += '</div></div>';
    root.innerHTML = h;
  }

  function renderDeleteModal() {
    var root = document.getElementById('modalRoot');
    if (!S.delStu && !S.delCls) return;
    var isStu = !!S.delStu;
    var d = isStu ? S.delStu : S.delCls;
    var items = [];
    if (isStu) {
      if (d.filled) items.push('信息表已填 ' + d.filled + ' / 19 项');
      if (d.logs) items.push(d.logs + ' 条状态变更记录');
      if (d.records) items.push(d.records + ' 条录音 / 聊天记录');
      if (d.weeklies) items.push(d.weeklies + ' 周周自评');
      if (!items.length) items.push('这个学生还没有任何记录');
    } else {
      if (d.students) items.push(d.students + ' 个学生，以及他们的全部档案');
      if (d.homeworkDays) items.push(d.homeworkDays + ' 天作业记录');
      if (d.logs) items.push(d.logs + ' 条状态变更记录');
      if (d.weeklies) items.push(d.weeklies + ' 周周自评');
      if (d.records) items.push(d.records + ' 条录音 / 聊天记录');
      if (!items.length) items.push('这个班还没有任何数据');
    }

    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(470px,100%)">';
    h += '<div class="pm-head"><b>' + (isStu ? '删除学生' : '删除班级') + '</b>' +
         '<span class="sp"></span><button class="x" data-canceldelete="1">×</button></div>';
    h += '<div class="fb-body">';
    h += '<div style="font-size:17px;font-weight:700;letter-spacing:-.01em">' +
         esc(d.name) + (d.enName ? '<span style="font-size:15px;font-weight:400;color:var(--ink-3);margin-left:6px">' + esc(d.enName) + '</span>' : '') + '</div>';
    h += '<div style="font-size:15px;color:var(--ink-3);margin-top:3px">' +
         (isStu ? esc(d.className) : '共 ' + d.students + ' 个学生') + '</div>';
    h += '<div class="danger-note" style="display:block;margin-top:16px">' +
         '<div style="font-weight:650;margin-bottom:7px">这会永久删掉：</div>' +
         '<ul style="margin:0;padding-left:17px;line-height:1.85">' +
         items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') +
         '</ul></div>';
    h += '<div style="font-size:14.5px;color:var(--ink-3);line-height:1.7">删了没法恢复。' +
         (isStu ? '如果只是名字写错了，用「编辑资料」改就行。' : '如果只是名字写错了，直接改班级名，不要删。') + '</div>';
    h += '</div>';
    h += '<div class="fb-foot"><span class="sp"></span>' +
         '<button class="btn-ghost" data-canceldelete="1">取消</button>' +
         '<button class="btn-primary" style="background:var(--danger)" data-dodelete="1">确认删除</button></div>';
    h += '</div></div>';
    root.innerHTML = h;
  }

  function renderNewClassModal() {
    var root = document.getElementById('modalRoot');
    if (!S.newClassOpen) { renderNewStuModal(); return; }
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox">';
    h += '<div class="pm-head"><b>新建班级</b>' +
         '<span class="muted small">建完再往里加学生</span>' +
         '<span class="sp"></span><button class="x" data-closenewclass="1">×</button></div>';
    h += '<div class="fb-body">';
    h += '<div class="fld"><label>班级名称<span class="req">*</span></label><div>' +
         '<input type="text" id="ncName" placeholder="必须填，比如 1011 班 / 星二班">' +
         '<div class="hint">班名写成 1011、1011班、10.11 这种，开班日期会自动认出来</div></div></div>';
    h += '<div class="fld"><label>开班日期<span class="req">*</span></label><div>' +
         '<input type="date" id="ncDate" value="">' +
         '<div class="hint" id="ncDateHint">按班名自动识别；识别不出来就自己选一天</div></div></div>';
    /* 班级级别（2026-11-28）：星1/星2/星3 的待办清单不一样，
     * 不选就不知道该给这个班看哪份，所以必选。 */
    h += '<div class="fld"><label>班级级别<span class="req">*</span></label><div>' +
         '<select class="sel" id="ncLevel" style="width:100%">' +
         '<option value="">请选择 —— 决定这个班用哪套升学待办清单</option>' +
         (DB.TODO_LEVELS || []).map(function (lv) {
           return '<option value="' + lv.id + '">' + esc(lv.name) + '（' + esc(lv.full) + '）</option>';
         }).join('') +
         '</select>' +
         '<div class="hint" id="ncLevelHint">班名里写了「星二」「星3」会自动选上，认错了可以改</div></div></div>';
    h += '<div class="fld"><label>所属学期</label><div>' +
         '<select class="sel" id="ncTerm" style="width:100%">' +
         termOptions(DB.currentTerm()) +
         '</select>' +
         '<div class="hint">这个班的升学率算进哪个学期；以后随时能在班级设置里改</div></div></div>';
    h += '<div class="fld"><label>班级状态</label><div>' +
         '<label style="display:flex;align-items:center;gap:7px;font-size:15px;color:var(--ink-2)">' +
         '<input type="checkbox" id="ncClosed"> 已结课（作业页不显示，班级数据保留）</label></div></div>';
    h += '<div class="fld"><label>备注</label><div>' +
         '<input type="text" id="ncNote" placeholder="可不填，比如：7 月开班，9 月升学"></div></div>';
    /* 班级规划（选填）：三个咨询期预置，日期可后填；其他事项建班后自己加 */
    h += '<div class="fld"><label>班级规划（选填，建完再填也行）</label><div class="nc-plan">';
    (DB.CLASS_PLAN_PRESETS || [{name:'一咨',kind:'consult'},{name:'二咨',kind:'consult'},{name:'三咨',kind:'consult'}]).forEach(function (p, pi) {
      h += '<label class="nc-plan-row"><input type="checkbox" id="ncPlan' + pi + '">' +
           '<span>' + esc(p.name) + '</span>' +
           '<input type="date" id="ncPlanS' + pi + '" title="开始日期">' +
           '<span class="muted small">至</span>' +
           '<input type="date" id="ncPlanE' + pi + '" title="结束日期"></label>';
    });
    h += '<div class="hint">勾选并填日期；不填也能建班，之后在排课页点班名旁的 + 加事项。</div></div></div>';
    h += '</div>';
    h += '<div class="fb-foot"><span class="sp"></span>' +
         '<button class="btn-ghost" data-closenewclass="1">取消</button>' +
         '<button class="btn-primary" data-docreateclass="1">创建班级</button></div>';
    h += '</div></div>';
    root.innerHTML = h;

    var ncn = document.getElementById('ncName');
    var ncd = document.getElementById('ncDate');
    var hint = document.getElementById('ncDateHint');
    if (!ncn || !ncd || !hint) return;
    /* 老师手动改过日期之后，就别再被班名覆盖 */
    var manual = false;
    var levelManual = false;
    var setHint = function (txt, cls) {
      hint.className = 'hint' + (cls ? ' ' + cls : '');
      hint.textContent = txt;
    };
    ncn.addEventListener('input', function () {
      var g = DB.guessOpenDate(ncn.value, DB.today());
      /* 班名认级别：老师手选过就不再覆盖，跟开班日期同一套规矩 */
      var lsel = document.getElementById('ncLevel');
      var lhint = document.getElementById('ncLevelHint');
      if (lsel && !levelManual) {
        var lv = DB.todoLevelFromName ? DB.todoLevelFromName(ncn.value) : '';
        if (lv) {
          lsel.value = lv;
          if (lhint) { lhint.className = 'hint ok'; lhint.textContent = '班名看着是「' + DB.todoLevelName(lv) + '」，已自动选上'; }
        } else if (lsel.value) {
          lsel.value = '';
          if (lhint) { lhint.className = 'hint'; lhint.textContent = '班名里看不出级别，请自己选'; }
        }
      }
      if (manual && ncd.value) return;
      if (g) {
        ncd.value = g;
        setHint('已按班名识别为 ' + g.slice(5).replace('-', '/') + '，不对可以直接改', 'ok');
      } else {
        ncd.value = '';
        setHint(ncn.value.trim() ? '这个班名看不出日期，请自己选开班日期' : '按班名自动识别；识别不出来就自己选一天',
                ncn.value.trim() ? 'warn' : '');
      }
    });
    ncd.addEventListener('change', function () { manual = !!ncd.value; });
    var lsel0 = document.getElementById('ncLevel');
    if (lsel0) lsel0.addEventListener('change', function () { levelManual = !!lsel0.value; });
    ncn.focus();
  }

  /* 改已有班级的开班日期 */
  function renderOpenDateModal() {
    var root = document.getElementById('modalRoot');
    if (!S.dateEdit) { if (root && !anyModalOpen()) root.innerHTML = ''; return; }
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(400px,100%)">';
    h += '<div class="pm-head"><b>改开班日期</b>' +
         '<span class="muted small">' + esc(S.dateEditName || '') + '</span>' +
         '<span class="sp"></span><button class="x" data-closedate="1">×</button></div>';
    h += '<div class="fb-body">';
    h += '<div class="fld"><label>开班日期</label><div>' +
         '<input type="date" id="edDate" value="' + esc(S.dateEditDate || '') + '">' +
         '<div class="hint">改完「有效人数」的分母不变，只影响这个班算进哪个月、哪一周</div></div></div>';
    h += '</div>';
    h += '<div class="fb-foot"><span class="sp"></span>' +
         '<button class="btn-ghost" data-closedate="1">取消</button>' +
         '<button class="btn-primary" data-savedate="1">保存</button></div>';
    h += '</div></div>';
    root.innerHTML = h;
  }

  /* 改所属学期：老师可随时改这个班的升学率算进哪个学期。
   * 选项 = 当前学期 + 下一个学期（带区间说明），另给「不算任何学期」的选项。 */
  function renderTermModal() {
    var root = document.getElementById('modalRoot');
    if (!S.termEdit) { if (root && !anyModalOpen()) root.innerHTML = ''; return; }
    var cur = DB.currentTerm();
    var nxt = DB.nextTerm(cur);
    var tags = [cur, nxt].filter(function (t) { return t; });
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(440px,100%)">';
    h += '<div class="pm-head"><b>改所属学期</b>' +
         '<span class="muted small">' + esc(S.termEditName || '') + '</span>' +
         '<span class="sp"></span><button class="x" data-closeterm="1">×</button></div>';
    h += '<div class="fb-body">';
    h += '<div class="fld"><label>这个班的升学率算进哪个学期</label><div style="display:flex;flex-direction:column;gap:8px">';
    tags.forEach(function (t) {
      var rng = DB.termRange(t);
      var on = (S.termEditVal === t);
      h += '<label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid ' +
           (on ? 'var(--brand)' : 'var(--line)') + ';border-radius:8px;cursor:pointer">' +
           '<input type="radio" name="termPick" value="' + t + '"' + (on ? ' checked' : '') + '>' +
           '<span>' + esc(t) + '（' + esc((rng.start || '').replace(/-/g, '/')) + ' ~ ' + esc((rng.end || '').replace(/-/g, '/')) + '）</span></label>';
    });
    h += '<label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;cursor:pointer">' +
         '<input type="radio" name="termPick" value="none"' + (S.termEditVal === 'none' ? ' checked' : '') + '>' +
         '<span class="muted">不算任何学期（这个班的升学率不进任何学期总率）</span></label>';
    h += '<div class="hint">改了立即生效，学期升学率的分母会跟着变；随时可以再改。</div>';
    h += '</div></div></div>';
    h += '</div>';
    h += '<div class="fb-foot"><span class="sp"></span>' +
         '<button class="btn-ghost" data-closeterm="1">取消</button>' +
         '<button class="btn-primary" data-saveterm="1">保存</button></div>';
    h += '</div></div>';
    root.innerHTML = h;
  }

  /* 改课表：勾周几 + 时间 */
  function renderScheduleModal() {
    if (!S.schEdit) return;
    var root = document.getElementById('modalRoot');
    var d = S.schDraft || { days: [], time: '19:00' };
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(430px,100%)">';
    h += '<div class="pm-head"><b>上课时间</b><span class="muted small">每周固定哪几天</span>' +
         '<span class="sp"></span><button class="x" data-closesch="1">×</button></div>';
    h += '<div class="fb-body">';
    h += '<div class="fld"><label>每周哪几天</label><div>';
    h += '<div class="daypick">';
    for (var i = 1; i <= 7; i++) {
      var on = (d.days || []).indexOf(i) >= 0;
      h += '<button type="button" class="daybtn' + (on ? ' on' : '') + '" data-schday="' + i + '">周' + WD_CN[i % 7] + '</button>';
    }
    h += '</div><div class="hint">可以多选。设好后班级页会算出「下次课」是哪天</div></div></div>';
    h += '<div class="fld"><label>上课时间</label><div>' +
         '<input type="time" id="schTime" value="' + esc(d.time || '19:00') + '">' +
         '<div class="hint">一天都不勾 = 清空课表</div></div></div>';
    h += '</div>';
    h += '<div class="fb-foot"><span class="sp"></span>' +
         '<button class="btn-ghost" data-closesch="1">取消</button>' +
         '<button class="btn-primary" data-schsave="1">保存</button></div>';
    h += '</div></div>';
    root.innerHTML = h;
  }

  /* 记录这次课：日期 + 谁没来 + 备注 */
  function renderLessonModal() {
    if (!S.lessonRec) return;
    var root = document.getElementById('modalRoot');
    var r = S.lessonRec;
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(540px,100%)">';
    h += '<div class="pm-head"><b>记录这次课</b><span class="muted small">' + esc(r.className || '') + '</span>' +
         '<span class="sp"></span><button class="x" data-closelesson="1">×</button></div>';
    h += '<div class="fb-body">';
    h += '<div class="fld"><label>日期 / 时间</label><div style="display:flex;gap:8px">' +
         '<input type="date" id="lsDate" value="' + esc(r.date) + '" style="flex:1">' +
         '<input type="time" id="lsTime" value="' + esc(r.time || '') + '" style="width:118px"></div></div>';
    h += '<div class="fld"><label>谁没来 · 谁请假</label><div>';
    h += '<div class="abpick">';
    (r.roster || []).forEach(function (st) {
      var off = (r.absent || []).indexOf(st.id) >= 0;
      var lv = !off && (r.leave || []).indexOf(st.id) >= 0;
      h += '<button type="button" class="abchip' + (off ? ' on' : '') + (lv ? ' lea' : '') +
           '" data-absence="' + st.id + '">' + esc(st.name) +
           (off ? '<i class="tag-ab">缺</i>' : (lv ? '<i class="tag-ab">假</i>' : '')) +
           '</button>';
    });
    h += '</div>';
    var nOff = (r.absent || []).length, nLea = (r.leave || []).length;
    h += '<div class="hint">点名字循环：缺勤 → 请假 → 到课。都没点 = 全员到课。' +
         (nOff || nLea
           ? '现在：缺勤 <b>' + nOff + '</b> 人' + (nLea ? '，请假 <b>' + nLea + '</b> 人' : '') +
             (nLea ? '（请假不计入出勤率）' : '')
           : '现在算全员到课') + '</div>';
    h += '</div></div>';

    /* 每人原因（2026-12-07）：只给已标缺勤 / 请假的人显示，一次点击。
     * 不填也能保存 —— 强制填会逼老师干脆不记这节课，数据反而更烂。
     * 汇总页的「原因」列只认这里填的；老记录没有，显示「未填」。 */
    var markedW = (r.absent || []).concat(r.leave || []);
    if (markedW.length) {
      var presetsW = ['生病', '临时有事', '加班', '出差', '忘记', '未说明'];
      h += '<div class="fld"><label>为什么没来</label><div class="whybox">';
      markedW.forEach(function (sid) {
        var stW = (r.roster || []).filter(function (x) { return x.id === sid; })[0];
        if (!stW) return;
        var isOffW = (r.absent || []).indexOf(sid) >= 0;
        var curW = (r.reasons || {})[sid] || '';
        h += '<div class="whyrow" data-whyfor="' + sid + '" data-whyval="' +
             esc(presetsW.indexOf(curW) >= 0 ? curW : '') + '">' +
             '<span class="whyrow-n">' + esc(stW.name) +
             '<i class="tag-ab">' + (isOffW ? '缺' : '假') + '</i></span>' +
             '<span class="whychips">';
        presetsW.forEach(function (p) {
          h += '<button type="button" class="whychip' + (curW === p ? ' on' : '') + '" ' +
               'data-lswhy="' + sid + '|' + p + '">' + p + '</button>';
        });
        h += '</span>' +
             '<input type="text" class="whyin" data-lswhyin="' + sid + '" maxlength="40" ' +
             'placeholder="其他原因（可不填）" value="' +
             esc(curW && presetsW.indexOf(curW) < 0 ? curW : '') + '">' +
             '</div>';
      });
      h += '</div><div class="hint">点一下就好，不填也能保存。汇总页的「原因」只认这里</div></div>';
    }
    h += '<div class="fld"><label>备注</label><div>' +
         '<input type="text" id="lsNote" maxlength="60" placeholder="可不填，比如：补了上周落下的纠音" value="' + esc(r.note || '') + '"></div></div>';
    h += '</div>';
    h += '<div class="fb-foot">' +
         (r.isExisting && r.lessonId ? '<button class="btn-ghost danger" data-lessondel="1">删掉这次记录</button>' : '') +
         '<span class="sp"></span>' +
         '<button class="btn-ghost" data-closelesson="1">取消</button>' +
         '<button class="btn-primary" data-lessonsave="1">' + (r.isExisting ? '更新这次记录' : '保存') + '</button></div>';
    h += '</div></div>';
    root.innerHTML = h;
  }

  /* 排课：一次给多个班设同一个课表。
   * 2026-12-08：从「单时间段」改成「多时间段」——每个时间段独立选周几 + 时间 + 时长，
   * 这样周六周日可以不同时间，新增时间段也不会覆盖已排的课。 */
  function renderPlanModal() {
    if (!S.planDraft) return;
    var root = document.getElementById('modalRoot');
    /* 重渲染前记下当前滚动位置，渲染完恢复，避免「点按钮弹回顶部」 */
    var prevBody = root.querySelector('.formbox .fb-body');
    var prevTop = prevBody ? prevBody.scrollTop : 0;
    var d = S.planDraft;
    var slots = d.slots || [];
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(520px,100%)">';
    h += '<div class="pm-head"><b>排课</b><span class="muted small">选班 + 选周几，一次排好</span>' +
         '<span class="sp"></span><button class="x" data-plancancel="1">×</button></div>';
    h += '<div class="fb-body">';

    h += '<div class="fld"><label>哪些班</label><div>';
    if (!d.classList.length) {
      h += '<div class="hint">还没有班级，先去建一个班</div>';
    } else {
      h += '<div class="abpick">';
      d.classList.forEach(function (c) {
        var on = d.classes.indexOf(c.id) >= 0;
        h += '<button type="button" class="abchip' + (on ? ' on' : '') + '" data-planclass="' + c.id + '">' +
             esc(c.name) + (c.hasSch ? ' · 已排' : '') + '</button>';
      });
      h += '</div>';
      h += '<div class="hint">可以多选，选中的班用同一套课表</div>';
    }
    h += '</div></div>';

    /* 时间段列表：每行一个时间段，可增删 */
    h += '<div class="fld"><label>时间段</label><div>';
    slots.forEach(function (slot, si) {
      h += '<div class="planslot" data-planslot="' + si + '">';
      h += '<div class="planslot-head"><span class="planslot-no">时间段 ' + (si + 1) + '</span>' +
           (slots.length > 1
             ? '<button type="button" class="planslot-del" data-planslotdel="' + si + '">删除</button>'
             : '<span class="hint">至少保留一个时间段</span>') +
           '</div>';
      h += '<div class="planslot-days"><span class="planslot-lb">每周哪几天</span><div class="daypick">';
      for (var i = 1; i <= 7; i++) {
        var on = (slot.days || []).indexOf(i) >= 0;
        h += '<button type="button" class="daybtn' + (on ? ' on' : '') + '" data-planslotday="' + si + '|' + i + '">周' + WD_CN[i % 7] + '</button>';
      }
      h += '</div></div>';
      h += '<div class="planslot-row">' +
           '<span class="planslot-lb">上课时间</span>' +
           '<input type="time" class="planslot-time" data-planslottime="' + si + '" value="' + esc(slot.time || '19:00') + '">' +
           '</div>';
      var durs = [[60, '1 小时'], [90, '1.5 小时'], [120, '2 小时'], [150, '2.5 小时'], [180, '3 小时']];
      var curDur = slot.duration || 120;
      h += '<div class="planslot-row"><span class="planslot-lb">每节多长</span><div class="daypick">';
      durs.forEach(function (pair) {
        h += '<button type="button" class="daybtn' + (curDur === pair[0] ? ' on' : '') +
             '" data-planslotdur="' + si + '|' + pair[0] + '">' + pair[1] + '</button>';
      });
      h += '</div></div>';
      h += '</div>';
    });
    h += '<button type="button" class="planslot-add" data-planslotadd="1">+ 加一个时间段</button>';
    h += '<div class="hint">同一个班的周六、周日想不同时间，就加两行分别勾选。新增不会覆盖已排的课。</div>';
    h += '</div></div>';

    h += '<div class="promo-tip">这里排的是「每周重复」的课：选好班后会把该班已排的课回显出来，删掉某一行再保存 = 这条课以后每周都不再上。只想某一天加一节，用右上角「+ 加临时课」。</div>';
    h += '</div>';
    h += '<div class="fb-foot"><span class="sp"></span>' +
         '<button class="btn-ghost" data-plancancel="1">取消</button>' +
         '<button class="btn-primary" data-plansave="1">保存课表</button></div>';
    h += '</div></div>';
    root.innerHTML = h;
    /* 恢复滚动位置，让老师继续在下方编辑，而不是被弹回顶部 */
    var newBody = root.querySelector('.formbox .fb-body');
    if (newBody && prevTop > 0) {
      newBody.scrollTop = prevTop;
    }
  }

  /* 编辑单节课（2026-12-08）：改这一节的时间/时长，或删掉这一节。
   * 只影响这一周这一天，不碰每周重复规则（override 单次覆盖）。 */
  function renderLessonEditModal() {
    if (!S.lessonEdit) return;
    var root = document.getElementById('modalRoot');
    var le = S.lessonEdit;
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(420px,100%)">';
    h += '<div class="pm-head"><b>编辑这节课</b><span class="muted small">' + esc(le.className) + ' · ' + esc(le.date) + '</span>' +
         '<span class="sp"></span><button class="x" data-lessoneditcancel="1">×</button></div>';
    h += '<div class="fb-body">';

    h += '<div class="fld"><label>上课时间</label><div>' +
         '<input type="time" id="leTime" value="' + esc(le.time || '19:00') + '">' +
         '<div class="hint">只改这一周这一天，其它周的课不变</div></div></div>';

    var durs = [[60, '1 小时'], [90, '1.5 小时'], [120, '2 小时'], [150, '2.5 小时'], [180, '3 小时']];
    var curDur = le.duration || 120;
    h += '<div class="fld"><label>每节多长</label><div><div class="daypick">';
    durs.forEach(function (pair) {
      h += '<button type="button" class="daybtn' + (curDur === pair[0] ? ' on' : '') +
           '" data-editldur="' + pair[0] + '">' + pair[1] + '</button>';
    });
    h += '</div></div></div>';

    h += '<div class="promo-tip">' + (le.isExtra
      ? '这是一节临时加的课，改的是这一天的这一节。'
      : (le.isOverride
        ? '这节课之前单独改过，再改就覆盖上次的单次改动。'
        : '现在改的只影响这一周这一天，以后每周还是按原规则上课。')) + '</div>';

    h += '</div>';
    h += '<div class="fb-foot"><span class="sp"></span>';
    if (!le.isExtra) {
      h += '<button class="btn-ghost" data-editldel="1" style="margin-right:auto;color:#c0392b">删掉这一节</button>';
    } else {
      h += '<button class="btn-ghost" data-editldel="1" style="margin-right:auto;color:#c0392b">删除这节课</button>';
    }
    h += '<button class="btn-ghost" data-lessoneditcancel="1">取消</button>' +
         '<button class="btn-primary" data-editlsave="1">保存</button></div>';
    h += '</div></div>';
    root.innerHTML = h;
  }

  /* 加临时课（2026-12-08）：给某一天单独加一节临时课，不写进每周重复规则。 */
  function renderLessonAddModal() {
    if (!S.lessonAdd) return;
    var root = document.getElementById('modalRoot');
    var la = S.lessonAdd;
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(420px,100%)">';
    h += '<div class="pm-head"><b>加临时课</b><span class="muted small">只在这一天，不写进每周课表</span>' +
         '<span class="sp"></span><button class="x" data-lessonaddcancel="1">×</button></div>';
    h += '<div class="fb-body">';

    h += '<div class="fld"><label>哪个班</label><div>';
    if (!la.classList.length) {
      h += '<div class="hint">还没有班级</div>';
    } else {
      h += '<select id="laClass">' +
           la.classList.map(function (c) {
             return '<option value="' + c.id + '"' + (c.id === la.classId ? ' selected' : '') + '>' + esc(c.name) + '</option>';
           }).join('') + '</select>';
    }
    h += '</div></div>';

    h += '<div class="fld"><label>哪天</label><div>' +
         '<input type="date" id="laDate" value="' + esc(la.date || DB.today()) + '">' +
         '</div></div>';

    h += '<div class="fld"><label>上课时间</label><div>' +
         '<input type="time" id="laTime" value="' + esc(la.time || '19:00') + '">' +
         '</div></div>';

    var durs = [[60, '1 小时'], [90, '1.5 小时'], [120, '2 小时'], [150, '2.5 小时'], [180, '3 小时']];
    var curDur = la.duration || 120;
    h += '<div class="fld"><label>每节多长</label><div><div class="daypick">';
    durs.forEach(function (pair) {
      h += '<button type="button" class="daybtn' + (curDur === pair[0] ? ' on' : '') +
           '" data-lessonadddur="' + pair[0] + '">' + pair[1] + '</button>';
    });
    h += '</div></div></div>';

    h += '<div class="promo-tip">临时课只在这一天出现，不影响每周重复的课表。以后要删掉，点这节课的「改」按钮删除。</div>';
    h += '</div>';
    h += '<div class="fb-foot"><span class="sp"></span>' +
         '<button class="btn-ghost" data-lessonaddcancel="1">取消</button>' +
         '<button class="btn-primary" data-lessonaddsave="1">加这节课</button></div>';
    h += '</div></div>';
    root.innerHTML = h;
  }

  /* 整班升学：选目标班 + 每个人怎么处理 */
  function renderPromoteModal() {
    if (!S.promo) return;
    var root = document.getElementById('modalRoot');
    var pm = S.promo;
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(580px,100%)">';
    h += '<div class="pm-head"><b>整班升学</b><span class="muted small">' + esc(pm.fromName) + ' · ' + pm.roster.length + ' 人</span>' +
         '<span class="sp"></span><button class="x" data-promocancel="1">×</button></div>';
    h += '<div class="fb-body">';

    /* 目标班 */
    h += '<div class="fld"><label>搬到哪个班</label><div>';
    h += '<div class="modepick">' +
         '<button type="button" class="modebtn' + (pm.toMode === 'new' ? ' on' : '') + '" data-promomode="new">新建一个班</button>' +
         '<button type="button" class="modebtn' + (pm.toMode === 'exist' ? ' on' : '') + '" data-promomode="exist">选已有班</button>' +
         '</div>';
    if (pm.toMode === 'new') {
      h += '<div class="promo-new" style="margin-top:8px">' +
           '<input type="text" id="promoName" maxlength="24" placeholder="班名，比如 1012 班 / 星二班" value="' + esc(pm.newName || '') + '">' +
           '<input type="date" id="promoDate" value="' + esc(pm.newDate || DB.today()) + '">' +
           '</div>';
      /* 新班同样要定级别（2026-11-28）：升学待办清单按级别走，
       * 这里不选，新班建出来就没有待办。 */
      h += '<select id="promoLevel" style="margin-top:8px">' +
           '<option value="">选新班的级别（星1 / 星2 / 星3）</option>' +
           (DB.TODO_LEVELS || []).map(function (lv) {
             return '<option value="' + lv.id + '">' + esc(lv.name) + '（' + esc(lv.full) + '）</option>';
           }).join('') + '</select>';
      h += '<div class="hint">班名带日期（1012 / 10.12）会自动认出开班日期</div>';
    } else {
      h += '<select id="promoTo" style="margin-top:8px">' +
           '<option value="">— 选一个班 —</option>' +
           pm.classList.map(function (c) {
             return '<option value="' + c.id + '"' + (c.id === pm.toClassId ? ' selected' : '') + '>' + esc(c.name) + '</option>';
           }).join('') + '</select>';
    }
    h += '</div></div>';

    /* 逐人处理 */
    h += '<div class="fld"><label>每个人怎么处理</label><div>';
    h += '<div class="promo-list">';
    h += '<div class="promo-row promo-head"><span>学生</span><span>现在状态</span><span></span></div>';
    pm.roster.forEach(function (r) {
      var act = pm.moves[r.id] || 'move';
      h += '<div class="promo-row">' +
           '<span class="pn">' + esc(r.name) + '</span>' +
           '<span class="ps st-' + r.statusId + '">' + esc(r.statusName) + '</span>' +
           '<select data-promomove="' + r.id + '">' +
           '<option value="move"' + (act === 'move' ? ' selected' : '') + '>升到新班</option>' +
           '<option value="skip"' + (act === 'skip' ? ' selected' : '') + '>留在本班</option>' +
           '<option value="refund"' + (act === 'refund' ? ' selected' : '') + '>标记退款</option>' +
           '<option value="postpone"' + (act === 'postpone' ? ' selected' : '') + '>标记延期</option>' +
           '</select></div>';
    });
    h += '</div></div></div>';

    h += '<div class="promo-tip">升过去的人状态不变（单报还是单报）。原班的人数、升学率会保留，不会被搬走的人影响。</div>';
    h += '</div>';
    h += '<div class="fb-foot"><span class="sp"></span>' +
         '<button class="btn-ghost" data-promocancel="1">取消</button>' +
         '<button class="btn-primary" data-promosave="1">确认升学</button></div>';
    h += '</div></div>';
    root.innerHTML = h;
  }

  function renderNewStuModal() {
    if (!S.newStuOpen) { renderDataModal(); return; }
    var root = document.getElementById('modalRoot');
    var classes = S.newStuClasses || [];
    if (!classes.length) { root.innerHTML = '<div class="pmask"><div class="formbox"><div class="fb-body">还没有班级，先建一个班。</div></div></div>'; return; }
    var cur = S.newStuClass || classes[0].id;
    var mode = S.newStuMode || 'one';
    var h = '';

    h += '<div class="pmask" data-mask="1"><div class="formbox">';
    h += '<div class="pm-head"><b>添加学生</b>' +
         '<div class="segctrl" style="margin-left:8px">' +
         '<button class="' + (mode === 'one' ? 'on' : '') + '" data-stumode="one">单个添加</button>' +
         '<button class="' + (mode === 'batch' ? 'on' : '') + '" data-stumode="batch">批量粘贴</button>' +
         '</div><span class="sp"></span><button class="x" data-closenewstu="1">×</button></div>';

    h += '<div class="fb-body">';

    /* 班级 */
    h += '<div class="fld"><label>所在班级</label><div><select id="nsClass">' +
         classes.map(function (c) {
           return '<option value="' + c.id + '"' + (c.id === cur ? ' selected' : '') + '>' + esc(c.name) + '</option>';
         }).join('') + '</select></div></div>';

    if (mode === 'one') {
      h += '<div class="fld"><label>中文名</label><div><input type="text" id="nsName" placeholder="必填"></div></div>';
      h += '<div class="fld"><label>英文名</label><div><input type="text" id="nsEn" placeholder="可不填"></div></div>';
      h += '<div class="fld"><label>当前阶段</label><div><select id="nsStatus">' +
           DB.STATUSES.filter(function (st) { return st.id !== 3 && st.id !== 2; }).map(function (st) {
             return '<option value="' + st.id + '"' + (st.id === 9 ? ' selected' : '') + '>' + esc(st.name) + '</option>';
           }).join('') + '</select>' +
           '<div class="hint">新学生默认「一咨·父母不知道」。「三咨·单报 / 连报」不在这一栏选 —— 下面勾「已报级别」会自动判定。</div></div></div>';
      h += '<div class="fld"><label>标记</label><div class="nsflags">' +
           '<label class="ck"><input type="checkbox" id="nsMJ"> 市场连报<span>市场部成交时已连报，不进有效人数</span></label>' +
           '<label class="ck"><input type="checkbox" id="nsMK"> 创客<span>纯标签，不影响统计</span></label>' +
           '</div></div>';
    } else {
      h += '<div class="fld" style="grid-template-columns:1fr"><div>' +
           '<textarea id="nsBatch" placeholder="一行一个，或者一行两个（从接龙表直接复制就是这种）：&#10;张欣怡 Echo&#10;刘嘉豪&#10;曲措 心茹&#10;建豪  唐博"></textarea>' +
           '<div class="hint">一行可以写一个人，也可以写两三个。整段接龙表直接粘进来也行，表情和任务行会自动去掉。' +
           '所有人默认「一咨·父母不知道」，市场连报/创客默认否，建完可以在班级页逐个改。</div>' +
           '<div class="ns-preview" id="nsPreview">识别结果会显示在这里</div>' +
           '</div></div>';
    }

    /* 已报级别（2026-12-10）：星一/星二/星三 可多选，单报/连报由数据层自动判。
     * 默认勾上本班的级别 —— 加到星一班的人至少报了星一，老师只需补勾往后的。 */
    var curCls = classes.filter(function (c) { return c.id === cur; })[0] || {};
    var defStar = DB.classStarIndex(curCls.level);
    if (defStar < 0) defStar = DB.classStarIndex(curCls.name);
    var defLv = defStar >= 0 ? DB.STAR_LEVELS[defStar] : '';
    h += '<div class="fld"><label>已报级别</label><div><div class="nslvs">' +
         DB.STAR_LEVELS.map(function (x) {
           return '<label class="ck"><input type="checkbox" data-nslv="' + x + '"' +
                  (x === defLv ? ' checked' : '') + '> ' + x + '</label>';
         }).join('') +
         '</div><div class="hint">勾这个学生<b>已经交钱报名</b>的级别，可多选；单报还是连报不用自己选，系统按班级自动判：' +
         '星一班勾「星二」＝单报，勾「星二+星三」＝连报；星二班勾「星三」＝单报。</div></div></div>';

    h += '</div>';
    h += '<div class="fb-foot"><span class="note">' +
         (mode === 'one' ? '建完直接进这个学生的档案' : '批量加完之后回学生信息页') +
         '</span><span class="sp"></span>' +
         '<button class="btn-ghost" data-closenewstu="1">取消</button>' +
         '<button class="btn-primary" data-docreatestu="1">' + (mode === 'one' ? '添加' : '批量添加') + '</button></div>';
    h += '</div></div>';
    root.innerHTML = h;

    var nb = document.getElementById('nsBatch');
    if (nb) {
      nb.addEventListener('input', updateNsPreview);
      updateNsPreview();
      nb.focus();
    }
    /* 换班时把「已报级别」的默认勾选跟着换成本班级别（不动已填的名字，不重绘） */
    var nsSel = document.getElementById('nsClass');
    if (nsSel) {
      nsSel.addEventListener('change', function () {
        S.newStuClass = nsSel.value;
        var c2 = classes.filter(function (c) { return c.id === nsSel.value; })[0] || {};
        var s2 = DB.classStarIndex(c2.level);
        if (s2 < 0) s2 = DB.classStarIndex(c2.name);
        var want = s2 >= 0 ? DB.STAR_LEVELS[s2] : '';
        document.querySelectorAll('[data-nslv]').forEach(function (el) {
          el.checked = (el.getAttribute('data-nslv') === want);
        });
      });
    }
  }

  function updateNsPreview() {
    var ta = document.getElementById('nsBatch');
    var box = document.getElementById('nsPreview');
    if (!ta || !box) return;
    var txt = String(ta.value || '').trim();
    if (!txt) { box.innerHTML = '识别结果会显示在这里'; return; }

    var r = DB.parseStudentBatch(txt);
    if (!r.rows.length) {
      box.innerHTML = '<span style="color:var(--danger)">没认出名字，检查一下有没有粘到别的内容</span>';
      return;
    }
    var dupNames = Object.keys(r.dups || {});
    var h = '识别出 <b>' + r.rows.length + '</b> 人';
    if (r.fromTable) h += '<span class="ok-tag"> · 认出了接龙表格式，已自动去掉表情和任务行</span>';
    if (dupNames.length) {
      h += '<span class="dup-tag"> · 重名 ' + dupNames.map(function (k) {
        return esc(k) + '（' + r.dups[k] + ' 次）';
      }).join('、') + '，合并成 1 个</span>';
    }
    h += '<div class="names">' + r.rows.map(function (x) {
      return esc(x.name) + (x.enName ? '<em>' + esc(x.enName) + '</em>' : '');
    }).join(' · ') + '</div>';
    box.innerHTML = h;
  }

  /* 三类抓取模板的元信息：设置页「我的模板」三张卡 + 抓取弹窗的开关提示都用它。 */
  var TPL_META = {
    weekly:   { name: '周自评',   hint: '学生每周发的自评（课堂收获/进步/打分/心里话…）' },
    profile:  { name: '信息表',   hint: '学生信息表（学校/年级/英语底子/动机规划…）' },
    homework: { name: '作业接龙', hint: '作业接龙表（名字 + 完成标记的格式）' }
  };

  /* 读当前存的三类模板（直接从本地缓存读，避免和 DB 内部状态脱节）。 */
  function readMyTemplates() {
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem('cici_workbench_v0') || 'null'); } catch (e) {}
    return (raw && raw.myTemplates) || { weekly: {}, profile: {}, homework: {} };
  }

  /* 设置弹层是同步渲染的，直接从本地缓存读校区，避免和数据层的 db 脱节。 */
  function readCampus() {
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem('cici_workbench_v0') || 'null'); } catch (e) {}
    return String(((raw && raw.settings && raw.settings.campus) || ''));
  }

  /* 渲染「我的模板」三张卡。每张卡：粘贴文本域 + 保存/删除 + 已存摘要。 */
  function renderTemplateCards() {
    var tpl = readMyTemplates();
    var cards = '';
    ['weekly', 'profile', 'homework'].forEach(function (k) {
      var m = TPL_META[k];
      var cur = tpl[k] || {};
      var has = !!(cur.raw && String(cur.raw).trim());
      var ed = (S.tplEdit && S.tplEdit[k]) || {};
      var busy = !!(ed.busy);
      var txt = ed.text !== undefined ? ed.text : (cur.raw || '');
      var summary = cur.parsed || '';

      cards += '<div class="data-act" style="display:block">' +
        '<div class="dt" style="margin-bottom:6px"><b>' + m.name + '模板</b>' +
        (has
          ? '<span class="ok-tag">已存模板</span>'
          : '<span class="muted small">未存 · 用默认规则</span>') + '</div>' +
        '<div class="muted small" style="margin:0 0 6px">' + m.hint + '</div>' +
        '<textarea class="dtext tpl-box" data-tpltxt="' + k + '" rows="3" ' +
          'placeholder="把发给孩子的那份' + m.name + '模板整段粘进来…">' + esc(txt) + '</textarea>';

      if (summary) {
        cards += '<div class="tpl-summary"><b>AI 读懂了：</b><div>' + esc(summary) + '</div></div>';
      }
      cards += '<div style="margin-top:6px;display:flex;gap:8px;flex-wrap:wrap">' +
        '<button class="btn-primary" data-tplsave="' + k + '"' + (busy ? ' disabled' : '') + '>' +
        (busy ? '解读中…' : (has ? '重新解读并保存' : 'AI 解读并保存')) + '</button>' +
        (has ? '<button class="btn-ghost" data-tpldel="' + k + '" style="color:var(--danger);border-color:#f2cccc">删除模板</button>' : '') +
        '</div>' +
        (ed.note ? '<div class="muted small" style="margin-top:6px">' + esc(ed.note) + '</div>' : '') +
        '</div>';
    });
    return cards;
  }

  function renderDataModal() {
    var root = document.getElementById('modalRoot');
    if (!S.dataOpen) {
      if (root && typeof anyModalOpen === 'function' && !anyModalOpen()) root.innerHTML = '';
      return;
    }
    var st = S.dbStats || { classes: 0, students: 0 };
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(520px,100%)">';
    h += '<div class="pm-head"><b>数据</b><span class="muted small">' +
         st.classes + ' 个班 · ' + st.students + ' 个学生</span>' +
         '<span class="sp"></span><button class="x" data-closedata="1">×</button></div>';
    h += '<div class="fb-body">';

    /* 账号与同步：数据存在云端哪个账号下 */
    var cs = S.cloudState || { signedIn: false };
    h += '<div class="data-act"><div class="dt"><b>账号</b><span>' +
         (cs.signedIn
           ? ('已登录 · ' + esc((cs.user && cs.user.label) || '云端账号') + '　数据存在云端')
           : '未登录 —— 现在只有本机这一份') + '</span></div>' +
         '<button class="btn-ghost" data-clsync="1">立即同步</button></div>';
    if (cs.signedIn) {
      h += '<div class="data-act"><div class="dt"><b>退出登录</b>' +
           '<span>换账号用。数据还在云端，重新登录就回来了</span></div>' +
           (S.cloudOutArm
             ? '<button class="btn-primary" style="background:var(--danger)" data-clout="1">确定退出</button>'
             : '<button class="btn-ghost" data-armout="1" style="color:var(--danger);border-color:#f2cccc">退出</button>') +
           '</div>';
    }

    /* 存储状态：数据在哪、上次什么时候存的。
     * 切 PG 后数据主存在云端（已登录时），本机浏览器只是缓存。
     * 未登录时才退化成「只存在本机」。 */
    var bk = S.bkStatus || { hasData: false, lastAt: null, days: null, count: 0, remindDays: 7 };
    var hl = S.health || { ok: true, error: '' };
    var bkWord = !bk.lastAt ? '还没备份过'
               : (bk.days === 0 ? '今天刚备份过' : bk.days + ' 天前备份过');
    h += '<div class="dstate' + (hl.ok ? '' : ' bad') + '">' +
         '<b>' + (hl.ok
           ? (cs.signedIn ? '数据存在云端，已自动同步' : '未登录，数据只存在这台电脑的浏览器里')
           : '⚠ 现在存不住：' + esc(hl.error)) + '</b>' +
         '<span>' + (hl.ok
           ? (cs.signedIn
               ? '换设备登录同一个账号，数据自动回来 · 上次备份：' + bkWord
               : '登录后数据会存到云端，换设备不丢 · 上次备份：' + bkWord + ' · 一共导出过 ' + bk.count + ' 份')
           : '关掉无痕模式，或换 Edge / Chrome 打开这个页面') + '</span></div>';

    h += '<div class="data-act"><div class="dt"><b>老师姓名</b>' +
         '<span>也可以直接点左上角的招牌改。用的是侧栏、问候语、标签页标题，和对接表里的「星一班老师」</span></div>' +
         '<input class="dtext" id="teacherNameInput" type="text" maxlength="12" placeholder="比如 林老师" value="' +
         esc(S.teacherName || '') + '" data-tname="1"></div>';

    /* 校区：紧跟在「老师姓名」下面，老师一打开就看到，避免忘记填。
     * 受控列表（管理员在「管理后台 → PK配置」维护），老师只能从列表选。
     * 不要退回内置常量：管理员删空之后常量会让删掉的校区「复活」。 */
    var campusNow = readCampus();
    var campusOpts = S.campusOptions || [];
    h += '<div class="data-act"><div class="dt"><b>校区</b>' +
         '<span>交接学生时按校区筛老师；这里只改你自己账号的校区</span></div>' +
         '<select class="dsel" data-campus="1" style="max-width:180px">' +
         '<option value="">（未设置校区）</option>' +
         campusOpts.map(function (c) {
           return '<option value="' + esc(c) + '"' + (c === campusNow ? ' selected' : '') + '>' + esc(c) + '</option>';
         }).join('') +
         '</select></div>';

    /* ---- 我的模板：老师把自己发出去的周自评/信息表/接龙表模板存进来，AI 解读后抓取时按它智能核对 ---- */
    h += '<div style="margin:6px 0 2px;font-weight:700;font-size:15px">我的模板</div>';
    h += '<div class="muted small" style="margin:0 0 8px">' +
         '把你发给孩子的那三张表（周自评 / 信息表 / 作业接龙）的模板贴进来，AI 会读懂并记住。' +
         '之后抓取时打开「AI 智能核对」，就会按你的模板自动对齐，不用再手动改。没存就还是用默认规则。</div>';
    h += renderTemplateCards();

    /* 管理员：片区 / 校区管理（就地展开，异步填充） */
    if (S.isAdmin) {
      h += '<div class="data-act" style="display:block"><div class="dt"><b>片区与校区管理</b>' +
           '<span>在这里新建 / 重命名 / 删除片区和校区，给校区指派片区（用于 PK 片区榜）</span></div>' +
           '<div id="campusRegionAdmin" style="margin-top:12px"><span class="muted small">加载中…</span></div></div>';
    }

    h += '<div class="data-act"><div class="dt"><b>导出备份</b>' +
         '<span>存成一个 .json 文件，放到网盘或发给自己。换电脑或清缓存前务必先导</span></div>' +
         '<button class="btn-ghost" data-doexport="1">导出</button></div>';

    h += '<div class="data-act"><div class="dt"><b>多久提醒一次</b>' +
         '<span>超过这个天数没导出，首页顶部就会提醒你存一份</span></div>' +
         '<select data-bkdays="1" class="dsel">' +
         [3, 7, 14, 30].map(function (d) {
           return '<option value="' + d + '"' + (d === bk.remindDays ? ' selected' : '') + '>每 ' + d + ' 天</option>';
         }).join('') + '</select></div>';

    h += '<div class="data-act"><div class="dt"><b>导入备份</b>' +
         '<span>用之前导出的 .json 覆盖现在的数据</span></div>' +
         '<button class="btn-ghost" data-doimport="1">选择文件</button></div>';

    /* 回收站：入口先留出来，功能未做。删除逻辑本身没改，
     * 这里只是把「删了就没了」这件事说清楚，别让老师以为能找回。 */
    h += '<div class="data-act"><div class="dt"><b>回收站' +
         '<span style="margin-left:6px;font-size:13px;color:var(--ink-3);background:rgba(112,106,88,.08);padding:1px 6px;border-radius:5px">未开放</span></b>' +
         '<span>计划：删除的学生和班级保留 30 天，可恢复。现在删除仍是永久的</span></div>' +
         '<button class="btn-ghost" data-trashopen="1" style="opacity:.6">查看</button></div>';

    h += '<div class="data-act" style="border-color:#f2cccc;background:#fdf9f9">' +
         '<div class="dt"><b style="color:#b91c1c">清空所有数据</b>' +
         '<span>删除全部班级、学生、作业和周评。删完没法恢复，先导出备份</span></div>' +
         (S.dataClearArm
           ? '<button class="btn-primary" style="background:var(--danger)" data-doclear="1">确定清空</button>'
           : '<button class="btn-ghost" data-armclear="1" style="color:var(--danger);border-color:#f2cccc">清空</button>') +
         '</div>';

    if (S.dataClearArm) {
      h += '<div class="danger-note">⚠ 点「确定清空」后，' + st.classes + ' 个班和 ' + st.students +
           ' 个学生的数据会全部消失，无法撤销。</div>';
    }

    h += '</div>';
    h += '<div class="fb-foot"><span class="note">' +
         (S.cloudState && S.cloudState.signedIn ? '数据存在云端，已自动同步' : '未登录，数据只存在这台电脑的浏览器里') +
         '</span><span class="sp"></span>' +
         '<button class="btn-ghost" data-closedata="1">关闭</button></div>';
    h += '</div></div>';
    root.innerHTML = h;

    /* 管理员：异步加载片区/校区管理面板，填充到弹窗里的占位容器 */
    if (S.isAdmin) loadCampusRegionAdmin();
    /* 所有人：异步刷新校区下拉（每次打开弹窗都重拉，保证与后端受控列表同频） */
    refreshCampusDropdown();
  }

  /* 刷新「校区」下拉：重新拉 /api/campus-list，更新 S.campusOptions 并重渲染下拉。
   * 解决「管理员建了校区，但下拉还是空的」这类不同步问题。 */
  async function refreshCampusDropdown() {
    try {
      if (typeof DB === 'undefined' || !DB.listManagedCampuses) return;
      var cr = await DB.listManagedCampuses();
      if (!cr || !cr.ok) return;
      S.campusOptions = cr.items;
      /* 更新已渲染的下拉：找到 data-campus 的 select，重填 options */
      var sel = document.querySelector('[data-campus]');
      if (!sel) return;
      var cur = sel.value;
      var opts = '<option value="">（未设置校区）</option>';
      (cr.items || []).forEach(function (c) {
        opts += '<option value="' + esc(c) + '"' + (c === cur ? ' selected' : '') + '>' + esc(c) + '</option>';
      });
      sel.innerHTML = opts;
    } catch (e) {}
  }

  /* 片区 / 校区管理面板（管理员，就地展开在设置弹窗里）。
   * 数据走后端 /api/admin/rank/config，增删改走后端接口，改完重新填充。 */
  async function loadCampusRegionAdmin() {
    var box = document.getElementById('campusRegionAdmin');
    if (!box) return;
    var cfg = null;
    try {
      var r = await fetch('/api/admin/rank/config', { credentials: 'same-origin' });
      var j = await r.json();
      if (j && j.ok) cfg = j;
    } catch (e) {}
    if (!cfg) { box.innerHTML = '<span class="muted small">读不到配置</span>'; return; }

    var regionList = cfg.region_list || [];
    var campusList = cfg.campus_list || [];
    var regions = cfg.regions || {};   // 校区 → 片区

    var h = '';

    /* 片区管理 */
    h += '<div style="margin-bottom:10px"><b style="font-size:14px">片区</b>' +
         '<div style="display:flex;gap:6px;margin:6px 0 8px">' +
         '<input class="dtext" data-region-new="1" placeholder="新片区名（如 华中片区）" style="flex:1;min-width:0">' +
         '<button class="btn-ghost" data-region-add="1">+ 新建片区</button></div>';
    if (!regionList.length) {
      h += '<span class="muted small">还没有片区</span>';
    } else {
      regionList.forEach(function (rn) {
        h += '<div style="display:flex;align-items:center;gap:6px;margin-bottom:6px">' +
             '<span style="font-size:14px;min-width:120px">' + esc(rn) + '</span>' +
             '<input class="dtext" data-region-rename-old="' + esc(rn) + '" placeholder="改新名" style="flex:1;min-width:0">' +
             '<button class="btn-ghost" data-region-rename="' + esc(rn) + '">改名</button>' +
             '<button class="btn-ghost" data-region-del="' + esc(rn) + '" style="color:var(--danger)">删</button>' +
             '</div>';
      });
    }
    h += '</div>';

    /* 校区管理 */
    h += '<div style="margin-bottom:10px"><b style="font-size:14px">校区</b>' +
         '<div style="display:flex;gap:6px;margin:6px 0 8px">' +
         '<input class="dtext" data-campus-new="1" placeholder="新校区名（如 武汉校区）" style="flex:1;min-width:0">' +
         '<button class="btn-ghost" data-campus-add="1">+ 新建校区</button></div>';
    if (!campusList.length) {
      h += '<span class="muted small">还没有校区</span>';
    } else {
      campusList.forEach(function (cn) {
        var cur = regions[cn] || '';
        var opts = '<option value="">（未分片区）</option>';
        regionList.forEach(function (rn) {
          opts += '<option value="' + esc(rn) + '"' + (rn === cur ? ' selected' : '') + '>' + esc(rn) + '</option>';
        });
        h += '<div style="display:flex;align-items:center;gap:6px;margin-bottom:6px">' +
             '<span style="font-size:14px;min-width:110px">' + esc(cn) + '</span>' +
             '<select class="dsel" data-campus-assign="' + esc(cn) + '" style="flex:1;min-width:0">' + opts + '</select>' +
             '<button class="btn-ghost" data-campus-rename="' + esc(cn) + '">改名</button>' +
             '<button class="btn-ghost" data-campus-del="' + esc(cn) + '" style="color:var(--danger)">删</button>' +
             '</div>';
      });
    }
    h += '</div>';

    h += '<button class="btn-primary" data-campus-region-save="1" style="margin-top:4px">保存校区指派</button>';

    box.innerHTML = h;
  }

  /* 保存校区→片区指派（就地弹窗里的） */
  async function saveCampusAssign() {
    var regions = {};
    document.querySelectorAll('[data-campus-assign]').forEach(function (sel) {
      var c = sel.getAttribute('data-campus-assign');
      var v = sel.value;
      if (v) regions[c] = v;
    });
    try {
      var r = await fetch('/api/admin/rank/config/regions', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ regions: regions })
      });
      var j = await r.json();
      if (j && j.ok) { toast('已保存校区指派'); loadCampusRegionAdmin(); }
      else { toast('保存失败'); }
    } catch (e) { toast('保存失败，请重试'); }
  }

  /* 学生交接弹层：选自己的班 → 勾学生 → 选目标老师 → 选目标班 → 直接转交。
   * 老师和班级列表来自共享目录缓存（打开弹层时异步拉取），这里只负责渲染。 */
  function renderHandoffModal() {
    var root = document.getElementById('modalRoot');
    if (!root || !S.hoOpen) return;
    var mine = S.hoMyClasses || [];
    var roster = (S.hoStudents || []).filter(function (x) { return x.classId === S.hoFromClass; });
    var picked = Object.keys(S.hoSelected || {}).filter(function (k) { return S.hoSelected[k]; });
    var campus = String(S.hoCampus || '');
    var teachers = (S.hoTeachers || []).filter(function (x) {
      return !campus || String(x.campus || '') === campus;
    });
    var classes = (S.hoClasses || []).filter(function (x) { return x.teacherUid === S.hoTeacher; });

    var h = '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(680px,100%)">';
    h += '<div class="pm-head"><b>交接学生</b>' +
         '<span class="muted small">转交后对方班里自动出现，信息表和对接表一起过去</span>' +
         '<span class="sp"></span><button class="x" data-hoclose="1">×</button></div>';
    h += '<div class="fb-body">';

    h += '<div class="fld"><label>从哪个班</label><div><div class="abpick">';
    if (!mine.length) h += '<span class="muted small">还没有班级</span>';
    mine.forEach(function (c) {
      h += '<button type="button" class="abchip' + (c.id === S.hoFromClass ? ' on' : '') +
           '" data-hoclassfrom="' + esc(c.id) + '">' + esc(c.name) + '</button>';
    });
    h += '</div></div></div>';

    h += '<div class="fld"><label>选学生' + (picked.length ? '（已选 ' + picked.length + ' 人）' : '') + '</label><div>';
    h += '<div class="ho-bulk">' +
         '<button type="button" class="btn-ghost" data-hoall="1">全选</button>' +
         '<button type="button" class="btn-ghost" data-honone="1">全不选</button>' +
         '</div>';
    h += '<div class="abpick">';
    if (!roster.length) h += '<span class="muted small">这个班没有学生</span>';
    roster.forEach(function (x) {
      h += '<button type="button" class="abchip' + (S.hoSelected[x.id] ? ' on' : '') +
           '" data-hostu="' + esc(x.id) + '">' + esc(x.name) +
           (x.transferredOut ? '<em style="opacity:.6">·已转出</em>' : '') + '</button>';
    });
    h += '</div><div class="hint">已经转出过的学生不能再转一次。可以一次选多个，或点「全选」整班交接。</div></div></div>';

    /* 先选校区，再选老师。候选 = 管理员维护的校区 + 老师目录里实际出现的校区，
     * 免得某个老师填了新校区但后台候选没更新时，他被彻底筛掉。 */
    var campusOpts = [];
    function addCampusOpt(v) {
      var n = String(v || '').trim();
      if (n && campusOpts.indexOf(n) < 0) campusOpts.push(n);
    }
    (S.campusOptions || []).forEach(function (c) { addCampusOpt(c); });
    (S.hoTeacherAll || []).forEach(function (t) { addCampusOpt(t.campus); });
    addCampusOpt(campus);

    h += '<div class="fld"><label>先选校区</label><div><select class="sel" data-hocampus="1" style="width:100%">' +
         '<option value="">— 全部校区 —</option>' +
         campusOpts.map(function (c) {
           return '<option value="' + esc(c) + '"' + (c === campus ? ' selected' : '') + '>' + esc(c) + '</option>';
         }).join('') +
         '</select><div class="hint">选定校区后，下面只显示这个校区的老师</div></div></div>';

    h += '<div class="fld"><label>再选老师</label><div><select class="sel" data-hoteacher="1" style="width:100%">' +
         '<option value="">— 选老师 —</option>' +
         teachers.map(function (t) {
           return '<option value="' + esc(t.uid) + '"' + (t.uid === S.hoTeacher ? ' selected' : '') + '>' +
                  esc(t.name) + (t.campus ? '（' + esc(t.campus) + '）' : '') + '</option>';
         }).join('') +
         '</select>' +
         '<div class="hint">' + (teachers.length
           ? ('这个校区有 ' + teachers.length + ' 位老师。列表来自云端共享目录，新老师第一次登录后会出现。')
           : '这个校区还没有老师，换个校区或选「全部校区」试试。') + '</div></div></div>';

    h += '<div class="fld"><label>转到哪个班</label><div><select class="sel" data-hoclassto="1" style="width:100%">' +
         '<option value="">— 先选老师 —</option>' +
         classes.map(function (c) {
           return '<option value="' + esc(c.id) + '"' + (c.id === S.hoClass ? ' selected' : '') + '>' +
                  esc(c.name) + (c.closed ? '（已结课）' : '') + '</option>';
         }).join('') +
         '</select></div></div>';

    h += '<div class="promo-tip">转交后：学生进入目标老师的班级名单，基本信息表与学生对接表同时写过去。' +
         '原老师这里保留学生和「已转出」标记，原班有效人数不变。</div>';
    if (S.hoBusy) h += '<div class="muted small">正在转交…</div>';
    h += '</div>';
    h += '<div class="fb-foot"><span class="sp"></span>' +
         '<button class="btn-ghost" data-hoclose="1">取消</button>' +
         '<button class="btn-primary" data-hosend="1"' + (S.hoBusy ? ' disabled' : '') + '>直接转交</button></div>';
    h += '</div></div>';
    root.innerHTML = h;
  }

  /* 班级规划事项编辑面板（2026-11-27）：独立容器，不挤占 6 个弹层
   * 数据读 localStorage —— app 层没有 data 层的 db 变量，而这个面板是同步渲染的。 */
  function renderPlanEditPanel() {
    var layer = document.getElementById('planEditLayer');
    if (!layer) return;
    var pe = S.planEdit;
    if (!pe) { layer.innerHTML = ''; return; }
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem('cici_workbench_v0') || 'null'); } catch (e) {}
    var cls = ((raw && raw.classes) || []).filter(function (c) { return c.id === pe.classId; })[0];
    if (!cls) { S.planEdit = null; layer.innerHTML = ''; return; }
    var item = null;
    if (pe.itemId) {
      (cls.plan || []).forEach(function (it) { if (it.id === pe.itemId) item = it; });
    }
    var isNew = !item;
    var it = item || { id: '', kind: 'todo', name: '', start: (pe.presetDate || ''), end: '', done: false, note: '' };
    var h = '<div class="pl-edit" data-plmask="1"><div class="pl-edit-box">';
    h += '<h3>' + (isNew ? '给「' + esc(cls.name) + '」加事项' : '编辑事项 · ' + esc(cls.name)) + '</h3>';
    h += '<div class="fld"><label>事项名称</label>' +
         '<input type="text" id="peName" maxlength="24" value="' + esc(it.name) + '" placeholder="比如：家长会 / 一咨 / 购买物资"></div>';
    h += '<div class="fld"><label>类型</label><select id="peKind">' +
         '<option value="todo"' + (it.kind === 'todo' ? ' selected' : '') + '>单日事项（一天做完）</option>' +
         '<option value="consult"' + (it.kind === 'consult' ? ' selected' : '') + '>咨询期（跨天区间）</option>' +
         '</select></div>';
    h += '<div class="fld"><label>开始日期</label><input type="date" id="peStart" value="' + esc(it.start) + '"></div>';
    h += '<div class="fld" id="peEndRow"' + (it.kind === 'consult' ? '' : ' style="display:none"') + '>' +
         '<label>结束日期（咨询期用）</label><input type="date" id="peEnd" value="' + esc(it.end || it.start) + '"></div>';
    h += '<div class="fld"><label>备注</label><input type="text" id="peNote" maxlength="80" value="' + esc(it.note || '') + '" placeholder="可不填"></div>';
    h += '<div class="fld"><label style="display:flex;align-items:center;gap:8px">' +
         '<input type="checkbox" id="peDone" style="width:auto"' + (it.done ? ' checked' : '') + '> 已完成</label></div>';
    h += '<div class="pl-edit-foot">';
    if (!isNew) h += '<button class="btn-ghost" data-pldel="1" style="margin-right:auto;color:#c0392b">删除</button>';
    h += '<button class="btn-ghost" data-plcancel="1">取消</button>' +
         '<button class="btn-primary" data-plsave="1">保存</button></div>';
    h += '</div></div>';
    layer.innerHTML = h;
  }

  function emptyState(opts) {
    return '<div class="emptystate">' +
      '<div class="ico">' + (opts.icon || '+') + '</div>' +
      '<h2>' + esc(opts.title) + '</h2>' +
      '<p>' + opts.desc + '</p>' +
      '<div class="btns">' + (opts.btns || '') + '</div>' +
      '</div>';
  }

