  /* ============================================================
   * 教学数据与周报（批次 3）
   * 只出两组名单：需要跟进 / 表现优秀。不列全班，避免变成点名册。
   * ============================================================ */
  var PROMO_VIEW = { period: 'total', month: '' };

  function promoMonthOptions(selected) {
    var now = new Date(), year = now.getFullYear(), month = now.getMonth() + 1, html = '';
    for (var i = 0; i < 12; i++) {
      var value = year + '-' + String(month).padStart(2, '0');
      html += '<option value="' + value + '"' + (value === selected ? ' selected' : '') + '>' +
        value.replace('-', '年') + '月</option>';
      month--; if (month < 1) { month = 12; year--; }
    }
    return html;
  }

  function promoPeriodControls() {
    return '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:14px 0">' +
      '<div class="segctrl"><button class="' + (PROMO_VIEW.period === 'month' ? 'on' : '') + '" data-promo-period="month">月度</button>' +
      '<button class="' + (PROMO_VIEW.period === 'total' ? 'on' : '') + '" data-promo-period="total">累计总览</button></div>' +
      (PROMO_VIEW.period === 'month' ? '<select class="sel" data-promo-month="1">' + promoMonthOptions(PROMO_VIEW.month) + '</select>' : '') +
      '</div>';
  }

  function promoPeriodLabel() {
    return PROMO_VIEW.period === 'month' ? PROMO_VIEW.month.replace('-', '年') + '月' : '全部班级累计';
  }

  function promoCutoffDate() {
    if (PROMO_VIEW.period !== 'month') return DB.today();
    var match = String(PROMO_VIEW.month || '').match(/^(\d{4})-(\d{2})$/);
    if (!match) return DB.today();
    var end = new Date(Date.UTC(+match[1], +match[2], 0));
    var cutoff = end.getUTCFullYear() + '-' + String(end.getUTCMonth() + 1).padStart(2, '0') + '-' + String(end.getUTCDate()).padStart(2, '0');
    return cutoff > DB.today() ? DB.today() : cutoff;
  }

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
     * 重构（2026-12-09）：学期升学率按「学生升学时间」归学期，跨班聚合。
     * 班级升学率在班级详情页单独看，这里展示学期维度。 */
    try {
    var termMetrics = await DB.getTermMetrics();
    var allCls = await DB.listClasses();
    var curTag = DB.currentTerm();

    h += '<div class="sec-head" style="margin-top:26px"><h2>升学达成</h2>' +
         '<span class="note">按学生升学时间归学期 · 星一、星二分别计算，星三不参与</span></div>';

    if (!termMetrics.length) {
      h += '<div class="ptarget"><div class="pt-txt">还没有任何升学数据。学生在档案页勾选已报级别对应的三咨状态后确认升学时间，这里就会按学期汇总。</div></div>';
    } else {
      termMetrics.forEach(function (tm, i) {
        var isCur = (tm.term === curTag);
        h += '<div class="ptarget" style="' + (isCur ? 'border-left:3px solid var(--brand)' : 'opacity:.92') + '">';
        h += '<div class="pt-top"><div class="pt-txt">' +
             '<b>' + esc(tm.term) + '</b>' +
             '<span class="muted small">（' + esc((tm.start || '').replace(/-/g, '/')) + ' ~ ' + esc((tm.end || '').replace(/-/g, '/')) + '）</span>' +
             (isCur ? ' <span class="tag">当前学期</span>' : '') +
             '</div></div>';
        h += '<div class="kpis">';
        h += '<div class="kpi den"><div class="k">有效人数</div><div class="v num">' + tm.den + '</div></div>';
        h += '<div class="kpi"><div class="k">升学率</div><div class="v num">' + (tm.den ? pct(tm.rate) : '—') + '</div></div>';
        h += '<div class="kpi"><div class="k">已升学</div><div class="v num">' + tm.enrolled + '</div></div>';
        h += '<div class="kpi"><div class="k">单报 / 连报</div><div class="v num">' + tm.single + ' / ' + tm.joint + '</div></div>';
        h += '<div class="kpi"><div class="k">班级数</div><div class="v num">' + tm.classes + '</div></div>';
        h += '</div>';
        h += promotionGradeCards(tm);
        if (tm.den) h += '<div class="pt-bar"><i style="width:' + Math.min(100, Math.round(tm.rate * 100)) + '%"></i></div>';
        else h += '<p class="muted small">有效人数为 0，暂无法计算升学率；请先核对班级所属学期。</p>';
        h += '</div>';
      });
    }

    h += '<div class="termsw"><span class="lbl">班级归属学期</span>';
    allCls.forEach(function (c) {
      h += '<button class="sw" data-termcls="' + c.id + '" title="在班级设置里改所属学期">' +
           esc(c.name) + ' · ' + esc(c.termId === 'none' ? '未计入学期' : (c.termId || '未设')) + '</button>';
    });
    h += '<span>· 班级归哪个学期，在班级设置里改</span></div>';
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
    if (!PROMO_VIEW.month) PROMO_VIEW.month = DB.today().slice(0, 7);
    var allClasses = await DB.listClasses();
    var sum = await DB.getPromotionMetrics(PROMO_VIEW.period, PROMO_VIEW.month);
    var semester = await DB.getSemester();
    sum.hasTarget = semester.hasTarget;
    sum.targetRate = semester.targetRate;
    sum.targetCount = sum.hasTarget ? Math.ceil(sum.den * sum.targetRate) : 0;
    sum.gapCount = Math.max(0, sum.targetCount - sum.enrolled);
    sum.met = !!sum.hasTarget && sum.rate >= sum.targetRate;
    sum.gapRate = sum.hasTarget ? sum.targetRate - sum.rate : 0;
    sum.progress = sum.hasTarget && sum.targetRate ? Math.min(1, sum.rate / sum.targetRate) : 0;
    var classesById = {};
    allClasses.forEach(function (c) { classesById[c.id] = c; });
    var classes = sum.classes.map(function (m) {
      var meta = classesById[m.id] || {};
      m.openDate = meta.openDate || '';
      m.termId = meta.termId || '';
      m.total = meta.total || m.total || 0;
      return m;
    });
    var cutoff = promoCutoffDate();
    allClasses.filter(function (c) {
      var opened = String(c.openDate || '').slice(0, 10);
      return c.level === 'star3' && (!opened || opened <= cutoff);
    }).forEach(function (c) {
      classes.push(Object.assign({}, c, { eligible: false, den: 0, enrolled: 0, rate: null }));
    });
    var h = '';

    if (!allClasses.length) {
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

    var periodName = promoPeriodLabel();
    h += '<div class="pagehead"><div class="ph-txt">' +
         '<h1>升学情况</h1><span class="ph-sub" style="margin-top:0">' + esc(periodName) + ' · ' + classes.filter(function (c) { return c.eligible; }).length + ' 个升学班 · 应升 ' + sum.den + ' 人 · 已升 ' + sum.enrolled + ' 人</span></div></div>';
    h += promoPeriodControls();

    h += '<div class="ptarget"><div class="pt-top"><div class="pt-txt">';
    if (!sum.den) {
      h += esc(periodName) + '应升人数为 0，暂无法计算升学率。';
    } else if (sum.hasTarget) {
      h += esc(periodName) + '目标升学率 <b>' + pct(sum.targetRate) + '</b>，当前 <b>' + pct(sum.rate) + '</b>' +
           (sum.met
             ? '，已达标 · 超出 <b>' + (Math.abs(sum.gapRate) * 100).toFixed(2) + '</b> 个百分点（目标需 ' + sum.targetCount + ' 人）'
             : '，还差 <b>' + sum.gapCount + '</b> 人（' + (Math.abs(sum.gapRate) * 100).toFixed(2) + ' 个百分点 · 目标需 ' + sum.targetCount + ' 人）');
    } else {
      h += '还没设目标升学率。';
    }
    h += '</div><span class="cfg">目标升学率 <input id="promoTargetRate" type="number" min="0" max="100" step="1" value="' +
         (sum.hasTarget ? Math.round(sum.targetRate * 100) : '') + '" placeholder="如 75">%</span></div>';
    if (sum.hasTarget && sum.den) {
      h += '<div class="pt-bar"><i style="width:' + Math.min(100, Math.round(sum.progress * 100)) + '%"></i></div>';
    }
    h += '</div>';

    h += '<div class="kpis">';
    h += '<div class="kpi den"><div class="k">应升人数</div><div class="v num">' + sum.den + '</div></div>';
    h += '<div class="kpi"><div class="k">升学率</div><div class="v num">' + (sum.den ? pct(sum.rate) : '—') + '</div></div>';
    h += '<div class="kpi"><div class="k">已升学</div><div class="v num">' + sum.enrolled + '</div></div>';
    h += '<div class="kpi"><div class="k">单报</div><div class="v num">' + sum.single + '</div></div>';
    h += '<div class="kpi"><div class="k">连报</div><div class="v num">' + sum.joint + '</div></div>';
    h += '<div class="kpi"><div class="k">退款</div><div class="v num">' + sum.refund + '</div></div>';
    h += '</div>';
    h += promotionGradeCards(sum);
    h += '<p class="muted small">' + (PROMO_VIEW.period === 'month'
      ? '月榜分子按本月报名日期回放；分母按本月月底前已开班级的应升基数。累计总览每个班的分母只计一次。'
      : '累计总览按截止当前日统计，每个班级的应升基数只计一次。') +
      ' 星一升学率 = 单报率 + 连报率；星二升学率 = 本级新增星三单报率。市场连报、星二提前报名者不计升学率，星三不参与。综合率按应升人数加权。</p>';
    if (sum.undated) h += '<p class="muted small">' + sum.undated + ' 条历史升学记录缺少具体日期，暂未归入月度分子。</p>';

    h += '<div class="sec-head" style="margin-top:22px"><h2>' + esc(periodName) + '班级明细</h2>' +
         '<span class="note">' + classes.length + ' 个班</span></div>';
    h += '<div class="plist">';
    classes.forEach(function (m) {
      h += '<div class="pcard" data-nav="#/class/' + m.id + '">';
      h += '<div class="pc-top"><b>' + esc(m.name) + '</b>' +
           '<span class="muted small num">' + String(m.openDate || '').replace(/-/g, '/') + ' 开班 · ' + esc(m.level === 'star1' ? '星一' : m.level === 'star2' ? '星二' : '星三') + '</span>' +
           '<span class="sp"></span>' +
           '<span class="pc-rate num">' + (m.eligible ? pct(m.rate) : '不计算升学率') + '</span></div>';
      if (m.eligible) h += '<div class="pc-den">应升 <b>' + m.den + '</b> 人 · 已升 <b>' + m.enrolled + '</b> 人</div>';
      /* 人数构成：六个格子铺两行太散，压成一行 */
      h += '<div class="pc-inline">' +
           (m.eligible ? '<span>' + (m.promotionLevel === 'star2' ? '星二→星三单报' : '星一单报') + ' <b class="num">' + m.single + '</b> · ' + pct(m.singleRate) + '</span>' +
             (m.promotionLevel === 'star2' ? '<span>星一提前报名 <b>' + m.prepaid + '</b>（不计应升）</span>' : '<span>星一连报 <b class="num">' + m.joint + '</b> · ' + pct(m.jointRate) + '</span>') : '<span>星三班 · 总 ' + m.total + ' 人</span>') +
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

  /* 「我的数据」页（2026-12-06）：对齐 campus-rank 的「我的数据」结构。
   * 回答三件事：我带得怎么样（率+构成）、校区内第几、比校区高/低多少。
   * 数据：getSemester（个人总览）+ listClasses（我的班明细）+ getMyRank（排名+对比）。 */
  async function renderPromoMine() {
    if (!PROMO_VIEW.month) PROMO_VIEW.month = DB.today().slice(0, 7);
    var sum = await DB.getPromotionMetrics(PROMO_VIEW.period, PROMO_VIEW.month);
    var semester = await DB.getSemester();
    var allClasses = await DB.listClasses();
    var rank = await DB.getMyRank({ period: PROMO_VIEW.period, month: PROMO_VIEW.month });
    sum.hasTarget = semester.hasTarget;
    sum.targetRate = semester.targetRate;
    sum.targetCount = sum.hasTarget ? Math.ceil(sum.den * sum.targetRate) : 0;
    sum.gapCount = Math.max(0, sum.targetCount - sum.enrolled);
    sum.met = !!sum.hasTarget && sum.rate >= sum.targetRate;
    sum.progress = sum.hasTarget && sum.targetRate ? Math.min(1, sum.rate / sum.targetRate) : 0;
    var byId = {};
    sum.classes.forEach(function (c) { byId[c.id] = c; });
    var cutoff = promoCutoffDate();
    var classes = allClasses.map(function (c) {
      var metric = byId[c.id];
      var opened = String(c.openDate || '').slice(0, 10);
      if (!metric && !(c.level === 'star3' && (!opened || opened <= cutoff))) return null;
      return metric ? Object.assign({}, c, metric) : c;
    }).filter(Boolean);

    var h = '';
    h += '<div class="pagehead"><div class="ph-txt"><h1>我的数据</h1>' +
         '<p class="ph-sub">' + esc(promoPeriodLabel()) + ' · 应升 ' + sum.den + ' 人 · 已升 ' + sum.enrolled + ' 人</p></div></div>';
    h += promoPeriodControls();

    /* Hero 大卡：学期升学率 + 实际升学/应升/班级数 + 校区排名与对比 */
    h += '<div style="background:var(--brand);color:#fff;border-radius:var(--radius);padding:22px 24px;margin-bottom:18px">';
    h += '<div style="display:flex;flex-wrap:wrap;gap:24px;align-items:flex-start">';
    h += '<div style="flex:1;min-width:200px">';
    h += '<div style="font-size:14px;opacity:.82">' + esc(promoPeriodLabel()) + '升学率</div>';
    h += '<div style="display:flex;align-items:baseline;gap:6px;margin-top:6px">' +
         '<span style="font-size:52px;font-weight:700;line-height:1;letter-spacing:-.02em">' + (sum.den ? pct(sum.rate).replace('%', '') : '—') + '</span>' +
         (sum.den ? '<span style="font-size:22px;opacity:.85">%</span>' : '') + '</div>';
    h += '<div style="display:flex;gap:20px;margin-top:16px">';
    h += '<div><div style="font-size:20px;font-weight:600">' + sum.enrolled + '</div><div style="font-size:12px;opacity:.75">实际升学</div></div>';
    h += '<div><div style="font-size:20px;font-weight:600">' + sum.den + '</div><div style="font-size:12px;opacity:.75">应升人次</div></div>';
    h += '<div><div style="font-size:20px;font-weight:600">' + sum.classes.length + '</div><div style="font-size:12px;opacity:.75">升学班数</div></div>';
    h += '</div>';
    /* 排名与对比一行灰字 */
    h += '<div style="margin-top:14px;font-size:12px;opacity:.8">';
    if (rank && rank.ok && rank.total > 0) {
      h += '校区内第 <b>' + rank.rank + '</b> / ' + rank.total + ' 名';
    } else {
      h += '校区内无名次';
    }
    if (rank && rank.ok && rank.campus_avg_pct) {
      h += ' · ' + (rank.campus ? esc(rank.campus) : '校区') + '平均 ' + rank.campus_avg_pct +
           (rank.diff_pct ? ' <b style="color:#ffe08a">' + rank.diff_pct + '</b>' : '');
    }
    h += '</div></div>';
    /* 右：目标达成 + 单报连报构成 */
    h += '<div style="flex:1;min-width:200px;border-left:1px solid rgba(255,255,255,.2);padding-left:20px">';
    h += '<div style="font-size:14px;font-weight:600;opacity:.9;margin-bottom:12px">构成与目标</div>';
    h += '<div style="display:flex;gap:14px;margin-bottom:14px;flex-wrap:wrap">';
    h += '<div><div style="font-size:18px;font-weight:600">' + sum.single + '</div><div style="font-size:12px;opacity:.75">单报</div></div>';
    h += '<div><div style="font-size:18px;font-weight:600">' + sum.joint + '</div><div style="font-size:12px;opacity:.75">连报</div></div>';
    h += '<div><div style="font-size:18px;font-weight:600">' + sum.refund + '</div><div style="font-size:12px;opacity:.75">退款</div></div>';
    h += '</div>';
    if (!sum.den) {
      h += '<div style="font-size:13px;opacity:.9">有效人数为 0，暂无法计算升学率和目标人数；请先核对班级所属学期。</div>';
    } else if (sum.hasTarget) {
      h += '<div style="font-size:13px;opacity:.9">目标 ' + pct(sum.targetRate) + ' · 当前 ' + pct(sum.rate) +
           (sum.met ? ' · 已达标' : ' · 还差 ' + sum.gapCount + ' 人') + '</div>';
      h += '<div style="height:8px;border-radius:4px;background:rgba(255,255,255,.22);overflow:hidden;margin-top:8px">' +
           '<div style="height:100%;width:' + Math.min(100, Math.round(sum.progress * 100)) + '%;background:#fff;border-radius:4px"></div></div>';
    } else {
      h += '<div style="font-size:13px;opacity:.75">还没设目标升学率（去「数据视角」设置）</div>';
    }
    h += '</div></div></div>';

    h += promotionGradeCards(sum);
    h += '<p class="muted small">月榜按报名日期归月，累计榜每个班的应升基数只计一次。校区排名与当前选择的期间一致。</p>';

    /* 我的班明细列表 */
    h += '<div style="background:var(--card);border:1px solid var(--line-soft);border-radius:var(--radius);overflow:hidden">';
    h += '<div style="padding:14px 18px;font-weight:600;font-size:15px;color:var(--ink);border-bottom:1px solid var(--line-soft)">我的班</div>';
    if (!classes.length) {
      h += '<div style="padding:16px;font-size:13px;color:var(--ink-3)">所选期间没有已开班级</div>';
    } else {
      /* 表头 */
      h += '<div style="display:grid;grid-template-columns:minmax(0,1fr) 60px 60px 60px 80px;gap:8px;padding:10px 18px;font-size:11px;color:var(--ink-3);background:var(--bg-c)">' +
           '<span>班级</span><span style="text-align:right">级别</span><span style="text-align:right">应升</span><span style="text-align:right">升学</span><span style="text-align:right">升学率</span></div>';
      classes.forEach(function (c) {
        var lvName = { star1: '星一', star2: '星二', star3: '星三' }[c.level] || (c.level || '—');
        h += '<div style="display:grid;grid-template-columns:minmax(0,1fr) 60px 60px 60px 80px;gap:8px;padding:11px 18px;border-top:1px solid var(--line-soft);align-items:center">' +
             '<span style="font-size:14px;color:var(--ink);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(c.name) + '</span>' +
             '<span style="text-align:right;font-size:13px;color:var(--ink-2)">' + lvName + '</span>' +
             '<span style="text-align:right;font-size:13px;color:var(--ink-2)">' + c.den + '</span>' +
             '<span style="text-align:right;font-size:13px;color:var(--ink-2)">' + c.enrolled + '</span>' +
             '<span style="text-align:right;font-size:14px;font-weight:600;color:var(--brand-deep)">' + (c.eligible ? pct(c.rate) : '不适用') + '</span>' +
             '</div>';
      });
    }
    h += '</div>';

    document.getElementById('view').innerHTML = h;
  }

