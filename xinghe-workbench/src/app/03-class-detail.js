  /* ==================== 班级详情 ==================== */
  async function renderClass(classId) {
    var info = await DB.getClass(classId);
    if (!info) { go('#/'); return; }
    var list = await DB.listStudents(classId);
    /* 市场连报的人照常出现在名单里，带「市场」小标签，
     * 只是不进有效人数（升学率的分母）。 */
    var main = list.slice();
    /* 没筛选时的完整行序：改状态前拍快照，确认前一直按这个顺序显示 */
    S.rosterOrder = main.map(function (s) { return s.id; });
    S.rosterOrderKey = S.currentHash || '';

    if (S.urgentOnly) main = main.filter(isUrgentStu);
    if (S.search) {
      var q = S.search.toLowerCase();
      main = main.filter(function (s) {
        return (s.name + s.enName + (s.note || '')).toLowerCase().indexOf(q) >= 0;
      });
    }
    if (S.filter) main = main.filter(function (s) { return s.statusId === S.filter; });
    if (S.flagFilter) main = main.filter(function (s) { return !!(s.flags || {})[S.flagFilter]; });

    var counts = {};
    DB.STATUSES.forEach(function (st) { counts[st.id] = 0; });
    list.forEach(function (s) { counts[s.statusId] += 1; });

    var flagCounts = {};
    DB.FLAGS.forEach(function (f) { flagCounts[f.key] = 0; });
    list.forEach(function (s) {
      DB.FLAGS.forEach(function (f) { if ((s.flags || {})[f.key]) flagCounts[f.key] += 1; });
    });

    var urgentTotal = list.filter(isUrgentStu).length;
    /* 结课去向汇总：用完整名单算，不跟筛选走 —— 筛一下就变数的汇总没意义 */
    var n2Started = list.filter(function (s) { return s.new2Status === 'started'; }).length;
    var urgentStageCnt = {};
    list.forEach(function (s) {
      if (!isUrgentStu(s)) return;
      urgentStageCnt[s.statusId] = (urgentStageCnt[s.statusId] || 0) + 1;
    });

    /* 按当前筛选条件重算名单（搜索时用，不碰输入框） */
    function filteredRows(cb) {
      DB.listStudents(classId).then(function (ls) {
        var m = ls.slice();
        if (S.urgentOnly) m = m.filter(isUrgentStu);
        if (S.search) {
          var q = S.search.toLowerCase();
          m = m.filter(function (s) { return (s.name + s.enName + (s.note || '')).toLowerCase().indexOf(q) >= 0; });
        }
        if (S.filter) m = m.filter(function (s) { return s.statusId === S.filter; });
        if (S.flagFilter) m = m.filter(function (s) { return !!(s.flags || {})[S.flagFilter]; });
        cb(m);
      });
    }

    var h = '';
    h += '<div class="crumb"><a href="#/" data-nav="#/">← 首页</a> <span class="crumb-sep">›</span> <span class="crumb-cur">班级</span></div>';
    h += '<div class="phead' + (info.closed ? ' closed' : '') + '"><h1>' + esc(info.name) + '</h1>' +         '<span class="tag tag-cls">班级</span>' +
         '<span class="tag">' + esc(info.note || '') + '</span>' +
         '<label class="class-level-edit" title="星级决定这个班使用的升学待办清单">班级星级' +
         '<select class="sel" data-classlevelchange="' + info.id + '">' +
         '<option value="">未设置</option>' +
         (DB.TODO_LEVELS || []).map(function (lv) {
           return '<option value="' + lv.id + '"' + (lv.id === info.level ? ' selected' : '') + '>' + esc(lv.name) + '</option>';
         }).join('') + '</select></label>' +
         (info.closed ? '<span class="tag closed">已结课 · 数据保留</span>' : '') +
         (info.closed ? '<span class="tag">已开班 <b>' + n2Started + '</b> · 未开班 <b>' + (list.length - n2Started) + '</b></span>' : '') +
         '<span class="muted small num">' + info.openDate.replace(/-/g, '/') + ' 开班 · 总 ' + info.total + ' 人' +
         (info.transfersOut ? ' · 已升走 ' + info.transfersOut + ' 人' : '') + '</span>' +
         '<button class="tinybtn" data-opendate="' + info.id + '" data-odname="' + esc(info.name) + '"' +
         ' data-oddate="' + esc(info.openDate) + '" title="改开班日期">改日期</button>' +
         '<button class="tinybtn" data-editterm="' + info.id + '" title="改这个班的升学率算进哪个学期">' +
         '所属学期：' + esc(info.termId || '未设') + '</button>' +
         '<button class="tinybtn" data-toggleclosed="' + info.id + '" data-wasclosed="' + (info.closed ? '1' : '0') + '">' +
         (info.closed ? '恢复开课' : '标记结课') + '</button>' +
         '<span class="sp"></span>' +
         '<button class="btn-ghost" data-promote="' + info.id + '" title="把全班学生批量复制到目标老师的班级（原班保留）">整班交接</button>' +
         '<button class="btn-ghost" data-hoopen="1" title="挑几个学生复制到目标老师的班级（原班保留）">交接学生</button>' +
         '<button class="btn-ghost danger" data-delcls="' + info.id + '">删除班级</button></div>';

    /* 按本班级别解释升学结果。 */
    h += '<div class="kpis kpis-edu">';
    if (!info.eligible) {
      h += '<div class="kpi"><div class="k">星三班</div><div class="v">不计算升学率</div></div>';
    } else {
      h += '<div class="kpi den"><div class="k">应升人数</div><div class="v num">' + info.den + '<small> / 总 ' + info.total + ' 人</small></div></div>';
      h += '<div class="kpi"><div class="k">升学率</div><div class="v num">' + pct(info.rate) + '<small> ' + info.enrolled + ' 人</small></div></div>';
      h += '<div class="kpi"><div class="k">没报</div><div class="v num">' + info.unenrolled + '</div></div>';
      h += '<div class="kpi"><div class="k">' + (info.promotionLevel === 'star2' ? '星二→星三单报' : '星一→星二单报') + '</div><div class="v num">' + info.single + '<small> ' + pct(info.singleRate) + '</small></div></div>';
      if (info.promotionLevel !== 'star2') h += '<div class="kpi"><div class="k">星二＋星三连报</div><div class="v num">' + info.joint + '<small> ' + pct(info.jointRate) + '</small></div></div>';
      else h += '<div class="kpi"><div class="k">星一已提前报名</div><div class="v num">' + info.prepaid + '<small> 不计应升</small></div></div>';
    }
    h += '<div class="kpi"><div class="k">退款</div><div class="v num">' + info.refund + '</div></div>';
    h += '<div class="kpi"><div class="k">延期</div><div class="v num">' + info.postpone + '</div></div></div>';
    h += '<p class="muted small">' + (!info.eligible ? '星三班不参与升学统计和 PK 排名。' : info.promotionLevel === 'star2'
      ? '星二升学率 = 本级新增星三单报人数 ÷ 应升人数。星一已提前报星三和市场连报者不计分子、分母。'
      : '星一升学率 = 单报率 + 连报率。已报星二和已报星三同时勾选，或勾选连报，都按连报计一人。') + '</p>';
    if (info.incomplete) h += '<p class="muted small">有 ' + info.incomplete + ' 人仅勾选已报星三，暂未计升学，请核对是否也已报星二。</p>';

    /* 分布条：8 个阶段 + 2 个标记。
     * 阶段和标记是两套口径，可以叠加筛选（先筛阶段再筛标记）。 */
    h += '<div class="dist">';
    DB.STATUSES.forEach(function (st) {
      var n = counts[st.id];
      var on = S.filter === st.id;
      h += '<button class="' + (on ? 'on' : '') + (n === 0 && !on ? ' zero' : '') + '"' +
           ' data-filter="' + st.id + '"' +
           (st.urgent ? ' title="需要重点跟进"' : '') + '>' +
           esc(st.name) + ' <b class="c num">' + n + '</b></button>';
    });
    h += '<span class="distsep"></span>';
    DB.FLAGS.forEach(function (f) {
      var n = flagCounts[f.key];
      var on = S.flagFilter === f.key;
      h += '<button class="fch' + (on ? ' on' : '') + (n === 0 && !on ? ' zero' : '') + '"' +
           ' data-flagfilter="' + f.key + '" title="' + esc(f.hint) + '">' +
           esc(f.name) + ' <b class="c num">' + n + '</b></button>';
    });
    h += '</div>';

    /* 工具条 */
    h += '<div class="toolbar">';
    h += '<input class="search" id="search" placeholder="搜姓名 / 英文名 / 备注" value="' + esc(S.search) + '">';
    h += '<span class="hint" id="clsCount">共 ' + main.length + ' 人 · 按阶段顺序排，同阶段停留久的靠前' + orderHint('') + '</span>';
    h += '<button class="clear" id="clearFilter" style="' + (S.filter || S.flagFilter || S.search ? '' : 'display:none') + '">清除筛选</button>';
    h += '</div>';

    /* 只在没筛选时提示，避免"提示说 6 人、表格只有 1 人"的错位 */
    if (urgentTotal && !S.filter && !S.flagFilter) {
      h += '<div class="uhint"><span class="udot"></span>' +
           '<span>' + (S.urgentOnly
             ? '正在只看这 <b>' + urgentTotal + '</b> 人'
             : '有 <b>' + urgentTotal + '</b> 人卡在沟通环节，优先跟') + '</span>' +
           '<button class="ubtn" data-urgent="1">' + (S.urgentOnly ? '显示全部' : '只看他们 →') + '</button>' +
           '<span class="usub">父母不知道 ' + (urgentStageCnt[9] || 0) + ' · 父母不支持 ' + (urgentStageCnt[6] || 0) + '</span>' +
           '</div>';
    }

    /* 名单 */
    h += '<div id="clsBody">' + rosterTableHTML(main, { showFill: true, showWeekly: true, showNew2: info.closed }) + '</div>';

    document.getElementById('view').innerHTML = h;

    var inp = document.getElementById('search');
    if (inp) {
      /* 同学生页搜索：中文输入法组词期间（compositionstart→compositionend）不重渲染，
       * 否则候选框会消失、每个拼音字母都变成一次新输入。 */
      var cClass = false, cTimer = null;
      /* 只重建名单区，输入框原地不动 —— 不打断中文输入法 */
      var doFilter = function () {
        S.search = inp.value;
        filteredRows(function (rows) {
          var box = document.getElementById('clsBody');
          if (box) box.innerHTML = rosterTableHTML(rows, { showFill: true, showWeekly: true, showNew2: info.closed });
          var cc = document.getElementById('clsCount');
          if (cc) cc.textContent = '共 ' + rows.length + ' 人 · 按阶段顺序排，同阶段停留久的靠前' + orderHint('');
          var cf2 = document.getElementById('clearFilter');
          if (cf2) cf2.style.display = (S.filter || S.flagFilter || S.search) ? '' : 'none';
        });
      };
      inp.addEventListener('compositionstart', function () { cClass = true; });
      inp.addEventListener('compositionend', function () {
        cClass = false;
        if (cTimer) clearTimeout(cTimer);
        doFilter();
      });
      inp.addEventListener('input', function (e) {
        S.search = e.target.value;
        if (cClass || e.isComposing) return;
        if (cTimer) clearTimeout(cTimer);
        cTimer = setTimeout(doFilter, 220);
      });
      inp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { if (cTimer) clearTimeout(cTimer); cClass = false; doFilter(); }
      });
    }
    var cf = document.getElementById('clearFilter');
    if (cf) cf.addEventListener('click', function () {
      S.filter = 0; S.flagFilter = ''; S.search = ''; S.urgentOnly = false; renderClass(classId);
    });
  }

