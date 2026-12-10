  /* ==================== 课表（排课与课次） ==================== */

  /* 班级配色：课程块、规划带、迷你日历共用，保证同一个班颜色一致 */
  function evColor(id) {
    var s = String(id || ''), n = 0;
    for (var i = 0; i < s.length; i++) n = (n * 31 + s.charCodeAt(i)) % 4;
    return n + 1;
  }

  /* 班级色条（2026-11-27）：按班级在列表里的序号取，保证同屏不同班颜色不同。
   * evColor 的 4 色哈希会撞（两个班可能算出同色），所以单独用这个。
   * 序号 → 1..8 循环，8 色够一般老师用。 */
  function bandColor(classId, classes) {
    var idx = 0;
    classes.forEach(function (c, i) { if (c.id === classId) idx = i; });
    return (idx % 8) + 1;
  }

  /* 事项配色（2026-11-27）：一咨/二咨/三咨各一种鲜明色，其余事项第四色。
   * 底色=阶段，左竖条=班级，两维度同时可见。 */
  function planColor(name) {
    var n = String(name || '');
    if (n.indexOf('一咨') >= 0) return 1;
    if (n.indexOf('二咨') >= 0) return 2;
    if (n.indexOf('三咨') >= 0) return 3;
    return 4;
  }

  /* ---------- 班级规划带（2026-11-27） ----------
   * 按班分轨道：一个班一行，该班全部事项画在这一行。
   * 咨询期画区间条，单日事项画圆点。颜色沿用 evColor(classId)。 */

  /* 周视图规划带：7 列按天定位
   * 所有班都显示（不管本周有没有事项），+ 入口常驻；没日期的默认事项显示为「待填」。 */
  function planBandWeek(view, allClasses, today) {
    var items = view.planItems || [];
    var classes = allClasses.filter(function (c) { return !c.closed; });
    var h = '<div class="pl-band">';
    h += '<div class="pl-bandhead"><span class="pl-bh">班级规划</span>' +
         '<span class="pl-hint">点班次填一咨/二咨/三咨日期 · 点 + 加其他事项</span>' +
         '<button class="pl-goterm" data-schscale="term">查看全程规划（按月）→</button></div>';
    if (!classes.length) {
      h += '<div class="pl-hint" style="padding:10px 0">还没有班级。先建班，再来这里排规划。</div></div>';
      return h;
    }
    h += '<div class="pl-weekhead"><span class="pl-rowlab">班级</span>';
    view.days.forEach(function (d) {
      /* 与下方课程表表头同款：周一 11/23，今天带「今天」标记 */
      h += '<span class="pl-wd' + (d.isToday ? ' today' : '') + (d.isWeekend ? ' we' : '') + '">' +
           '<b>周' + WD_CN[d.iso % 7] + '</b> <span class="pl-wd-d">' + mdLabel(d.date) + '</span>' +
           (d.isToday ? '<em class="pl-wd-td">今天</em>' : '') + '</span>';
    });
    h += '</div>';
    classes.forEach(function (c) {
      var mine = items.filter(function (it) { return it.classId === c.id; });
      h += '<div class="pl-row">';
      h += '<span class="pl-rowlab"><span class="pl-cdot b' + bandColor(c.id, classes) + '"></span>' +
           '<span class="pl-cname">' + esc(c.name) + '</span>' +
           '<button class="pl-add" data-planadd="' + esc(c.id) + '" title="给这个班加事项">+</button></span>';
      /* 先铺 7 个格子（单日事项用），再叠一条连续的咨询区间横条 */
      view.days.forEach(function (d) {
        h += '<span class="pl-cell' + (d.isToday ? ' today' : '') + '" data-planday="' + d.date + '">';
        mine.forEach(function (it) {
          if (it.kind !== 'consult' && d.date === it.start) {
            h += '<span class="pl-dot c' + planColor(it.name) + ' b' + bandColor(c.id, classes) + (it.done ? ' done' : '') + '" ' +
                 'data-planedit="' + c.id + '|' + it.id + '" title="' + esc(it.name) + ' ' + it.start + '">' +
                 esc(it.name) + (it.done ? ' ✓' : '') + '</span>';
          }
        });
        h += '</span>';
      });
      /* 咨询期：一条横条从 start 画到 end，跨格连续，不被格子 padding 切断 */
      mine.forEach(function (it, ii) {
        if (it.kind !== 'consult' || !it.start) return;
        var s = it.start, e = it.end || s;
        if (e < s) e = s;
        var clipS = s < view.start ? view.start : s;
        var clipE = e > view.end ? view.end : e;
        if (clipE < clipS) return;
        /* 按天算百分比：第 n 天起点 = n/7，宽度 = 天数/7 */
        var i0 = 0, i1 = 0;
        view.days.forEach(function (d, di) {
          if (d.date === clipS) i0 = di;
          if (d.date === clipE) i1 = di;
        });
        var leftPct = (i0 / 7 * 100).toFixed(3);
        var widthPct = ((i1 - i0 + 1) / 7 * 100).toFixed(3);
        var cutL = s < view.start ? ' pl-cut-l' : '';
        var cutR = e > view.end ? ' pl-cut-r' : '';
        h += '<span class="pl-span c' + planColor(it.name) + ' b' + bandColor(c.id, classes) + (it.done ? ' done' : '') + cutL + cutR + '" ' +
             'style="left:calc(var(--pl-lab,140px) + (100% - var(--pl-lab,140px)) * ' + leftPct + '/100);width:calc((100% - var(--pl-lab,140px)) * ' + widthPct + '/100)" ' +
             'data-planedit="' + c.id + '|' + it.id + '" ' +
             'title="' + esc(it.name) + ' ' + s + '–' + e + '（点一下改日期）">' +
             esc(it.name) + (it.done ? ' ✓' : '') +
             (e > view.end ? ' →' : (s < view.start ? ' ← ' + esc(it.name) : '')) + '</span>';
      });
      h += '</div>';
      /* 待填事项：没日期的默认一二三咨，单独一行，点开就填日期 */
      var pending = (c.plan || []).filter(function (it) { return !it.start; });
      if (pending.length) {
        h += '<div class="pl-pending"><span class="pl-pending-lab">待填</span>';
        pending.forEach(function (it) {
          h += '<button class="pl-pill c' + planColor(it.name) + ' b' + bandColor(c.id, classes) + '" data-planedit="' + c.id + '|' + it.id + '" ' +
               'title="点一下填「' + esc(it.name) + '」的日期">' + esc(it.name) + ' · 填日期</button>';
        });
        h += '</div>';
      }
    });
    h += '</div>';
    return h;
  }

  /* 全程视图：标准月历网格（周一~周日 7 列 × 该月周数行）。
   * 每格有日期数字；事项按班级色条画在对应日期格里；今天高亮。
   * 一个月一屏，‹ › 切月。这样跟老师说的「跟日历一样」对齐。 */
  function planBandTerm(allClasses, today) {
    var classes = allClasses.filter(function (c) { return !c.closed; });
    /* 当前显示哪个月：S.plMonth = 'YYYY-MM'，默认今天所在月 */
    if (!S.plMonth) S.plMonth = today.slice(0, 7);
    var ym = S.plMonth;
    var yy = +ym.slice(0, 4), mm = +ym.slice(5, 7);
    var first = ym + '-01';
    var daysInMonth = new Date(yy, mm, 0).getDate();
    var lead = (function () { var w = new Date(yy, mm - 1, 1).getDay(); return w === 0 ? 6 : w - 1; })();  /* 周一=0 */

    /* 收集该月事项（含跨月：只要与本月有交集） */
    /* ym 已含月份（2026-11），这里只补 -DD，别再拼一次月份 */
    var monthEnd = ym + '-' + (daysInMonth < 10 ? '0' : '') + daysInMonth;
    var hits = {};
    classes.forEach(function (c) {
      (c.plan || []).forEach(function (it) {
        if (!it.start) return;
        var s = it.start, e = (it.kind === 'consult' && it.end) ? it.end : it.start;
        if (e < s) e = s;
        if (e < first || s > monthEnd) return;
        /* 区间内每一天都挂一条（控制在 31 天内） */
        var d = s > first ? s : first;
        var guard = 0;
        while (d <= e && d <= monthEnd && guard < 32) {
          (hits[d] = hits[d] || []).push({
            classId: c.id, className: c.name, id: it.id,
            name: it.name, kind: it.kind, done: !!it.done,
            isStart: d === s, isEnd: d === e
          });
          d = DB.addDays(d, 1); guard += 1;
        }
      });
    });

    var h = '<div class="pl-band pl-term">';
    h += '<div class="pl-bandhead"><span class="pl-bh">班级规划 · 全程</span>' +
         '<span class="pl-hint">月历视图 · 点事项改日期 · 点空白格加事项</span>' +
         '<button class="pl-goterm" data-schscale="week">← 回到周视图</button></div>';

    /* 月份切换 */
    h += '<div class="pl-monthnav">' +
         '<button class="pl-mnav" data-plmonth="-1" title="上个月">‹</button>' +
         '<span class="pl-mtitle">' + yy + ' 年 ' + mm + ' 月</span>' +
         '<button class="pl-mnav" data-plmonth="1" title="下个月">›</button>' +
         '<button class="pl-mnav today" data-plmonth="0">回到本月</button>' +
         '</div>';

    /* 星期表头 */
    h += '<div class="pl-calhead">';
    ['周一', '周二', '周三', '周四', '周五', '周六', '周日'].forEach(function (w, i) {
      h += '<span class="pl-calwd' + (i >= 5 ? ' we' : '') + '">' + w + '</span>';
    });
    h += '</div>';

    /* 日期格子 */
    h += '<div class="pl-calgrid">';
    for (var i = 0; i < lead; i++) h += '<span class="pl-calcell out"></span>';
    for (var day = 1; day <= daysInMonth; day++) {
      var ds = ym + '-' + (day < 10 ? '0' : '') + day;
      var isToday = ds === today;
      var wd = new Date(yy, mm - 1, day).getDay();
      h += '<span class="pl-calcell' + (isToday ? ' today' : '') + (wd === 0 || wd === 6 ? ' we' : '') + '" ' +
           'data-plcalday="' + ds + '">';
      h += '<span class="pl-calnum">' + day + '</span>';
      (hits[ds] || []).forEach(function (it) {
        h += '<span class="pl-cal-item c' + planColor(it.name) + ' b' + bandColor(it.classId, classes) + (it.done ? ' done' : '') + '" ' +
             'data-planedit="' + it.classId + '|' + it.id + '" ' +
             'title="' + esc(it.className + ' · ' + it.name) + '">' +
             '<i>' + esc(it.className) + '</i>' + esc(it.name) +
             (it.isStart ? ' ▸' : (it.isEnd ? ' ◂' : '')) + '</span>';
      });
      h += '</span>';
    }
    /* 补尾部空格，让最后一行满 7 格 */
    var tail = (7 - ((lead + daysInMonth) % 7)) % 7;
    for (var t = 0; t < tail; t++) h += '<span class="pl-calcell out"></span>';
    h += '</div>';

    /* 班级图例：颜色对应哪个班 */
    h += '<div class="pl-legend"><span class="pl-legend-t">班级</span>';
    classes.forEach(function (c) {
      h += '<span class="pl-legend-i"><i class="pl-cdot b' + bandColor(c.id, classes) + '"></i>' + esc(c.name) + '</span>';
    });
    h += '</div>';
    h += '</div>';
    return h;
  }

  async function renderSchedule() {
    var thisWeek = DB.weekStart(DB.today());
    if (!S.schFrom) S.schFrom = thisWeek;
    if (!S.schView) S.schView = 'week';
    var view = await DB.weekSchedule(S.schFrom);
    var isThis = view.start === thisWeek;
    var today = DB.today();
    var isList = S.schView === 'list';

    var lessonTotal = 0;
    view.days.forEach(function (d) { lessonTotal += d.lessons.length; });

    /* 今日面板：翻到别的周时，今天照样要能看 */
    var tv = isThis ? view : await DB.weekSchedule(thisWeek);
    var todayDay = tv.days.filter(function (d) { return d.isToday; })[0] || null;
    var todayLessons = todayDay ? todayDay.lessons : [];

    var busiest = null, busiestN = 0;
    view.days.forEach(function (d) {
      if (d.lessons.length > busiestN) { busiestN = d.lessons.length; busiest = d; }
    });

    var HOUR_H = 52;

    /* ---------- 动态小时轴（2026-11-27） ----------
     * 旧版写死 8:00–23:00（780px），课只占中间一小块、大片空白。
     * 现在按本周实际课次算起止，精确到课边界，不加缓冲。
     * 没排具体时间的课（startMin=-1）不参与，避免把轴拉到 0 点。 */
    var bounds = [];
    view.days.forEach(function (d) {
      d.lessons.forEach(function (l) {
        if (!(l.startMin > 0)) return;
        var st = l.startMin, en = st + (l.duration || 120);
        if (en > 24 * 60) en = 24 * 60;
        bounds.push(st); bounds.push(en);
      });
    });
    var hasRange = bounds.length > 0;
    var START_H = hasRange ? Math.floor(Math.min.apply(null, bounds) / 60) : 8;
    var END_H = hasRange ? Math.ceil(Math.max.apply(null, bounds) / 60) : 20;
    if (END_H <= START_H) END_H = START_H + 2;
    var HOURS = END_H - START_H;
    var GRID_H = HOURS * HOUR_H;

    /* 全程视图：月分组 + 周列，约 3 个月（91 天） */
    var isTerm = S.schScale === 'term';

    function endHM(l) {
      if (!(l.startMin > 0)) return '';
      var e = l.startMin + (l.duration || 120);
      if (e >= 24 * 60) e = 24 * 60 - 1;
      var hh = Math.floor(e / 60), mm = e % 60;
      return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
    }
    function hhmm(min) {
      var hh = Math.floor(min / 60), mm = min % 60;
      return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
    }

    var h = '';

    /* ================= 顶部栏 ================= */
    /* 不再放标题和「← 待办」：顶上二级 tab 已经写明这是「排课与课次」，
     * 再写一遍只是把首屏往下推。 */
    h += '<div class="schtop">';
    h += '<div class="schtop-l">';
    /* 尺度切换：周 / 全程 */
    h += '<div class="segctrl schseg pl-scale">' +
         '<button data-schscale="week" class="' + (isTerm ? '' : 'on') + '">周视图</button>' +
         '<button data-schscale="term" class="' + (isTerm ? 'on' : '') + '">全程</button></div>';
    h += '<span class="schrange">' + mdLabel(view.start) + ' – ' + mdLabel(view.end) + (isThis ? ' · 本周' : '') + '</span>';
    h += '<span class="schbadge">本周 <b>' + lessonTotal + '</b> 节课' +
         (view.planItems && view.planItems.length ? ' · <b>' + view.planItems.length + '</b> 项事项' : '') + '</span></div>';
    h += '<div class="schtop-r">';
    h += '<div class="segctrl schseg' + (isTerm ? ' off' : '') + '">' +
         '<button data-schview="week" class="' + (isList ? '' : 'on') + '">周</button>' +
         '<button data-schview="list" class="' + (isList ? 'on' : '') + '">列表</button></div>';
    h += '<button class="btn-primary" data-schplan="1">+ 排课</button>';
    h += '</div></div>';

    h += '<div class="sch3col lesson-only">';

    /* ================= 左栏 ================= */
    /* 原来还有一张「本周统计」卡，但顶部已经有「本周 N 节课」，
     * 里面的 .lstat 早被 11-schedule-lesson.css 隐藏了，只剩一个空壳。整张删掉。 */
    h += '<aside class="schL">';

    h += '<div class="lcard"><h3>快速跳转</h3>';
    var schDay = S.schDay || '';
    var isNextW = !isThis && view.start === DB.addDays(thisWeek, 7);
    h += '<button class="lnav' + (schDay === today ? ' on' : '') + '" data-schjump="today">今天</button>';
    h += '<button class="lnav' + (schDay === DB.addDays(today, 1) ? ' on' : '') + '" data-schjump="tomorrow">明天</button>';
    h += '<button class="lnav' + (isThis && schDay !== today ? ' on' : '') + '" data-schjump="thisweek">本周</button>';
    h += '<button class="lnav' + (isNextW && schDay !== DB.addDays(today, 1) ? ' on' : '') + '" data-schjump="nextweek">下周</button>';
    h += '</div>';

    /* 迷你日历：标出有课的日子 */
    var ymd = today.split('-');
    var yy = parseInt(ymd[0], 10), mm = parseInt(ymd[1], 10);
    var dIM = new Date(yy, mm, 0).getDate();
    var firstWd = new Date(yy, mm - 1, 1).getDay();
    var lead = (firstWd === 0 ? 7 : firstWd) - 1;
    var allCls = await DB.listClasses();
    var hasLessonIso = {};
    allCls.forEach(function (c) {
      DB.normSchedule(c.schedule).forEach(function (r) {
        r.days.forEach(function (n) { hasLessonIso[n] = 1; });
      });
    });
    h += '<div class="lcard mcal"><h3>' + mm + ' 月 ' + yy + '</h3>';
    h += '<div class="mcgrid"><span class="mch">一</span><span class="mch">二</span><span class="mch">三</span>' +
         '<span class="mch">四</span><span class="mch">五</span><span class="mch">六</span><span class="mch">日</span>';
    for (var bi = 0; bi < lead; bi++) h += '<span class="mcd off"></span>';
    for (var di = 1; di <= dIM; di++) {
      var ds = yy + '-' + (mm < 10 ? '0' : '') + mm + '-' + (di < 10 ? '0' : '') + di;
      var wd = new Date(yy, mm - 1, di).getDay();
      var isoD = wd === 0 ? 7 : wd;
      var cls2 = 'mcd';
      if (ds === today) cls2 += ' today';
      if (hasLessonIso[isoD]) cls2 += ' has';
      h += '<button class="' + cls2 + '" data-schjumpday="' + ds + '">' + di + '</button>';
    }
    h += '</div></div>';
    h += '</aside>';

    /* ================= 中间 ================= */
    h += '<div class="schM">';

    /* 班级规划带：周视图按天，全程视图按月→周 */
    if (isTerm) {
      h += planBandTerm(allCls, today);
    } else {
      h += planBandWeek(view, allCls, today);
    }

    /* 全程视图：只显示大规划带，不显示小时网格 */
    if (isTerm) {
      h += '</div>'; /* /schM */
      h += '</div>'; /* /sch3col */
      document.getElementById('view').innerHTML = h;
      return;
    }

    if (isList) {
      /* ---- 列表视图：原来的卡片列表 ---- */
      if (!lessonTotal) {
        h += '<div class="sch-empty"><div class="se-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' +
             '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/><path d="M8 13.5h3M8 16.5h6"/></svg></div>' +
             '<h3>这周还没有排课</h3><p>点右上角「+ 排课」，选班、选周几、填上时间和时长，一次就排好。<br>以后每周会自动出现在这里，上完课点「记录」就行。</p>' +
             '<button class="btn-primary" data-schplan="1">现在排课</button></div>';
      }
      h += '<div class="wknav"><button class="wkbtn" data-schweek="-1">← 上一周</button>' +
           '<button class="wkbtn' + (isThis ? ' on' : '') + '" data-schweek="0">本周</button>' +
           '<button class="wkbtn" data-schweek="1">下一周 →</button></div>';
      view.days.forEach(function (d) {
        var has = d.lessons.length > 0;
        h += '<section class="schday' + (d.isToday ? ' today' : '') + (d.date === S.schDay ? ' focus' : '') + (d.isWeekend ? ' weekend' : '') + (has ? '' : ' none') + '">';
        h += '<div class="sd-head">';
        h += '<span class="sd-date num">' + mdLabel(d.date) + '</span>';
        h += '<span class="sd-wd">周' + WD_CN[d.iso % 7] + '</span>';
        if (d.isToday) h += '<span class="sd-todaytag">今天</span>';
        if (has) h += '<span class="sd-cnt">' + d.lessons.length + ' 节课</span>';
        h += '<span class="sp"></span>';
        h += '</div>';
        if (has) {
          h += '<div class="sd-body">';
          d.lessons.forEach(function (l, li) {
            h += '<div class="sd-lesson' + (['', ' lc-2', ' lc-3', ' lc-4'][li % 4]) + '">' +
                 '<span class="sl-time num">' + esc(l.time || '—') + '</span>' +
                 '<span class="sl-name">' + esc(l.className) + '</span>' +
                 '<span class="sl-st' + (l.recorded ? ' ok' : '') + '">' +
                 attendText(l, '<b>', '</b>') + '</span>' +
                 '<button class="sl-edit" data-lessonedit="' + l.classId + '|' + d.date + '|' + (l.ruleKey || 'extra') + '" title="改时间/删这一节">改</button>' +
                 '<button class="sl-btn' + (l.recorded ? '' : ' primary') + '" data-schrec="' + l.classId + '|' + d.date + '">' +
                 (l.recorded ? '改记录' : '记录') + '</button></div>';
            /* 缺勤 / 请假名单后面跟一句原因（2026-12-07）。
             * 没填原因的就只显示名字，不写「未填」——列表里太吵。 */
            function withWhy(list, names) {
              var dts = list && list.length ? list : null;
              if (!dts) return (names || []).join('、');
              return dts.map(function (p) {
                return p.name + (p.reason ? '（' + p.reason + '）' : '');
              }).join('、');
            }
            var abTxt = withWhy(l.absentDetail, l.absentNames);
            var lvTxt = withWhy(l.leaveDetail, l.leaveNames);
            if (l.recorded && (abTxt || lvTxt || l.note)) {
              h += '<div class="sd-ab">' +
                   (abTxt ? '缺勤：' + esc(abTxt) : '') +
                   (abTxt && lvTxt ? '　·　' : '') +
                   (lvTxt ? '<span class="sd-lea">请假：' + esc(lvTxt) + '</span>' : '') +
                   ((abTxt || lvTxt) && l.note ? '　·　' : '') +
                   (l.note ? esc(l.note) : '') + '</div>';
            }
          });
          h += '</div>';
        }
        h += '</section>';
      });
    } else {
      /* ---- 周视图网格 ---- */
      h += '<div class="wkview">';
      h += '<div class="wktool"><button class="wknavb" data-schweek="-1" title="上一周">‹</button>' +
           '<button class="wkbtn' + (isThis ? ' on' : '') + '" data-schweek="0">本周</button>' +
           '<button class="wknavb" data-schweek="1" title="下一周">›</button>' +
           '<span class="sp"></span>' +
           '<button class="btn-ghost" data-lessonadd="1" title="给某一天单独加一节临时课">+ 加临时课</button>' +
           '<span class="wklegend">点空白格可以快速排课</span></div>';

      /* 空周：不画时间轴，直接给空状态（省地方） */
      if (!hasRange) {
        h += '<div class="wk-no lesson-only-empty"><div class="se-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' +
             '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/></svg></div>' +
             '<h3>这周没有课</h3>' +
             '<p>点右上角「+ 排课」安排一节课，时间轴会按课自动缩放。</p>' +
             '<button class="btn-primary" data-schplan="1">现在排课</button></div>';
        h += '</div>'; /* /wkview */
        h += '</div>'; /* /schM */
        h += '<aside class="schR"></aside>';
        h += '</div>'; /* /sch3col */
        document.getElementById('view').innerHTML = h;
        return;
      }

      h += '<div class="wkhead"><div class="wkhpad"></div>';
      view.days.forEach(function (d) {
        h += '<div class="wkhday' + (d.isToday ? ' today' : '') + (d.date === S.schDay ? ' focus' : '') + (d.isWeekend ? ' we' : '') + '">' +
             '<span class="wh-wd">周' + WD_CN[d.iso % 7] + '</span>' +
             '<span class="wh-d num">' + mdLabel(d.date) + '</span>' +
             (d.isToday ? '<em class="wh-td">今天</em>' : '') + '</div>';
      });
      h += '</div>';

      h += '<div class="wkbody" id="wkBody">';
      /* 时间轴与网格高度由 JS 内联驱动，CSS 里不再写死 780px / repeat(16,52px) */
      h += '<div class="wktime" style="grid-template-rows:repeat(' + (HOURS + 1) + ',' + HOUR_H + 'px);height:' + (GRID_H + HOUR_H) + 'px">';
      for (var hh = START_H; hh <= END_H; hh++) {
        h += '<div class="wtl">' + (hh < 10 ? '0' : '') + hh + ':00</div>';
      }
      h += '</div>';

      h += '<div class="wkcols">';
      view.days.forEach(function (d) {
        h += '<div class="wkcol' + (d.isToday ? ' today' : '') + (d.date === S.schDay ? ' focus' : '') + (d.isWeekend ? ' we' : '') +
             '" style="height:' + GRID_H + 'px" data-dayslot="' + d.date + '" data-iso="' + d.iso + '">';
        d.lessons.forEach(function (l) {
          var top = l.startMin > 0 ? ((l.startMin - START_H * 60) / 60 * HOUR_H) : 0;
          if (top < 0) top = 0;
          var hgt = (l.duration || 120) / 60 * HOUR_H - 4;
          if (hgt < 34) hgt = 34;
          var maxTop = (END_H - START_H) * HOUR_H - hgt;
          if (top > maxTop) top = maxTop;
          h += '<div class="ev c' + evColor(l.classId) + (l.recorded ? ' done' : '') + (l.isOverride ? ' ov' : '') + '" ' +
               'style="top:' + top.toFixed(1) + 'px;height:' + hgt.toFixed(1) + 'px" ' +
               'data-schrec="' + l.classId + '|' + d.date + '" title="点一下记录这节课">' +
               '<span class="ev-t num">' + esc(l.time || '—') + (endHM(l) ? '–' + endHM(l) : '') + '</span>' +
               '<span class="ev-n">' + esc(l.className) + '</span>' +
               '<span class="ev-s">' + (l.recorded ? attendText(l) : '还没记') + '</span>' +
               '<button class="ev-edit" data-lessonedit="' + l.classId + '|' + d.date + '|' + (l.ruleKey || 'extra') + '" title="改这节课的时间 / 删掉这一节">改</button>' +
               '</div>';
        });
        h += '</div>';
      });
      h += '</div></div>';
      h += '</div>';
    }

    h += '</div>';

    /* ================= 右栏 ================= */
    h += '<aside class="schR">';
    h += '<div class="rhead"><h3>今天</h3><span class="rdate num">' + mdLabel(today) + ' 周' + WD_CN[DB.weekday(today)] + '</span></div>';

    h += '<div class="rcard"><h4>今日课程 <span class="rcn">' + todayLessons.length + '</span></h4>';
    if (!todayLessons.length) {
      h += '<div class="rempty">今天没有课</div>';
    } else {
      todayLessons.forEach(function (l) {
        h += '<div class="ccompact c' + evColor(l.classId) + '" data-schrec="' + l.classId + '|' + today + '">' +
             '<span class="cc-t num">' + esc(l.time || '') + (endHM(l) ? '–' + endHM(l) : '') + '</span>' +
             '<span class="cc-n">' + esc(l.className) + '</span>' +
             '<span class="cc-s' + (l.recorded ? ' ok' : '') + '">' +
             (l.recorded ? attendText(l) : '还没记') + '</span></div>';
      });
    }
    h += '</div>';

    h += '<a class="btn-ghost" href="#/todo">进入待办 →</a>';

    h += '</aside>';
    h += '</div>';

    document.getElementById('view').innerHTML = h;

    /* 待办统一由原生待办页管理。 */
  }



  async function renderHomework() {
    /* 结课班不再出现：学生和历史作业都还在，只是不用再每天录作业 */
    var classes = (await DB.listClasses()).filter(function (c) { return !c.closed; });
    var today = DB.today();
    var h = '';

    var cid = S.hwClass;
    if (!cid || !classes.some(function (c) { return c.id === cid; })) {
      cid = classes.length ? classes[0].id : null;
      S.hwClass = cid;
    }
    if (!cid) {
      var allClosed = (await DB.listClasses()).length > 0;
      document.getElementById('view').innerHTML = emptyState({
        icon: '+',
        title: allClosed ? '班级都结课了' : '还没有班级',
        desc: allClosed
          ? '结课班不用再录作业，学生和历史作业都还在。<br>在班级详情页可以「恢复开课」。'
          : '作业按班统计，先建一个班。<br>建完再到班级页把学生加进来。',
        btns: '<button class="btn-primary" data-newclass="1">新建班级</button>'
      });
      S.dbStats = { classes: 0, students: 0 };
      renderAllModals();
      return;
    }

    var date = S.hwDate || today;
    S.hwDate = date;

    var day = await DB.getHomeworkDay(cid, date);
    var ws = DB.weekStart(date);
    var week = await DB.getHomeworkWeek(cid, ws);

    S.hwAbsent = {};
    day.students.forEach(function (x) { if (x.absent) S.hwAbsent[x.id] = true; });

    /* ---- 头部 ---- */
    h += '<div class="pagehead"><div class="ph-txt"><h1>班级作业</h1>' +
         '<p class="ph-sub">' + esc(week.className) + ' · 本周 ' +
         week.weekStart.slice(5).replace('-', '/') + ' – ' + mdLabel(week.weekEnd) +
         ' · 应交 <b>' + day.total + '</b> 人（退款延期不计）</p></div></div>';

    /* ---- 班级切换（带应交人数，跟状态筛选的人数口径一致） ---- */
    var hwCounts = {};
    for (var ci = 0; ci < classes.length; ci++) {
      hwCounts[classes[ci].id] = (await DB.homeworkRoster(classes[ci].id, date)).length;
    }
    h += '<div class="classtabs"><span class="ctl">班级</span>';
    classes.forEach(function (c) {
      h += '<button class="ctab' + (cid === c.id ? ' on' : '') + '" data-hwcls="' + c.id + '">' +
           '<span class="full">' + esc(c.name) + '</span>' +
           '<span class="short">' + esc(c.name.replace(/\s*班$/, '')) + '</span>' +
           '<b>' + (hwCounts[c.id] || 0) + '人</b></button>';
    });
    h += '</div>';

    /* ---- 今日录入 ---- */
    var isToday = date === today;
    h += '<section class="hwcard">';
    h += '<div class="hwhead"><h3>' + (isToday ? '今日录入' : '录入 / 补录') + '</h3>' +
         '<div class="daypick"><input type="date" id="hwDate" value="' + date + '">' +
         '<span class="wd">' + wdLabel(date) + '</span>' +
         (date !== today ? '<button class="todaybtn" data-hwtoday="1">回到今天</button>' : '') +
         '</div>' +
         '<span class="sp"></span>' +
         '</div>';

    S.hwExists = day.exists;
    S.hwNone = !!day.none;
    h += '<div class="hwbody">';

    /* 导入入口放最上面：每天复制接龙表比逐个点格子快得多 */
    h += '<div style="display:flex;align-items:center;gap:9px;margin-bottom:11px;flex-wrap:wrap">' +
         '<button class="btn-primary" data-impopen="1">导入接龙表</button>' +
         '<span class="muted small">粘微信接龙表原文，自动标出谁没打表情' +
         (day.fromImport ? ' · <b style="color:var(--ok)">这天的记录来自导入</b>' : '') + '</span>' +
         '</div>';
    if (day.none) {
      /* 无作业日：格子区直接换成一句说明，避免老师误点格子又把标记冲掉 */
      h += '<div class="hwstat rec" id="hwStatBox" style="background:#f4f9f4;border-color:#d8ecd8">' +
           '<span class="udot" style="background:#7ba97b"></span>' +
           '<span id="hwStatText">这天已标记为<b>无作业</b> · 不计入完成率，也不会再催你补录</span>' +
           '<span class="sp"></span>' +
           '<button class="btn-ghost" data-hwnone="0">取消标记，开始录入</button></div>';
    } else if (day.exists) {
      h += '<div class="hwstat rec" id="hwStatBox"><span class="udot" style="background:var(--ok);box-shadow:0 0 0 3px #e6f7f0"></span>' +
           '<span id="hwStatText">已录入 · 未交 <b>' + day.absentCount + '</b> 人 · 已交 ' + day.submitted + ' / ' + day.total + '</span>' +
           '<span class="sp"></span><span class="hint">改完自动保存</span></div>';
    } else {
      h += '<div class="hwstat unrec" id="hwStatBox"><span class="udot"></span>' +
           '<span id="hwStatText">还没录 · 默认全员已交 <b>' + day.total + '</b> 人</span>' +
           '<span class="sp"></span>' +
           '<span class="hint">点出没交的人就行，会立刻存下来</span></div>';
    }

    if (!day.none) {
      /* 记住这天的名单和原因，后面点格子要局部刷新 */
      S.hwRoster = {};
      day.students.forEach(function (x) {
        S.hwRoster[x.id] = { name: x.name, enName: x.enName, reason: x.reason || '' };
      });

      h += '<div class="hwgrid">';
      day.students.forEach(function (x) {
        var ab = !!S.hwAbsent[x.id];
        h += '<button class="hwcell' + (ab ? ' absent' : '') + (x.reason ? ' haswhy' : '') + '"' +
             ' data-hwtoggle="' + x.id + '"' + (x.reason ? ' title="' + esc(x.reason) + '"' : '') + '>' +
             '<span class="n">' + esc(x.name) + '</span>' +
             '<span class="e">' + esc(x.enName || '') + '</span>' +
             '<span class="tg">' + (ab ? '未交' : '已交') + '</span></button>';
      });
      h += '</div>';

      h += '<div id="hwWhyBox">' + buildWhyBox() + '</div>';
    }
    h += '</div>';

    h += '<div class="hwfoot">' +
         '<span class="tip" id="hwFootNote">' +
         (day.none ? '这天不参与完成率统计' :
          (hwAbsentList().length === 0 ? '全员已交，无需修改' : '已自动保存 · 点第二次可以改回来')) +
         '</span><span class="sp"></span>' +
         (day.none
           ? '<button class="btn-ghost" data-hwnone="0">取消无作业标记</button>'
           : '<button class="btn-ghost" data-hwall="1">全员已交</button>' +
             '<button class="btn-ghost" data-hwnone="1">这天没作业</button>') +
         '<button class="btn-ghost" data-hwclear="1">清除这天记录</button>' +
         '</div>';
    h += '</section>';

    /* ---- 本(x)周完成率：标题直接写日期区间，别再让人猜是哪一周 ---- */
    var isCurWeek = DB.weekStart(DB.today()) === week.weekStart;
    var weekTitle = mdLabel(week.weekStart) + ' – ' + mdLabel(week.weekEnd);
    var canNext = DB.addDays(DB.weekStart(date), 7) <= DB.weekStart(DB.today());
    h += '<section class="hwcard">';
    h += '<div class="hwhead"><h3>' + weekTitle + ' 完成率' +
         (isCurWeek ? '<span class="wtag">本周</span>' : '') + '</h3>' +
         '<span class="st-note">按自然周（周一起）· 只统计已录入的天数</span><span class="sp"></span>' +
         '<div class="weeknav">' +
         '<button class="wnbtn" data-hwweek="-1">上一周</button>' +
         '<button class="wnbtn' + (isCurWeek ? ' cur' : '') + '" data-hwweek="0">本周</button>' +
         '<button class="wnbtn" data-hwweek="1"' + (canNext ? '' : ' disabled') + '>下一周</button>' +
         '</div>' +
         '<button class="btn-ghost" data-export="1">导出周报</button></div>';
    h += '<div class="hwbody">';

    var rateTxt = week.rate === null ? '—' : pctNum(week.rate);
    var rateCls = week.rate === null ? 'na' : (week.rate < 0.6 ? 'low' : (week.rate < 0.8 ? 'mid' : 'ok'));
    h += '<div class="hwsum">' +
         '<div class="big"><span class="k">完成率</span><span class="v num ' + rateCls + '">' + rateTxt + (week.rate === null ? '' : '<span>%</span>') + '</span></div>' +
         '<div class="mp">' +
         '<div><b class="num">' + week.done + '</b><i>/ ' + week.total + ' 人次</i></div>' +
         '<div><b class="num">' + week.recordedDays + '</b><i>天已录' +
         (week.missingDays.length ? ' · ' + week.missingDays.length + ' 天未录' : '') + '</i></div>' +
         '<div><b class="num">' + (week.total - week.done) + '</b><i>人次未交</i></div>' +
         '</div></div>';

    /* 已录入哪几天，直接列出来，避免"明明导了两天却只看到一天"的错觉 */
    var recDates = week.days.filter(function (d) { return d.recorded; }).map(function (d) { return mdLabel(d.date); });
    h += '<div class="wkline">' +
         (recDates.length
           ? '本周已录：<b>' + recDates.join('、') + '</b>'
           : '<span class="warn">本周还没录任何一天</span>') +
         (week.missingDays.length
           ? '<span class="muted">　未录：' + week.missingDays.map(mdLabel).join('、') + '（未录的天不参与完成率）</span>'
           : '') +
         '</div>';

    /* 未来周或整周没录：不画空表，直接给一句解释 */
    if (!week.days.length) {
      h += '<div class="sres-none" style="padding:26px">这一周还没开始<br>' +
           '<span class="small">选一个已经过去的日期，或者回到最近作业日</span></div>';
      h += '</div></section>';
      document.getElementById('view').innerHTML = h;
      S.hwWeek = week;
      S.exportText = buildWeeklyReport(week);
      renderExportModal();
      renderImportModal();
      renderAllModals();
      var dp0 = document.getElementById('hwDate');
      if (dp0) dp0.addEventListener('change', function (e) { S.hwDate = e.target.value; renderHomework(); });
      return;
    }

    /* 一周日期条 */
    h += '<div class="weekbar">';
    week.days.forEach(function (d) {
      var st = !d.recorded ? 'unrec' : (d.absentCount === 0 ? 'full' : 'gap');
      h += '<button class="wday ' + st + (d.date === date ? ' cur' : '') + '" data-hwday="' + d.date + '">' +
           '<span class="d1">' + mdLabel(d.date) + '<span>' + wdLabel(d.date) + '</span></span>' +
           '<span class="d2">' + (d.recorded ? (d.absentCount === 0 ? '全交' : '缺 ' + d.absentCount + ' 人') : '未录入') + '</span></button>';
    });
    h += '</div>';

    if (week.missingDays.length) {
      if (!week.recordedDays) {
        /* 一天都没录的时候别再说"数字可能偏高"，本来就没有数字 */
        h += '<div class="missnote">⚠ 本周一天都还没录（' +
             week.missingDays.map(mdLabel).join('、') + '），所以完成率算不出来。<br>' +
             '<span class="small">点一天补录，或者用上面的「导入接龙表」把某天贴进来。</span>' +
             '<button class="sw" data-hwday="' + week.missingDays[0] + '">去补录</button></div>';
      } else {
        h += '<div class="missnote">⚠ 本周还有 <b>' + week.missingDays.length + '</b> 天没录：' +
             week.missingDays.map(mdLabel).join('、') +
             '（这几天没计入完成率，所以数字可能偏高）' +
             '<button class="sw" data-hwday="' + week.missingDays[0] + '">去补录</button></div>';
      }
    }

    /* ---- 学生 × 天 矩阵（热力图）：行=学生、列=本周已过的天，
     *      绿=已交、红=未交、灰=未录入。红色密集的那行就是要找的人。 ---- */
    var rows = week.perStudent.slice().sort(function (a, b) {
      if (a.absentDays.length !== b.absentDays.length) return b.absentDays.length - a.absentDays.length;
      if (a.rate !== b.rate) return a.rate - b.rate;
      return a.name < b.name ? -1 : 1;
    }).filter(function (p) {
      return S.hwOnlyAbsent ? p.absentDays.length > 0 : true;
    });

    h += '<div class="filterrow" style="margin-bottom:8px">' +
         '<button class="fchip' + (S.hwOnlyAbsent ? ' on' : '') + '" data-hwonly="1">只看有未交的<b>' +
         week.perStudent.filter(function (p) { return p.absentDays.length > 0; }).length + '</b></button>' +
         '<span class="hmlegend"><i class="lg ok"></i>已交<i class="lg no"></i>未交<i class="lg nr"></i>未录入</span>' +
         '<span class="fl" style="margin-left:auto;font-weight:400">未交多的排前面</span></div>';

    if (!week.recordedDays) {
      h += '<div class="sres-none" style="padding:24px">本周还没有录入记录<br>' +
           '<span class="small">先在上面点出没交的人，或者导入接龙表</span></div>';
    } else if (!rows.length) {
      h += '<div class="sres-none" style="padding:24px">本周没有未交记录，全员全勤</div>';
    } else {
      /* 一个班几十人时，全铺开要滚三屏。默认只给未交最多的 12 个人看。 */
      var mxLimit = S.hwMxOpen ? rows.length : 12;
      var mxShown = rows.slice(0, mxLimit);
      h += '<div class="hmscroll"><table class="hwmx"><thead><tr>' +
           '<th class="nm">姓名</th>';
      week.days.forEach(function (d) {
        h += '<th class="dy' + (d.date === date ? ' cur' : '') + '">' +
             '<span>' + wdLabel(d.date) + '</span>' +
             '<b class="num">' + d.date.slice(5).replace('-', '/') + '</b></th>';
      });
      h += '<th class="sm">缺</th></tr></thead><tbody>';
      mxShown.forEach(function (p) {
        var abSet = {};
        p.absentDays.forEach(function (d) { abSet[d] = 1; });
        var whyByDate = {};
        (p.reasons || []).forEach(function (r) { if (!whyByDate[r.date]) whyByDate[r.date] = r.reason; });
        h += '<tr>';
        h += '<td class="nm"><a class="nm2" href="#/student/' + p.id + '" data-nav="#/student/' + p.id + '" title="已交 ' + p.done + ' / ' + p.expected + ' 天">' +
             esc(p.name) + '<em>' + esc(p.enName || '') + '</em></a></td>';
        week.days.forEach(function (d) {
          var cls4, tip;
          if (!d.recorded) { cls4 = 'nr'; tip = mdLabel(d.date) + ' 未录入'; }
          else if (abSet[d.date]) { cls4 = 'no'; tip = mdLabel(d.date) + ' 未交' + (whyByDate[d.date] ? ' · ' + whyByDate[d.date] : ''); }
          else { cls4 = 'ok'; tip = mdLabel(d.date) + ' 已交'; }
          h += '<td><span class="hx ' + cls4 + (d.date === date ? ' cur' : '') + '" title="' + esc(tip) + '"></span></td>';
        });
        var nAb = p.absentDays.length;
        h += '<td class="sm" title="完成率 ' + (p.rate === null ? '—' : (p.rate * 100).toFixed(0) + '%') + '">' +
             (nAb ? '<b class="hxn">' + nAb + '</b>' : '<span class="hxok">✓</span>') + '</td>';
        h += '</tr>';
      });
      h += '</tbody></table></div>';
      if (rows.length > 12) {
        h += '<button class="mini" data-hwmxopen="1" style="margin-top:10px">' +
             (S.hwMxOpen
               ? '收起，只看未交最多的 12 人'
               : '展开其余 ' + (rows.length - 12) + ' 人') +
             '</button>';
      }
    }

    h += '</div></section>';

    document.getElementById('view').innerHTML = h;

    S.hwWeek = week;
    S.exportText = buildWeeklyReport(week);
    renderExportModal();
    renderImportModal();
    renderAllModals();

    var dp = document.getElementById('hwDate');
    if (dp) {
      dp.addEventListener('change', function (e) {
        S.hwDate = e.target.value;
        renderHomework();
      });
    }
  }

