  /* ==================== 事件 ==================== */
  /* 下拉框 / 日期框：值要等选择完才变，click 委托读不到，单独监听 */
  document.addEventListener('change', async function (e) {
    var t = e.target;
    if (!t || !t.hasAttribute) return;

    if (t.hasAttribute('data-classlevelchange')) {
      var classLevelId = t.getAttribute('data-classlevelchange');
      var classLevelValue = t.value;
      if (!classLevelValue) { await renderClass(classLevelId); return; }
      var classLevelResult = await DB.updateClass(classLevelId, { level: classLevelValue });
      if (!classLevelResult.ok) {
        toast(classLevelResult.error || '班级星级修改失败');
        await renderClass(classLevelId);
        return;
      }
      try { await DB.todoSyncTemplates([classLevelValue]); } catch (e) {}
      await renderClass(classLevelId);
      toast('班级星级已更新为' + DB.todoLevelName(classLevelValue));
      return;
    }

    if (t.hasAttribute('data-promo-month')) {
      PROMO_VIEW.month = t.value;
      if ((S.currentHash || '').indexOf('#/promo/mine') === 0) await renderPromoMine();
      else await renderPromo();
      return;
    }

    /* 排课时间段的时间：改完立即写回状态，否则点时长/周几按钮重渲染会把时间重置 */
    if (t.hasAttribute('data-planslottime')) {
      var pSi = parseInt(t.getAttribute('data-planslottime'), 10);
      if (S.planDraft && S.planDraft.slots && S.planDraft.slots[pSi]) {
        S.planDraft.slots[pSi].time = t.value || '19:00';
      }
      return;
    }

    /* 班级规划事项：类型切换显示/隐藏结束日期 */
    if (t.id === 'peKind') {
      var peRow = document.getElementById('peEndRow');
      if (peRow) peRow.style.display = (t.value === 'consult') ? '' : 'none';
      return;
    }
    /* 快速添加的「归属」选每周例行时，才展开星期勾选（每天例行不需要选） */
    if (t.id === 'tdSourceKind') {
      var pick = document.getElementById('tdWeekPick');
      if (pick) pick.style.display = (t.value === 'routine') ? '' : 'none';
      return;
    }
    if (t.hasAttribute('data-showcls')) {
      /* 函数早先叫 syncShowTexts，改名时漏了这两处 —— 点一下就直接 ReferenceError，
       * 班级根本切不过去。 */
      syncShowForm();
      S.showClassId = t.value; S.showStuId = null; S.showDraft = null;
      S.showParsed = ''; S.showRaw = '';      /* 上一个班没拆完的字不带到这个班 */
      S.showDrafts = {};
      S.showLessonTopic = ''; S.showAssessmentNos = {}; S.showMetaKey = '';
      await renderShow(); return;
    }
    if (t.hasAttribute('data-showdate')) {
      syncShowForm();
      S.showDate = t.value; S.showDraft = null;
      S.showParsed = ''; S.showRaw = '';
      /* 之前只清了原文没清草稿：前一天的 fromDb 草稿会把新日期的回填顶掉 */
      S.showDrafts = {};
      S.showLessonTopic = ''; S.showAssessmentNos = {}; S.showMetaKey = '';
      await renderShow(); return;
    }
    /* 课次/主题是纯文本，change 时收进状态即可（重渲染前 syncShowForm 也会收） */
    if (t.hasAttribute('data-showtopic')) {
      S.showLessonTopic = String(t.value || '').trim().slice(0, 120);
      return;
    }
    if (t.hasAttribute('data-showattempt')) {
      var gk = t.getAttribute('data-showattempt');
      S.showAssessmentNos = S.showAssessmentNos || {};
      var an = parseInt(t.value, 10);
      if (an >= 1 && an <= 999) S.showAssessmentNos[gk] = an;
      else delete S.showAssessmentNos[gk];
      return;
    }
    /* 「这段说的是」原来是纯 DOM，选了不记录 —— 点录音一重渲染就打回「整班」。
     * 老师明明选了第 1 组，录完却记到全班，根因就在这里。 */
    if (t.hasAttribute('data-showscope')) {
      S.showScope = t.value || 'all';
      return;
    }
    if (t.hasAttribute('data-followcls')) {
      S.followClass = t.value || null;
      await renderFollow(); return;
    }
    if (t.hasAttribute('data-fustatus')) {
      var sid = t.getAttribute('data-fustatus');
      var r = await DB.setStatus(sid, parseInt(t.value, 10), '看板改状态');
      if (r && r.ok) toast('状态改了，升学情况那边同步更新');
      await renderFollow(); return;
    }
    if (t.hasAttribute('data-grpno')) {
      S.grpHold = S.grpHold || {};
      S.grpHold[t.getAttribute('data-grpno')] = parseInt(t.value, 10) || 0;
      return;
    }
    /* 导入别处转好的文字（讯飞、飞书妙记之类转完的稿子） */
    if (t.id === 'asrTxt') {
      var tf = t.files && t.files[0];
      t.value = '';
      if (!tf) return;
      var ab = await tf.arrayBuffer();
      var txt = '';
      try {
        /* 记事本存的文件常是 GBK，按 UTF-8 严格解会抛错，正好用来判断 */
        txt = new TextDecoder('utf-8', { fatal: true }).decode(ab);
      } catch (e1) {
        try { txt = new TextDecoder('gbk').decode(ab); }
        catch (e2) { txt = new TextDecoder('utf-8').decode(ab); }
      }
      txt = String(txt || '').replace(/\r/g, '').trim();
      if (!txt) { toast('这个文件里没有文字'); return; }
      if (txt.length > 8000) txt = txt.slice(0, 8000);
      S.showRaw = txt;
      S.recMsg = '导入了 ' + txt.length + ' 字，正在分析…';
      S.showParsed = '';
      await renderShow();
      S.keepRawOnce = true;
      var pb = document.querySelector('[data-showparse]');
      if (pb) pb.click();
      return;
    }
    /* 录音信息表：上传录音 → 转写 → 直接生成档案卡 */
    if (t.id === 'recAiFile') {
      var rf = t.files && t.files[0];
      t.value = '';
      if (!rf) return;
      var mh = /^#\/student\/([^\/?]+)/.exec(location.hash || '');
      await recAiFromAudio(rf, mh ? decodeURIComponent(mh[1]) : '');
      return;
    }
    /* 选了要转写的音频文件 */
    if (t.id === 'asrFile') {
      var af = t.files && t.files[0];
      t.value = '';                       /* 清掉，才能重复选同一个文件 */
      if (af) await transcribeBlob(af);
      return;
    }
  });

  /* 打开学生交接弹层。preSelectAll=true 时把当前班学生全部预选（整班批量交接用）。 */
  async function openHandoff(preSelectAll) {
    S.hoOpen = true;
    S.hoBusy = false;
    S.hoSelected = {};
    S.hoCampus = await DB.getCampus();
    S.hoMyClasses = await DB.listClasses();
    S.hoStudents = await DB.listAllStudents();
    var hashClass = (S.currentHash && S.currentHash.indexOf('#/class/') === 0)
      ? S.currentHash.replace('#/class/', '').split('/')[0] : '';
    S.hoFromClass = (S.stuClass && S.stuClass !== 'all') ? S.stuClass
      : (hashClass || ((S.hoMyClasses[0] && S.hoMyClasses[0].id) || ''));
    if (preSelectAll && S.hoFromClass) {
      var roster = (S.hoStudents || []).filter(function (x) { return x.classId === S.hoFromClass && !x.transferredOut; });
      roster.forEach(function (x) { S.hoSelected[x.id] = true; });
    }
    /* 先把弹层画出来，再去拉老师目录：网络慢或接口报错都不该让按钮看起来「没反应」。
     * 一次拉全部老师，校区切换在本地过滤，不用每切一次都等网络。 */
    S.hoTeacher = ''; S.hoClasses = []; S.hoClass = ''; S.hoTeachers = []; S.hoTeacherAll = [];
    renderAllModals();
    try {
      var trAll = await DB.listHandoffTeachers('');
      S.hoTeacherAll = trAll.ok ? trAll.items : [];
      S.hoTeachers = S.hoTeacherAll.filter(function (x) {
        return !S.hoCampus || String(x.campus || '') === S.hoCampus;
      });
      if (!trAll.ok && trAll.error) toast('老师列表没拉到：' + trAll.error);
    } catch (e) {
      /* 以前这里不兜底，query 构造器少一个方法就整条链路静默失败 */
      S.hoTeacherAll = []; S.hoTeachers = [];
      toast('老师列表没拉到：' + String((e && e.message) || e));
    }
    renderAllModals();
  }

  document.addEventListener('click', async function (e) {
    var t = e.target;

    var promoPeriod = t.closest && t.closest('[data-promo-period]');
    if (promoPeriod) {
      PROMO_VIEW.period = promoPeriod.getAttribute('data-promo-period') === 'month' ? 'month' : 'total';
      if (!PROMO_VIEW.month) PROMO_VIEW.month = DB.today().slice(0, 7);
      if ((S.currentHash || '').indexOf('#/promo/mine') === 0) await renderPromoMine();
      else await renderPromo();
      return;
    }

    /* 从其它表自动补全：程序先抽候选，AI 对着原文核对一遍，只补认可的 */
    if (t.closest && t.closest('[data-afauto]')) {
      var afSid = S.currentHash.indexOf('#/student/') === 0
        ? S.currentHash.replace('#/student/', '') : '';
      if (!afSid) return;
      var afBtn = t.closest('[data-afauto]');
      if (afBtn.disabled) return;
      afBtn.disabled = true;
      var afOld = afBtn.textContent;
      afBtn.textContent = 'AI 核对中…';
      try {
        var afScan = await DB.scanAutoFill(afSid);
        var afUse = afScan.items.filter(function (x) { return x.confidence !== 'low'; });
        if (!afUse.length) { toast('别的表里没有能补的空字段'); return; }

        var afCheck = await aiVerifyAutoFill(afUse, afScan.evidence);
        var afFinal, afNote;
        if (afCheck.ok) {
          afFinal = afCheck.kept.map(function (i) { return afUse[i]; });
          afNote = afCheck.rejected ? '，AI 剔除 ' + afCheck.rejected + ' 项' : '';
        } else {
          /* AI 没连上：只补原文标签明确命中的，语义推断的一概不补 */
          afFinal = afUse.filter(function (x) { return x.confidence === 'high'; });
          afNote = '（AI 没连上，只补了原文明确写的）';
        }
        if (!afFinal.length) { toast('AI 核对后没有可以安全补的字段'); return; }
        var afRes = await DB.applyAutoFill(afSid, afFinal);
        await renderStudent(afSid);
        toast('已自动补上 ' + afRes.count + ' 项' + afNote);
      } catch (e) {
        toast('补全失败：' + String(e && e.message || e));
      } finally {
        var afBtn2 = document.querySelector('[data-afauto]');
        if (afBtn2) { afBtn2.disabled = false; afBtn2.textContent = afOld; }
      }
      return;
    }

    /* ---------- 待办 ---------- */
    /* 回到今日：从任意日期/日历视图一键跳回今天的待办 */
    if (t.closest && t.closest('[data-td-gotoday]')) {
      var stG = tdState(); stG.tab = 'today'; stG.cursor = DB.today();
      await renderTodo(); return;
    }
    var tdTabEl = t.closest && t.closest('[data-td-tab]');
    if (tdTabEl) { tdState().tab = tdTabEl.getAttribute('data-td-tab'); await renderTodo(); return; }
    if (t.closest && t.closest('[data-td-more]')) { var stm = tdState(); stm.more = !stm.more; await renderTodo(); return; }
    var tdTogEl = t.closest && t.closest('[data-td-toggle]');
    if (tdTogEl) { await tdToggle(tdTogEl.getAttribute('data-td-toggle')); return; }
    /* 首页班级事项勾选：写回 plan.done，规划带保留显示完成态，不消失 */
    var planTogEl = t.closest && t.closest('[data-plan-toggle]');
    if (planTogEl) {
      var pv = planTogEl.getAttribute('data-plan-toggle').split('|');
      var r0 = await DB.listClasses();
      var cls0 = (r0 || []).filter(function (c) { return c.id === pv[0]; })[0];
      if (!cls0) { toast('班级不存在'); return; }
      var it0 = (cls0.plan || []).filter(function (x) { return x.id === pv[1]; })[0];
      if (!it0) { toast('事项不存在'); return; }
      await DB.updatePlanItem(pv[0], pv[1], { done: !it0.done });
      /* 只重画首页，不走 go()（它会重置一堆状态，且可能触发云端回拉覆盖）。
       * 事项写回后仍留在待办里，只是变完成态。 */
      if (typeof renderHome === 'function') await renderHome();
      return;
    }
    var tdDetEl = t.closest && t.closest('[data-td-detail]');
    if (tdDetEl) {
      var st5 = tdState(); var idd = tdDetEl.getAttribute('data-td-detail');
      st5.editId = (st5.editId === idd) ? '' : idd;
      await renderTodo(); return;
    }
    var tdDelEl = t.closest && t.closest('[data-td-del]');
    if (tdDelEl) { await tdDelete(tdDelEl.getAttribute('data-td-del')); return; }
    var tdSaveEl = t.closest && t.closest('[data-td-save]');
    if (tdSaveEl) { await tdSaveEdit(tdSaveEl.getAttribute('data-td-save')); return; }
    if (t.closest && t.closest('[data-td-planaddopen]')) { tdState().planAdd = true; await renderTodo(); return; }
    if (t.closest && t.closest('[data-td-pasteopen]')) { tdState().pasteOpen = true; await renderTodo(); return; }
    if (t.closest && t.closest('[data-td-planadd]')) { await tdPlanAdd(); return; }
    if (t.closest && t.closest('[data-td-planpaste]')) { await tdPlanPaste(); return; }
    var tdPlanEl = t.closest && t.closest('[data-td-plantoggle]');
    if (tdPlanEl) { await tdPlanToggle(tdPlanEl.getAttribute('data-td-plantoggle')); return; }
    if (t.closest && t.closest('[data-td-showtpl]')) { var st6 = tdState(); st6.showTpl = !st6.showTpl; await renderTodo(); return; }
    if (t.closest && t.closest('[data-td-histtoggle]')) { var stH = tdState(); stH.showHistory = !stH.showHistory; await renderTodo(); return; }
    if (t.closest && t.closest('[data-td-tpladd]')) { await tdTplAdd(); return; }
    var tdTplTog = t.closest && t.closest('[data-td-tpltoggle]');
    if (tdTplTog) { await tdTplToggle(tdTplTog.getAttribute('data-td-tpltoggle')); return; }
    var tdTplDelEl = t.closest && t.closest('[data-td-tpldel]');
    if (tdTplDelEl) { await tdTplDel(tdTplDelEl.getAttribute('data-td-tpldel')); return; }
    var tdWeekEl = t.closest && t.closest('[data-td-week]');
    if (tdWeekEl) { await tdNavWeek(parseInt(tdWeekEl.getAttribute('data-td-week'), 10)); return; }
    var tdDayEl = t.closest && t.closest('[data-td-day]');
    if (tdDayEl) { tdState().cursor = tdDayEl.getAttribute('data-td-day'); await renderTodo(); return; }

    /* ---------- 问问AI ---------- */
    if (t.closest && t.closest('[data-ai-send]')) { aiSend(); return; }
    var aiChipEl = t.closest && t.closest('[data-ai-chip]');
    if (aiChipEl) { aiChip(aiChipEl.getAttribute('data-ai-chip')); return; }
    if (t.closest && t.closest('[data-ai-confirm]')) { aiConfirm(); return; }
    if (t.closest && t.closest('[data-ai-cancel]')) { aiCancel(); return; }
    var aiUndoEl = t.closest && t.closest('[data-ai-undo]');
    if (aiUndoEl) { aiUndo(aiUndoEl.getAttribute('data-ai-undo')); return; }
    if (t.closest && t.closest('[data-ai-new]')) { aiNewChat(); return; }
    var aiExpEl = t.closest && t.closest('[data-ai-export]');
    if (aiExpEl) { exportFeedbackOne(aiExpEl.getAttribute('data-ai-export')); return; }
    var aiCsvEl = t.closest && t.closest('[data-ai-csv]');
    if (aiCsvEl) { aiExportTableCsv(aiCsvEl); return; }
    if (t.closest && t.closest('[data-ai-mic]')) { aiMicClick(); return; }
    if (t.closest && t.closest('[data-ai-img]')) { aiImgClick(); return; }
    var removeAiAttachment = t.closest && t.closest('[data-ai-remove-attachment]');
    if (removeAiAttachment) { aiRemovePendingAttachment(+removeAiAttachment.dataset.aiRemoveAttachment); return; }
    if (t.closest && t.closest('[data-ai-file]')) { aiFileClick(); return; }
    if (t.closest && t.closest('[data-ai-cancel-run]')) { aiCancelRun(); return; }
    var aiAskEl = t.closest && t.closest('[data-ai-ask]');
    if (aiAskEl) { aiAsk(aiAskEl.getAttribute('data-ai-ask')); return; }

    /* 点左上角招牌 → 就地改老师姓名 */
    if (t.closest && t.closest('#brandBtn') && !t.closest('.brand-input')) {
      startBrandEdit();
      return;
    }

    /* ---------- 课堂展示（等级版） ---------- */
    var showTabEl = t.closest && t.closest('[data-showtab]');
    if (showTabEl) {
      syncShowForm();
      S.showTab = showTabEl.getAttribute('data-showtab');
      await renderShow(); return;
    }
    var wallEl = t.closest && t.closest('[data-showwall]');
    if (wallEl) { S.showWall = wallEl.getAttribute('data-showwall'); await renderShow(); return; }
    /* 导出反馈单：单组 / 全部。按记录 id 从库里取数，不从 DOM 反读 */
    var oneExp = t.closest ? t.closest('[data-showexportone]') : null;
    if (oneExp) { exportFeedbackOne(oneExp.getAttribute('data-showexportone')); return; }
    if (t.closest && t.closest('[data-showexportall]')) { exportFeedbackAll(); return; }

    if (t.closest && t.closest('[data-grpedit]')) {
      S.showGroupEdit = !S.showGroupEdit;
      S.grpHold = null; S.grpMsg = '';
      await renderShow(); return;
    }
    /* 已录段落折叠：默认收起，点标题展开 */
    if (t.closest && t.closest('[data-batopen]')) {
      S.showBatOpen = !S.showBatOpen;
      await renderShow(); return;
    }
    if (t.closest && t.closest('[data-grpparse]')) {
      var gta = document.getElementById('grpRaw');
      var gtxt = gta ? gta.value : '';
      if (!String(gtxt).trim()) { toast('先把接龙表贴进来'); return; }
      var pr = await DB.parseGroupText(gtxt, S.showClassId);
      S.grpHold = {};
      pr.groups.forEach(function (ids, gi) {
        ids.forEach(function (id) { S.grpHold[id] = gi + 1; });
      });
      /* 超过 5 人的行整行拒绝（feedback 单一个组最多 5 人），让老师自己拆 */
      S.grpMsg = '分出 ' + pr.groups.length + ' 组' +
        (pr.unknown.length ? ' · ' + pr.unknown.length + ' 行没认出' : '') +
        (pr.tooMany && pr.tooMany.length ? ' · ' + pr.tooMany.length + ' 行超过 5 人，请拆成多行' : '');
      await renderShow();
      var gta2 = document.getElementById('grpRaw');
      if (gta2) gta2.value = gtxt;
      return;
    }
    if (t.closest && t.closest('[data-grpsave]')) {
      await saveGroupingFromHold();
      return;
    }

    var grpEl = t.closest && t.closest('[data-showgrp]');
    if (grpEl) {
      syncShowForm();
      var gk0 = grpEl.getAttribute('data-showgrp');
      S.showOpenGroup = (S.showOpenGroup === gk0) ? null : gk0;
      await renderShow(); return;
    }

    /* 点档位：只改这一块的按钮和「综合」，不重渲染整页 —— 否则刚写的字全丢 */
    var tierEl = t.closest && t.closest('[data-showtier]');
    if (tierEl) {
      var tp = tierEl.getAttribute('data-showtier').split('|');
      var tgk = tierEl.getAttribute('data-gk');
      var d0 = S.showDrafts && S.showDrafts[tgk];
      if (!d0) return;
      d0.scores[tp[0]] = d0.scores[tp[0]] || {};
      d0.scores[tp[0]][tp[1]] = tp[2];
      var mb = document.querySelector('[data-mb="' + tp[0] + '"]');
      if (mb) {
        mb.querySelectorAll('[data-showtier]').forEach(function (b) {
          var bp = b.getAttribute('data-showtier').split('|');
          if (bp[0] !== tp[0]) return;
          b.classList.toggle('on', d0.scores[tp[0]][bp[1]] === bp[2]);
        });
        var rb0 = await DB.getShowRubric();
        var vv = rb0.dimensions.map(function (dim) { return d0.scores[tp[0]][dim.key] || ''; }).filter(Boolean);
        var ovEl = mb.querySelector('.smb-ov');
        if (ovEl) {
          var isFull = vv.length === rb0.dimensions.length;
          var ov = isFull ? DB.overallTier(vv) : '';
          ovEl.textContent = isFull ? ('综合 ' + (ov || '—')) : ('待补 ' + vv.length + '/' + rb0.dimensions.length);
          ovEl.className = 'smb-ov ' + tierCls(ov);
        }
      }
      return;
    }

    var parseEl = t.closest && t.closest('[data-showparse]');
    if (parseEl) {
      syncShowForm();
      var rawTxt = String(S.showRaw || '').trim();
      if (!rawTxt) { toast('先把这一段点评贴进来'); return; }

      /* 这一段是整班、某一组，还是「未分组」那批人：
       * 分组话就只在那几个人里找名字；未分组同理（名单 = 全班减去已进组的）。 */
      var scEl = document.querySelector('[data-showscope]');
      var sc = scEl ? scEl.value : 'all';
      var gs0 = await DB.getShowGrouping(S.showClassId);
      var g0 = gs0.filter(function (x) { return x.key === sc; })[0] || null;
      if (sc === 'unassigned' && !g0) {
        var inG0 = {};
        gs0.forEach(function (x) { x.members.forEach(function (m) { inG0[m.id] = 1; }); });
        var unst = (await DB.listStudents(S.showClassId)).filter(function (s) { return !inG0[s.id]; });
        g0 = { key: 'unassigned', members: unst.map(function (s) { return { id: s.id }; }) };
      }

      /* 选的是整班、但话里点了「第 N 组」→ 自动归到那一组。
       * 老师不会对着名单念名字，所以这一步是把话对上人的主要途径。 */
      var autoG = 0;
      if (!g0) {
        var gno = detectGroupNo(rawTxt);
        if (gno && gs0[gno - 1]) { g0 = gs0[gno - 1]; sc = g0.key; autoG = gno; }
      }
      var scOpt = g0 ? { memberIds: g0.members.map(function (m) { return m.id; }) } : {};

      var res = await DB.splitShowText(rawTxt, S.showClassId, scOpt);
      /* 选了整班、话里既没有名字也没有「第几组」：给 27 个人全打同一个档是错的，
       * 宁可不填，也要说清楚为什么 —— 老师才知道下一步该选组。 */
      var skipFill = !!(res.noName && !g0);
      var hitN = 0, ovN = 0;
      if (!skipFill) Object.keys(res.segments).forEach(function (sid) {
        var seg = res.segments[sid];
        var hitGk = null;
        Object.keys(S.showDrafts).forEach(function (gk) {
          if (gk === 'unassigned') return;   /* 暂存卡最后兜底，别挡住正式组匹配 */
          if (gk.split('+').indexOf(sid) >= 0) hitGk = gk;
        });
        /* 没进任何组的人：档位暂存到「未分组」卡，划好组再正式保存 */
        if (!hitGk && S.showDrafts['unassigned']) hitGk = 'unassigned';
        if (!hitGk) return;
        var d1 = S.showDrafts[hitGk];
        d1.scores[sid] = d1.scores[sid] || {};
        Object.keys(seg.tiers).forEach(function (k) {
          /* 后说的覆盖先说的（老师改口就当改口），但要告诉老师覆盖了几处 */
          if (d1.scores[sid][k] && d1.scores[sid][k] !== seg.tiers[k]) ovN += 1;
          d1.scores[sid][k] = seg.tiers[k];
        });
        d1.details[sid] = d1.details[sid] || {};
        Object.keys(seg.details).forEach(function (k) { d1.details[sid][k] = seg.details[k]; });
        /* 只有真抓到档位的人才算拆到，否则会谎报"全班都拆到了" */
        if (Object.keys(seg.tiers).length) hitN += 1;
      });

      if (skipFill) {
        S.showParsed = '这段话里没听到学生名字，也没有说「第几组」，判断不出是谁的。' +
                       '在上面选具体某一组再点一次就行。';
      } else {
        S.showParsed = (g0 ? g0.name : '整班') + '：' +
                       (res.noName ? '没点名，整段当作这一组的评价 → ' : '拆到 ') +
                       '填了 ' + hitN + ' / ' + res.total + ' 人' +
                       (autoG ? '（话里提到第 ' + autoG + ' 组）' : '') +
                       (ovN ? '，覆盖了 ' + ovN + ' 处旧档位' : '') + '，请核对';
      }
      /* 原文按段留档：以后能回查这段到底说了什么，也能拿来重拆 */
      await DB.saveShowAudio({
        studentId: '', classId: S.showClassId, date: S.showDate,
        source: 'paste', text: rawTxt,
        scope: sc, scopeName: g0 ? g0.name : '整班', parsedCount: hitN,
        lessonTopic: S.showLessonTopic || '',
        /* 只有明确说到某一组才带次数；整班没有唯一组，留空 */
        assessmentNo: (g0 && (S.showAssessmentNos || {})[sc] != null) ? S.showAssessmentNos[sc] : null
      });
      /* 手动贴完就清空，方便贴下一段；录音转写这一次留着，
       * 老师要能看见「AI 到底听成了什么」，改两个字还能再拆一次。 */
      if (S.keepRawOnce) S.keepRawOnce = false;
      else S.showRaw = '';
      /* 自动认出来的组不写回下拉框：老师本来选的是整班，
       * 悄悄改成某一组的话，下一段不点名就被归到同一组里去了。 */
      if (!autoG) S.showScope = sc;
      await renderShow();
      /* 规则给的是保底结果；接着让大模型再读一遍，读得更细就覆盖过来 */
      if (g0 && !skipFill && rawTxt.length >= 8) {
        refineWithAI(rawTxt, g0).catch(function () { /* 失败不影响规则结果 */ });
      }
      return;
    }

    /* 把某一段的原文拿回输入框，改完再拆一次 */
    var buEl = t.closest && t.closest('[data-batchuse]');
    if (buEl) {
      syncShowForm();
      var bs1 = await DB.listShowAudios({ classId: S.showClassId, date: S.showDate });
      var one1 = bs1.filter(function (x) { return x.id === buEl.getAttribute('data-batchuse'); })[0];
      if (!one1) { toast('这段找不到了'); return; }
      S.showRaw = one1.text;
      S.showScope = one1.scope || 'all';
      S.showParsed = '';
      await renderShow();
      var ta0 = document.getElementById('showRaw');
      if (ta0) { ta0.focus(); ta0.setSelectionRange(ta0.value.length, ta0.value.length); }
      return;
    }
    var bdEl = t.closest && t.closest('[data-batchdel]');
    if (bdEl) {
      await DB.deleteShowAudio(bdEl.getAttribute('data-batchdel'));
      toast('删了这段原文（已填的档位不受影响）');
      await renderShow(); return;
    }
    if (t.closest && t.closest('[data-showasr]')) {
      if (S.recState === 'rec') stopRec();
      else if (S.recState !== 'busy') await startRec();
      return;
    }

    var saveGrpEl = t.closest && t.closest('[data-showsavegrp]');
    if (saveGrpEl) {
      syncShowForm();
      var one = await saveOneGroup(saveGrpEl.getAttribute('data-showsavegrp'));
      if (!one.ok) { toast(one.error || '没存上'); return; }
      toast('这组存好了');
      await renderShow(); return;
    }
    if (t.closest && t.closest('[data-showsaveall]')) {
      syncShowForm();
      var okN = 0, skipN = 0;
      var keys = Object.keys(S.showDrafts).filter(function (k) { return k !== 'unassigned'; });
      for (var ki = 0; ki < keys.length; ki++) {
        var rr = await saveOneGroup(keys[ki], true);
        if (rr.ok) okN += 1; else skipN += 1;
      }
      /* 未分组有暂存内容时单独提醒，别混进"还没打分"里让老师看不懂 */
      var unDraft = S.showDrafts['unassigned'];
      var unHas = unDraft && Object.keys(unDraft.scores).some(function (sid) {
        return Object.keys(unDraft.scores[sid] || {}).some(function (k) { return unDraft.scores[sid][k]; });
      });
      toast((skipN ? ('存了 ' + okN + ' 组，' + skipN + ' 组还没打分') : ('存了 ' + okN + ' 组')) +
        (unHas ? '；未分组那几个人先去分组再存' : ''));
      await renderShow(); return;
    }

    var editEl = t.closest && t.closest('[data-showedit]');
    if (editEl) {
      S.showTab = 'entry';
      S.showOpenGroup = editEl.getAttribute('data-showedit');
      S.showDrafts = {};    /* 强制从库里重读，避免用旧草稿覆盖 */
      await renderShow();
      return;
    }
    var delRecEl = t.closest && t.closest('[data-showdelrec]');
    if (delRecEl) {
      await DB.deleteShowRecord(delRecEl.getAttribute('data-showdelrec'));
      S.showDrafts = {};
      toast('删了');
      await renderShow(); return;
    }

    /* ---------- 升学跟进看板 ---------- */
    var fvEl = t.closest && t.closest('[data-followview]');
    if (fvEl) {
      if (fvEl.getAttribute('data-followview') === 'list') go('#/promo');
      return;
    }
    var fcEl = t.closest && t.closest('[data-followcard]');
    if (fcEl) { S.followDrawer = fcEl.getAttribute('data-followcard'); await renderFollow(); return; }
    if (t.closest && t.closest('[data-followclose]')) { S.followDrawer = null; await renderFollow(); return; }
    var foEl = t.closest && t.closest('[data-followonly]');
    if (foEl) { S.followOnly = foEl.getAttribute('data-followonly'); await renderFollow(); return; }
    var fuSaveEl = t.closest && t.closest('[data-fusave]');
    if (fuSaveEl) {
      var sid = fuSaveEl.getAttribute('data-fusave');
      var naEl = document.getElementById('fuNext');
      var ndEl = document.getElementById('fuDate');
      var na = naEl ? String(naEl.value || '').trim() : '';
      var nd = ndEl ? String(ndEl.value || '').trim() : '';
      var fr = await DB.saveFollowUp({ studentId: sid, nextAction: na, nextDate: nd });
      if (!fr.ok) { toast(fr.error || '没存上'); return; }
      /* 结课班的学生只存信息，不往待办里落条目 —— 老师不用再跟进，
       * 落了也只是几天后变成一条要手动跳过的垃圾。 */
      var stu = await DB.getStudent(sid);
      var stuCls = await DB.getClass((stu && stu.class_id) || '');
      if (stuCls && stuCls.closed) {
        toast('已保存 · 这个班已结课，不生成跟进待办');
        await renderFollow(); return;
      }
      /* 填了下次跟进日期 → 在待办里落一条待办，免得记完就忘。
       * ref 相同就不重复加（反复点「保存」不会堆一串）。 */
      if (/^\d{4}-\d{2}-\d{2}$/.test(nd)) {
        var nm = (stu && stu.name) || '学生';
        var act = na.length > 36 ? na.slice(0, 35) + '…' : na;
        var text = ('跟进 ' + nm + (act ? '：' + act : '')).slice(0, 60);
        var tr = await DB.addTask({ text: text, date: nd, ref: 'fu:' + sid + ':' + nd });
        if (tr.ok) toast('跟进信息已保存 · 已在待办 ' + nd + ' 生成待办');
        else toast('跟进信息已保存（待办没加上：' + (tr.error || '') + '）');
      } else {
        toast('跟进信息已保存');
      }
      await renderFollow(); return;
    }

    /* ---------- 学生交接 ---------- */
    if (t.closest && t.closest('[data-hoopen]')) {
      await openHandoff(false);
      return;
    }
    if (t.closest && t.closest('[data-hoclose]')) { S.hoOpen = false; renderAllModals(); return; }

    var hoFromEl = t.closest && t.closest('[data-hoclassfrom]');
    if (hoFromEl) {
      S.hoFromClass = hoFromEl.getAttribute('data-hoclassfrom');
      S.hoSelected = {};
      renderAllModals(); return;
    }
    var hoStuEl = t.closest && t.closest('[data-hostu]');
    if (hoStuEl) {
      var hsid = hoStuEl.getAttribute('data-hostu');
      S.hoSelected[hsid] = !S.hoSelected[hsid];
      renderAllModals(); return;
    }
    if (t.closest && t.closest('[data-hoall]')) {
      var rosterAll = (S.hoStudents || []).filter(function (x) { return x.classId === S.hoFromClass && !x.transferredOut; });
      rosterAll.forEach(function (x) { S.hoSelected[x.id] = true; });
      renderAllModals(); return;
    }
    if (t.closest && t.closest('[data-honone]')) {
      S.hoSelected = {};
      renderAllModals(); return;
    }
    if (t.closest && t.closest('[data-hosend]')) {
      if (S.hoBusy) return;
      var ids = Object.keys(S.hoSelected || {}).filter(function (k) { return S.hoSelected[k]; });
      if (!ids.length) { toast('先选学生'); return; }
      if (!S.hoTeacher || !S.hoClass) { toast('先选目标老师和班级'); return; }
      var tc = (S.hoClasses || []).filter(function (c) { return c.id === S.hoClass; })[0] || {};
      var tt = (S.hoTeachers || []).filter(function (x) { return x.uid === S.hoTeacher; })[0] || {};
      var star = tc.level === 'star2' ? '星二' : (tc.level === 'star3' ? '星三' : (tc.level === 'star1' ? '星一' : ''));
      S.hoBusy = true;
      renderAllModals();
      var hr = await DB.sendHandoff({
        studentIds: ids,
        fromClassId: S.hoFromClass,
        to: { uid: S.hoTeacher, teacher: tt.name || '', campus: tt.campus || '',
              classId: S.hoClass, className: tc.name || '', star: star }
      });
      S.hoBusy = false;
      S.hoOpen = false;
      if (!hr.ok) { toast(hr.error || '转交没成功'); renderAllModals(); return; }
      toast('已转交 ' + hr.sent.length + ' 人给 ' + (tt.name || '目标老师') + ' · ' + (tc.name || '目标班') +
            (hr.failed.length ? '（' + hr.failed.length + ' 人没转成功）' : ''));
      await renderStudents(true);
      return;
    }

    /* 校区候选（管理员）：添加 / 移除，改完立刻刷新设置弹层。
     * 改完必须回读一次真表，不能凭接口没报错就提示成功：
     * 之前删完回读又被内置常量兜底，于是「提示已移除，标签还在」。 */
    async function reloadCampusOptions() {
      var r = await DB.listCampusOptions();
      if (r && r.ok) { S.campusOptions = r.items; return r.items; }
      return null;
    }
    var campusAdd = t.closest && t.closest('[data-campusadd]');
    if (campusAdd) {
      var newCampusEl = document.querySelector('[data-newcampus]');
      var newCampusName = newCampusEl ? String(newCampusEl.value || '').trim() : '';
      if (!newCampusName) { toast('先写校区名'); return; }
      var addRes = await DB.addCampusOption(newCampusName);
      if (!addRes.ok) { toast(addRes.error || '没加上'); return; }
      var afterAdd = await reloadCampusOptions();
      if (afterAdd && afterAdd.indexOf(newCampusName) < 0) {
        toast('没加上：「' + newCampusName + '」不在候选里，刷新页面再试');
        return;
      }
      toast('校区「' + newCampusName + '」已加入候选');
      renderAllModals();
      return;
    }
    var campusDel = t.closest && t.closest('[data-campusdel]');
    if (campusDel) {
      var delCampusName = campusDel.getAttribute('data-campusdel') || '';
      var delRes = await DB.removeCampusOption(delCampusName);
      if (!delRes.ok) { toast(delRes.error || '没移除'); return; }
      var afterDel = await reloadCampusOptions();
      if (!afterDel) { toast('已提交移除，但列表没刷新，刷新页面确认'); return; }
      if (afterDel.indexOf(delCampusName) >= 0) {
        toast('没移除成功：「' + delCampusName + '」还在候选里');
        renderAllModals();
        return;
      }
      toast('已从候选移除「' + delCampusName + '」');
      renderAllModals();
      return;
    }

    /* ---------- 提醒中心 ---------- */
    var rgoEl = t.closest && t.closest('[data-remindgo]');
    if (rgoEl) { go(rgoEl.getAttribute('data-remindgo')); return; }
    var rsnoEl = t.closest && t.closest('[data-remindsnooze]');
    if (rsnoEl) {
      await DB.snoozeAttention(rsnoEl.getAttribute('data-remindsnooze'), 7);
      toast('7 天内不再提这条');
      S.remindData = null;
      await renderRemind();
      updateRemindBadge();
      return;
    }
    if (t.closest && t.closest('[data-remindclear]')) {
      var rc = await DB.clearAllAttention(7);
      S.remindData = null;
      await renderRemind();
      updateRemindBadge();
      toast('已清空 ' + ((rc && rc.count) || 0) + ' 条提醒 · 7 天内不再提示');
      return;
    }

    /* ---------- 周报 ---------- */
    var rrangeEl = t.closest && t.closest('[data-reportrange]');
    if (rrangeEl) {
      S.reportRange = rrangeEl.getAttribute('data-reportrange');
      S.reportData = null;
      await renderReport(); return;
    }
    if (t.closest && t.closest('[data-reportcopy]')) { copyReportText(); return; }

    /* ---------- 出勤汇总（2026-12-07） ---------- */
    var attRangeEl = t.closest && t.closest('[data-attrange]');
    if (attRangeEl) {
      S.attRange = attRangeEl.getAttribute('data-attrange');
      S.attOpenAll = false;
      await renderAttendance();
      return;
    }
    var attClsEl = t.closest && t.closest('[data-attclass]');
    if (attClsEl) {
      S.attClass = attClsEl.getAttribute('data-attclass') || '';
      S.attOpenAll = false;
      await renderAttendance();
      return;
    }
    if (t.closest && t.closest('[data-attmore]')) {
      S.attOpenAll = !S.attOpenAll;
      await renderAttendance();
      return;
    }
    if (t.closest && t.closest('[data-attcopy]')) { copyAttendanceText(); return; }

    /* 统一导航：先拦掉 a 的默认行为，再主动渲染 */
    var navEl = t.closest('[data-nav]');
    if (navEl) {
      e.preventDefault();
      if (!S.cloudSignedIn) { toast('先登录才能用，数据要存在你自己账号下'); return; }
      go(navEl.getAttribute('data-nav'));
      return;
    }

    /* 升学口径 / 学期开关：这两组控件已经搬到「复盘」页（月度指标不占首页） */
    var m = t.closest('[data-month]');
    if (m) { S.month = m.getAttribute('data-month'); await renderReport(); return; }

    /* 学期开关 */
    var tm = t.closest('[data-term]');
    if (tm) {
      var tid = tm.getAttribute('data-term');
      var on = tm.classList.contains('on');
      await DB.setClassInTerm(tid, !on);
      await renderReport();
      return;
    }

    /* ---------- 学生档案相关 ---------- */
    var sid = S.currentHash.indexOf('#/student/') === 0 ? S.currentHash.replace('#/student/', '') : null;

    /* ---- 建班 / 加人 / 数据 ---- */
    if (t.closest('[data-newclass]')) {
      S.newClassOpen = true;
      renderAllModals();
      var ncn = document.getElementById('ncName');
      if (ncn) ncn.focus();
      return;
    }
    if (t.closest('[data-closenewclass]')) {
      S.newClassOpen = false;
      renderAllModals();
      return;
    }
    if (t.closest('[data-docreateclass]')) {
      var cname = (document.getElementById('ncName').value || '').trim();
      var cdate = document.getElementById('ncDate').value;
      var ncTermEl = document.getElementById('ncTerm');
      var cterm = ncTermEl ? ncTermEl.value : '';
      var ncc = document.getElementById('ncClosed');
      var cclosed = !!(ncc && ncc.checked);
      var cnote = document.getElementById('ncNote').value;
      /* 班级规划：勾选且填了开始日期的预置项才写进 plan */
      var cplan = [];
      (DB.CLASS_PLAN_PRESETS || []).forEach(function (p, pi) {
        var cb = document.getElementById('ncPlan' + pi);
        var sd = document.getElementById('ncPlanS' + pi);
        var ed = document.getElementById('ncPlanE' + pi);
        if (!cb || !cb.checked || !sd || !sd.value) return;
        cplan.push({ id: 'it' + Date.now() + pi, kind: p.kind, name: p.name,
                     start: sd.value, end: (ed && ed.value) || sd.value, done: false, note: '' });
      });
      /* 前端先拦，别让空班名/空日期走到数据层 */
      if (!cname) { toast('先填班级名称'); document.getElementById('ncName').focus(); return; }
      var levelEl = document.getElementById('ncLevel');
      var clevel = levelEl ? levelEl.value : '';
      if (!clevel) {
        toast('还没选班级级别（星1 / 星2 / 星3）');
        var lh = document.getElementById('ncLevelHint');
        if (lh) { lh.className = 'hint warn'; lh.textContent = '级别决定这个班用哪套待办清单，必须选'; }
        if (levelEl) levelEl.focus();
        return;
      }
      if (!cdate) {
        toast('还没选开班日期');
        var dh = document.getElementById('ncDateHint');
        if (dh) { dh.className = 'hint warn'; dh.textContent = '班名看不出日期，请自己选一天'; }
        document.getElementById('ncDate').focus();
        return;
      }
      var cr = await DB.createClass({ name: cname, openDate: cdate, level: clevel, termId: cterm, closed: cclosed, note: cnote, plan: cplan });
      if (!cr.ok) { toast(cr.error || '建班失败'); return; }
      S.newClassOpen = false;
      var cidNew2 = cr.class.id;
      await go(S.currentHash || '#/');
      toast('已建班「' + cr.class.name + '」，接着加学生吧');
      S.newStuClasses = await DB.listClasses();
      S.newStuClass = cidNew2;
      S.newStuMode = 'batch';
      S.newStuOpen = true;
      renderAllModals();
      return;
    }

    if (t.closest('[data-newstu]')) {
      S.newStuClasses = await DB.listClasses();
      if (!S.newStuClasses.length) { S.newClassOpen = true; renderAllModals(); return; }
      S.newStuClass = S.newStuClass || S.newStuClasses[0].id;
      S.newStuOpen = true;
      renderAllModals();
      return;
    }
    if (t.closest('[data-closenewstu]')) {
      S.newStuOpen = false;
      renderAllModals();
      return;
    }
    var stmode = t.closest('[data-stumode]');
    if (stmode) {
      S.newStuMode = stmode.getAttribute('data-stumode');
      renderAllModals();
      return;
    }
    if (t.closest('[data-docreatestu]')) {
      var nsCid = document.getElementById('nsClass').value;
      var nsLevel = document.getElementById('nsLevel').value;
      if (S.newStuMode === 'batch') {
        var raw = document.getElementById('nsBatch').value || '';
        var parsed2 = DB.parseStudentBatch(raw);
        if (!parsed2.rows.length) { toast('先粘贴名单'); return; }
        var rows2 = parsed2.rows.map(function (r) {
          return { name: r.name, enName: r.enName, enrollLevel: nsLevel };
        });
        var bres = await DB.createStudents(rows2, nsCid);
        S.newStuOpen = false;
        S.stuClass = nsCid;
        await go('#/students');
        toast('已添加 ' + bres.added + ' 人（已报级别：' + nsLevel + '）' +
          (bres.failed.length ? '，' + bres.failed.length + ' 个失败' : ''));
        return;
      }
      var nsName = document.getElementById('nsName').value;
      var nsEn = document.getElementById('nsEn').value;
      var nsSt = +document.getElementById('nsStatus').value;
      var nsMJ = !!(document.getElementById('nsMJ') || {}).checked;
      var nsMK = !!(document.getElementById('nsMK') || {}).checked;
      var sres = await DB.createStudent({
        classId: nsCid, name: nsName, enName: nsEn, statusId: nsSt,
        enrollLevel: nsLevel, marketJoint: nsMJ, maker: nsMK
      });
      if (!sres.ok) { toast(sres.error || '添加失败'); return; }
      S.newStuOpen = false;
      S.stuClass = nsCid;
      toast('已添加 ' + sres.student.name);
      await go('#/student/' + sres.student.id);
      return;
    }

    /* ---- 删除学生 / 班级 ---- */
    var dels = t.closest('[data-delstu]');
    if (dels) {
      S.delCls = null;
      S.delStu = await DB.studentImpact(dels.getAttribute('data-delstu'));
      renderAllModals();
      return;
    }
    var delc = t.closest('[data-delcls]');
    if (delc) {
      S.delStu = null;
      S.delCls = await DB.classImpact(delc.getAttribute('data-delcls'));
      renderAllModals();
      return;
    }

    /* 改开班日期 */
    var od = t.closest('[data-opendate]');
    if (od) {
      S.delStu = null; S.delCls = null;
      S.dateEdit = od.getAttribute('data-opendate');
      S.dateEditName = od.getAttribute('data-odname') || '';
      S.dateEditDate = od.getAttribute('data-oddate') || '';
      renderAllModals();
      return;
    }
    /* 改所属学期 */
    var et = t.closest('[data-editterm]');
    if (et) {
      S.delStu = null; S.delCls = null;
      S.termEdit = et.getAttribute('data-editterm');
      S.termEditName = S.termEditName || '';
      var clsInfo = await DB.getClass(S.termEdit);
      S.termEditVal = clsInfo ? clsInfo.termId : '';
      renderAllModals();
      return;
    }
    if (t.closest('[data-closeterm]')) {
      S.termEdit = null;
      renderAllModals();
      return;
    }
    if (t.closest('[data-saveterm]')) {
      var picked = document.querySelector('input[name="termPick"]:checked');
      if (!picked) { toast('选一个学期'); return; }
      var tv = picked.value;   /* '2026秋' / '2026春' / 'none' */
      var rtt = await DB.updateClass(S.termEdit, { termId: tv });
      if (!rtt.ok) { toast(rtt.error || '改学期失败'); return; }
      S.termEdit = null;
      renderAllModals();
      await go(S.currentHash || '#/');
      toast('已更新所属学期');
      return;
    }
    var tgc = t.closest('[data-toggleclosed]');
    if (tgc) {
      var tcid = tgc.getAttribute('data-toggleclosed');
      var wasClosed = tgc.getAttribute('data-wasclosed') === '1';
      var rc = await DB.updateClass(tcid, { closed: !wasClosed });
      if (!rc.ok) { toast(rc.error || '修改失败'); return; }
      var synced = rc.followTasksSynced || 0;
      toast((wasClosed ? '已恢复开课，作业页会重新出现' : '已结课 · 不用再跟进这个班') +
            (synced ? ' · ' + (wasClosed ? '恢复' : '跳过') + ' ' + synced + ' 条跟进待办' : ''));
      await renderClass(tcid);
      return;
    }
    if (t.closest('[data-closedate]')) {
      S.dateEdit = null;
      renderAllModals();
      return;
    }
    if (t.closest('[data-savedate]')) {
      var nd = (document.getElementById('edDate') || {}).value || '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nd)) { toast('选一个日期'); return; }
      var rdt = await DB.updateClass(S.dateEdit, { openDate: nd });
      if (!rdt.ok) { toast(rdt.error || '改日期失败'); return; }
      var nm0 = S.dateEditName;
      S.dateEdit = null;
      renderAllModals();
      await go(S.currentHash || '#/');
      toast('「' + nm0 + '」的开班日期已改成 ' + nd.slice(5).replace('-', '/'));
      return;
    }

    /* ---- 课表 ---- */
    var esch = t.closest('[data-editsch]');
    if (esch) {
      var cidS = esch.getAttribute('data-editsch');
      var cS = await DB.getClass(cidS);
      var cSRules = DB.normSchedule(cS && cS.schedule);
      S.schEdit = cidS;
      S.schDraft = {
        days: cSRules.length ? cSRules[0].days.slice() : [],
        time: cSRules.length ? cSRules[0].time : '19:00'
      };
      renderAllModals();
      return;
    }
    if (t.hasAttribute('data-schday')) {
      var dnS = parseInt(t.getAttribute('data-schday'), 10);
      var tiS = document.getElementById('schTime');
      if (tiS && S.schDraft) S.schDraft.time = tiS.value;
      if (S.schDraft) {
        var ixS = S.schDraft.days.indexOf(dnS);
        if (ixS >= 0) S.schDraft.days.splice(ixS, 1); else S.schDraft.days.push(dnS);
      }
      renderAllModals();
      return;
    }
    if (t.closest('[data-closesch]')) {
      S.schEdit = null; S.schDraft = null;
      renderAllModals();
      return;
    }
    if (t.closest('[data-schsave]')) {
      var tiS2 = document.getElementById('schTime');
      var rSc = await DB.setClassSchedule(S.schEdit, {
        days: S.schDraft ? S.schDraft.days : [],
        time: tiS2 ? tiS2.value : '19:00'
      });
      if (!rSc.ok) { toast(rSc.error || '保存失败'); return; }
      S.schEdit = null; S.schDraft = null;
      renderAllModals();
      await go(S.currentHash || '#/');
      toast(rSc.schedule ? '课表已设：' + scheduleText(rSc.schedule) : '课表已清空');
      return;
    }

    /* ---- 上课记录 ---- */
    var als = t.closest('[data-addlesson]');
    if (als) {
      var cidL = als.getAttribute('data-addlesson');
      var cL = await DB.getClass(cidL);
      var planL = await DB.lessonPlan(cidL);
      var rosterL = await DB.listStudents(cidL);
      var nextL = (planL && planL.next) || null;
      S.lessonRec = {
        classId: cidL,
        className: (cL && cL.name) || '',
        date: nextL ? nextL.date : DB.today(),
        time: (cL && cL.schedule) ? (DB.normSchedule(cL.schedule)[0] || {}).time || '' : '',
        absent: [], leave: [], note: '', isExisting: false,
        roster: rosterL.map(function (x) { return { id: x.id, name: x.name }; })
      };
      /* 这天已经记过就回填，避免重复记两遍 */
      var lsAll = await DB.listLessons(cidL);
      var same = lsAll.filter(function (x) { return x.date === S.lessonRec.date; })[0];
      if (same) {
        S.lessonRec.absent = same.absent.slice();
        S.lessonRec.leave = (same.leave || []).slice();
        S.lessonRec.note = same.note || '';
        S.lessonRec.time = same.time || S.lessonRec.time;
        S.lessonRec.isExisting = true;
        S.lessonRec.lessonId = same.id;
      }
      renderAllModals();
      return;
    }
    /* 每人原因（2026-12-07）：点一下就好，只改这一行的按钮态。
     * 不整块重渲染 —— 重渲染会把输入框焦点和已经打的字一起冲掉。 */
    if (t.hasAttribute('data-lswhy')) {
      var wParts = String(t.getAttribute('data-lswhy')).split('|');
      var wSid = wParts[0], wVal = wParts.slice(1).join('|');
      if (S.lessonRec) {
        S.lessonRec.reasons = S.lessonRec.reasons || {};
        S.lessonRec.reasons[wSid] = wVal;
        var wRow = t.closest('[data-whyfor]');
        if (wRow) {
          wRow.setAttribute('data-whyval', wVal);
          Array.prototype.forEach.call(wRow.querySelectorAll('[data-lswhy]'), function (b) {
            b.className = 'whychip' + (b === t ? ' on' : '');
          });
          var wIn = wRow.querySelector('[data-lswhyin]');
          if (wIn) wIn.value = '';
        }
      }
      return;
    }
    if (t.hasAttribute('data-absence')) {
      var aidL = t.getAttribute('data-absence');
      var dEl = document.getElementById('lsDate'), tEl = document.getElementById('lsTime'), nEl = document.getElementById('lsNote');
      if (S.lessonRec) {
        if (dEl && dEl.value) S.lessonRec.date = dEl.value;
        if (tEl) S.lessonRec.time = tEl.value;
        if (nEl) S.lessonRec.note = nEl.value;
        /* 重渲染前先把「为什么没来」读回内存，否则老师刚选的 / 刚打的字会丢 */
        readLessonWhy();
        /* 三态循环（2026-12-06）：到课 → 缺勤 → 请假 → 到课。
         * 第一下仍是「缺勤」，保住原来只点一下的习惯；点错了再点两下回来。 */
        var recL2 = S.lessonRec;
        recL2.leave = recL2.leave || [];
        var kA = recL2.absent.indexOf(aidL);
        var kLv = recL2.leave.indexOf(aidL);
        if (kA >= 0) {                 /* 缺勤 → 请假 */
          recL2.absent.splice(kA, 1);
          recL2.leave.push(aidL);
        } else if (kLv >= 0) {         /* 请假 → 到课 */
          recL2.leave.splice(kLv, 1);
        } else {                       /* 到课 → 缺勤 */
          recL2.absent.push(aidL);
        }
      }
      renderAllModals();
      return;
    }
    if (t.closest('[data-closelesson]')) {
      S.lessonRec = null;
      renderAllModals();
      return;
    }
    if (t.closest('[data-lessonsave]')) {
      var dS = document.getElementById('lsDate'), tS = document.getElementById('lsTime'), nS = document.getElementById('lsNote');
      var nAbs = S.lessonRec ? S.lessonRec.absent.length : 0;
      var nLv = S.lessonRec ? (S.lessonRec.leave || []).length : 0;
      readLessonWhy();
      var rLs = await DB.saveLesson(S.lessonRec.classId, {
        date: dS ? dS.value : S.lessonRec.date,
        time: tS ? tS.value : S.lessonRec.time,
        absent: S.lessonRec.absent,
        leave: S.lessonRec.leave || [],
        reasons: S.lessonRec.reasons || {},
        note: nS ? nS.value : ''
      });
      if (!rLs.ok) { toast(rLs.error || '保存失败'); return; }
      S.lessonRec = null;
      renderAllModals();
      await go(S.currentHash || '#/');
      toast(rLs.updated ? '这次记录已更新'
        : ('已记一次课' +
           (nAbs || nLv ? '，缺 ' + nAbs + ' 人' + (nLv ? '、请假 ' + nLv + ' 人' : '') : '，全员到课')));
      return;
    }
    if (t.closest('[data-lessondel]')) {
      var lid = S.lessonRec && S.lessonRec.lessonId;
      if (!lid) return;
      var rDl = await DB.deleteLesson(lid);
      if (!rDl.ok) { toast(rDl.error || '删除失败'); return; }
      S.lessonRec = null;
      renderAllModals();
      await go(S.currentHash || '#/');
      toast('这次上课记录已删掉');
      return;
    }

    /* ---- 整班升学 ---- */
    var pst = t.closest('[data-promote]');
    if (pst) {
      /* 「整班升学」改为批量交接：预选当前班全部学生，走交接流程（复制到目标班，原班保留）。 */
      await openHandoff(true);
      return;
    }
    if (t.hasAttribute('data-promomode')) {
      var pmMode = t.getAttribute('data-promomode');
      var nmEl = document.getElementById('promoName'), dtEl = document.getElementById('promoDate'), toEl = document.getElementById('promoTo');
      if (S.promo) {
        if (nmEl) S.promo.newName = nmEl.value;
        if (dtEl) S.promo.newDate = dtEl.value;
        if (toEl) S.promo.toClassId = toEl.value;
        S.promo.toMode = pmMode;
      }
      renderAllModals();
      return;
    }
    if (t.closest('[data-promocancel]')) {
      S.promo = null;
      renderAllModals();
      return;
    }
    if (t.closest('[data-promosave]')) {
      var pm3 = S.promo;
      if (!pm3) return;
      var toId3 = pm3.toMode === 'exist' ? (((document.getElementById('promoTo') || {}).value) || '') : '';
      var nm3 = (((document.getElementById('promoName') || {}).value) || '').trim();
      var dt3 = (((document.getElementById('promoDate') || {}).value) || '').trim();
      if (pm3.toMode === 'exist' && !toId3) { toast('先选一个目标班'); return; }
      if (pm3.toMode === 'new' && !nm3) { toast('给新班起个名字'); return; }
      var lv3 = (((document.getElementById('promoLevel') || {}).value) || '');
      if (pm3.toMode === 'new' && !lv3) { toast('选一下新班的级别（星1 / 星2 / 星3）'); return; }
      if (pm3.toMode === 'new' && !/^\d{4}-\d{2}-\d{2}$/.test(dt3)) { toast('选一下新班的开班日期'); return; }
      var moves3 = [];
      pm3.roster.forEach(function (r) {
        var el = document.querySelector('[data-promomove="' + r.id + '"]');
        moves3.push({ studentId: r.id, action: el ? el.value : 'move' });
      });
      var rp = await DB.promoteClass(pm3.fromId, {
        toClassId: toId3 || null,
        newClass: pm3.toMode === 'new' ? { name: nm3, openDate: dt3, level: lv3, inTerm: true } : null,
        moves: moves3
      });
      if (!rp.ok) { toast(rp.error || '升学失败'); return; }
      S.promo = null;
      renderAllModals();
      await go(S.currentHash || '#/');
      toast('已升到「' + rp.toName + '」' + rp.moved + ' 人' +
            (rp.refunded ? '，退款 ' + rp.refunded + ' 人' : '') +
            (rp.postponed ? '，延期 ' + rp.postponed + ' 人' : ''));
      return;
    }

    /* ---- 班级规划带 ---- */
    /* 周视图 / 全程 尺度切换 */
    var scaleBtn = t.closest('[data-schscale]');
    if (scaleBtn) {
      S.schScale = scaleBtn.getAttribute('data-schscale') === 'term' ? 'term' : 'week';
      await renderSchedule();
      return;
    }
    /* 全程月历：‹ › 切月 / 回到本月 */
    var monthBtn = t.closest('[data-plmonth]');
    if (monthBtn) {
      var mv = parseInt(monthBtn.getAttribute('data-plmonth'), 10);
      var base = S.plMonth || DB.today().slice(0, 7);
      if (mv === 0) {
        S.plMonth = DB.today().slice(0, 7);
      } else {
        var y0 = +base.slice(0, 4), m0 = +base.slice(5, 7) + mv;
        if (m0 < 1) { m0 = 12; y0 -= 1; }
        if (m0 > 12) { m0 = 1; y0 += 1; }
        S.plMonth = y0 + '-' + (m0 < 10 ? '0' : '') + m0;
      }
      await renderSchedule();
      return;
    }
    /* 月历空格：点某天给第一个班加事项（省事入口，仍可点班名+） */
    var calCell = t.closest('[data-plcalday]');
    if (calCell && !t.closest('[data-planedit]')) {
      var clsList = await DB.listClasses();
      var openCls = clsList.filter(function (c) { return !c.closed; });
      if (openCls.length) {
        S.planEdit = { classId: openCls[0].id, isNew: true, presetDate: calCell.getAttribute('data-plcalday') };
        renderAllModals();
      }
      return;
    }
    /* 给某班加事项 */
    var addBtn = t.closest('[data-planadd]');
    if (addBtn) {
      S.planEdit = { classId: addBtn.getAttribute('data-planadd'), isNew: true };
      renderAllModals();
      return;
    }
    /* 编辑某事项 */
    var editEl = t.closest('[data-planedit]');
    if (editEl) {
      var pe = editEl.getAttribute('data-planedit').split('|');
      S.planEdit = { classId: pe[0], itemId: pe[1] };
      renderAllModals();
      return;
    }
    /* 事项编辑面板内的交互 */
    if (t.hasAttribute('data-plmask') && t === e.target) {
      S.planEdit = null; renderAllModals(); return;
    }
    if (t.closest('[data-plcancel]')) { S.planEdit = null; renderAllModals(); return; }
    if (t.closest('[data-plsave]')) {
      if (!S.planEdit) return;
      var nm = (document.getElementById('peName').value || '').trim();
      var kd = document.getElementById('peKind').value;
      var sd = document.getElementById('peStart').value;
      var edEl = document.getElementById('peEnd');
      var ed = (kd === 'consult') ? ((edEl && edEl.value) || sd) : '';
      var dn = document.getElementById('peDone').checked;
      var nt = (document.getElementById('peNote').value || '').trim();
      if (!nm) { toast('先填事项名称'); return; }
      if (!sd) { toast('先选开始日期'); return; }
      var payload = { kind: kd, name: nm, start: sd, end: ed, done: dn, note: nt };
      var pr = S.planEdit.itemId
        ? await DB.updatePlanItem(S.planEdit.classId, S.planEdit.itemId, payload)
        : await DB.addPlanItem(S.planEdit.classId, payload);
      if (!pr.ok) { toast(pr.error || '保存失败'); return; }
      S.planEdit = null;
      renderAllModals();
      await renderSchedule();
      toast('事项已保存');
      return;
    }
    if (t.closest('[data-pldel]')) {
      if (!S.planEdit || !S.planEdit.itemId) return;
      if (!window.confirm('确定删除这个事项？')) return;
      var pd = await DB.removePlanItem(S.planEdit.classId, S.planEdit.itemId);
      if (!pd.ok) { toast(pd.error || '删除失败'); return; }
      S.planEdit = null;
      renderAllModals();
      await renderSchedule();
      toast('事项已删除');
      return;
    }

    /* ---- 课表页 ---- */
    if (t.hasAttribute('data-schweek')) {
      var wn = parseInt(t.getAttribute('data-schweek'), 10);
      var baseW = DB.weekStart(DB.today());
      S.schFrom = wn === 0 ? baseW : DB.addDays(S.schFrom || baseW, wn * 7);
      await renderSchedule();
      return;
    }
    /* 周 / 列表 两种看法 */
    if (t.hasAttribute('data-schview')) {
      S.schView = t.getAttribute('data-schview') === 'list' ? 'list' : 'week';
      await renderSchedule();
      return;
    }
    /* 左栏快捷跳转：今天 / 明天 / 本周 / 下周
     * 今天 / 明天除了翻周，还要聚焦到那一天（高亮该列），否则点和「本周」看不出区别 */
    if (t.hasAttribute('data-schjump')) {
      var jv = t.getAttribute('data-schjump');
      var t0 = DB.today();
      S.schDay = '';
      if (jv === 'today') { S.schDay = t0; S.schFrom = DB.weekStart(t0); }
      else if (jv === 'tomorrow') { S.schDay = DB.addDays(t0, 1); S.schFrom = DB.weekStart(S.schDay); }
      else if (jv === 'thisweek') S.schFrom = DB.weekStart(t0);
      else S.schFrom = DB.weekStart(DB.addDays(t0, 7));
      await renderSchedule();
      return;
    }
    /* 左下角迷你日历：点某天跳到那一天所在的周 */
    if (t.hasAttribute('data-schjumpday')) {
      S.schFrom = DB.weekStart(t.getAttribute('data-schjumpday'));
      await renderSchedule();
      return;
    }
      /* closest：周视图里点的是课程块里的文字，属性在父块上 */
      /* 「+ 加临时课」：打开加临时课弹窗 */
      if (t.closest('[data-lessonadd]')) {
        var csLa = await DB.listClasses();
        var openLa = csLa.filter(function (c) { return !c.closed; });
        if (!openLa.length) { toast('先建一个班'); return; }
        S.lessonAdd = {
          classId: openLa[0].id, date: DB.today(), time: '19:00', duration: 120,
          classList: openLa.map(function (c) { return { id: c.id, name: c.name }; })
        };
        renderAllModals();
        return;
      }
      if (t.closest('[data-lessonaddcancel]')) { S.lessonAdd = null; renderAllModals(); return; }
      if (t.hasAttribute('data-lessonadddur')) {
        if (S.lessonAdd) S.lessonAdd.duration = parseInt(t.getAttribute('data-lessonadddur'), 10) || 120;
        renderAllModals();
        return;
      }
      if (t.closest('[data-lessonaddsave]')) {
        if (!S.lessonAdd) return;
        var laClsId = (document.getElementById('laClass') || {}).value || S.lessonAdd.classId;
        var laDate = (document.getElementById('laDate') || {}).value;
        var laTime = (document.getElementById('laTime') || {}).value || '19:00';
        if (!laDate) { toast('先选哪天'); return; }
        var laDur = S.lessonAdd.duration || 120;
        var rLa = await DB.setClassOverride(laClsId, laDate, {
          ruleKey: 'extra', time: laTime, duration: laDur
        });
        if (!rLa.ok) { toast(rLa.error || '加课失败'); return; }
        S.lessonAdd = null;
        renderAllModals();
        /* 跳到这一节所在的那一周，让老师立刻看到 */
        S.schFrom = DB.weekStart(laDate);
        await renderSchedule();
        toast('已在这一天加了一节临时课');
        return;
      }
      /* 点「改」按钮：编辑这一节课（只影响这一周这一天），优先级高于「记录」 */
      var ledEl = t.closest('[data-lessonedit]');
      if (ledEl) {
        var le = ledEl.getAttribute('data-lessonedit').split('|');
        var leClassId = le[0], leDate = le[1], leRuleKey = le[2] || 'extra';
        var leCls = await DB.getClass(leClassId);
        /* 回显当前这节课的时间/时长（如果已有 override 就用覆盖值，否则用规则默认） */
        var leTime = '19:00', leDur = 120, leIsOv = false;
        var ovsLe = await DB.classOverridesOf(leClassId);
        var ovLe = ovsLe[leDate + '|' + leRuleKey];
        if (ovLe && !ovLe.deleted) { leTime = ovLe.time; leDur = ovLe.duration; leIsOv = true; }
        else if (leRuleKey !== 'extra') {
          var rulesLe = DB.normSchedule(leCls && leCls.schedule);
          rulesLe.forEach(function (r) {
            if (DB.ruleFingerprint(r) === leRuleKey) { leTime = r.time; leDur = r.duration; }
          });
        }
        S.lessonEdit = {
          classId: leClassId, className: (leCls && leCls.name) || '',
          date: leDate, ruleKey: leRuleKey, time: leTime, duration: leDur,
          isOverride: leIsOv, isExtra: leRuleKey === 'extra'
        };
        renderAllModals();
        return;
      }
      /* 编辑这节课弹窗内的交互 */
      if (t.closest('[data-lessoneditcancel]')) { S.lessonEdit = null; renderAllModals(); return; }
      if (t.hasAttribute('data-editldur')) {
        if (S.lessonEdit) S.lessonEdit.duration = parseInt(t.getAttribute('data-editldur'), 10) || 120;
        renderAllModals();
        return;
      }
      if (t.closest('[data-editlsave]')) {
        if (!S.lessonEdit) return;
        var leT = (document.getElementById('leTime') || {}).value || S.lessonEdit.time;
        var leD = S.lessonEdit.duration || 120;
        var rLe = await DB.setClassOverride(S.lessonEdit.classId, S.lessonEdit.date, {
          ruleKey: S.lessonEdit.ruleKey, time: leT, duration: leD
        });
        if (!rLe.ok) { toast(rLe.error || '保存失败'); return; }
        S.lessonEdit = null;
        renderAllModals();
        await renderSchedule();
        toast('这节课已改（只影响这一周这一天）');
        return;
      }
      if (t.closest('[data-editldel]')) {
        if (!S.lessonEdit) return;
        var isExtraDel = S.lessonEdit.isExtra;
        if (!window.confirm(isExtraDel
          ? '确定删除这一天的这节临时课？'
          : '确定删掉这一周这一天的这节课吗？其它周的课不受影响。')) return;
        var rDel = await DB.setClassOverride(S.lessonEdit.classId, S.lessonEdit.date, {
          ruleKey: S.lessonEdit.ruleKey, deleted: true
        });
        if (!rDel.ok) { toast(rDel.error || '删除失败'); return; }
        S.lessonEdit = null;
        renderAllModals();
        await renderSchedule();
        toast('这一节已删（只影响这一周这一天）');
        return;
      }
      var recEl = t.closest('[data-schrec]');
      if (recEl) {
        var pr = recEl.getAttribute('data-schrec').split('|');
      var cidP = pr[0], dateP = pr[1];
      var cPr = await DB.getClass(cidP);
      var rosterPr = await DB.listStudents(cidP);
      S.lessonRec = {
        classId: cidP, className: (cPr && cPr.name) || '',
        date: dateP,
        time: (cPr && cPr.schedule) ? (DB.normSchedule(cPr.schedule)[0] || {}).time || '' : '',
        absent: [], leave: [], reasons: {}, note: '', isExisting: false,
        roster: rosterPr.map(function (x) { return { id: x.id, name: x.name }; })
      };
      var lsPr = await DB.listLessons(cidP);
      var samePr = lsPr.filter(function (x) { return x.date === dateP; })[0];
      if (samePr) {
        S.lessonRec.absent = samePr.absent.slice();
        S.lessonRec.leave = (samePr.leave || []).slice();
        /* 每人原因（2026-12-07）：老记录没有这个字段，给空对象即可 */
        S.lessonRec.reasons = JSON.parse(JSON.stringify(samePr.reasons || {}));
        S.lessonRec.note = samePr.note || '';
        S.lessonRec.time = samePr.time || S.lessonRec.time;
        S.lessonRec.isExisting = true;
        S.lessonRec.lessonId = samePr.id;
      }
      renderAllModals();
      return;
    }

    /* 周视图里点空白格：直接开排课弹层，并把这天对应的周几先勾上 */
    var slotEl = t.closest('[data-dayslot]');
    if (slotEl) {
      var dsIso = parseInt(slotEl.getAttribute('data-iso'), 10) || 1;
      var csDs = await DB.listClasses();
      S.planDraft = {
        classes: [], slots: [{ days: [dsIso], time: '19:00', duration: 120 }],
        classList: csDs.map(function (c) { return { id: c.id, name: c.name, hasSch: !!c.schedule }; })
      };
      renderAllModals();
      toast('先选班，就能给每周周' + WD_CN[dsIso % 7] + '排上课');
      return;
    }

    /* ---- 排课 ---- */
    if (t.closest('[data-schplan]')) {
      var csPl = await DB.listClasses();
      S.planDraft = {
        classes: [], slots: [{ days: [], time: '19:00', duration: 120 }],
        classList: csPl.map(function (c) { return { id: c.id, name: c.name, hasSch: !!c.schedule }; })
      };
      renderAllModals();
      return;
    }
    if (t.hasAttribute('data-schtask')) {
      var dTask = t.getAttribute('data-schtask');
      var dInp = document.getElementById('taskDate');
      var tInp = document.getElementById('taskText');
      if (dInp) dInp.value = dTask;
      if (tInp) {
        tInp.focus();
        try { tInp.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e0) { tInp.scrollIntoView(); }
      }
      toast('写一条，加到 ' + mdLabel(dTask));
      return;
    }
    if (t.hasAttribute('data-planclass')) {
      var pcid = t.getAttribute('data-planclass');
      var iC = S.planDraft.classes.indexOf(pcid);
      var wasOn = iC >= 0;
      if (wasOn) S.planDraft.classes.splice(iC, 1); else S.planDraft.classes.push(pcid);
      /* 选中第一个班时，把该班已保存的每周规则回显进时间段列表，
       * 老师能直接看到并删掉多余的行（删了保存 = 这条规则以后每周都不再出现）。
       * 只有一个班被选中时才回显，避免多班混排时把 A 班的规则塞给 B。 */
      if (!wasOn && S.planDraft.classes.length === 1) {
        var pcCls = await DB.getClass(pcid);
        var pcRules = DB.normSchedule(pcCls && pcCls.schedule);
        if (pcRules.length) {
          S.planDraft.slots = pcRules.map(function (r) {
            return { days: (r.days || []).slice(), time: r.time || '19:00', duration: r.duration || 120 };
          });
        }
      } else if (wasOn && S.planDraft.classes.length === 0) {
        /* 全取消了就回到空白初始态 */
        S.planDraft.slots = [{ days: [], time: '19:00', duration: 120 }];
      }
      renderAllModals();
      return;
    }
    /* 时间段内勾选周几：data-planslotday="slotIndex|weekday" */
    if (t.hasAttribute('data-planslotday')) {
      var pDay = t.getAttribute('data-planslotday').split('|');
      var pSi = parseInt(pDay[0], 10);
      var pWd = parseInt(pDay[1], 10);
      var pSlot = S.planDraft.slots[pSi];
      if (pSlot) {
        var iDay = pSlot.days.indexOf(pWd);
        if (iDay >= 0) pSlot.days.splice(iDay, 1); else pSlot.days.push(pWd);
        pSlot.days.sort(function (a, b) { return a - b; });
      }
      renderAllModals();
      return;
    }
    if (t.hasAttribute('data-planslotdur')) {
      var pDur = t.getAttribute('data-planslotdur').split('|');
      var pSi2 = parseInt(pDur[0], 10);
      var pVal = parseInt(pDur[1], 10) || 120;
      var pSlot2 = S.planDraft.slots[pSi2];
      if (pSlot2) pSlot2.duration = pVal;
      renderAllModals();
      return;
    }
    if (t.hasAttribute('data-planslotadd')) {
      S.planDraft.slots.push({ days: [], time: '19:00', duration: 120 });
      renderAllModals();
      return;
    }
    if (t.hasAttribute('data-planslotdel')) {
      var pSi3 = parseInt(t.getAttribute('data-planslotdel'), 10);
      if (S.planDraft.slots.length > 1) S.planDraft.slots.splice(pSi3, 1);
      renderAllModals();
      return;
    }
    if (t.closest('[data-plancancel]')) {
      S.planDraft = null;
      renderAllModals();
      return;
    }
    if (t.closest('[data-plansave]')) {
      var pdS = S.planDraft;
      if (!pdS) return;
      if (!pdS.classes.length) { toast('先选至少一个班'); return; }
      /* 收集所有时间段里填了时间的规则；某时间段一个天都没勾就跳过。
       * time 直接从 DOM 读（input type=time 的 change 不经过 click 委托），
       * 保证老师改完时间点保存能拿到最新值。 */
      var slots2 = (pdS.slots || []).map(function (s, si) {
        var timeInp = document.querySelector('[data-planslottime="' + si + '"]');
        var tm = timeInp && timeInp.value ? timeInp.value : (s.time || '19:00');
        return { days: (s.days || []).slice(), time: tm, duration: s.duration || 120 };
      });
      var hasAnyDay = slots2.some(function (s) { return s.days.length > 0; });
      if (!hasAnyDay) { toast('至少给一个时间段勾选上课的日子'); return; }
      var okN = 0, errMsg = '';
      /* 单班编辑 vs 多班共排，两种保存语义：
       *  - 只选了一个班、且回显了它原本的每周规则 → 老师是在「编辑」这个班，
       *    以弹窗里的行结果为准整体替换（删掉的行以后每周都不再出现）。
       *  - 多班一起选，或单班但原来没规则 → 「新增排课」，追加合并，不清旧。 */
      var singleEdit = pdS.classes.length === 1;
      for (var qi = 0; qi < pdS.classes.length; qi++) {
        var cid0 = pdS.classes[qi];
        var cur0 = await DB.getClass(cid0);
        var curRules = DB.normSchedule(cur0 && cur0.schedule);
        var merged;
        if (singleEdit && curRules.length) {
          /* 编辑模式：以弹窗内回显+改动的行结果为准，整体替换 */
          merged = slots2.filter(function (s) { return s.days.length > 0; })
            .map(function (s) { return { days: s.days, time: s.time, duration: s.duration }; });
        } else {
          /* 新增模式：现有规则 + 去重后追加新规则 */
          merged = curRules.slice();
          var key0 = {};
          merged.forEach(function (r) { key0[r.days.join(',') + '|' + r.time + '|' + r.duration] = 1; });
          slots2.forEach(function (s) {
            if (!s.days.length) return;
            var k = s.days.join(',') + '|' + s.time + '|' + s.duration;
            if (!key0[k]) { merged.push({ days: s.days, time: s.time, duration: s.duration }); key0[k] = 1; }
          });
        }
        var rr2 = await DB.setClassSchedule(cid0, { rules: merged });
        if (rr2.ok) okN += 1; else errMsg = rr2.error || '保存失败';
      }
      if (!okN) { toast(errMsg); return; }
      S.planDraft = null;
      renderAllModals();
      await renderSchedule();
      toast('已给 ' + okN + ' 个班排好课');
      return;
    }
    if (t.closest('[data-canceldelete]')) {
      S.delStu = null; S.delCls = null;
      renderAllModals();
      return;
    }
    if (t.closest('[data-dodelete]')) {
      if (S.delStu) {
        var goneName = S.delStu.name;
        var backCid = S.delStu.classId;
        var r1 = await DB.deleteStudent(S.delStu.id);
        S.delStu = null; S.delCls = null;
        if (!r1.ok) { toast(r1.error || '删除失败'); return; }
        await go(backCid ? '#/class/' + backCid : '#/students');
        toast('已删除「' + goneName + '」');
        return;
      }
      if (S.delCls) {
        var goneCls = S.delCls.name;
        var r2 = await DB.deleteClass(S.delCls.id);
        S.delCls = null; S.delStu = null;
        if (!r2.ok) { toast(r2.error || '删除失败'); return; }
        S.hwClass = null; S.hwDate = null; S.stuClass = null;
        await go('#/');
        toast('已删除「' + goneCls + '」及其中 ' + (r2.removedStudents || 0) + ' 个学生');
        return;
      }
      return;
    }

    if (t.closest('[data-closedata]')) {
      S.dataOpen = false; S.dataClearArm = false;
      renderAllModals();
      return;
    }
    if (t.closest('[data-closeedu]')) {
      S.eduOpen = false; S.eduConflict = null;
      renderAllModals();
      return;
    }
    if (t.closest('[data-edusyncnow]')) {
      await doEduSync();
      return;
    }
    if (t.closest('[data-educonfirm]')) {
      await confirmEduConflict();
      return;
    }
    var cfset = t.closest('[data-cfset]');
    if (cfset) {
      await toggleEduConflict(cfset);
      return;
    }
    if (t.closest('[data-armclear]')) {
      S.dataClearArm = true;
      renderAllModals();
      return;
    }
    if (t.closest('[data-doclear]')) {
      S.dataClearArm = false;
      await DB.clearAll();
      S.dataOpen = false;
      S.stuClass = null; S.hwClass = null; S.hwDate = null;
      S.month = 'all'; S.filter = 0; S.search = '';
      await go('#/');
      toast('已清空，从建班开始吧');
      return;
    }
    /* 回收站：入口已留，功能未做。明确告知删除仍是永久，别让人以为能找回。 */
    if (t.closest('[data-trashopen]')) {
      toast('回收站还没开放。现在删掉的学生和班级无法恢复，删之前先导一份备份');
      return;
    }

    /* ---- 我的模板：保存（AI 解读） / 删除 ---- */
    if (t.closest('[data-tplsave]')) {
      var tk = t.closest('[data-tplsave]').getAttribute('data-tplsave');
      var tb = document.querySelector('textarea[data-tpltxt="' + tk + '"]');
      var tval = tb ? String(tb.value || '').trim() : '';
      if (!tval) { toast('先把模板原文粘进去再保存'); return; }
      S.tplEdit = S.tplEdit || {};
      S.tplEdit[tk] = { busy: true, text: tval, note: '' };
      renderAllModals();
      var tpr = await DB.parseTemplate(tk, tval);
      if (!tpr.ok) {
        S.tplEdit[tk] = { busy: false, text: tval, note: '解读失败：' + (tpr.message || '服务不可用') + '。模板原文已保留，可稍后重试。' };
        renderAllModals();
        return;
      }
      await DB.saveMyTemplate(tk, tval, tpr.parsed);
      S.tplEdit[tk] = { busy: false, text: '', note: '' };
      toast('已记住「' + (TPL_META[tk] ? TPL_META[tk].name : tk) + '」模板，抓取时开「AI 智能核对」就能用');
      renderAllModals();
      return;
    }
    if (t.closest('[data-tpldel]')) {
      var dk = t.closest('[data-tpldel]').getAttribute('data-tpldel');
      await DB.deleteMyTemplate(dk);
      S.tplEdit = S.tplEdit || {};
      S.tplEdit[dk] = { text: '', note: '' };
      toast('已删除模板，抓取时回到默认规则');
      renderAllModals();
      return;
    }
    if (t.closest('[data-doexport]')) {
      await downloadBackup();
      S.bkStatus = await DB.backupStatus();
      renderAllModals();          /* 弹层里的"上次备份"要跟着更新 */
      return;
    }
    if (t.closest('[data-clsync]')) {
      var r5 = await DB.cloudPush();
      S.cloudState = await DB.cloudState();
      toast(r5.ok ? '已同步到云端' : ('同步失败：' + (r5.error || '未知原因')));
      renderAllModals();
      updateSyncUi();
      return;
    }
    if (t.closest('[data-armout]')) { S.cloudOutArm = true; renderAllModals(); return; }
    if (t.closest('[data-clout]')) {
      await DB.cloudSignOut();
      /* 退出登录就忘掉"记住我"，否则下次打开又自动登回去 */
      if (window.ciciForgetLogin) window.ciciForgetLogin();
      S.dataOpen = false; S.cloudOutArm = false;
      renderAllModals();
      toast('已退出登录');
      renderLogin();
      return;
    }
    if (t.closest('[data-bkbackup]')) {
      await downloadBackup();
      await renderHome();          /* 备份完提醒条要立刻消失 */
      return;
    }
    if (t.closest('[data-bksnooze]')) {
      try { localStorage.setItem('cici_bk_snooze', DB.today()); } catch (e3) {}
      await renderHome();
      return;
    }
    if (t.closest('[data-doimport]')) {
      var finp = document.createElement('input');
      finp.type = 'file';
      finp.accept = '.json,application/json';
      finp.onchange = function () {
        var f = finp.files && finp.files[0];
        if (!f) return;
        var fr = new FileReader();
        fr.onload = async function () {
          try {
            var obj = JSON.parse(fr.result);
            var ir = await DB.importAll(obj);
            if (!ir.ok) { toast(ir.error || '导入失败'); return; }
            S.dataOpen = false;
            S.stuClass = null; S.hwClass = null; S.hwDate = null;
            await go('#/');
            toast('已导入 ' + ir.classes + ' 个班、' + ir.students + ' 个学生');
          } catch (e3) { toast('这个文件读不了，确认是不是备份文件'); }
        };
        fr.readAsText(f);
      };
      finp.click();
      return;
    }

    /* ---- 接龙表导入 ---- */

    if (t.closest('[data-impopen]')) {
      S.impOpen = true; S.impText = ''; S.impPreview = null; S.impRows = []; S.impTaskCount = 1;
      S.impDate = ''; S.impOverArm = false; S.impDateExists = false; S.impDateAbsent = 0;
      S.impBeforeOpen = false; S.impOpenDate = '';
      renderImportModal();
      var ta0 = document.getElementById('impText');
      if (ta0) ta0.focus();
      return;
    }
    if (t.closest('[data-impclose]')) {
      S.impOpen = false; S.impPreview = null; S.impRows = [];
      renderImportModal();
      return;
    }

    /* ---- 从微信群拉取（本机微信） ---- */

    if (t.closest('[data-wkopen]')) {
      if (!S.wkImp || !S.wkImp.rows) S.wkImp = { open: true, hours: 24 };
      S.wkImp.open = true;
      if (!S.wkImp.classId) S.wkImp.classId = S.stuClass || 'all';
      if (!S.wkImp.status && !S.wkImp.loading) loadWkStatus();
      renderWkModal();
      return;
    }
    if (t.closest('[data-wkclose]')) {
      S.wkImp.open = false;
      renderWkModal();
      return;
    }
    if (t.closest('[data-wkrefresh]')) {
      loadWkStatus();
      return;
    }
    if (t.closest('[data-wkpull]')) {
      loadWkRows();
      return;
    }
    if (t.closest('[data-wkai]')) {
      var wk = S.wkImp;
      var needy = (wk.rows || []).filter(function (r) {
        return !r.studentId || r.hitCount === 0 || r.highCount < r.hitCount * 0.6;
      });
      if (!needy.length) { toast('识别情况都挺好，不用精修'); return; }
      if (wk.aiBusy) return;
      wk.aiBusy = true; wk.aiNote = ''; renderWkModal();
      var wstus = (wk.roster && wk.roster.length)
        ? wk.roster
        : (wk.allStudents || []).map(function (s) { return { id: s.id, name: s.name, en_name: '' }; });
      var wfl = (DB.WEEKLY_FIELDS || []).map(function (f) { return { key: f.key, label: f.label }; });
      var witems = needy.map(function (r) {
        return { id: r.msgId, senderName: r.senderName, raw: String(r.raw || '').slice(0, 3000) };
      });
      var wrr = await DB.wechatRefine('weekly', wfl, witems, wstus);
      wk.aiBusy = false;
      if (!wrr.ok) {
        wk.aiNote = '精修失败：' + (wrr.message || '');
      } else {
        var byId = {};
        (wrr.results || []).forEach(function (x) { byId[x.id] = x; });
        var fixedF = 0, fixedM = 0;
        (wk.rows || []).forEach(function (r) {
          var x = byId[r.msgId];
          if (!x) return;
          var newFields = {}, newFl = [];
          wfl.forEach(function (f) {
            var v = String((x.fields && x.fields[f.key]) || '').trim();
            if (v) { newFields[f.key] = v; newFl.push({ key: f.key, label: f.label, value: v, confidence: 'high' }); }
          });
          if (Object.keys(newFields).length > Object.keys(r.fields || {}).length) fixedF += 1;
          /* AI 对应只在原来没对应上时才采纳，老师手动指过的不动 */
          if (!r.studentId && x.studentId) {
            var wst = (wk.allStudents || []).filter(function (s) { return s.id === x.studentId; })[0];
            if (wst) {
              r.studentId = wst.id; r.studentName = wst.name; r.classId = wst.classId;
              r.taken = true; fixedM += 1;
            }
          }
          if (newFl.length) {
            r.fields = newFields; r.fieldList = newFl;
            r.hitCount = newFl.length; r.highCount = newFl.length;
            r.aiRefined = true; r.aiNote = x.note || '';
          }
        });
        wk.aiNote = '精修完：补全字段 ' + fixedF + ' 条，新对应上 ' + fixedM + ' 人';
      }
      renderWkModal();
      return;
    }
    if (t.closest('[data-wkapply]')) {
      var wrows = (S.wkImp.rows || []).filter(function (r) { return r.taken && r.studentId; });
      if (!wrows.length) { toast('没有可写入的行：要么没勾选，要么还没对应到学生'); return; }
      var wres = await DB.applyWeeklyBatch(S.wkImp.rows, S.wkImp.weekNo);
      if (!wres.ok) { toast(wres.error || '写入失败'); return; }
      S.wkImp.open = false;
      renderWkModal();
      toast('已写入 ' + wres.appliedCount + ' 条周自评' +
        (wres.movedCount ? '，' + wres.movedCount + ' 条已录过的挪到了第 ' + (S.wkImp.weekNo || '?') + ' 周' : '') +
        (wres.skippedDup ? '，跳过重复 ' + wres.skippedDup + ' 条' : '') +
        (wres.skippedEmpty ? '，跳过空表 ' + wres.skippedEmpty + ' 条' : ''));
      if (S.stuFill !== undefined || typeof renderStudents === 'function') { try { await renderStudents(); } catch (e5) {} }
      return;
    }

    /* ---- 从微信拉信息表（本机微信，跟周自评同一套路） ---- */

    if (t.closest('[data-pfopen]')) {
      if (!S.pfImp || !S.pfImp.rows) S.pfImp = { open: true, hours: 72 };
      S.pfImp.open = true;
      if (!S.pfImp.classId) S.pfImp.classId = S.stuClass || 'all';
      if (!S.pfImp.status && !S.pfImp.loading) loadPfStatus();
      renderPfModal();
      return;
    }
    /* ---- 晨讲表导入 ---- */
    if (t.closest('[data-cjopen]')) {
      S.cjOpen = true; S.cjResult = null; S.cjChecked = {}; S.cjText = '';
      renderChengjiangModal();
      var cji = document.getElementById('cjInput');
      if (cji) cji.focus();
      return;
    }
    if (t.closest('[data-cjclose]') || (t.hasAttribute && t.hasAttribute('data-mask') && !t.closest('[data-cjopen]'))) {
      S.cjOpen = false; S.cjResult = null;
      renderChengjiangModal();
      return;
    }
    if (t.closest('[data-cjdo]')) {
      if (!String(S.cjText || '').trim()) { toast('先粘贴晨讲表'); return; }
      var cjr = await DB.previewChengjiang(S.cjText);
      S.cjResult = cjr;
      S.cjChecked = {};
      cjr.rows.forEach(function (row) {
        /* 默认只勾「已对应」的（exact + name），对不上的不勾 */
        S.cjChecked[row.name] = row.confidence !== 'none' && !!String(row.chenjiang || '').trim();
      });
      renderChengjiangModal();
      if (!cjr.total) toast('没认出表格，检查一下格式');
      else if (!cjr.matchedCount) toast('没对应上任何学生，先核对姓名或先加人');
      return;
    }
    var cjChkEl = t.closest('[data-cjcheck]');
    if (cjChkEl) {
      var nm = cjChkEl.getAttribute('data-cjcheck');
      S.cjChecked[nm] = !S.cjChecked[nm];
      return;
    }
    if (t.closest('[data-cjapply]')) {
      if (!S.cjResult) return;
      var picked = S.cjResult.rows.filter(function (row) { return S.cjChecked[row.name]; });
      if (!picked.length) { toast('没有勾选任何学生'); return; }
      var cjRes = await DB.applyChengjiang(picked);
      if (!cjRes.ok) { toast(cjRes.error || '写入失败'); return; }
      S.cjOpen = false; S.cjResult = null; S.cjText = '';
      renderChengjiangModal();
      toast('已写入 ' + cjRes.applied + ' 人的晨讲' + (cjRes.skipped ? '，跳过 ' + cjRes.skipped + ' 人' : ''), null, 'ok');
      return;
    }
    if (t.closest('[data-pfclose]')) {
      S.pfImp.open = false;
      renderPfModal();
      return;
    }
    if (t.closest('[data-pfrefresh]')) {
      S.pfImp.loginUrl = ''; S.pfImp.userCode = '';
      loadPfStatus();
      return;
    }
    if (t.closest('[data-pfpull]')) {
      loadPfRows();
      return;
    }
    if (t.closest('[data-pfai]')) {
      var pf = S.pfImp;
      var pneedy = (pf.rows || []).filter(function (r) {
        return !r.studentId || r.hitCount === 0 || r.highCount < r.hitCount * 0.6;
      });
      if (!pneedy.length) { toast('识别情况都挺好，不用精修'); return; }
      if (pf.aiBusy) return;
      pf.aiBusy = true; pf.aiNote = ''; renderPfModal();
      var pstus = (pf.roster && pf.roster.length)
        ? pf.roster
        : (pf.allStudents || []).map(function (s) { return { id: s.id, name: s.name, en_name: '' }; });
      var pfl = (DB.PROFILE_FIELDS || []).map(function (f) { return { key: f.key, label: f.label }; });
      var pitems = pneedy.map(function (r) {
        return { id: r.msgId, senderName: r.senderName, raw: String(r.raw || '').slice(0, 3000) };
      });
      var prr = await DB.wechatRefine('profile', pfl, pitems, pstus);
      pf.aiBusy = false;
      if (!prr.ok) {
        pf.aiNote = '精修失败：' + (prr.message || '');
      } else {
        var pbyId = {};
        (prr.results || []).forEach(function (x) { pbyId[x.id] = x; });
        var pFixedF = 0, pFixedM = 0;
        (pf.rows || []).forEach(function (r) {
          var x = pbyId[r.msgId];
          if (!x) return;
          var newFields = {}, newFl = [];
          pfl.forEach(function (f) {
            var v = String((x.fields && x.fields[f.key]) || '').trim();
            if (v) { newFields[f.key] = v; newFl.push({ key: f.key, label: f.label, value: v, confidence: 'high' }); }
          });
          if (Object.keys(newFields).length > Object.keys(r.fields || {}).length) pFixedF += 1;
          if (!r.studentId && x.studentId) {
            var pst = (pf.allStudents || []).filter(function (s) { return s.id === x.studentId; })[0];
            if (pst) {
              r.studentId = pst.id; r.studentName = pst.name; r.classId = pst.classId;
              r.taken = true; pFixedM += 1;
            }
          }
          if (newFl.length) {
            r.fields = newFields; r.fieldList = newFl;
            r.hitCount = newFl.length; r.highCount = newFl.length;
            r.aiRefined = true; r.aiNote = x.note || '';
          }
        });
        pf.aiNote = '精修完：补全字段 ' + pFixedF + ' 条，新对应上 ' + pFixedM + ' 人';
      }
      renderPfModal();
      return;
    }
    if (t.closest('[data-pfapply]')) {
      var prows = (S.pfImp.rows || []).filter(function (r) { return r.taken && r.studentId; });
      if (!prows.length) { toast('没有可写入的行：要么没勾选，要么还没对应到学生'); return; }
      var pres = await DB.applyProfileBatch(S.pfImp.rows);
      S.pfImp.open = false;
      renderPfModal();
      if (!pres.ok) { toast(pres.error || '写入失败'); return; }
      toast('已写入 ' + pres.appliedCount + ' 份信息表' +
        (pres.skippedNoMatch ? '，跳过没对应 ' + pres.skippedNoMatch + ' 条' : ''));
      if (S.stuFill !== undefined || typeof renderStudents === 'function') { try { await renderStudents(); } catch (e5) {} }
      return;
    }

    if (t.closest('[data-wxopen]')) {
      if (!S.wxImp) S.wxImp = { open: false, hours: 48 };
      S.wxImp.open = !S.wxImp.open;
      if (S.wxImp.open && !S.wxImp.status && !S.wxImp.loading) loadWxStatus();
      renderImportModal();
      return;
    }
    if (t.closest('[data-wxrefresh]')) {
      loadWxStatus();
      renderImportModal();
      return;
    }
    var wxacc = t.closest('[data-wxacc]');
    if (wxacc) { S.wxImp.accountId = wxacc.value; S.wxImp.convs = null; S.wxImp.conv = ''; loadWxConvs(); return; }
    var wxconv = t.closest('[data-wxconv]');
    if (wxconv) { S.wxImp.conv = wxconv.value; rememberWxGroup(S.hwClass, wxconv.value); return; }
    var wxhours = t.closest('[data-wxhours]');
    if (wxhours) { S.wxImp.hours = +wxhours.value || 48; return; }
    if (t.closest('[data-wxpull]')) {
      if (!S.wxImp.accountId || !S.wxImp.conv) { toast('先选一个微信群'); return; }
      S.wxImp.loading = true; S.wxImp.error = ''; S.wxImp.note = '';
      renderImportModal();
      var wp = await DB.wechatJielongPreview(S.wxImp.accountId, S.wxImp.conv, S.wxImp.hours, S.hwClass);
      S.wxImp.loading = false;
      if (!wp.ok) {
        S.wxImp.error = wp.message || '拉取失败';
        renderImportModal();
        return;
      }
      /* 群里可能同时有好几天的表：先列出来让老师选哪天的，选定再进核对 */
      S.wxImp.pulled = true;
      S.wxImp.tables = wp.tables || [];
      S.wxImp.rawOpen = null;
      if (!S.wxImp.tables.length) {
        S.wxImp.error = wp.message || '这个时间范围里没认出接龙表，可以放宽时间范围再试，或用下面的粘贴导入。';
      }
      renderImportModal();
      if (S.wxImp.tables.length) {
        toast('认出 ' + S.wxImp.tables.length + ' 张接龙表（共 ' + wp.totalReposts + ' 条转发），先选要录入哪一天');
      }
      return;
    }
    /* 老师选定了某一天的表 → 填进核对区 */
    var wxtable = t.closest('[data-wxtable]');
    if (wxtable) {
      var tb = (S.wxImp.tables || [])[+wxtable.getAttribute('data-wxtable')];
      if (!tb || !tb.preview) return;
      var wv = tb.preview;
      S.impPreview = wv;
      S.impTaskCount = wv.taskCount > 0 ? wv.taskCount : 1;
      S.impRows = wv.entries.map(function (e) {
        return {
          tableName: e.name, studentId: e.studentId, done: e.done,
          marks: e.marks, need: e.need, extra: e.extra, dup: e.dup, reason: '',
          senderName: e.senderName || ''
        };
      });
      S.impDate = tb.date || wv.date || '';
      S.impText = tb.raw || '';
      S.impRawOpen = false; S.impAiNote = ''; S.impAiBusy = false;
      S.wxImp.open = false;
      await refreshImpDateState();
      renderImportModal();
      toast('已选 ' + (tb.date ? DB.mmdd(tb.date) : '未识别日期') + ' 的表：' + wv.entries.length + ' 人，请核对后写入');
      if (S.impAutoCheck) await runJielongAutoCheck();
      return;
    }
    /* 展开/收起某张表的原文 */
    var wxraw = t.closest('[data-wxraw]');
    if (wxraw) {
      var ri = +wxraw.getAttribute('data-wxraw');
      S.wxImp.rawOpen = (S.wxImp.rawOpen === ri) ? null : ri;
      renderImportModal();
      return;
    }

    /* 预览区：展开/收起接龙原文 */
    if (t.closest('[data-impraw]')) {
      S.impRawOpen = !S.impRawOpen;
      renderImportModal();
      return;
    }
    /* AI 复核：模型独立重抠一遍整张接龙原文，和本地解析对比报差异 */
    if (t.closest('[data-wxaicheck]')) {
      if (S.impAiBusy) return;
      var pv0 = S.impPreview;
      if (!pv0 || !pv0.entries) return;
      S.impAiBusy = true; S.impAiNote = '';
      renderImportModal();
      /* 本班花名册，供 AI 理解名字 */
      var roster0 = (await DB.listStudents(S.hwClass) || []).map(function (s) {
        return { id: s.id, name: s.name, en_name: s.en_name || '' };
      });
      var vr = await DB.wechatJielongVerify(
        S.impText || '',
        (S.impRows || []).filter(function (r) { return r.tableName; })
          .map(function (r) { return { name: r.tableName, marks: r.marks }; }),
        roster0
      );
      S.impAiBusy = false;
      if (!vr.ok || !vr.results) {
        S.impAiNote = '⚠ AI 复核没跑成：' + (vr.message || '服务不可用') + '。可以稍后再点一次，或自己对着原文核对。';
        renderImportModal();
        return;
      }
      /* 对比：AI 名单 vs 本地行。按名字包含匹配（AI 保留的原名常比本地截取的全）。 */
      var localRows = S.impRows || [];
      var miss = [], extra = [], markDiff = [];
      vr.results.forEach(function (a) {
        var nm = esc(a.name);   /* 名字来自微信原文转述，先转义再拼 HTML */
        var hit = localRows.filter(function (r) {
          return r.tableName && (r.tableName.indexOf(a.name) >= 0 || a.name.indexOf(r.tableName) >= 0);
        })[0];
        if (!hit) { miss.push(nm + (a.marks ? '（' + a.marks + ' 个）' : '')); return; }
        if ((+hit.marks || 0) !== (+a.marks || 0)) {
          markDiff.push(nm + '：本地 ' + (hit.marks || 0) + ' 个，AI 认为是 ' + a.marks + ' 个');
        }
      });
      localRows.forEach(function (r) {
        if (!r.tableName) return;
        var hit = vr.results.filter(function (a) {
          return r.tableName.indexOf(a.name) >= 0 || a.name.indexOf(r.tableName) >= 0;
        })[0];
        if (!hit) extra.push(esc(r.tableName));
      });
      if (!miss.length && !extra.length && !markDiff.length) {
        S.impAiNote = '✓ AI 独立重抠了一遍（' + vr.results.length + ' 人），和本地解析完全一致，可以放心写入。';
      } else {
        var parts = [];
        if (miss.length) parts.push('⚠ AI 从原文里看到但本地没识别到的（确认是不是漏了）：<b>' + miss.join('、') + '</b>');
        if (markDiff.length) parts.push('⚠ 表情数有出入：' + markDiff.join('；'));
        if (extra.length) parts.push('· 本地有但 AI 没看到的（多半是重名行或格式特殊）：' + extra.join('、'));
        S.impAiNote = parts.join('<br>');
      }
      renderImportModal();
      return;
    }

    if (t.closest('[data-impparse]')) {
      var txt = (S.impText || '').trim();
      if (!txt) { toast('先粘贴接龙表原文'); return; }
      var pv = await DB.previewHomeworkImport(txt, S.hwClass);      S.impPreview = pv;
      S.impTaskCount = pv.taskCount > 0 ? pv.taskCount : 1;
      S.impRows = pv.entries.map(function (e) {
        return {
          tableName: e.name,
          studentId: e.studentId,
          done: e.done,
          marks: e.marks,
          need: e.need,
          extra: e.extra,
          dup: e.dup,
          reason: ''
        };
      });
      /* 写上解析出的日期；解析不出来就留空，由老师手选（不静默回退到今天） */
      S.impDate = pv.date || '';
      S.impOverArm = false;
      await refreshImpDateState();
      renderImportModal();
      if (!pv.date) toast('没认出日期，请在「写入日期」里手动选一天');
      else if (!pv.entries.length) toast('一条名单都没认出来，检查一下格式');
      else if (!pv.taskCount) toast('没认出这次有几项作业，已按 1 项算，请在上方改一下');
      if (S.impAutoCheck) await runJielongAutoCheck();
      return;
    }
    if (t.closest('[data-impmapall]')) {
      var roster0 = (S.impPreview && S.impPreview.roster) || [];
      var used = {};
      S.impRows.forEach(function (r) { if (r.studentId) used[r.studentId] = 1; });
      var free = roster0.filter(function (st) { return !used[st.id]; });
      var k0 = 0;
      S.impRows.forEach(function (r) {
        if (r.studentId) return;
        while (k0 < free.length && used[free[k0].id]) k0++;
        if (k0 < free.length) { r.studentId = free[k0].id; used[free[k0].id] = 1; k0++; }
      });
      renderImportModal();
      toast('已按顺序对应，请核对一遍');
      return;
    }
    var impSt = t.closest('[data-impst]');
    if (impSt) {
      var si = +impSt.getAttribute('data-impst');
      if (S.impRows[si]) {
        S.impRows[si].done = !S.impRows[si].done;
        if (S.impRows[si].done) S.impRows[si].reason = '';
        renderImportModal();
      }
      return;
    }
    if (t.closest('[data-impapply]')) {
      if (!S.impRows.length) return;
      /* 只认弹层里那个日期，不再悄悄回退到当前选中日 —— 否则两张表会写到同一天互相覆盖 */
      var targetDate = S.impDate;
      if (!targetDate) { toast('先选「写入日期」再导入'); return; }
      await refreshImpDateState();
      if (S.impDateExists && !S.impOverArm) {
        S.impOverArm = true;
        renderImportModal();
        toast('这天已有记录，再点一次才会覆盖');
        return;
      }
      var res = await DB.applyHomeworkImport(
        S.hwClass, targetDate,
        S.impRows.map(function (r) {
          return { studentId: r.studentId, done: r.done, reason: r.reason, tableName: r.tableName, senderName: r.senderName || '' };
        }),
        S.impText
      );
      if (!res.ok) { toast(res.error || '导入失败'); return; }
      S.impOpen = false; S.impPreview = null; S.impRows = [];
      S.hwDate = targetDate;     /* 跳到导入的那天，让老师看到结果 */
      await renderHomework();
      toast('已导入 · 未交 ' + res.absentCount + ' 人' + (res.reasonCount ? '，' + res.reasonCount + ' 条原因' : ''));
      return;
    }

    /* ---- 作业页 ---- */
    var hwcls = t.closest('[data-hwcls]');
    if (hwcls) {
      var ncid = hwcls.getAttribute('data-hwcls');
      if (ncid !== S.hwClass) {
        S.hwClass = ncid; S.hwAbsent = {}; S.hwOnlyAbsent = false;
        /* 换班必须清掉上次选的微信群：否则会把 1011 班的群拉到 1012 班的学生上。
         * 清空后下次开导入弹层会按新班名重新认群，并从 localStorage 里取该班上次的选择。 */
        if (S.wxImp) { S.wxImp.conv = ''; S.wxImp.guessNote = ''; }
      }
      await renderHomework();
      return;
    }
    var hwday = t.closest('[data-hwday]');
    if (hwday) { S.hwDate = hwday.getAttribute('data-hwday'); await renderHomework(); return; }

    /* 翻周：以当前选中日期所在周的周一为基准前后挪 7 天 */
    var hwweek = t.closest('[data-hwweek]');
    if (hwweek) {
      var off = +hwweek.getAttribute('data-hwweek') || 0;
      if (off === 0) {
        S.hwDate = DB.today();
      } else {
        var curStart = DB.weekStart(S.hwDate || DB.today());
        var nextStart = DB.addDays(curStart, off * 7);
        if (nextStart > DB.weekStart(DB.today())) { toast('还没到那一周'); return; }
        S.hwDate = nextStart;
      }
      S.hwAbsent = {};
      await renderHomework();
      return;
    }
    if (t.closest('[data-hwtoday]')) {
      S.hwDate = DB.today();
      await renderHomework();
      return;
    }
    if (t.closest('[data-hwonly]')) { S.hwOnlyAbsent = !S.hwOnlyAbsent; await renderHomework(); return; }
    /* 热力图默认只显示未交最多的 12 人 */
    if (t.closest('[data-hwmxopen]')) { S.hwMxOpen = !S.hwMxOpen; await renderHomework(); return; }

    var hwtog = t.closest('[data-hwtoggle]');
    if (hwtog) {
      var tsid = hwtog.getAttribute('data-hwtoggle');
      var wasAbsent = !!S.hwAbsent[tsid];
      if (wasAbsent) delete S.hwAbsent[tsid]; else S.hwAbsent[tsid] = true;
      if (wasAbsent) {
        /* 改回已交，原因和「因」标记一起清掉，免得周报里冒出没交的原因 */
        if (S.hwRoster && S.hwRoster[tsid]) S.hwRoster[tsid].reason = '';
        hwtog.classList.remove('haswhy');
        hwtog.removeAttribute('title');
        DB.setHomeworkReason(S.hwClass, S.hwDate, tsid, '');
      }
      /* 只改这一格，不整页重渲染 —— 否则点一下页面就跳 */
      hwtog.classList.toggle('absent', !wasAbsent);
      var tg = hwtog.querySelector('.tg');
      if (tg) tg.textContent = wasAbsent ? '已交' : '未交';
      /* 第一下点击就把这天从「没录」变成「已录」 */
      S.hwExists = true;
      var sbox = document.getElementById('hwStatBox');
      if (sbox) sbox.className = 'hwstat rec';
      refreshHwStat(document.querySelectorAll('.hwcell').length);
      refreshWhyBox();
      await DB.saveHomeworkDay(S.hwClass, S.hwDate, hwAbsentList());
      scheduleHwRefresh();
      return;
    }

    if (t.closest('[data-hwall]')) {
      S.hwAbsent = {};
      document.querySelectorAll('.hwcell').forEach(function (c) {
        c.classList.remove('absent');
        var g = c.querySelector('.tg');
        if (g) g.textContent = '已交';
      });
      refreshHwStat(document.querySelectorAll('.hwcell').length);
      refreshWhyBox();
      await DB.saveHomeworkDay(S.hwClass, S.hwDate, []);
      toast('已标记全员已交');
      await renderHomework();
      return;
    }
    /* 「这天没作业」一键标记 / 取消。标记后这天不参与完成率统计。 */
    if (t.closest('[data-hwnone]')) {
      var on = t.closest('[data-hwnone]').getAttribute('data-hwnone') === '1';
      var cls0 = S.hwClass, date0 = S.hwDate;
      await DB.setHomeworkNone(cls0, date0, on);
      await renderHomework();
      toast(on ? '已标记这天没作业，完成率统计会跳过这天' : '已取消无作业标记，可以开始录入了');
      return;
    }

    if (t.closest('[data-hwclear]')) {
      /* 不用 confirm：预览面板 / iframe 里会被拦。改成"直接清除 + 可撤销"。 */
      if (!S.hwExists) { toast('这天本来就没有记录'); return; }
      var hwBackup = hwAbsentList();
      var hwCls = S.hwClass, hwDayDate = S.hwDate;
      await DB.clearHomeworkDay(hwCls, hwDayDate);
      S.hwAbsent = {};
      await renderHomework();
      toast('已清除，这天变回未录入', async function () {
        await DB.saveHomeworkDay(hwCls, hwDayDate, hwBackup);
        S.hwAbsent = {};
        hwBackup.forEach(function (x) { S.hwAbsent[x] = true; });
        await renderHomework();
        toast('已恢复这天的记录');
      });
      return;
    }

    if (t.closest('[data-export]')) {
      S.exportOpen = true;
      renderExportModal();
      return;
    }
    if (t.closest('[data-closeexport]')) {
      S.exportOpen = false;
      renderExportModal();
      return;
    }
    if (t.hasAttribute && t.hasAttribute('data-mask')) {
      if (S.wkImp && S.wkImp.open) { S.wkImp.open = false; renderWkModal(); return; }
      if (S.pfImp && S.pfImp.open) { S.pfImp.open = false; renderPfModal(); return; }
      if (S.impOpen) { S.impOpen = false; renderImportModal(); return; }
      if (S.exportOpen) { S.exportOpen = false; renderExportModal(); return; }
      if (S.dateEdit) { S.dateEdit = null; renderAllModals(); return; }
      if (S.schEdit) { S.schEdit = null; S.schDraft = null; renderAllModals(); return; }
      if (S.lessonRec) { S.lessonRec = null; renderAllModals(); return; }
      if (S.promo) { S.promo = null; renderAllModals(); return; }
      if (S.planDraft) { S.planDraft = null; renderAllModals(); return; }
    }
    if (t.closest('[data-expcopy]')) {
      var ta0 = document.getElementById('exText');
      if (ta0) {
        ta0.removeAttribute('readonly');
        ta0.select();
        var okCopy = false;
        try { okCopy = document.execCommand('copy'); } catch (err) { okCopy = false; }
        ta0.setAttribute('readonly', 'readonly');
        if (okCopy) { toast('已复制，直接粘到汇报表'); }
        else if (navigator.clipboard) {
          navigator.clipboard.writeText(S.exportText).then(function () { toast('已复制'); });
        } else { toast('复制失败，请手动选中文本'); }
      }
      return;
    }
    if (t.closest('[data-expcsv]')) {
      var wk = S.hwWeek;
      var rowsCsv = [['姓名', '英文名', '已交', '应完成', '完成率', '未交天数', '未交日期', '未交原因']];
      wk.perStudent.forEach(function (p) {
        var ws2 = [];
        (p.reasons || []).forEach(function (x) { if (ws2.indexOf(x.reason) < 0) ws2.push(x.reason); });
        rowsCsv.push([
          p.name, p.enName || '', p.done, p.expected,
          p.rate === null ? '' : pctNum(p.rate) + '%',
          p.absentDays.length, p.absentDays.join(' '), ws2.join('；')
        ]);
      });
      var csv = '\ufeff' + rowsCsv.map(function (r) {
        return r.map(function (c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(',');
      }).join('\r\n');
      try {
        var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        var aEl = document.createElement('a');
        aEl.href = URL.createObjectURL(blob);
        aEl.download = wk.className + '_作业周报_' + wk.weekStart + '.csv';
        document.body.appendChild(aEl);
        aEl.click();
        document.body.removeChild(aEl);
        toast('CSV 已下载');
      } catch (err2) { toast('下载被浏览器拦了，请用「复制文本」'); }
      return;
    }

    /* ---- 学生列表：筛选 / 清空搜索 ---- */
    var scls = t.closest('[data-scls]');
    if (scls) {
      var cidNew = scls.getAttribute('data-scls');
      if (cidNew !== S.stuClass) { S.stuStatus = 0; S.stuFill = 'all'; S.stuUrgent = false; }
      S.stuClass = cidNew;
      await renderStudents(true);
      return;
    }
    var sst = t.closest('[data-sst]');
    if (sst) { S.stuStatus = +sst.getAttribute('data-sst'); await renderStudents(); return; }
    var sfil = t.closest('[data-sfill]');
    if (sfil) { S.stuFill = sfil.getAttribute('data-sfill'); await renderStudents(); return; }
    if (t.closest('[data-surgent]')) { S.stuUrgent = !S.stuUrgent; await renderStudents(); return; }
    if (t.closest('[data-sclear]')) {
      S.stuSearch = '';
      var _si = document.getElementById('stuSearch');
      if (_si) _si.value = '';
      await renderStudents();
      return;
    }

    /* ---- 切 Tab ---- */
    var tb = t.closest('[data-tab]');
    if (tb) {
      S.tab = tb.getAttribute('data-tab');
      S.editingProfile = false; S.recForm = false; S.editLogId = null;
      S.weeklyForm = false; S.weeklyEditId = null; S.statusPanel = false;
      S.pasteOpen = false;
      await renderStudent(sid);
      return;
    }

    /* ---- 学生对接表 ---- */
    /* 跨老师交接：UI 口已留，功能未做。这里如实告诉老师现在怎么顶上，
     * 不要假装点了会发送。 */
    if (t.closest('[data-hoassign]')) {
      toast('跨老师交接还没开放。现在点「复制交接单」发给接手的老师即可');
      return;
    }
    if (t.closest('[data-hocopy]')) {
      var ht = await DB.handoffText(S.pfId);
      var okCopy2 = false;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(ht); okCopy2 = true;
        }
      } catch (e20) { okCopy2 = false; }
      if (!okCopy2) {
        /* iframe 里剪贴板常常被拦，退回老办法 */
        try {
          var tmp = document.createElement('textarea');
          tmp.value = ht; tmp.style.position = 'fixed'; tmp.style.left = '-9999px';
          document.body.appendChild(tmp); tmp.select();
          okCopy2 = document.execCommand('copy');
          document.body.removeChild(tmp);
        } catch (e21) { okCopy2 = false; }
      }
      toast(okCopy2 ? '交接单已复制，直接粘给下一位老师' : '复制被拦了，换个浏览器试试');
      return;
    }
    if (t.closest('[data-hok]')) {
      var hb = t.closest('[data-hok]');
      var hv2 = hb.getAttribute('data-hok');   /* '√' 或 '×' */
      /* 先把按钮点亮再存：存不进去也要有反馈，不能点了像没点 */
      var wrap2 = hb.parentNode;
      Array.prototype.forEach.call(wrap2.querySelectorAll('.okbtn'), function (b) { b.classList.remove('on'); });
      hb.classList.add('on');
      try {
        var rok = await DB.setHandoffField(S.pfId, 'practice_result', hv2);
        if (!rok || !rok.ok) throw new Error((rok && rok.error) || '保存失败');
        await loadHandoff(S.pfId);
        var hcnt2 = document.querySelector('[data-tab="handoff"] i');
        if (hcnt2) hcnt2.textContent = handoffFilled(S.handoff) + '/13';
      } catch (err2) {
        /* 没存上就把高亮退回真实状态，别骗老师 */
        toast('没存上：' + ((err2 && err2.message) || err2));
        var hbox2 = document.getElementById('hoPane');
        if (hbox2) hbox2.innerHTML = renderHandoffPane(null, S.handoff);
      }
      return;
    }
    /* ---- 周自评 ---- */
    if (t.closest('[data-addweekly]')) {
      S.weeklyForm = true; S.weeklyEditId = null; S.weeklyDraft = null;
      await renderStudent(sid);
      return;
    }
    if (t.closest('[data-cancelweekly]')) {
      S.weeklyForm = false; S.weeklyEditId = null;
      await renderStudent(sid);
      return;
    }
    if (t.closest('[data-saveweekly]')) {
      var wkF = {};
      document.querySelectorAll('[data-wk]').forEach(function (el) {
        wkF[el.getAttribute('data-wk')] = el.value;
      });
      var wasEdit = !!S.weeklyEditId;
      var rs = wasEdit
        ? await DB.updateWeekly(S.weeklyEditId, wkF)
        : await DB.addWeekly(sid, { fields: wkF });
      if (!rs.ok) { toast(rs.error || '保存失败'); return; }
      S.weeklyForm = false; S.weeklyEditId = null;
      await renderStudent(sid);
      toast(wasEdit ? '这一周已修改' : '已存为第 ' + (rs.weekNo || '') + ' 周');
      return;
    }
    var edWk = t.closest('[data-edweekly]');
    if (edWk) {
      S.weeklyForm = true; S.weeklyEditId = edWk.getAttribute('data-edweekly');
      await renderStudent(sid);
      return;
    }
    var delWk = t.closest('[data-delweekly]');
    if (delWk) {
      if (!confirm('删掉这一周的周自评？')) return;
      await DB.deleteWeekly(delWk.getAttribute('data-delweekly'));
      await renderStudent(sid);
      toast('已删除');
      return;
    }

    /* ---- 录音 / 聊天 ---- */
    /* ---- 录音 → 卡片（规则见 src/data/13-logrec.js） ---- */
    if (t.closest('[data-recai]')) {
      S.recAi = true; S.recAiRaw = ''; S.recAiBody = ''; S.recAiError = ''; S.recAiBusy = false; S.recAiMsg = '';
      S.recAiDate = DB.today();
      S.recAiTitle = recAiTitleFor();
      S.recForm = false; S.editLogId = null;
      await renderStudent(sid);
      var ra0 = document.getElementById('recAiRaw');
      if (ra0) ra0.focus();
      return;
    }
    if (t.closest('[data-recaicancel]')) {
      S.recAi = false; S.recAiRaw = ''; S.recAiBody = ''; S.recAiError = ''; S.recAiBusy = false;
      S.recAiMsg = ''; S.recAiTitle = '';
      await renderStudent(sid);
      return;
    }
    if (t.closest('[data-recaigen]')) {
      if (S.recAiBusy) return;
      var rawEl = document.getElementById('recAiRaw');
      var rawTxt = rawEl ? String(rawEl.value || '').trim() : String(S.recAiRaw || '');
      if (rawTxt.length < 30) { toast('转写太短了，至少贴几十个字进来'); return; }
      var dateEl = document.getElementById('recAiDate');
      var titleEl = document.getElementById('recAiTitle');
      S.recAiRaw = rawTxt;
      S.recAiDate = (dateEl && dateEl.value) || DB.today();
      S.recAiTitle = (titleEl && titleEl.value) || recAiTitleFor();
      S.recAiBusy = true; S.recAiError = '';
      await renderStudent(sid);

      var info1 = await logRoundInfo(sid);
      S.recAiRound = info1.round;
      var gen = await aiGenLogCard(rawTxt, {
        prev: info1.prev,
        date: S.recAiDate
      });
      S.recAiBusy = false;
      if (!gen.ok) {
        S.recAiError = gen.message || '识别失败';
        await renderStudent(sid);
        return;
      }
      S.recAiBody = gen.body;
      await renderStudent(sid);
      toast('已分析完，检查一遍再保存');
      return;
    }
    if (t.closest('[data-recaisave]')) {
      var bodyEl = document.getElementById('recAiBody');
      var bodyTxt = bodyEl ? String(bodyEl.value || '').trim() : String(S.recAiBody || '').trim();
      if (!bodyTxt) { toast('还没有内容可以保存'); return; }
      var aiSave = await DB.addRecord(sid, {
        type: 'voice',
        date: S.recAiDate || DB.today(),
        title: S.recAiTitle || recAiTitleFor(),
        body: bodyTxt
      });
      if (!aiSave.ok) { toast(aiSave.error || '保存失败'); return; }
      S.recAi = false; S.recAiRaw = ''; S.recAiBody = ''; S.recAiError = ''; S.recAiBusy = false;
      S.recAiMsg = ''; S.recAiTitle = '';
      await renderStudent(sid);
      toast('已存进录音信息表');
      return;
    }

    /* ---- 聊天记录照片 ---- */
    var logphAdd = t.closest('[data-logphadd]');
    if (logphAdd) {
      var inp = document.createElement('input');
      inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = true; inp.style.display = 'none';
      document.body.appendChild(inp);
      inp.addEventListener('change', function () {
        var files = inp.files ? Array.prototype.slice.call(inp.files) : [];
        setTimeout(function () { if (inp.parentNode) inp.parentNode.removeChild(inp); }, 600);
        if (files.length) uploadLogPhotos(files, sid);
      });
      inp.click();
      return;
    }
    var logphRetry = t.closest('[data-logphretry]');
    if (logphRetry) {
      var rti = parseInt(logphRetry.getAttribute('data-logphretry'), 10);
      var retryItem = S.logPhotos[rti];
      if (!retryItem || !retryItem._blob) { toast('这张图已不在草稿里，重新拖一次'); return; }
      var upR = await DB.todoUploadPhoto(retryItem._blob, { scope: 'chat' });
      if (upR.ok) S.logPhotos[rti] = upR.photo;
      else toast(upR.error || '还是没传上去');
      refreshLogPhotoPicker();
      return;
    }
    var logphRm = t.closest('[data-logphrm]');
    if (logphRm) {
      var ri = parseInt(logphRm.getAttribute('data-logphrm'), 10);
      if (Array.isArray(S.logPhotos) && ri >= 0 && ri < S.logPhotos.length) S.logPhotos.splice(ri, 1);
      refreshLogPhotoPicker();
      return;
    }
    var logphDel = t.closest('[data-logphdel]');
    if (logphDel) {
      var parts = logphDel.getAttribute('data-logphdel').split(':');
      var ridDel = parts[0], idxDel = parseInt(parts[1], 10);
      var recsDel = await DB.listRecords(sid);
      var recDel = recsDel.filter(function (x) { return x.id === ridDel; })[0];
      if (recDel && Array.isArray(recDel.photos) && idxDel >= 0 && idxDel < recDel.photos.length) {
        var ph = recDel.photos[idxDel];
        if (ph && ph.path && !ph.pending) {
          try { await fetch('/api/photo/delete', { method: 'DELETE', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: ph.path }) }); } catch (e) {}
        }
        recDel.photos.splice(idxDel, 1);
        await DB.updateRecord(ridDel, { photos: recDel.photos });
        await renderStudent(sid);
        toast('照片已删');
      }
      return;
    }
    var logphView = t.closest('[data-logphview]');
    if (logphView) {
      openPhotoViewer(logphView.getAttribute('data-logphview'));
      return;
    }

    var addLog = t.closest('[data-addlog]');
    if (addLog) {
      S.recForm = true; S.recFormType = addLog.getAttribute('data-addlog'); S.editLogId = null;
      S.logDraft = null; S.logMsg = ''; S.logPhotos = [];
      await renderStudent(sid);
      var lt = document.getElementById('logBody');
      if (lt) lt.focus();
      return;
    }
    if (t.closest('[data-cancellog]')) {
      S.recForm = false; S.editLogId = null; S.logDraft = null; S.logMsg = ''; S.logPhotos = [];
      await renderStudent(sid);
      return;
    }
    var saveLog = t.closest('[data-savelog]');
    if (saveLog) {
      var logData = {
        type: saveLog.getAttribute('data-savelog'),
        date: document.getElementById('logDate').value || DB.today(),
        title: document.getElementById('logTitle').value,
        body: document.getElementById('logBody').value,
        /* 只存真正传上去的（有 path），pending 占位和临时字节不进主数据 */
        photos: (Array.isArray(S.logPhotos) ? S.logPhotos : [])
          .filter(function (p) { return p && !p.pending && p.path; })
          .map(function (p) { return { path: p.path, thumb: p.thumb || '', w: p.w, h: p.h, sha: p.sha, size: p.size, at: p.at }; })
      };
      var wasEd = !!S.editLogId;
      var lr = wasEd
        ? await DB.updateRecord(S.editLogId, logData)
        : await DB.addRecord(sid, logData);
      if (!lr.ok) { toast(lr.error || '保存失败'); return; }
      S.recForm = false; S.editLogId = null; S.logDraft = null; S.logMsg = ''; S.logPhotos = [];
      await renderStudent(sid);
      toast(wasEd ? '已修改' : '已保存');
      return;
    }
    var edLog = t.closest('[data-edlog]');
    if (edLog) {
      var rid0 = edLog.getAttribute('data-edlog');
      var rec0 = (await DB.listRecords(sid)).filter(function (x) { return x.id === rid0; })[0];
      S.recForm = true;
      S.editLogId = rid0;
      S.recFormType = (rec0 && (rec0.type === 'voice' || rec0.type === 'consult')) ? 'voice' : 'chat';
      S.logPhotos = (rec0 && Array.isArray(rec0.photos)) ? JSON.parse(JSON.stringify(rec0.photos)) : [];
      await renderStudent(sid);
      return;
    }
    var delLog = t.closest('[data-dellog]');
    if (delLog) {
      if (!confirm('删掉这条记录？')) return;
      var ridDelRec = delLog.getAttribute('data-dellog');
      /* 删除联动：记录里的照片文件也删掉，别在 VPS 上留孤儿 */
      var recsDelRec = await DB.listRecords(sid);
      var recDelRec = recsDelRec.filter(function (x) { return x.id === ridDelRec; })[0];
      if (recDelRec && Array.isArray(recDelRec.photos)) {
        for (var dpi = 0; dpi < recDelRec.photos.length; dpi++) {
          var dp = recDelRec.photos[dpi];
          if (dp && dp.path && !dp.pending) {
            try { await fetch('/api/photo/delete', { method: 'DELETE', credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: dp.path }) }); } catch (e) {}
          }
        }
      }
      await DB.deleteRecord(ridDelRec);
      await renderStudent(sid);
      toast('已删除');
      return;
    }

    /* ---- 粘贴识别 ---- */
    if (t.closest('[data-pasteopen]')) {
      S.pasteMode = 'profile';
      S.pasteOpen = true; S.pasteResult = null; S.pasteChecked = {};
      S.pasteText = ''; S.pasteOverwrite = false;
      await renderStudent(sid);
      var pin = document.getElementById('pasteInput');
      if (pin) pin.focus();
      return;
    }
    if (t.closest('[data-pasteweekly]')) {
      S.pasteMode = 'weekly';
      S.pasteOpen = true; S.pasteResult = null; S.pasteChecked = {};
      S.pasteText = ''; S.pasteOverwrite = false;
      await renderStudent(sid);
      var pin2 = document.getElementById('pasteInput');
      if (pin2) pin2.focus();
      return;
    }
    if (t.closest('[data-closepaste]') || (t.hasAttribute && t.hasAttribute('data-mask'))) {
      S.pasteOpen = false; S.pasteResult = null;
      await renderStudent(sid);
      return;
    }
    if (t.closest('[data-dorec]')) {
      if (!S.pasteText.trim()) { toast('先粘贴原文'); return; }
      var isWk = S.pasteMode === 'weekly';
      var rec = isWk ? await DB.recognizeWeekly(S.pasteText) : await DB.recognizeProfile(S.pasteText);
      S.pasteResult = rec;
      S.pasteChecked = {};
      var cur0 = isWk ? null : await DB.getStudent(sid);
      rec.items.forEach(function (it) {
        if (isWk) { S.pasteChecked[it.key] = true; return; }   /* 周自评是新一轮，默认全勾 */
        var v = cur0.profile[it.key];
        var has = v !== undefined && v !== null && String(v).trim() !== '';
        S.pasteChecked[it.key] = !has;    /* 已有值的默认不勾，符合"只写空白字段" */
      });
      await renderStudent(sid);
      if (!rec.items.length) toast('一条都没认出来，原文已保留在下方');
      return;
    }
    if (t.closest('[data-applyrec]')) {
      if (!S.pasteResult) return;
      var fields = {};
      S.pasteResult.items.forEach(function (it) {
        if (S.pasteChecked[it.key]) fields[it.key] = it.value;
      });
      if (!Object.keys(fields).length) { toast('没有勾选任何字段'); return; }
      var isWk2 = S.pasteMode === 'weekly';
      if (isWk2) {
        var wr = await DB.addWeekly(sid, { fields: fields, rawText: S.pasteResult.raw });
        if (!wr.ok) { toast(wr.error || '保存失败'); return; }
        S.pasteOpen = false; S.pasteResult = null; S.pasteText = '';
        await renderStudent(sid);
        toast('已存为第 ' + (wr.weekNo || '') + ' 周 · ' + Object.keys(fields).length + ' 项');
        return;
      }
      var rr = await DB.applyRecognition(sid, fields, {
        overwrite: S.pasteOverwrite,
        rawText: S.pasteResult.raw
      });
      if (!rr.ok) { toast(rr.error || '写入失败'); return; }
      var nW = rr.written.length, nS = rr.skipped.length;
      S.pasteOpen = false; S.pasteResult = null; S.pasteText = '';
      await renderStudent(sid);
      toast('已写入 ' + nW + ' 个字段' + (nS ? '，跳过 ' + nS + ' 个已有值' : ''));
      return;
    }

    if (t.closest('[data-editpf]')) {
      S.editingProfile = !S.editingProfile;
      S.recForm = false; S.editingRecord = null; S.statusPanel = false;
      await renderStudent(sid);
      return;
    }
    if (t.closest('[data-cancelpf]')) {
      S.editingProfile = false;
      await renderStudent(sid);
      return;
    }
    if (t.closest('[data-savepf]')) {
      var patch = {};
      var bad = false;
      document.querySelectorAll('[data-fk]').forEach(function (el) {
        var k = el.getAttribute('data-fk');
        patch[k] = el.value;
        if ((k === 'name_cn' || k === 'name_en') && !String(el.value).trim()) bad = true;
      });
      if (bad) { toast('中文名不能留空'); return; }
      var r = await DB.updateProfile(sid, patch);
      if (!r.ok) { toast(r.error || '保存失败'); return; }
      S.editingProfile = false;
      await renderStudent(sid);
      toast('资料已保存');
      return;
    }
    if (t.closest('[data-status-panel]')) {
      S.statusPanel = !S.statusPanel;
      await renderStudent(sid);
      return;
    }
    var prepaidBtn = t.closest('[data-prepaid]');
    if (prepaidBtn && sid) {
      var prepaidResult = await DB.setStar3Prepaid(sid, prepaidBtn.getAttribute('data-prepaid') === '1');
      if (!prepaidResult.ok) { toast(prepaidResult.error); return; }
      await renderStudent(sid);
      toast('星三报名归属已修正，升学统计同步更新');
      return;
    }
    var setc3 = t.closest('[data-setc3]');
    if (setc3 && sid) {
      var option = setc3.getAttribute('data-setc3');
      var student = await DB.getStudent(sid);
      var selected = (student.consult3 || []).slice();
      selected = selected.indexOf(option) >= 0 ? selected.filter(function (x) { return x !== option; }) : selected.concat([option]);
      var result = await DB.setConsult3(sid, selected);
      if (!result.ok) { toast(result.error || '改不了'); return; }
      await renderStudent(sid);
      toast('三咨：' + (result.selections.join('、') || '已取消，返回二咨·父母支持'));
      return;
    }
    var setst = t.closest('[data-setst]');
    if (setst && sid) {
      var to = +setst.getAttribute('data-setst');
      var pat = '', ptm = '';
      if (to === 3 || to === 2) {
        /* 单报/连报：读取面板里已填的升学时间 */
        var ptBtn = document.querySelector('[data-promterm].on');
        ptm = ptBtn ? ptBtn.getAttribute('data-promterm') : '';
        var patEl = document.getElementById('promAt');
        pat = patEl ? patEl.value : '';
        if (!ptm && !pat) {
          /* 还没填 → 展开升学时间区，让老师先填，不写库 */
          S.promotingTo = to;
          await renderStudent(sid);
          toast('请先选「升学时间」（本学期/下学期），或填具体日期');
          return;
        }
      }
      var res = await DB.setStatus(sid, to, undefined, pat, ptm);
      if (!res.ok) { toast(res.error || '改不了'); return; }
      S.promotingTo = null;
      /* 立即生效但保持面板展开，改完点「确认改动」才收起 */
      await renderStudent(sid);
      var back = res.fromId;
      toast('已改为「' + res.toName + '」（原 ' + res.fromName + '）', async function () {
        await DB.setStatus(sid, back);
        await renderStudent(sid);
        toast('已撤销，时间线保留两条');
      });
      return;
    }
    var promTermBtn = t.closest('[data-promterm]');
    if (promTermBtn) {
      /* 点学期快捷按钮：先只切换选中态；已经是单报/连报的人顺手把归期落库，
       * 否则老师选了学期却什么都没发生（2026-12-10 已报级别改造一起修掉）。 */
      var tg = promTermBtn.getAttribute('data-promterm');
      document.querySelectorAll('[data-promterm]').forEach(function (b) {
        b.classList.toggle('on', b === promTermBtn);
      });
      if (sid) {
        var sd = await DB.getStudent(sid);
        if (sd && (sd.statusId === 2 || sd.statusId === 3)) {
          var patEl3 = document.getElementById('promAt');
          var pr = await DB.setPromotedTerm(sid, tg, patEl3 ? patEl3.value : '');
          if (pr.ok) toast('升学归期已改为 ' + pr.promotedTerm);
        }
      }
      return;
    }
    if (t.closest('[data-done]') && sid) {
      S.statusPanel = false;
      await renderStudent(sid);
      toast('改动已确认');
      return;
    }
    var setflag = t.closest('[data-setflag]');
    if (setflag && sid) {
      var fkey = setflag.getAttribute('data-setflag');
      var fval2 = setflag.getAttribute('data-val') === '1';
      var fres = await DB.setFlag(sid, fkey, fval2);
      if (!fres.ok) { toast(fres.error || '改不了'); return; }
      await renderStudent(sid);
      toast('已把「' + fres.name + '」改为' + (fval2 ? '是' : '否'), async function () {
        await DB.setFlag(sid, fkey, !fval2);
        await renderStudent(sid);
        toast('已撤销，时间线保留两条');
      });
      return;
    }
    if (t.closest('[data-addrec]')) {
      S.recForm = true; S.editingRecord = null;
      await renderStudent(sid);
      var ti = document.getElementById('recTitle');
      if (ti) ti.focus();
      return;
    }
    if (t.closest('[data-cancelrec]')) {
      S.recForm = false; S.editingRecord = null;
      await renderStudent(sid);
      return;
    }
    if (t.closest('[data-saverec]')) {
      var rr = await DB.addRecord(sid, {
        type: document.getElementById('recType').value,
        date: document.getElementById('recDate').value,
        title: document.getElementById('recTitle').value,
        body: document.getElementById('recBody').value
      });
      if (!rr.ok) { toast(rr.error || '保存失败'); return; }
      S.recForm = false;
      await renderStudent(sid);
      toast('记录已添加');
      return;
    }
    var edSave = t.closest('[data-saverec-edit]');
    if (edSave) {
      var rid = edSave.getAttribute('data-saverec-edit');
      var ur = await DB.updateRecord(rid, {
        title: document.getElementById('edTitle').value,
        body: document.getElementById('edBody').value
      });
      if (!ur.ok) { toast(ur.error || '保存失败'); return; }
      S.editingRecord = null;
      await renderStudent(sid);
      toast('记录已更新');
      return;
    }
    var edBtn = t.closest('[data-edrec]');
    if (edBtn) {
      S.editingRecord = edBtn.getAttribute('data-edrec');
      S.recForm = false;
      await renderStudent(sid);
      return;
    }
    var delBtn = t.closest('[data-delrec]');
    if (delBtn) {
      if (!confirm('删除这条跟进记录？删了就没了。')) return;
      await DB.deleteRecord(delBtn.getAttribute('data-delrec'));
      S.editingRecord = null;
      await renderStudent(sid);
      toast('记录已删除');
      return;
    }

    /* 只看重点学生 */
    var ub = t.closest('[data-urgent]');
    if (ub) {
      S.urgentOnly = !S.urgentOnly;
      S.scrollY = window.scrollY;
      await refreshRoster();
      return;
    }

    /* 状态分布筛选 */
    var f = t.closest('[data-filter]');
    if (f) {
      var id = +f.getAttribute('data-filter');
      S.filter = (S.filter === id) ? 0 : id;
      S.urgentOnly = false;
      var cid = S.currentHash.replace('#/class/', '');
      S.scrollY = window.scrollY;
      await renderClass(cid);
      return;
    }

    /* 标记筛选（市场连报 / 创客），和阶段筛选可叠加 */
    var ff = t.closest('[data-flagfilter]');
    if (ff) {
      var fk = ff.getAttribute('data-flagfilter');
      S.flagFilter = (S.flagFilter === fk) ? '' : fk;
      S.urgentOnly = false;
      var cid2 = S.currentHash.replace('#/class/', '');
      S.scrollY = window.scrollY;
      await renderClass(cid2);
      return;
    }

    /* 点「市场连报 / 创客 / 确认成长」标记：先暂存，不写库、不重排 */
    var fb = t.closest('[data-flag]');
    if (fb) {
      var fsid = fb.getAttribute('data-sid');
      var fkey = fb.getAttribute('data-flag');
      var fval = fb.getAttribute('data-val') === '1';
      var pend = await ensurePendingEdit(fsid);
      if (!pend) return;
      if (!!pend.flags[fkey] === fval) return;
      pend.flags[fkey] = fval;
      pend.ops.push({ kind: 'flag', key: fkey, val: fval });
      S.scrollY = window.scrollY;
      await refreshRoster();
      var fdef = null;
      DB.FLAGS.forEach(function (f) { if (f.key === fkey) fdef = f; });
      toast('已选「' + (fdef ? fdef.name : fkey) + '」为' + (fval ? '是' : '否') + '，点确认改动才生效');
      return;
    }

    /* 结课去向（未开班 / 已开班·星2 / 已开班·星3）：同样先暂存，确认改动才落库。
     * 点之前先把输入框里的老师姓名读一次 —— 切焦点顺序在个别浏览器上不保证，
     * 直接读值比依赖 focusout 稳。 */
    var n2b = t.closest('[data-n2st]');
    if (n2b) {
      var n2sid = n2b.getAttribute('data-sid');
      var pn2 = await ensurePendingEdit(n2sid);
      if (!pn2) return;
      var n2box = document.querySelector('[data-n2teacher="' + n2sid + '"]');
      if (n2box) setPendingNew2(pn2, { teacher: n2box.value });
      var n2to = n2b.getAttribute('data-n2st') === 'started' ? 'started' : 'none';
      var n2star = n2to === 'started' ? (n2b.getAttribute('data-n2star') || '') : '';
      if (pn2.new2.status === n2to && pn2.new2.star === n2star) return;
      /* 切到「未开班」时把星级和老师名一起清掉，免得留个孤儿名字在后面 */
      if (n2to === 'none') setPendingNew2(pn2, { teacher: '' });
      setPendingNew2(pn2, { status: n2to, star: n2star });
      S.scrollY = window.scrollY;
      await refreshRoster();
      toast('已选「' + (n2to === 'none' ? '未开班' : '已开班·' + n2star) + '」，点确认改动才生效');
      return;
    }

    /* 展开 / 收起改状态面板：有未确认改动时不许偷偷关掉（会丢改动） */
    var tg = t.closest('[data-act="toggle"]');
    if (tg) {
      var sid = tg.getAttribute('data-sid');
      if (S.pendingEdit && S.pendingEdit.ops.length) {
        toast('先确认或撤销 ' + S.pendingEdit.name + ' 的改动');
        return;
      }
      discardPendingEdit();
      S.openPanel = (S.openPanel === sid) ? null : sid;
      S.scrollY = window.scrollY;
      await refreshRoster();
      return;
    }

    /* 撤销本次：暂存的东西一律不写库，名单恢复改动前的样子 */
    var undoEdit = t.closest('[data-act="undoedit"]');
    if (undoEdit) {
      discardPendingEdit();
      S.scrollY = window.scrollY;
      await refreshRoster();
      toast('已撤销本次改动，名单恢复原样');
      return;
    }

    /* 三咨多选先暂存，确认后才保存。 */
    var c3b = t.closest('[data-c3]');
    if (c3b) {
      var c3Sid = c3b.getAttribute('data-sid');
      var choice = c3b.getAttribute('data-c3');
      var pc3 = await ensurePendingEdit(c3Sid);
      if (!pc3) return;
      pc3.consult3 = DB.normalizeConsult3(pc3.consult3.indexOf(choice) >= 0
        ? pc3.consult3.filter(function (x) { return x !== choice; }) : pc3.consult3.concat([choice]));
      pc3.statusId = DB.consult3Stage(pc3.consult3, pc3.classStar) || 4;
      /* 只保留最终的阶段操作，确保先选三咨再点退款时以最后的选择为准。 */
      pc3.ops = pc3.ops.filter(function (o) { return o.kind !== 'consult3' && o.kind !== 'status'; });
      if (pc3.consult3.length) pc3.ops.push({ kind: 'consult3', selections: pc3.consult3.slice() });
      else pc3.ops.push({ kind: 'status', to: 4 });
      S.scrollY = window.scrollY;
      await refreshRoster();
      toast('三咨：' + (pc3.consult3.join('、') || '已取消') + '，点确认改动才生效');
      return;
    }

    /* 点状态按钮：只改暂存值，名单不重排；点「确认改动」才写库并重排 */
    var st = t.closest('[data-act="set"]');
    if (st) {
      var studentId = st.getAttribute('data-sid');
      var to = +st.getAttribute('data-st');
      var pd = await ensurePendingEdit(studentId);
      if (!pd) return;
      if (pd.statusId === to) return;
      pd.statusId = to;
      pd.consult3 = [];
      pd.ops = pd.ops.filter(function (o) { return o.kind !== 'consult3' && o.kind !== 'status'; });
      pd.ops.push({ kind: 'status', to: to });
      S.scrollY = window.scrollY;
      await refreshRoster();
      var info = DB.statusById(to);
      toast('已选「' + (info ? info.name : to) + '」，点确认改动才生效');
      return;
    }

    /* 确认改动：按点击顺序写库，再放开排序让名单按新阶段移动 */
    var done = t.closest('[data-act="done"]');
    if (done) {
      var had = !!(S.pendingEdit && S.pendingEdit.ops.length);
      /* 去向不改排序：只有真动过阶段 / 标记才说「按新阶段重排」，否则老师会以为名单该动没动 */
      var hadSort = !!(S.pendingEdit && S.pendingEdit.ops.some(function (o) {
        return o.kind === 'status' || o.kind === 'consult3' || o.kind === 'flag';
      }));
      if (!(await applyPendingEdit())) return;
      S.openPanel = null;
      S.scrollY = window.scrollY;
      await refreshRoster();
      toast(hadSort ? '改动已确认，名单已按新阶段重排' : (had ? '改动已确认' : '没有改动'));
      return;
    }
  });

  /* 勾选框用 change，不用 click，避免 label 冒泡干扰 */
  document.addEventListener('change', async function (e) {
    var t = e.target;
    if (!t.hasAttribute) return;

    /* 数据弹层：改备份提醒周期 */
    if (t.hasAttribute('data-bkdays')) {
      var bd = parseInt(t.value, 10);
      await DB.setBackupReminder(bd);
      S.bkStatus = await DB.backupStatus();
      toast('提醒改成每 ' + bd + ' 天一次');
      renderAllModals();
      return;
    }

    /* 校区：输入 / 从候选项里选，失焦即存 */
    if (t.hasAttribute('data-campus')) {
      var cv = String(t.value || '').trim().slice(0, 40);
      await DB.setCampus(cv);
      toast(cv ? ('校区改成「' + cv + '」') : '已清空校区');
      return;
    }

    /* 学生交接弹层：先选校区 → 再选老师 → 最后选目标班。
     * 老师列表在打开弹层时已经全量拉过，这里只按校区过滤，避免切换时卡顿。 */
    if (t.hasAttribute('data-hocampus')) {
      S.hoCampus = String(t.value || '').trim().slice(0, 40);
      S.hoTeachers = (S.hoTeacherAll || []).filter(function (x) {
        return !S.hoCampus || String(x.campus || '') === S.hoCampus;
      });
      S.hoTeacher = ''; S.hoClasses = []; S.hoClass = '';
      renderAllModals(); return;
    }
    if (t.hasAttribute('data-hoteacher')) {
      S.hoTeacher = String(t.value || '');
      S.hoClass = '';
      var hcr = S.hoTeacher ? await DB.listHandoffClasses(S.hoTeacher) : { ok: true, items: [] };
      S.hoClasses = hcr.ok ? hcr.items : [];
      renderAllModals(); return;
    }
    if (t.hasAttribute('data-hoclassto')) {
      S.hoClass = String(t.value || '');
      return;
    }

    /* 老师姓名 */
    if (t.hasAttribute('data-tname')) {
      var tnv = String(t.value || '').trim().slice(0, 12);
      await DB.setSetting('teacherName', tnv);
      S.teacherName = tnv;
      applyTeacherName();
      toast(tnv ? '老师姓名改成「' + tnv + '」' : '已恢复默认星禾');
      await go(S.currentHash || '#/');
      return;
    }

    /* 学生对接表：文本 / 下拉（失焦才存）。不整块重绘，免得打字时丢焦点。 */
    if (t.hasAttribute('data-hofield')) {
      var hk = t.getAttribute('data-hofield');
      var hv = String(t.value || '').trim();
      try {
        var rf = await DB.setHandoffField(S.pfId, hk, hv);
        if (!rf || !rf.ok) throw new Error((rf && rf.error) || '保存失败');
      } catch (err1) {
        toast('没存上：' + ((err1 && err1.message) || err1));
        return;
      }
      await loadHandoff(S.pfId);
      if (!hv) {
        /* 清空 → 自动值该回来了，只能重绘 */
        var hbox = document.getElementById('hoPane');
        if (hbox) hbox.innerHTML = renderHandoffPane(null, S.handoff);
      } else {
        var tag = t.parentNode.querySelector('.ho-src');
        if (tag) { tag.className = 'ho-src mine'; tag.textContent = '手填'; tag.removeAttribute('title'); }
      }
      var hcnt = document.querySelector('[data-tab="handoff"] i');
      if (hcnt) hcnt.textContent = handoffFilled(S.handoff) + '/13';
      return;
    }
    /* 导入弹层：选对应学生 */
    if (t.hasAttribute('data-impsel')) {
      var ii = +t.getAttribute('data-impsel');
      if (S.impRows[ii]) {
        S.impRows[ii].studentId = t.value || null;
        t.className = t.value ? '' : 'none';
      }
      return;
    }
    if (t.hasAttribute('data-impreason')) {
      var ri = +t.getAttribute('data-impreason');
      if (S.impRows[ri]) S.impRows[ri].reason = t.value;
      return;
    }
    if (t.hasAttribute('data-pmcheck')) {
      S.pasteChecked[t.getAttribute('data-pmcheck')] = t.checked;
      var it = t.closest('.pm-item');
      if (it) it.classList.toggle('off', !t.checked);
      return;
    }
    if (t.hasAttribute('data-pmover')) {
      S.pasteOverwrite = t.checked;
      var sid2 = S.currentHash.replace('#/student/', '');
      DB.getStudent(sid2).then(function (d0) {
        if (!S.pasteResult) return;
        S.pasteResult.items.forEach(function (i2) {
          var v = d0.profile[i2.key];
          var has = v !== undefined && v !== null && String(v).trim() !== '';
          S.pasteChecked[i2.key] = t.checked ? true : !has;
        });
        renderStudent(sid2);
      });
    }
  });

  /* 导入弹层：原因边打边存到内存 */
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (!t.hasAttribute) return;
    if (t.hasAttribute('data-impreason')) {
      var ri2 = +t.getAttribute('data-impreason');
      if (S.impRows[ri2]) S.impRows[ri2].reason = t.value;
      return;
    }
    /* 课次弹层的「其他原因」（2026-12-07）：边打边记，手输优先于预设 */
    if (t.hasAttribute('data-lswhyin')) {
      var wSid2 = t.getAttribute('data-lswhyin');
      if (S.lessonRec) {
        S.lessonRec.reasons = S.lessonRec.reasons || {};
        var wv = String(t.value || '').trim();
        if (wv) S.lessonRec.reasons[wSid2] = wv;
        else delete S.lessonRec.reasons[wSid2];
        /* 手输 = 放弃预设，把那一行的选中态摘掉，别让人以为还选了「生病」 */
        var wRow2 = t.closest('[data-whyfor]');
        if (wRow2) {
          wRow2.removeAttribute('data-whyval');
          Array.prototype.forEach.call(wRow2.querySelectorAll('[data-lswhy]'), function (b) {
            b.className = 'whychip';
          });
        }
      }
      return;
    }
    /* 作业页原因框：边打边更新内存和格子标记 */
    if (t.hasAttribute('data-why')) {
      var wid = t.getAttribute('data-why');
      if (S.hwRoster && S.hwRoster[wid]) S.hwRoster[wid].reason = t.value;
      var wcell = document.querySelector('[data-hwtoggle="' + wid + '"]');
      if (wcell) {
        var hasVal = !!t.value.trim();
        wcell.classList.toggle('haswhy', hasVal);
        if (hasVal) wcell.title = t.value; else wcell.removeAttribute('title');
      }
    }
    /* 我的模板文本域：边打边记进内存，重渲染不丢字 */
    if (t.hasAttribute('data-tpltxt')) {
      var tk2 = t.getAttribute('data-tpltxt');
      S.tplEdit = S.tplEdit || {};
      S.tplEdit[tk2] = S.tplEdit[tk2] || {};
      S.tplEdit[tk2].text = t.value;
    }
    /* 结课去向的老师姓名：边打边进暂存。不重渲染、不回写输入框（回写会把光标顶到末尾，
     * 中文输入法组词也会被打断）。 */
    if (t.hasAttribute('data-n2teacher')) {
      pendingNew2Teacher(t.getAttribute('data-n2teacher'), t.value);
    }
  });

  /* 班级页名单：备注框失焦自动保存，同时把表格里的备注格原地更新（不重渲染，不打断输入） */
  document.addEventListener('focusout', function (e) {
    var t = e.target;
    if (!t.hasAttribute || !t.hasAttribute('data-notebox')) return;
    var sid = t.getAttribute('data-notebox');
    /* 面板里有未确认改动时，备注也先暂存，跟着「确认改动」一起落库 */
    if (S.pendingEdit && S.pendingEdit.sid === sid) {
      S.pendingEdit.note = t.value;
      var ptr = document.querySelector('tr[data-sid="' + sid + '"]');
      if (ptr) {
        var pcell = ptr.querySelector('.rnote');
        if (pcell) {
          pcell.textContent = t.value || '写备注…';
          pcell.classList.toggle('no-note', !t.value);
          pcell.title = t.value || '点击写备注';
        }
      }
      toast('备注已改，点确认改动才生效');
      return;
    }
    DB.setStudentNote(sid, t.value).then(function (r) {
      if (!r || !r.ok) { if (r && r.error) toast(r.error); return; }
      var tr = document.querySelector('tr[data-sid="' + sid + '"]');
      if (tr) {
        var cell = tr.querySelector('.rnote');
        if (cell) {
          cell.textContent = r.note || '写备注…';
          cell.classList.toggle('no-note', !r.note);
          cell.title = r.note || '点击写备注';
        }
      }
      toast('备注已保存');
    });
  });

  /* 原因框失焦才写库，避免每敲一个字都存一次 */
  document.addEventListener('focusout', function (e) {
    var t = e.target;
    if (!t.hasAttribute || !t.hasAttribute('data-why')) return;
    var wid2 = t.getAttribute('data-why');
    if (!S.hwClass || !S.hwDate) return;
    DB.setHomeworkReason(S.hwClass, S.hwDate, wid2, t.value);
  });

  /* 顶栏「数据」：导出 / 导入 / 清空 */
  var btnDataEl = document.getElementById('btnData');
  if (btnDataEl) {
    btnDataEl.addEventListener('click', async function () {
      var st2 = await DB.stats();
      S.dbStats = { classes: st2.classes, students: st2.students };
      S.bkStatus = await DB.backupStatus();
      S.health = await DB.storageHealth();
      S.cloudState = await DB.cloudState();
      S.dataOpen = true;
      S.dataClearArm = false;
      S.cloudOutArm = false;
      renderAllModals();
    });
  }

  /* 教务信息：打开查询窗口（查看上次同步结果），并可一键同步。
   * doEduSync = 真正调教务拉数据的动作；打开窗口只是查询，不强制同步。
   * 同步结果若带冲突（同名/新增），弹确认窗让老师拍板；无冲突直接落库。 */
  async function doEduSync() {
    if (S.eduSyncing) return;
    S.eduSyncing = true;
    var btn = document.querySelector('[data-edusyncnow]');
    if (btn) btn.textContent = '同步中…';
    var res = await DB.eduSyncAll();
    S.eduSyncing = false;
    if (!res || !res.ok) {
      toast((res && res.message) || '同步失败', null, 'err');
      renderEduModal();
      return;
    }
    /* 首次空库：eduSyncAll 内部已全量落库，直接提示 + 刷新 */
    if (res.mode === 'full') {
      toast(res.message || '已同步');
      S.eduConflict = null;
      renderEduModal();
      if (S.currentHash && S.currentHash.indexOf('#/class/') === 0) {
        renderClass(S.currentHash.replace('#/class/', ''));
      } else if (S.currentHash && S.currentHash.indexOf('#/students') === 0) {
        renderStudents(true);
      } else {
        route(S.currentHash || '#/');
      }
      return;
    }
    /* 轻同步：有冲突先弹确认窗，无冲突直接落库 */
    if (res.hasConflict) {
      S.eduConflict = {
        eduClasses: res.eduClasses,
        duplicateClasses: res.conflicts.duplicateClasses,
        duplicateStudents: res.conflicts.duplicateStudents,
        newClasses: res.conflicts.newClasses,
        newStudents: res.conflicts.newStudents
      };
      renderEduModal();
      return;
    }
    /* 无冲突：轻同步直接执行（只更新课次快照，名字没变） */
    var r2 = await DB.eduImportResolve({ mode: 'light', classActions: {}, studentActions: [], eduClasses: res.eduClasses });
    toast((r2 && r2.message) || '已同步');
    S.eduConflict = null;
    renderEduModal();
    if (S.currentHash && S.currentHash.indexOf('#/class/') === 0) {
      renderClass(S.currentHash.replace('#/class/', ''));
    } else if (S.currentHash && S.currentHash.indexOf('#/students') === 0) {
      renderStudents(true);
    }
  }

  /* 冲突确认弹窗：切换某项的「导入/跳过」 */
  async function toggleEduConflict(el) {
    var wrap = el.closest('[data-cf]');
    if (!wrap) return;
    var act = el.getAttribute('data-cfset');
    wrap.querySelectorAll('[data-cfset]').forEach(function (b) { b.classList.remove('on'); });
    el.classList.add('on');
    var cf = S.eduConflict;
    if (!cf) return;
    var kind = wrap.getAttribute('data-cf');
    var i = parseInt(wrap.getAttribute('data-i'), 10);
    if (kind === 'dc' && cf.duplicateClasses) cf.duplicateClasses[i]._action = act;
    else if (kind === 'ds' && cf.duplicateStudents) cf.duplicateStudents[i]._action = act;
    else if (kind === 'nc' && cf.newClasses) cf.newClasses[i]._action = act;
    else if (kind === 'ns' && cf.newStudents) cf.newStudents[i]._action = act;
  }

  /* 冲突确认「确认」：按老师的选择组装 decisions 并落库 */
  async function confirmEduConflict() {
    var cf = S.eduConflict;
    if (!cf) return;
    var classActions = {};
    var studentActions = [];

    /* 重复班级：导入=补 edu_class_id 锚点 + 班级级信息（不改名、不新建，拉取不覆盖老师班名）；跳过=不动 */
    (cf.duplicateClasses || []).forEach(function (d) {
      var act = d._action || 'import';
      if (act === 'skip') return;
      var ec = d.edu;
      if (ec && ec.id) {
        classActions[ec.id] = { action: 'link', localId: d.local.id, edu: ec };
      }
    });
    /* 重复学生：导入=补 edu_id 合并；跳过=不动 */
    (cf.duplicateStudents || []).forEach(function (d) {
      var act = d._action || 'import';
      if (act === 'skip') return;
      studentActions.push({ action: 'merge', localId: d.local.id, eduId: d.edu.id, classId: d.classId });
    });
    /* 新增班级 */
    (cf.newClasses || []).forEach(function (ec) {
      var act = ec._action || 'import';
      if (act === 'skip') return;
      classActions[ec.id] = { action: 'import', edu: ec };
    });
    /* 新增学生 */
    (cf.newStudents || []).forEach(function (d) {
      var act = d._action || 'import';
      if (act === 'skip') return;
      studentActions.push({ action: 'import', classId: d.classId, edu: d.edu });
    });

    var r = await DB.eduImportResolve({
      mode: 'light',
      classActions: classActions,
      studentActions: studentActions,
      eduClasses: cf.eduClasses
    });
    toast((r && r.message) || '同步完成');
    S.eduConflict = null;
    renderEduModal();
    if (S.currentHash && S.currentHash.indexOf('#/class/') === 0) {
      renderClass(S.currentHash.replace('#/class/', ''));
    } else if (S.currentHash && S.currentHash.indexOf('#/students') === 0) {
      renderStudents(true);
    }
  }

  var btnEduSyncEl = document.getElementById('btnEduSync');
  if (btnEduSyncEl) {
    btnEduSyncEl.addEventListener('click', async function () {
      /* 点「教务信息」直接同步：一步到位，不再先弹「还没同步过」的中间窗。
       * 同步后按结果自动弹确认窗（有差异）或 toast（无差异/首次导入）。 */
      S.eduOpen = true;
      renderEduModal();
      await doEduSync();
    });
  }

  /* 保留浏览器前进/后退：只在 hash 与当前渲染不一致时才重渲染，避免和 go() 重复 */
  window.addEventListener('hashchange', async function () {
    var h = location.hash || '#/';
    if (h === S.currentHash) return;
    /* 浏览器前进/后退也一样：未确认改动先落库 */
    if (S.pendingEdit && S.pendingEdit.ops.length) await applyPendingEdit();
    S.scrollY = 0; S.openPanel = null;
    S.editingProfile = false; S.recForm = false; S.editingRecord = null; S.statusPanel = false;
    route(h);
  });

