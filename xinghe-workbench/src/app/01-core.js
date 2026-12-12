(function () {
  'use strict';

  var DB = window.CiciDB;
  if (!DB) {
    document.getElementById('view').innerHTML =
      '<div class="fatal"><b>数据层没加载上。</b><br><br>' +
      '原因通常是 <code>cici-data-20261024.js</code> 和这个 HTML 不在同一个文件夹，' +
      '或者文件名被改过。<br><br>把两个文件放回同一目录后刷新即可。</div>';
    return;
  }

  var S = { month: 'all', search: '', filter: 0, flagFilter: '', urgentOnly: false, openPanel: null, scrollY: 0,
           editingProfile: false, recForm: false, editingRecord: null, statusPanel: false,
           pasteOpen: false, pasteResult: null, pasteChecked: {}, pasteOverwrite: false, pasteText: '',
           pasteMode: 'profile',
           tab: 'overview', recFormType: null, editLogId: null,
           stuSearch: '', stuClass: null, stuStatus: 0, stuFill: 'all', stuUrgent: false,
           hwClass: null, hwDate: null, hwAbsent: {}, hwOnlyAbsent: false, exportOpen: false,
           impOpen: false, impText: '', impPreview: null, impRows: [], impTaskCount: 1,
           impDate: '', impOverArm: false, impDateExists: false, impDateAbsent: 0,
           impBeforeOpen: false, impOpenDate: '',
           delStu: null, delCls: null, dateEdit: null, dateEditName: '', dateEditDate: '',
           schEdit: null, schDraft: null, lessonRec: null, promo: null, schFrom: null, planDraft: null,
           /* 出勤汇总（2026-12-07）：范围 / 只看某班 / 明细是否全展开 */
           attRange: 'week', attClass: '', attOpenAll: false, attData: null,
           schScale: 'week',   /* 排课页尺度：week=周视图 / term=全程（月历） */
           plMonth: null,      /* 全程月历显示哪个月：'YYYY-MM'，null=今天所在月 */
           planEdit: null,     /* 事项编辑面板：{classId, itemId} 或 {classId, isNew} */
           newClassOpen: false, newStuOpen: false, newStuClass: null,
           newStuMode: 'one', dataOpen: false,
           weeklyForm: false, weeklyEditId: null, weeklyDraft: null,
           handoff: null, pfId: null, teacherName: '',
           /* 课堂展示 / 升学看板 / 备课 / 提醒 / 周报（批次 1-3） */
           showClassId: null, showDate: null, showStuId: null, showTab: 'entry',
           showScope: 'all',   /* 这段点评说的是整班还是某一组 */
           recState: 'idle', recSec: 0, recMsg: '',   /* 录音：idle / rec / busy */
           aiState: '', aiMsg: '',                    /* 大模型精修状态 */
           showWall: 'week', showWallClass: null, showDraft: null,
           showBusy: false, showParsed: null,
           /* 课次/展示主题（班级+日期共用一份）和每组的「第几次考核」。
            * showMetaKey 记录这两个值属于哪个 班|日期，切班切日期时不串值。 */
           showLessonTopic: '', showAssessmentNos: {}, showMetaKey: '',
           showExportBusy: false,                     /* 反馈单批量导出进行中 */
           followBoard: true, followClass: null, followOnly: 'all', followStu: null,
           followDrawer: null,
           planKind: 'plan', planOpen: null, planDraft: null,
           /* 学生交接弹层：老师/班级目录从云端共享表读，不在代码里写死名字 */
           hoOpen: false, hoFromClass: '', hoMyClasses: [], hoStudents: [], hoSelected: {},
           hoCampus: '', hoTeacherAll: [], hoTeachers: [], hoClasses: [], hoTeacher: '', hoClass: '', hoBusy: false,
           /* 校区候选由管理员在设置里维护；读不到云端时退回 CAMPUSES 常量 */
           campusOptions: [], isAdmin: false,
           showGroupEdit: false, grpHold: null, grpMsg: '',
           remindGroup: 'today', remindData: null,
           reportRange: 'week', reportFrom: null, reportTo: null, reportData: null,
           currentHash: location.hash || '#/',
           cloudSignedIn: false,
           /* 改状态面板：点阶段 / 标记 / 备注先暂存，点「确认改动」才写库 + 重排。
            * 这样名单不会在老师手还没离开按钮时突然跳到下面去。 */
           pendingEdit: null,        /* {sid, name, pageKey, order, statusId, flags, note, origNote, ops} */
           rosterOrder: [],          /* 当前页未筛选时的完整行顺序（改状态前拍快照） */
           rosterOrderKey: '' };

  /* 要特别盯的两类：卡在转化漏斗中间，最需要主动推。
   * 班级详情页（改状态）和学生信息页（查资料）共用同一套口径。
   * 市场连报的人不算 —— 他们不进本班的转化漏斗（2026-11-27 确认）。 */
  var URGENT_IDS = [9, 6];   /* 一咨·父母不知道 / 二咨·父母不支持 */

  function isUrgentStu(x) {
    if (!x) return false;
    if (x.flags && x.flags.market_joint) return false;
    return URGENT_IDS.indexOf(+x.statusId) >= 0;
  }

  /* 阶段胶囊 / 标记小标签 / 两者拼一起（档案页、学生总表用拼的） */
  function stPill(x) {
    return '<span class="st st-' + x.statusId + '"><i class="dot"></i>' + esc(x.statusName) + '</span>';
  }
  function flagTags(f) {
    f = f || {};
    var h = '';
    if (f.market_joint) h += '<span class="fx fx-mj">市场</span>';
    if (f.maker) h += '<span class="fx fx-mk">创客</span>';
    if (f.growth_confirmed) h += '<span class="fx fx-gc">确认成长</span>';
    return h;
  }
  function stTags(x) {
    return stPill(x) + flagTags(x.flags);
  }

  /* ==================== 改状态：先暂存，确认后才写库 + 重排 ====================
   * 老做法：点一下状态就 DB.setStatus + 整表重画，老师手还没离开按钮，
   * 这行已经按新阶段跑到表格下面去了，像突然消失。
   * 现在：点击只改 S.pendingEdit，名单用暂存值显示但行序保持不动；
   * 点「确认改动」才按点击顺序写库（时间线照记），然后正常重排。 */
  function pendingOf(sid) {
    return (S.pendingEdit && S.pendingEdit.sid === sid) ? S.pendingEdit : null;
  }

  /* 暂存中的改动覆盖显示值；行序用改动前的快照锁住，直到确认才放开。 */
  function rosterWithPending(rows) {
    var p = S.pendingEdit;
    var out = (rows || []).map(function (s) {
      if (!p || p.sid !== s.id) return s;
      var v = {};
      for (var k in s) v[k] = s[k];
      var info = DB.statusById(p.statusId) || DB.statusById(9);
      v.statusId = info.id;
      v.statusKey = info.key;
      v.statusName = p.consult3.length ? '三咨·' + p.consult3.join('、') : info.name;
      v.statusShort = info.short;
      v.statusOrder = info.order;
      v.flags = p.flags;
      v.consult3 = p.consult3;
      v.promotion = DB.promotionOutcome({ current_status: p.statusId, consult3_statuses: p.consult3, market_joint: p.flags.market_joint,
        star3_prepaid: !!(s.promotion && s.promotion.prepaid) || (p.classStar === 1 && p.consult3.indexOf('连报') >= 0) }, { level: 'star' + (p.classStar + 1) });
      v.note = p.note;
      v.new2Status = p.new2.status;
      v.new2Star = p.new2.star;
      v.new2Teacher = p.new2.teacher;
      v.new2Text = DB.new2Label(p.new2.status, p.new2.star, p.new2.teacher);
      return v;
    });
    if (p && p.pageKey === (S.currentHash || '') && p.order && p.order.length) {
      var pos = {};
      p.order.forEach(function (id, i) { pos[id] = i; });
      out.sort(function (a, b) {
        var ia = pos[a.id] == null ? 1e9 : pos[a.id];
        var ib = pos[b.id] == null ? 1e9 : pos[b.id];
        return ia - ib;
      });
    }
    return out;
  }

  /* 名单提示语：有暂存改动时明确告诉老师"现在还没重排" */
  function orderHint(base) {
    var p = S.pendingEdit;
    var sortOps = p && p.ops.some(function (o) { return o.kind === 'status' || o.kind === 'consult3' || o.kind === 'flag'; });
    return sortOps ? ' · 改动未确认，名单暂不重排' : (base || '');
  }

  /* 第一次改某个学生时建暂存；已有别的学生的未确认改动就拦住，
   * 免得老师改完 A 又去点 B，A 的改动被悄悄吞掉。 */
  async function ensurePendingEdit(sid) {
    if (S.pendingEdit && S.pendingEdit.sid === sid) return S.pendingEdit;
    if (S.pendingEdit && S.pendingEdit.ops.length) {
      toast('先确认或撤销 ' + S.pendingEdit.name + ' 的改动');
      return null;
    }
    var s = await DB.getStudent(sid);
    if (!s) { toast('学生不存在'); return null; }
    /* await 期间可能已经建过暂存了（「去向」输入框第一下敲字就会建），
     * 不复检会造出两个对象、各记一半改动，先敲的名字被吞。 */
    if (S.pendingEdit && S.pendingEdit.sid === sid) return S.pendingEdit;
    var fl = {};
    for (var k in (s.flags || {})) fl[k] = s.flags[k];
    S.pendingEdit = {
      sid: sid,
      name: s.name,
      pageKey: S.currentHash || '',
      order: (S.rosterOrderKey === (S.currentHash || '') ? S.rosterOrder.slice() : []),
      statusId: s.statusId,
      consult3: (s.consult3 || []).slice(),
      classStar: s.promotion ? s.promotion.level : s.classStar,
      flags: fl,
      note: s.note || '',
      origNote: s.note || '',
      new2: { status: s.new2Status || 'none', star: s.new2Star || '', teacher: s.new2Teacher || '' },
      origNew2: { status: s.new2Status || 'none', star: s.new2Star || '', teacher: s.new2Teacher || '' },
      ops: []
    };
    return S.pendingEdit;
  }

  /* 把暂存操作按点击顺序落库。每条都走原来的 DB 方法，
   * 所以状态时间线、有效人数、云端同步的口径一点没变。 */
  async function applyPendingEdit() {
    var p = S.pendingEdit;
    if (!p) return true;
    for (var i = 0; i < p.ops.length; i++) {
      var op = p.ops[i];
      var r = null;
      if (op.kind === 'status') {
        var current = await DB.getStudent(p.sid);
        if (current.statusId !== op.to) r = await DB.setStatus(p.sid, op.to, '改状态面板确认');
      }
      else if (op.kind === 'consult3') r = await DB.setConsult3(p.sid, op.selections, { reason: '改状态面板确认' });
      else if (op.kind === 'flag') r = await DB.setFlag(p.sid, op.key, op.val, '改状态面板确认');
      else if (op.kind === 'new2') r = await DB.setNew2(p.sid, p.new2.status, p.new2.star, p.new2.teacher, '改状态面板确认');
      if (r && r.ok === false) { toast(r.error || '保存失败'); return false; }
    }
    if (p.note !== p.origNote) {
      var nr = await DB.setStudentNote(p.sid, p.note);
      if (nr && nr.ok === false) { toast(nr.error || '备注保存失败'); return false; }
    }
    S.pendingEdit = null;
    return true;
  }

  function discardPendingEdit() {
    S.pendingEdit = null;
  }

  /* 结课去向：三件套合成一条「可替换」的 op。
   * 老的状态 / 标记是每点一次 push 一条；去向带自由文本，照抄的话连点星2→星3、
   * 每敲一个字都会堆一条 op，时间线会被噪音刷满。所以固定只留一条 {kind:'new2'}，
   * 值内联在 p.new2 上；改回原样就把这条删掉。
   * 这样 ops.length 仍然是全站唯一的「有未确认改动」信号，
   * 撤销按钮、关面板拦截、orderHint 都不用改。 */
  function setPendingNew2(p, patch) {
    if (!p) return false;
    for (var k in patch) {
      if (k === 'status' || k === 'star' || k === 'teacher') p.new2[k] = patch[k];
    }
    var o = p.origNew2;
    var dirty = p.new2.status !== o.status || p.new2.star !== o.star ||
                String(p.new2.teacher || '').trim() !== String(o.teacher || '').trim();
    var idx = -1;
    for (var i = 0; i < p.ops.length; i++) if (p.ops[i].kind === 'new2') { idx = i; break; }
    if (dirty && idx < 0) p.ops.push({ kind: 'new2' });
    if (!dirty && idx >= 0) p.ops.splice(idx, 1);
    return dirty;
  }

  /* 老师姓名边打边进暂存（不重渲染，不打断输入法）。
   * 暂存对象还没建就先建 —— 否则「先填名字、再点已开班」时，
   * 点按钮那一下会用库里的空值重画面板，把刚打的字冲掉。 */
  function pendingNew2Teacher(sid, val) {
    var p = S.pendingEdit;
    if (p && p.sid === sid) { setPendingNew2(p, { teacher: String(val || '') }); return; }
    ensurePendingEdit(sid).then(function (np) {
      if (np && np.sid === sid) setPendingNew2(np, { teacher: String(val || '') });
    });
  }

  /* ==================== 学生名单表格（班级页 / 学生信息页共用） ====================
   * 两页原来是两套完全不同的排版：班级页是表格（姓名/标记/状态/备注/改状态），
   * 学生信息页原来是卡片行（姓名/班级/状态/资料/周评/最近记录）。同一批人两种长相，
   * 老师看着乱。2026-11-27 起班级页 / 学生信息页统一成这一张表，列完全一致：
   * 姓名 / 标记 / 状态 / 备注 / 资料 / 周自评 / 按钮 / 留白。
   *
   * opts.showFill    多一列「资料 1/19」
   * opts.showWeekly  多一列「周自评 N 周」
   * opts.showClass   姓名后面挂班级小标签、并按班插分组行（学生信息页「全部班级」时用）
   * 两个页面都开 showFill + showWeekly，只有 showClass 因「单班 vs 全部班级」而不同。
   */
  function rosterTableHTML(rows, opts) {
    opts = opts || {};
    rows = rosterWithPending(rows);
    var showFill = !!opts.showFill;
    var showWeekly = !!opts.showWeekly;
    /* opts.showNew2  结课去向标签 + 面板里的「去向」一行。
     *   传 true  → 整张表都显示（班级页，那一个班已经知道结没结课）
     *   传 'row' → 按每人的 s.classClosed 逐行判断（学生信息页「全部班级」，混着在课班）
     * 故意不加表格新列：roster 是 table-layout:fixed，手机端靠 nth-child(4/5/6/8) 藏列，
     * 插一列会把按钮列藏掉。所以挂在「状态」列下面当第二行。 */
    var showNew2 = opts.showNew2;
    var cols = 6 + (showFill ? 1 : 0) + (showWeekly ? 1 : 0);
    var t = '';
    /* 列顺序：姓名 → 标记（市场 / 创客）→ 状态 → 备注 → [资料] → [周自评] → 按钮 → 空白
     * 最后一列空白是故意的：把「改状态」从表格最右边往里收一截，
     * 不然按钮贴着屏幕边，鼠标总要点到边上去。 */
    t += '<table class="roster"><thead><tr>' +
         '<th style="width:186px">姓名</th><th style="width:88px">标记</th>' +
         '<th style="width:184px">状态</th><th class="notecol">备注</th>' +
         (showFill ? '<th style="width:76px" class="filcol">资料</th>' : '') +
         (showWeekly ? '<th style="width:76px" class="wkcount">周自评</th>' : '') +
         '<th style="width:92px"></th><th class="padcol" style="width:40px"></th></tr></thead><tbody>';

    if (!rows.length) {
      t += '<tr><td colspan="' + cols + '"><div class="empty">没有符合条件的学生</div></td></tr>';
    }

    var lastCls = null;
    rows.forEach(function (s) {
      if (opts.showClass && s.classId !== lastCls) {
        lastCls = s.classId;
        t += '<tr class="grp-row' + (s.classClosed ? ' closed' : '') + '"><td colspan="' + cols + '">' +
             esc(s.className || '未分班') + (s.classClosed ? '<em>已结课 · 数据保留</em>' : '') + '</td></tr>';
      }
      var open = S.openPanel === s.id;
      var urgent = isUrgentStu(s);
      var allowN2 = !!showNew2 && (showNew2 === 'row' ? !!s.classClosed : true);
      t += '<tr data-sid="' + s.id + '"' + (urgent ? ' class="urgent"' : '') + '>';
      t += '<td><div class="stu-namewrap">' +
           '<a class="rname" href="#/student/' + s.id + '" data-nav="#/student/' + s.id + '"><span class="nm">' + esc(s.name) + '</span><em>' + esc(s.enName) + '</em>' +
           (s.crossClass ? '<span class="xclass">业绩归 ' + esc(s.revenueClassName) + '</span>' : '') +
           '</a></div></td>';
      t += '<td class="fcell">' + flagTags(s.flags) + '</td>';
      t += '<td class="stcell">' + stPill(s) +
           (pendingOf(s.id) && pendingOf(s.id).ops.length
             ? '<span class="pending-tag">待确认</span>' : '') +
           (allowN2 ? '<span class="n2 n2-' + (s.new2Status || 'none') + '" title="结课去向：已开班 / 未开班">' +
             esc(s.new2Text || '未开班') + '</span>' : '') + '</td>';
      t += '<td class="notecell" data-act="toggle" data-sid="' + s.id + '" title="点击写备注"><div class="rnote' + (s.note ? '' : ' no-note') + '" title="' + esc(s.note || '点击写备注') + '">' + (s.note ? esc(s.note) : '写备注…') + '</div></td>';
      if (showFill) {
        var full = s.filled >= s.filledTotal;
        t += '<td class="filcell ' + (full ? 'full' : (s.filled < 12 ? 'low' : '')) + '" title="信息表已填 ' + s.filled + ' / ' + s.filledTotal + ' 项">' +
             '<b>' + s.filled + '</b>/' + s.filledTotal + '</td>';
      }
      if (showWeekly) {
        var wk = s.weeklyCount || 0;
        t += '<td class="wkcell' + (wk ? '' : ' zero') + '" title="已填 ' + wk + ' 周自评">' +
             (wk ? '<b>' + wk + '</b> 周' : '—') + '</td>';
      }
      t += '<td><button class="btn-edit' + (open ? ' on' : '') + '" data-act="toggle" data-sid="' + s.id + '">' + (open ? '收起' : '改状态') + '</button></td>';
      t += '<td class="padcol"></td>';
      t += '</tr>';

      if (open) {
        var fl = s.flags || {};
        t += '<tr class="panel-row"><td colspan="' + cols + '"><div class="panel">';
        DB.STAGE_GROUPS.forEach(function (g) {
          if (g.name === '三咨') {
            var selected = s.consult3 || [];
            t += '<div class="prow"><span class="plabel">三咨</span>';
            DB.CONSULT3_OPTIONS.forEach(function (x) {
              var on = selected.indexOf(x) >= 0;
              t += '<button class="fb' + (on ? ' on' : '') + '" data-c3="' + x + '" data-sid="' + s.id + '" aria-pressed="' + on + '"' +
                   ' title="' + (x === '连报' ? '在星一阶段连续报了星二和星三' : x + '（可多选）') + '">' + x + (on ? ' ✓' : '') + '</button>';
            });
            t += '</div>';
            return;
          }
          t += '<div class="prow"><span class="plabel">' + esc(g.name) + '</span>';
          DB.STATUSES.forEach(function (st) {
            if (st.group !== g.name) return;
            t += '<button class="sbtn' + (st.id === s.statusId ? ' cur' : '') + '" data-k="' + st.key + '" data-act="set" data-sid="' + s.id + '" data-st="' + st.id + '">' + esc(st.short) + '</button>';
          });
          /* 二咨专属标记（确认成长）：跟在二咨阶段按钮后面，可与父母支持 / 不支持同时存在 */
          DB.FLAGS.forEach(function (f) {
            if (f.group !== g.name) return;
            var on = !!fl[f.key];
            t += '<button class="fb' + (on ? ' on' : '') + '" data-flag="' + f.key + '" data-sid="' + s.id + '" data-val="' + (on ? '0' : '1') + '" title="' + esc(f.hint) + '">' + esc(f.name) + (on ? ' ✓' : '') + '</button>';
          });
          t += '</div>';
        });
        t += '<div class="pnote">' + esc(promotionDescription(s.promotion)) + (s.promotion && s.promotion.level === 1 ? ' · 星三归属可在学生档案的改状态面板修正' : '') + '</div>';
        t += '<div class="prow"><span class="plabel">标记</span>';
        DB.FLAGS.forEach(function (f) {
          if (f.group) return;   /* 分组标记已放进对应阶段组，别在这里重复 */
          var on = !!fl[f.key];
          t += '<button class="fb' + (on ? ' on' : '') + '" data-flag="' + f.key + '" data-sid="' + s.id + '" data-val="' + (on ? '0' : '1') + '" title="' + esc(f.hint) + '">' + esc(f.name) + (on ? ' ✓' : '') + '</button>';
        });
        t += '</div>';
        /* 结课去向：只在已结课的班出现。未开班 = 库存学生，一个班结课时默认全在库存，
         * 老师只需要把已经开班的少数几个人标出来，不用 28 个人挨个点一遍。 */
        if (allowN2) {
          var n2st = s.new2Status || 'none';
          var n2pair = function (st, star) {
            return n2st === st && (st !== 'started' || (s.new2Star || '') === star);
          };
          t += '<div class="prow"><span class="plabel">去向</span>' +
               '<button class="fb' + (n2pair('none') ? ' on' : '') + '" data-n2st="none" data-sid="' + s.id + '" title="结课后还没进星二/星三的班（库存）">未开班</button>' +
               '<button class="fb' + (n2pair('started', '星二') ? ' on' : '') + '" data-n2st="started" data-n2star="星二" data-sid="' + s.id + '">已开班·星2</button>' +
               '<button class="fb' + (n2pair('started', '星三') ? ' on' : '') + '" data-n2st="started" data-n2star="星三" data-sid="' + s.id + '">已开班·星3</button>' +
               (n2st === 'started'
                 ? '<input class="n2t" data-n2teacher="' + s.id + '" maxlength="12" placeholder="' +
                   (s.new2Star === '星三' ? '星3' : '星2') + '老师姓名" value="' + esc(s.new2Teacher || '') + '">'
                 : '') +
               '</div>';
        }
        t += '<div class="prow noteprow"><span class="plabel">备注</span>' +
             '<textarea class="pnotebox" data-notebox="' + s.id + '" rows="2" ' +
             'placeholder="沟通进展、家长态度、约的下次时间…（' +
             (pendingOf(s.id) && pendingOf(s.id).ops.length ? '点别处先暂存，确认改动才保存' : '点别处自动保存') +
             '）">' + esc(s.note || '') + '</textarea></div>';
        t += '<div class="pnote">三咨可多选；「连报」表示在星一阶段连续报了星二和星三。其他阶段单选；「确认成长」、市场连报和创客可与阶段同时存在。点「确认改动」保存并重新排序，点「撤销本次」取消改动。</div>';
        t += '<div class="pdone">' +
             (pendingOf(s.id) && pendingOf(s.id).ops.length
               ? '<button class="btn-ghost" data-act="undoedit" data-sid="' + s.id + '">撤销本次</button>' : '') +
             '<button class="btn-main" data-act="done" data-sid="' + s.id + '">确认改动</button></div>';
        t += '</div></td></tr>';
      }
    });
    t += '</tbody></table>';
    return t;
  }

  /* 改完状态 / 标记后重画当前列表：两个页面共用一套事件处理，
   * 不能写死 renderClass，否则在学生信息页点「改状态」会跳去班级页。 */
  function refreshRoster() {
    var h = S.currentHash || '';
    if (h.indexOf('#/students') === 0) return renderStudents();
    return renderClass(h.replace('#/class/', ''));
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* 锁图标：locked=true 闭合锁，false 开锁 */
  function lockSvg(locked) {
    return locked
      ? '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M5 7V5a3 3 0 0 1 6 0v2h1a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h1Zm1 0h4V5a2 2 0 1 0-4 0v2Z"/></svg>'
      : '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M5 7V5a3 3 0 0 1 6 0v2"/><rect x="3.5" y="7" width="9" height="6.5" rx="1"/></svg>';
  }
  /* 全站百分比统一口径：两位小数（73.33%）。
   * 升学率、完成率、进度都走这两个函数，别再各处 toFixed。 */
  function pctNum(v) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    return (v * 100).toFixed(2);
  }
  function pct(v) { return pctNum(v) === '—' ? '—' : pctNum(v) + '%'; }

  function promotionDescription(p) {
    if (!p) return '';
    if (p.level === 2) return '星三班不计算升学率';
    if (p.prepaid) return '星一已提前报星三 · 不计星二应升和升学人数';
    if (p.incomplete) return '仅勾选已报星三，需核对是否也已报星二';
    if (!p.eligible) return '市场连报 · 不计升学率';
    return (p.level === 0 ? '星一：' : '星二→星三：') + ({ none: '没报', single: '单报', joint: '连报' }[p.kind]);
  }
  function promotionGradeCards(m) {
    return '<div class="kpis">' +
      '<div class="kpi"><div class="k">星一升学率</div><div class="v num">' + pct(m.star1Den ? (m.star1Single + m.star1Joint) / m.star1Den : null) +
      '</div><div class="hint">（单报 ' + (m.star1Single || 0) + ' + 连报 ' + (m.star1Joint || 0) + '）/ 应升 ' + (m.star1Den || 0) + '</div></div>' +
      '<div class="kpi"><div class="k">星二→星三单报率</div><div class="v num">' + pct(m.star2Den ? m.star2Single / m.star2Den : null) +
      '</div><div class="hint">新增单报 ' + (m.star2Single || 0) + ' / 应升 ' + (m.star2Den || 0) + ' · 提前报名剔除 ' + (m.prepaid || 0) + '</div></div></div>';
  }

  /* 一节课的到课文案：全员到课 / 缺 2 人 / 请假 1 人 / 缺 2 · 假 1。
   * 三态从 2026-12-06 起：absentCount=缺勤，leaveCount=请假。
   * bOpen/bClose 给数字加粗用，各处 CSS 不同，交给调用方传。 */
  function attendText(l, bOpen, bClose) {
    if (!l || !l.recorded) return '还没记';
    var o = bOpen || '', c = bClose || '';
    var a = l.absentCount || 0, v = l.leaveCount || 0;
    if (!a && !v) return '全员到课';
    if (!v) return '缺 ' + o + a + c + ' 人';
    if (!a) return '请假 ' + o + v + c + ' 人';
    return '缺 ' + o + a + c + ' · 假 ' + o + v + c;
  }

  /* 产品名固定为「星禾·教师智能工作台」：浏览器标题和左上角招牌都只显示产品名，
   * 不跟老师姓名走。老师姓名只影响右侧问候语（「下午好，X 老师」）。 */
  var SITE_TITLE = '星禾·教师智能工作台';

  /* 老师姓名：没设就不编名字，问候语直接叫「老师」。 */
  function teacherName() { return S.teacherName || ''; }
  /* 招牌：恒定显示产品名，改了姓名也不变 */
  function brandText() {
    return SITE_TITLE;
  }
  /* 称呼：设置里已经带「老师」就不重复加 */
  function teacherLabel() {
    var n = teacherName().trim();
    if (!n) return '老师';
    return /老师$/.test(n) ? n : n + ' 老师';
  }
  function applyTeacherName() {
    var b = document.getElementById('brandName');
    if (b) b.textContent = brandText();
    document.title = SITE_TITLE;
  }

  /* 点左上角招牌直接改名字：变成输入框，回车/点别处保存，Esc 取消 */
  function startBrandEdit() {
    var box = document.getElementById('brandBtn');
    if (!box || box.querySelector('input')) return;
    var cur = teacherName();
    box.innerHTML = '<span class="dot"></span><input class="brand-input" id="brandInput" maxlength="12" ' +
                    'placeholder="老师姓名" value="' + esc(cur) + '">';
    var inp = document.getElementById('brandInput');
    if (!inp) return;
    inp.focus(); inp.select();
    var busy = false;
    var finish = async function (save) {
      if (busy) return;
      busy = true;
      var v = save ? String(inp.value || '').trim().slice(0, 12) : cur;
      if (v !== cur) {
        await DB.setSetting('teacherName', v);
        S.teacherName = v;
        toast(v ? '老师姓名：' + v : '老师姓名已清空');
      }
      box.innerHTML = '<span class="dot"></span><span id="brandName">' + esc(brandText()) + '</span>';
      document.title = SITE_TITLE;
    };
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', function () { finish(true); });
  }
  function clampPct(v) { return Math.max(0, Math.min(100, v * 100)); }
  function monthLabel(ym) {
    var p = ym.split('-');
    return (+p[1]) + ' 月';
  }
  function cutoffOf(month) {
    if (month === 'all') return DB.today();
    var cur = DB.today().slice(0, 7);
    return month === cur ? DB.today() : DB.monthEnd(month);
  }
  function monthList(classes) {
    if (!classes || !classes.length) return [];
    var opens = classes.map(function (c) { return (c.openDate || '').slice(0, 7); }).filter(Boolean).sort();
    if (!opens.length) return [];
    var start = opens[0];
    var today = DB.today().slice(0, 7);
    var out = [];
    var y = +start.split('-')[0], m = +start.split('-')[1];
    var ty = +today.split('-')[0], tm = +today.split('-')[1];
    while (y < ty || (y === ty && m <= tm)) {
      out.push(y + '-' + (m < 10 ? '0' + m : m));
      m++; if (m > 12) { m = 1; y++; }
    }
    return out;
  }

  /* 结课班级排到后面，但组内保持原来的顺序 —— 老师熟悉的班级顺序不乱动。
   * 只用于首页/学生页的班级选择，不改底层数据，也不影响统计口径。 */
  function sortClassesForPick(list) {
    var arr = (list || []).slice();
    var idx = {};
    arr.forEach(function (c, i) { idx[c.id] = i; });
    return arr.sort(function (a, b) {
      var ca = !!a.closed ? 1 : 0;
      var cb = !!b.closed ? 1 : 0;
      if (ca !== cb) return ca - cb;
      return (idx[a.id] == null ? 0 : idx[a.id]) - (idx[b.id] == null ? 0 : idx[b.id]);
    });
  }

  function toast(msg, undoFn, kind) {
    var box = document.getElementById('toasts');
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.innerHTML = '<span>' + esc(msg) + '</span>' + (undoFn ? '<button>撤销</button>' : '');
    if (undoFn) {
      el.querySelector('button').addEventListener('click', function () {
        undoFn(); el.remove();
      });
    }
    box.appendChild(el);
    setTimeout(function () { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; }, undoFn ? 6000 : 2600);
    setTimeout(function () { el.remove(); }, undoFn ? 6400 : 3000);
  }

