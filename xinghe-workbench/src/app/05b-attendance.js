  /* ============================================================
   * 出勤汇总（2026-12-07）
   * 一屏回答四个问题：哪个班 / 哪天哪个时段 / 谁没来 / 为什么。
   * 数据全部来自 DB.attendanceOverview，这里只负责排版，不再算一遍口径
   * —— 各处自己算百分比，最后一定会出现「汇总页和周报对不上」。
   * ============================================================ */

  /* 把弹层里「为什么没来」读回内存。
   * 点学生名字 / 改日期都会重渲染弹层，不先读回来，老师刚打的字就没了。 */
  function readLessonWhy() {
    if (!S.lessonRec) return;
    var box = document.getElementById('modalRoot');
    if (!box) return;
    S.lessonRec.reasons = S.lessonRec.reasons || {};
    Array.prototype.forEach.call(box.querySelectorAll('[data-whyfor]'), function (row) {
      var sid = row.getAttribute('data-whyfor');
      var inp = row.querySelector('[data-lswhyin]');
      var typed = inp ? String(inp.value || '').trim() : '';
      var picked = row.getAttribute('data-whyval') || '';
      var v = typed || picked;
      if (v) S.lessonRec.reasons[sid] = v;
      else delete S.lessonRec.reasons[sid];
    });
  }

  /* 汇总范围：本周 / 本月 / 本学期。
   * 本学期从最早的开班日期算起 —— 不能传 2000-01-01，未记录课次的推算会空转几千天。 */
  async function attRangeBounds() {
    var to = DB.today();
    if (S.attRange === 'month') return { from: to.slice(0, 7) + '-01', to: to, name: '本月' };
    if (S.attRange === 'term') {
      var cls = await DB.listClasses();
      var dts = cls.map(function (c) { return c.open_date || ''; })
        .filter(function (x) { return /^\d{4}-\d{2}-\d{2}$/.test(x); }).sort();
      return { from: dts.length ? dts[0] : to, to: to, name: '本学期' };
    }
    return { from: DB.weekStart(to), to: to, name: '本周' };
  }

  /* 一行「谁没来 + 为什么」。reason 为空就说「未填」，不要留空白让人猜。 */
  function attWho(list, kind) {
    if (!list || !list.length) return '';
    return list.map(function (p) {
      return '<span class="attpp">' +
             '<i class="attpp-t ' + kind + '">' + (kind === 'a' ? '缺' : '假') + '</i>' +
             '<a class="attpp-n" href="#/student/' + p.id + '" data-nav="#/student/' + p.id + '">' +
             esc(p.name) + '</a>' +
             '<span class="attpp-w' + (p.reason ? '' : ' none') + '">' +
             (p.reason ? esc(p.reason) : '原因未填') + '</span></span>';
    }).join('');
  }

  function buildAttendanceText(rep) {
    var k = rep.kpi;
    var L = [];
    L.push('出勤汇总 ' + rep.from + ' 至 ' + rep.to);
    L.push('已记 ' + k.lessons + ' 次课 · 应到 ' + k.seat + ' 人次 · 到课 ' + k.attended +
           ' · 缺勤 ' + k.absent + ' · 请假 ' + k.leave +
           ' · 出勤率 ' + (k.rate == null ? '—' : pctNum(k.rate) + '%'));
    if (k.missing) L.push('另有 ' + k.missing + ' 次课排了但没记录（截至昨天）');
    L.push('');
    if (!rep.detail.length) {
      L.push('这段时间没有上课记录。');
    } else {
      rep.detail.forEach(function (d) {
        L.push(d.date + ' ' + wdLabel(d.date) + (d.time ? ' ' + d.time : '') + ' ' + d.className);
        if (d.absent.length) {
          L.push('  缺勤：' + d.absent.map(function (p) {
            return p.name + (p.reason ? '（' + p.reason + '）' : '');
          }).join('、'));
        }
        if (d.leave.length) {
          L.push('  请假：' + d.leave.map(function (p) {
            return p.name + (p.reason ? '（' + p.reason + '）' : '');
          }).join('、'));
        }
        if (!d.absent.length && !d.leave.length) L.push('  全员到课');
        if (d.note) L.push('  备注：' + d.note);
      });
    }
    return L.join('\n');
  }

  function copyAttendanceText() {
    var rep = S.attData;
    if (!rep) { toast('还没加载出数据'); return; }
    var txt = buildAttendanceText(rep);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () {
        toast('已复制，可以直接粘到微信');
      }, function () { fallbackCopy(txt); });
    } else fallbackCopy(txt);
  }

  async function renderAttendance() {
    var view = document.getElementById('view');
    var classes = await DB.listClasses();
    var bounds = await attRangeBounds();
    var cid = S.attClass || '';
    /* 选中的班被删了：退回全部班，别让页面空着 */
    if (cid && !classes.some(function (c) { return c.id === cid; })) { cid = ''; S.attClass = ''; }

    if (!classes.length) {
      view.innerHTML = emptyState({
        icon: '+',
        title: '还没有班级',
        desc: '出勤按班级统计，先建一个班、把学生加进来。',
        btns: '<button class="btn-primary" data-newclass="1">新建班级</button>'
      });
      S.attData = null;
      renderAllModals();
      return;
    }

    var rep = await DB.attendanceOverview({ from: bounds.from, to: bounds.to, classId: cid });
    S.attData = rep;
    var k = rep.kpi;

    var h = '';
    h += '<div class="pagehead"><div class="ph-txt"><h1>出勤汇总</h1>' +
         '<p class="ph-sub">' + mdLabel(rep.from) + ' – ' + mdLabel(rep.to) + ' · ' + bounds.name +
         ' · 共 <b>' + k.lessons + '</b> 次课' +
         (k.missing ? ' · <b class="att-warn">' + k.missing + '</b> 次没记录' : '') +
         '</p></div>' +
         '<div class="ph-ops">' +
         '<div class="segctrl">' +
         [['week', '本周'], ['month', '本月'], ['term', '本学期']].map(function (pair) {
           return '<button class="' + (S.attRange === pair[0] ? 'on' : '') +
                  '" data-attrange="' + pair[0] + '">' + pair[1] + '</button>';
         }).join('') + '</div>' +
         '<button class="btn-ghost" data-attcopy="1" style="margin-left:10px">复制文字版</button>' +
         '</div></div>';

    /* ---- KPI ---- */
    h += '<div class="kpigrid">' +
         '<div class="kpi"><span>应到人次</span><b>' + k.seat + '</b></div>' +
         '<div class="kpi"><span>出勤率</span><b>' + (k.rate == null ? '—' : pctNum(k.rate)) + '</b>' +
         (k.rate == null ? '' : '<em>%</em>') +
         (k.rate == null ? '<div class="kpi-hint">记了课才有出勤率</div>' : '') + '</div>' +
         '<div class="kpi"><span>缺勤</span><b class="att-num-a">' + k.absent + '</b><em>人次</em></div>' +
         '<div class="kpi"><span>请假</span><b class="att-num-l">' + k.leave + '</b><em>人次</em></div>' +
         '<div class="kpi"><span>未记录课次</span><b class="' + (k.missing ? 'att-num-a' : '') + '">' +
         k.missing + '</b><em>次</em>' +
         (k.missing ? '<div class="kpi-hint">截至昨天，点下面去补</div>' : '') + '</div>' +
         '</div>';

    /* ---- 班级切换 ---- */
    var clsCount = {};
    rep.classes.forEach(function (c) { clsCount[c.classId] = c; });
    h += '<div class="classtabs"><span class="ctl">班级</span>';
    h += '<button class="ctab' + (cid === '' ? ' on' : '') + '" data-attclass="">' +
         '<span class="full">全部班</span><span class="short">全部</span>' +
         '<b>' + k.absent + ' 缺</b></button>';
    classes.forEach(function (c) {
      var agg = clsCount[c.id];
      h += '<button class="ctab' + (cid === c.id ? ' on' : '') + '" data-attclass="' + c.id + '">' +
           '<span class="full">' + esc(c.name) + '</span>' +
           '<span class="short">' + esc(c.name.replace(/\s*班$/, '')) + '</span>' +
           '<b>' + (agg ? (agg.absent + agg.leave) + ' 人' : '无缺勤') + '</b></button>';
    });
    h += '</div>';

    if (!k.lessons) {
      h += '<div class="hwcard"><div class="hwbody">' +
           '<div class="sres-none" style="padding:26px">这段时间还没有上课记录<br>' +
           '<span class="small">去「排课与课次」上完课点一下课程块，记完就出现在这里</span><br>' +
           '<a class="btn-primary" href="#/schedule" data-nav="#/schedule" style="margin-top:12px;display:inline-block">去排课与课次</a>' +
           '</div></div></div>';
      /* 没记录也要给「未记录课次」，否则老师不知道漏了哪几节 */
      h += attMissingBlock(rep);
      view.innerHTML = h;
      renderAllModals();
      return;
    }

    /* ---- 按班汇总 ---- */
    if (!cid) {
      h += '<section class="hwcard"><div class="hwhead"><h3>按班看</h3>' +
           '<span class="st-note">缺勤多的排前面 · 点一行只看这个班</span></div>';
      h += '<div class="hwbody"><div class="atttblwrap"><table class="atttbl">' +
           '<thead><tr><th class="nm">班级</th><th>课次</th><th>应到</th>' +
           '<th>缺勤</th><th>请假</th><th>出勤率</th><th>涉及</th></tr></thead><tbody>';
      rep.classes.forEach(function (c) {
        var low = c.rate != null && c.rate < 0.9;
        h += '<tr data-attclass="' + c.classId + '" class="attrowlnk">' +
             '<td class="nm">' + esc(c.className) + '</td>' +
             '<td class="num">' + c.lessons + '</td>' +
             '<td class="num">' + c.seat + '</td>' +
             '<td class="num' + (c.absent ? ' att-num-a' : '') + '">' + (c.absent || '—') + '</td>' +
             '<td class="num' + (c.leave ? ' att-num-l' : '') + '">' + (c.leave || '—') + '</td>' +
             '<td class="num' + (low ? ' att-num-a' : '') + '">' +
             (c.rate == null ? '—' : pctNum(c.rate) + '%') + '</td>' +
             '<td class="num">' + (c.studentCount || '—') + '</td></tr>';
      });
      h += '</tbody></table></div></div></section>';
    }

    /* ---- 逐次明细：核心，日期 → 时段 → 班 → 谁 → 原因 ---- */
    var all = rep.detail;
    var shown = S.attOpenAll ? all : all.slice(0, 20);
    h += '<section class="hwcard"><div class="hwhead"><h3>逐次明细</h3>' +
         '<span class="st-note">按时间倒序 · 点「改记录」可补原因</span><span class="sp"></span>' +
         '<span class="st-note">共 ' + all.length + ' 次</span></div><div class="hwbody">';

    shown.forEach(function (d) {
      var hasAny = d.absent.length + d.leave.length > 0;
      h += '<div class="attrow' + (hasAny ? '' : ' full') + '">' +
           '<div class="attrow-when"><b class="num">' + mdLabel(d.date) + '</b>' +
           '<span>' + wdLabel(d.date) + '</span>' +
           '<em class="num">' + (d.time || '—') + '</em></div>' +
           '<div class="attrow-body">' +
           '<div class="attrow-top"><span class="attrow-cls">' + esc(d.className) + '</span>' +
           (hasAny
             ? '<span class="attrow-cnt">缺 ' + d.absent.length + ' · 假 ' + d.leave.length + '</span>'
             : '<span class="attrow-ok">全员到课</span>') +
           '</div>' +
           (hasAny ? '<div class="attrow-ppl">' + attWho(d.absent, 'a') + attWho(d.leave, 'l') + '</div>' : '') +
           (d.note ? '<div class="attrow-note">' + esc(d.note) + '</div>' : '') +
           '</div>' +
           '<div class="attrow-op"><button class="mini" data-schrec="' + d.classId + '|' + d.date + '">改记录</button></div>' +
           '</div>';
    });

    if (all.length > 20) {
      h += '<button class="mini" data-attmore="1" style="margin-top:10px">' +
           (S.attOpenAll ? '收起，只看最近 20 次' : '展开其余 ' + (all.length - 20) + ' 次') + '</button>';
    }
    h += '</div></section>';

    /* ---- 缺勤排行 ---- */
    if (rep.topAbsent.length) {
      h += '<section class="hwcard"><div class="hwhead"><h3>需要盯的人</h3>' +
           '<span class="st-note">' + bounds.name + '缺勤 + 请假合计最多的前 10 位</span></div><div class="hwbody">' +
           '<div class="attrank">';
      rep.topAbsent.forEach(function (p) {
        h += '<a class="attrank-i" href="#/student/' + p.id + '" data-nav="#/student/' + p.id + '">' +
             '<span class="ar-n">' + esc(p.name) + '<em>' + esc(p.className || '') + '</em></span>' +
             '<span class="ar-c">' +
             (p.absent ? '<b class="att-num-a">缺 ' + p.absent + '</b>' : '') +
             (p.leave ? '<b class="att-num-l">假 ' + p.leave + '</b>' : '') +
             '</span></a>';
      });
      h += '</div></div></section>';
    }

    /* ---- 未记录课次 ---- */
    h += attMissingBlock(rep);

    h += '<div class="attfoot">口径：应到 = 已记录课次 × 该班当前在册人数；出勤率 = 到课 ÷（应到 − 请假），' +
         '请假不计入分母。未转班的缺勤都算在这个班里。<br>' +
         '系统没有保存「当时在册名单」，所以有人转班 / 退款后，历史课的分母会按今天的人数算，数字会有小幅浮动。</div>';

    view.innerHTML = h;
    renderAllModals();
  }

  /* 未记录课次：排了课但没记的那些，一条一条列出来，点了直接去补 */
  function attMissingBlock(rep) {
    if (!rep.missing.length) return '';
    var h = '<section class="hwcard attmiss"><div class="hwhead"><h3>排了课但没记录</h3>' +
            '<span class="st-note">截至昨天 · 点一条直接补录</span><span class="sp"></span>' +
            '<b class="att-warn">' + rep.missing.length + ' 次</b></div><div class="hwbody">' +
            '<div class="amlist">';
    rep.missing.slice(0, 30).forEach(function (m) {
      h += '<button class="amitem" data-schrec="' + m.classId + '|' + m.date + '">' +
           '<span class="am-d num">' + mdLabel(m.date) + '</span>' +
           '<span class="am-w">' + wdLabel(m.date) + '</span>' +
           '<span class="am-t num">' + (m.time || '—') + '</span>' +
           '<span class="am-c">' + esc(m.className) + '</span>' +
           '<span class="am-go">去记录 →</span></button>';
    });
    h += '</div>';
    if (rep.missing.length > 30) {
      h += '<div class="hint" style="margin-top:8px">还有 ' + (rep.missing.length - 30) + ' 次没列出来，缩小到「本月」看得更清</div>';
    }
    h += '</div></section>';
    return h;
  }
