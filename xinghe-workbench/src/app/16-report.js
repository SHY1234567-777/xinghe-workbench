  /* ============================================================
   * 教学数据与周报（批次 3）
   * 只出两组名单：需要跟进 / 表现优秀。不列全班，避免变成点名册。
   * ============================================================ */
  async function renderReport() {
    var view = document.getElementById('view');
    if (!S.reportData) view.innerHTML = '<div class="skel"><i></i><i></i><i></i></div>';

    var to = S.reportTo || DB.today();
    var from;
    if (S.reportRange === 'month') {
      from = to.slice(0, 7) + '-01';
    } else if (S.reportRange === 'term') {
      /* 本学期：从最早的一条课堂展示算起，没有就从今天 */
      var all = await DB.listAssessments({});
      var dates = all.map(function (a) { return a.date; }).sort();
      from = dates.length ? dates[0] : to;
    } else {
      from = DB.weekStart(to);
    }
    var rep = await DB.weeklyReport({ from: from, to: to });
    S.reportData = rep;

    function fmt(v, unit) {
      if (v == null) return '—';
      return v + (unit || '');
    }
    function delta(v, unit) {
      if (v == null) return '';
      var up = v > 0;
      return '<span class="' + (up ? 'up' : (v < 0 ? 'down' : 'flat')) + '">' +
             (up ? '↑' : (v < 0 ? '↓' : '·')) + Math.abs(v) + (unit || '') + '</span>';
    }

    var h = '';
    h += '<div class="pagehead"><div class="ph-txt"><h1>教学数据与周报</h1>' +
         '<span class="ph-sub">' + esc(rep.from) + ' 至 ' + esc(rep.to) + '（截至今天）</span></div>' +
         '<div class="ph-ops"><div class="segctrl">' +
         ['week', 'month', 'term'].map(function (k) {
           var nm = { week: '本周', month: '本月', term: '本学期' }[k];
           return '<button class="' + (S.reportRange === k ? 'on' : '') + '" data-reportrange="' + k + '">' + nm + '</button>';
         }).join('') + '</div>' +
         '<button class="btn-ghost" data-reportcopy="1" style="margin-left:10px">复制文字版</button></div></div>';

    /* 指标卡 */
    h += '<div class="kpigrid">' +
         '<div class="kpi"><span>授课节数</span><b>' + rep.kpi.lessons + '</b><em>节</em>' +
         (rep.kpi.scheduled && !rep.kpi.lessons
           ? '<div class="kpi-hint">这周排了 ' + rep.kpi.scheduled + ' 节，还没记上课</div>' : '') +
         '</div>' +
         '<div class="kpi"><span>出勤率</span><b>' + fmt(rep.kpi.attendance) + '</b><em>%</em>' +
         (rep.kpi.attendance == null ? '<div class="kpi-hint">记了上课才有出勤</div>' : '') +
         '</div>' +
         '<div class="kpi"><span>作业完成率</span><b>' + fmt(rep.kpi.hwRate) + '</b><em>%</em>' + delta(rep.kpi.hwDelta, '') + '</div>' +
         '<div class="kpi"><span>课堂展示（' + (rep.kpi.showGroups || 0) + ' 组）</span>' +
         '<b>' + fmt(rep.kpi.showAvg) + '</b><em>/4</em>' + delta(rep.kpi.showDelta, '') +
         (rep.kpi.showDist
           ? '<div class="kpi-hint">A ' + rep.kpi.showDist.A + ' · B ' + rep.kpi.showDist.B +
             ' · C ' + rep.kpi.showDist.C + ' · F ' + rep.kpi.showDist.F + '</div>' : '') +
         '</div>' +
         '</div>';

    /* 需要跟进 */
    h += '<div class="rptsec"><div class="rs-h">需要跟进<b>' + rep.needFollow.length + '</b></div>';
    if (!rep.needFollow.length) {
      h += '<div class="rs-none">这段时间没有触发规则的学生</div>';
    } else {
      rep.needFollow.slice(0, 5).forEach(function (s) {
        h += '<div class="rline"><span class="rl-n">' + esc(s.name) + (s.enName ? '<em>' + esc(s.enName) + '</em>' : '') + '</span>' +
             '<span class="rl-r">' + s.reasons.map(esc).join(' · ') + '</span>' +
             '<a class="mini" href="#/student/' + s.studentId + '" data-nav="#/student/' + s.studentId + '">看学生</a></div>';
      });
      if (rep.needFollow.length > 5) {
        h += '<div class="rs-more">还有 ' + (rep.needFollow.length - 5) + ' 人，去提醒中心看全部</div>';
      }
    }
    h += '</div>';

    /* 表现优秀 */
    h += '<div class="rptsec"><div class="rs-h good">表现优秀<b>' + rep.excellent.length + '</b></div>';
    if (!rep.excellent.length) {
      h += '<div class="rs-none">这段时间还没有达到优秀线的学生</div>';
    } else {
      rep.excellent.slice(0, 5).forEach(function (s) {
        h += '<div class="rline"><span class="rl-n">' + esc(s.name) + (s.enName ? '<em>' + esc(s.enName) + '</em>' : '') + '</span>' +
             '<span class="rl-r good">' + s.reasons.map(esc).join(' · ') + '</span>' +
             '<a class="mini" href="#/student/' + s.studentId + '" data-nav="#/student/' + s.studentId + '">看学生</a></div>';
      });
      if (rep.excellent.length > 5) {
        h += '<div class="rs-more">还有 ' + (rep.excellent.length - 5) + ' 人</div>';
      }
    }
    h += '</div>';

    /* 下周要做 */
    h += '<div class="rptnext">下周要做：跟进升学 ' + rep.next.followCount + ' 人 · 补作业 ' +
         rep.next.hwCount + ' 人 · 课堂展示还差 ' + rep.next.showPending + ' 人次</div>';

    /* ================= 升学达成 =================
     * 原来是首页最大的那张卡。它是月度指标，不该占首屏，
     * 搬到这里和「这周教学怎么样」放一起看，才成完整复盘。 */
    try {
    if (!S.month) S.month = 'all';
    var cutoff = cutoffOf(S.month);
    var sem = await DB.getSemester(cutoff);
    var allCls = await DB.listClasses();
    var months = monthList(allCls);
    var gapPt = Math.abs(sem.gapRate || 0) * 100;

    h += '<div class="sec-head" style="margin-top:26px"><h2>升学达成</h2>' +
         '<span class="note">' + (S.month === 'all'
           ? '当前实时口径 · 分母开班时锁定，不随退款 / 延期变化'
           : monthLabel(S.month) + ' 快照（目标升学率与升学页共用，当前进度按这个月算）') + '</span></div>';

    h += '<div class="monthbar"><span class="lbl">口径</span>' +
         '<button class="pill' + (S.month === 'all' ? ' on' : '') + '" data-month="all">全部</button>' +
         months.map(function (ym) {
           return '<button class="pill' + (S.month === ym ? ' on' : '') + '" data-month="' + ym + '">' + monthLabel(ym) + '</button>';
         }).join('') +
         '<span class="cfg">目标升学率 <input id="targetRate" type="number" min="0" max="100" step="1" value="' +
         (sem.hasTarget ? Math.round(sem.targetRate * 100) : '') + '">%</span></div>';

    if (sem.hasTarget) {
      h += '<div class="ptarget"><div class="pt-txt">本学期目标 <b>' + pct(sem.targetRate) + '</b>，当前 <b>' + pct(sem.rate) + '</b>' +
           (sem.met
             ? '，已达标 · 超出 <b>' + gapPt.toFixed(2) + '</b> 个百分点（目标需 ' + sem.targetCount + ' 人）'
             : '，还差 <b>' + sem.gapCount + '</b> 人（' + gapPt.toFixed(2) + ' 个百分点 · 目标需 ' + sem.targetCount + ' 人）') + '</div>' +
           '<div class="pt-bar"><i style="width:' + Math.min(100, Math.round(sem.progress * 100)) + '%"></i></div></div>';
    } else {
      h += '<div class="ptarget"><div class="pt-txt">还没设目标。在上面的「目标升学率」填一个数，这里就会算还差多少。</div></div>';
    }

    h += '<div class="kpis">';
    h += '<div class="kpi den"><div class="k">有效人数</div><div class="v num">' + sem.den + '</div></div>';
    h += '<div class="kpi"><div class="k">升学率</div><div class="v num">' + pct(sem.rate) + '</div></div>';
    h += '<div class="kpi"><div class="k">已升学</div><div class="v num">' + sem.enrolled + '</div></div>';
    h += '<div class="kpi"><div class="k">单报 / 连报</div><div class="v num">' + sem.single + ' / ' + sem.joint + '</div></div>';
    h += '<div class="kpi"><div class="k">退款</div><div class="v num">' + sem.refund + '</div></div>';
    h += '<div class="kpi"><div class="k">延期</div><div class="v num">' + sem.postpone + '</div></div>';
    h += '</div>';

    h += '<div class="termsw"><span class="lbl">本学期统计范围</span>';
    allCls.forEach(function (c) {
      h += '<button class="sw' + (c.inTerm ? ' on' : '') + '" data-term="' + c.id + '"><i></i>' + esc(c.name) + '</button>';
    });
    h += '<span>· 点一下切换是否计入学期总率</span></div>';
    } catch (eSem) {
      /* 升学块单独兜底：它挂了不该把上面的教学数据一起拖黑 */
      h += '<div class="ptarget"><div class="pt-txt">升学数据暂时读不出来（' +
           esc(eSem && eSem.message ? eSem.message : String(eSem)) + '）。上面的教学数据不受影响。</div></div>';
    }

    view.innerHTML = h;
    renderAllModals();

    var trInp = document.getElementById('targetRate');
    if (trInp) {
      trInp.addEventListener('change', async function (e) {
        /* 输入按百分数理解：填 70 就是 70% */
        var v = Math.max(0, Math.min(100, +e.target.value || 0));
        await DB.setSetting('targetRate', v / 100);
        await renderReport();
      });
    }
  }

  async function renderPromo() {
    var classes = await DB.listClasses();
    var sum = await DB.getSemester();
    var h = '';

    if (!classes.length) {
      document.getElementById('view').innerHTML = emptyState({
        icon: '↑',
        title: '还没有班级',
        desc: '先建一个班，升学数据会在这里自动汇总。',
        btns: '<button class="btn-primary" data-newclass="1">新建班级</button>'
      });
      S.dbStats = { classes: 0, students: 0 };
      renderAllModals();
      return;
    }

    /* 标题和「列表/看板」切换都交给顶上的二级 tab，这里只留一行汇总 */
    h += '<div class="pagehead"><div class="ph-txt">' +
         '<span class="ph-sub" style="margin-top:0">' + sum.classes + ' 个班 · 有效 ' + sum.den + ' 人 · 已升 ' + sum.enrolled + ' 人</span></div></div>';

    /* 目标输入直接放在这张卡里：老师不用跑到「复盘」页找设置入口。
     * 和复盘共用 db.settings.targetRate，两边改任意一边都同步。 */
    h += '<div class="ptarget"><div class="pt-top"><div class="pt-txt">';
    if (sum.hasTarget) {
      h += '本学期目标升学率 <b>' + pct(sum.targetRate) + '</b>，当前 <b>' + pct(sum.rate) + '</b>' +
           (sum.met
             ? '，已达标 · 超出 <b>' + (Math.abs(sum.gapRate) * 100).toFixed(2) + '</b> 个百分点（目标需 ' + sum.targetCount + ' 人）'
             : '，还差 <b>' + sum.gapCount + '</b> 人（' + (Math.abs(sum.gapRate) * 100).toFixed(2) + ' 个百分点 · 目标需 ' + sum.targetCount + ' 人）');
    } else {
      h += '还没设目标升学率。在右边填一个数，这里就会算出还差几人。';
    }
    h += '</div><span class="cfg">目标升学率 <input id="promoTargetRate" type="number" min="0" max="100" step="1" value="' +
         (sum.hasTarget ? Math.round(sum.targetRate * 100) : '') + '" placeholder="如 75">%</span></div>';
    if (sum.hasTarget) {
      h += '<div class="pt-bar"><i style="width:' + Math.min(100, Math.round(sum.progress * 100)) + '%"></i></div>';
    }
    h += '</div>';

    h += '<div class="kpis">';
    h += '<div class="kpi den"><div class="k">有效人数</div><div class="v num">' + sum.den + '</div></div>';
    h += '<div class="kpi"><div class="k">升学率</div><div class="v num">' + pct(sum.rate) + '</div></div>';
    h += '<div class="kpi"><div class="k">已升学</div><div class="v num">' + sum.enrolled + '</div></div>';
    h += '<div class="kpi"><div class="k">单报</div><div class="v num">' + sum.single + '</div></div>';
    h += '<div class="kpi"><div class="k">连报</div><div class="v num">' + sum.joint + '</div></div>';
    h += '<div class="kpi"><div class="k">退款</div><div class="v num">' + sum.refund + '</div></div>';
    h += '</div>';

    h += '<div class="plist">';
    classes.forEach(function (m) {
      h += '<div class="pcard" data-nav="#/class/' + m.id + '">';
      h += '<div class="pc-top"><b>' + esc(m.name) + '</b>' +
           '<span class="muted small num">' + String(m.openDate || '').replace(/-/g, '/') + ' 开班</span>' +
           '<span class="sp"></span>' +
           '<span class="pc-rate num">' + pct(m.rate) + '</span></div>';
      h += '<div class="pc-den">有效 <b>' + m.den + '</b> / 总 ' + m.total + ' 人 · 已升 <b>' + m.enrolled + '</b> 人</div>';
      /* 人数构成：六个格子铺两行太散，压成一行 */
      h += '<div class="pc-inline">' +
           '<span>单报 <b class="num">' + m.single + '</b></span>' +
           '<span>连报 <b class="num">' + m.joint + '</b></span>' +
           '<span>市场连报 <b class="num">' + m.marketJoint + '</b></span>' +
           '<span>退款 <b class="num">' + m.refund + '</b></span>' +
           '<span>延期 <b class="num">' + m.postpone + '</b></span>' +
           '</div>';
      h += '</div>';
    });
    h += '</div>';

    document.getElementById('view').innerHTML = h;

    var trInp = document.getElementById('promoTargetRate');
    if (trInp) {
      trInp.addEventListener('change', async function (e) {
        /* 和复盘页一致：输入的是百分数，0 = 清空目标 */
        var v = Math.max(0, Math.min(100, +e.target.value || 0));
        await DB.setSetting('targetRate', v / 100);
        await renderPromo();
      });
    }
  }

