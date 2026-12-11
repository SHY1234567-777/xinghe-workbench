  /* ============================================================
   * 管理后台 · 总览页（2026-12-05）
   *
   * 管理员看所有老师的教学数据 + 升学待办完成情况，按校区分组。
   * 三层结构：
   *   总览（全站汇总 + 按校区分组的老师列表）
   *   → 点老师 → 老师班级列表
   *   → 点班级 → 老师自己的升学规划矩阵（只读）
   *
   * 数据来自网关 /api/admin/overview、/api/admin/teacher/{sub}、
   * /api/admin/teacher/{sub}/matrix。完成率口径与老师端一致，不重复计算。
   *
   * 导航：不依赖 hash（页面是纯 DOM 渲染），用返回按钮 + mode 状态机。
   *   返回逻辑：矩阵页 → 老师页；老师页 → 总览；总览无返回。
   * ============================================================ */

  /* 侧栏「管理后台」入口：登录后确认是管理员才显示，否则藏起来 */
  function updateAdminNav() {
    var el = document.getElementById('nav-admin');
    if (!el) return;
    el.hidden = !S.isAdmin;
  }

  /* 状态：mode = overview | teacher | matrix；teacher/classId 记当前上下文 */
  var ADMIN_VIEW = { mode: 'overview', teacher: null, classId: null };

  function pctBar(rate) {
    var r = Math.max(0, Math.min(100, rate || 0));
    var color = r >= 80 ? '#5B8C4E' : (r >= 50 ? '#C08A3E' : '#C0563E');
    return '<span style="display:inline-flex;align-items:center;gap:6px">' +
      '<span style="width:72px;height:9px;border-radius:5px;background:var(--bg-c);overflow:hidden;display:inline-block">' +
      '<span style="display:block;height:100%;width:' + r + '%;background:' + color + ';border-radius:5px"></span>' +
      '</span><b style="font-size:14px;color:var(--ink)">' + r + '%</b></span>';
  }

  /* 返回按钮（上一级）。文字由调用方给，点下去按当前 mode 回退。 */
  function backBtn(label) {
    return '<button class="btn-ghost" data-admin-back="1" style="padding:6px 14px;font-size:14px">' +
           '‹ ' + esc(label || '返回') + '</button>';
  }

  /* 返回上一级 */
  async function adminGoBack() {
    if (ADMIN_VIEW.mode === 'matrix') {
      await renderAdminTeacher(ADMIN_VIEW.teacher);
    } else if (ADMIN_VIEW.mode === 'teacher') {
      await renderAdminOverview();
    }
  }

  async function renderAdminOverview() {
    var view = document.getElementById('view');
    if (!S.isAdmin) {
      view.innerHTML = emptyState({ icon: '🔒', title: '这个页面只有管理员能看', desc: '', btns: '' });
      return;
    }
    ADMIN_VIEW.mode = 'overview';
    ADMIN_VIEW.teacher = null;
    ADMIN_VIEW.classId = null;

    view.innerHTML = '<div class="empty">正在汇总所有老师的数据…</div>';

    var data = null;
    try {
      var r = await fetch('/api/admin/overview', { credentials: 'same-origin' });
      var j = await r.json();
      if (j && j.ok) data = j;
    } catch (e) {}

    if (!data) {
      view.innerHTML = emptyState({ icon: '⚠', title: '读不到汇总数据', desc: '检查网关是否正常，或稍后再试。', btns: '' });
      return;
    }

    var h = '';
    h += '<div class="pagehead"><div class="ph-txt">' +
         '<span class="ph-sub" style="margin-top:0">所有老师的教学数据与升学待办完成情况，按校区分组。点老师看班级明细</span></div></div>';

    /* ---- 顶部：全站汇总 ---- */
    var t = data.totals;
    h += '<div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:12px">';
    h += statCard('老师', t.teacher_count, '人');
    h += statCard('学生', t.student_count, '人');
    h += statCard('待办完成率', pctBar(t.todo_rate), '');
    h += statCard('逾期', t.overdue, '条');
    h += '</div>';

    /* ---- 校区汇总卡 ---- */
    if (data.campuses.length) {
      h += '<div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:18px">';
      data.campuses.forEach(function (c) {
        h += '<div style="flex:1;min-width:160px;background:var(--card);border:1px solid var(--line-soft,#eee);border-radius:12px;padding:14px 16px">' +
             '<div style="font-size:15px;font-weight:500;color:var(--ink);margin-bottom:6px">' + esc(c.name) + '</div>' +
             '<div style="font-size:13px;color:var(--ink-3);line-height:1.7">' +
             c.teacher_count + ' 老师 · ' + c.student_count + ' 学生</div>' +
             '<div style="margin-top:6px">' + pctBar(c.todo_rate) + '</div>' +
             (c.overdue ? '<div style="font-size:13px;color:#C0563E;margin-top:6px">逾期 ' + c.overdue + '</div>' : '') +
             '</div>';
      });
      h += '</div>';
    }

    /* ---- 老师列表（按校区分组） ---- */
    if (!data.teachers.length) {
      h += emptyState({ icon: '▤', title: '还没有老师数据', desc: '老师登录并录入数据后，这里会出现。', btns: '' });
      view.innerHTML = h;
      return;
    }

    var campus = null;
    data.teachers.forEach(function (tc) {
      var c = tc.campus || '未分校区';
      if (c !== campus) {
        campus = c;
        var g = data.campuses.filter(function (x) { return x.name === c; })[0];
        h += '<div style="margin:22px 0 10px;font-size:16px;font-weight:600;color:var(--ink);display:flex;align-items:baseline;gap:10px">' +
             '<span>▍ ' + esc(c) + '</span>' +
             (g ? '<span style="font-size:13px;color:var(--ink-3);font-weight:400">' +
                  g.teacher_count + ' 老师 · ' + g.student_count + ' 学生 · 完成率 ' + g.todo_rate + '%</span>' : '') +
             '</div>';
      }
      /* 老师卡：大卡片，名字醒目，信息清晰 */
      h += '<div style="display:flex;align-items:center;gap:16px;background:var(--card);border:1px solid var(--line-soft,#eee);' +
           'border-radius:14px;padding:18px 20px;margin-bottom:12px;cursor:pointer;transition:box-shadow .15s" ' +
           'data-admin-teacher="' + esc(tc.sub) + '">' +
           '<span style="font-size:17px;font-weight:600;color:var(--ink);min-width:88px">' + esc(tc.name) + '</span>' +
           '<span style="font-size:14px;color:var(--ink-2);min-width:110px">' + tc.class_count + ' 个班 · ' + tc.student_count + ' 学生</span>' +
           '<span style="flex:1">' + pctBar(tc.todo_rate) + '</span>' +
           (tc.overdue ? '<span style="font-size:14px;color:#C0563E;font-weight:600">逾期 ' + tc.overdue + '</span>' : '') +
           '<span style="font-size:18px;color:var(--ink-4)">›</span>' +
           '</div>';
    });

    view.innerHTML = h;
  }

  function statCard(label, value, unit) {
    return '<div style="flex:1;min-width:130px;background:var(--card);border:1px solid var(--line-soft,#eee);border-radius:12px;padding:16px 18px">' +
           '<div style="font-size:13px;color:var(--ink-3);margin-bottom:6px">' + label + '</div>' +
           '<div style="font-size:22px;font-weight:600;color:var(--ink)">' + value + (unit ? ' <span style="font-size:13px;color:var(--ink-3);font-weight:400">' + unit + '</span>' : '') + '</div>' +
           '</div>';
  }

  /* 下钻：看某个老师的班级明细 */
  async function renderAdminTeacher(sub) {
    var view = document.getElementById('view');
    ADMIN_VIEW.mode = 'teacher';
    ADMIN_VIEW.teacher = sub;
    ADMIN_VIEW.classId = null;

    view.innerHTML = '<div class="empty">正在读取这位老师的数据…</div>';

    var data = null;
    try {
      var r = await fetch('/api/admin/teacher/' + encodeURIComponent(sub), { credentials: 'same-origin' });
      var j = await r.json();
      if (j && j.ok) data = j;
    } catch (e) {}

    if (!data) {
      view.innerHTML = '<div class="empty">读不到这位老师的数据</div>';
      return;
    }

    var p = data.payload || {};
    var classes = p.classes || [];
    var students = p.students || [];

    var h = '';
    h += '<div class="pagehead"><div class="ph-txt">' +
         '<div style="margin-bottom:8px">' + backBtn('返回总览') + '</div>' +
         '<h2 style="margin:0">' + esc(data.name) +
         '　<span style="font-size:15px;color:var(--ink-3);font-weight:400">' +
         (data.campus ? esc(data.campus) + ' · ' : '') + classes.length + ' 个班 · ' + students.length + ' 学生</span></h2>' +
         '</div></div>';

    if (!classes.length) {
      h += emptyState({ icon: '▤', title: '这位老师还没有班级', desc: '', btns: '' });
      view.innerHTML = h;
      return;
    }

    h += '<div style="font-size:14px;color:var(--ink-3);margin-bottom:14px">点某个班，看老师自己的升学规划页面（只读，不能改）</div>';

    classes.forEach(function (c) {
      var cnt = students.filter(function (s) { return s.class_id === c.id; }).length;
      var lvName = { star1: '星1', star2: '星2', star3: '星3' }[c.level] || (c.level || '未定级');
      /* 班级卡：大卡片，班名醒目 */
      h += '<div style="display:flex;align-items:center;gap:16px;background:var(--card);border:1px solid var(--line-soft,#eee);' +
           'border-radius:14px;padding:18px 20px;margin-bottom:12px;cursor:pointer;transition:box-shadow .15s" ' +
           'data-admin-class="' + esc(c.id) + '">' +
           '<span style="font-size:17px;font-weight:600;color:var(--ink);min-width:100px">' + esc(c.name) + '</span>' +
           '<span style="font-size:14px;color:var(--ink-2)">' + esc(lvName) + '</span>' +
           '<span style="font-size:14px;color:var(--ink-2)">' + cnt + ' 学生</span>' +
           '<span style="font-size:14px;color:var(--ink-2)">第 ' + (c.lesson_no || 1) + ' 课</span>' +
           (c.closed ? '<span style="font-size:14px;color:var(--ink-3)">已结课</span>' : '') +
           '<span style="flex:1"></span>' +
           '<span style="font-size:18px;color:var(--ink-4)">›</span>' +
           '</div>';
    });

    view.innerHTML = h;
  }

  /* 只读视角：看老师自己的升学规划页面（完整班级矩阵）。
   * 数据来自后端 /api/admin/teacher/{sub}/matrix（口径与老师端一致），
   * 复用现有的 todoMatrixHtml / todoCardsHtml 渲染，所以矩阵和老师端一模一样。
   * 渲染后禁掉所有交互，保证只读。 */
  async function renderAdminClassView(classId) {
    var view = document.getElementById('view');
    var sub = ADMIN_VIEW.teacher;
    ADMIN_VIEW.mode = 'matrix';
    ADMIN_VIEW.classId = classId;
    view.innerHTML = '<div class="empty">正在加载班级矩阵…</div>';

    try {
      var r = await fetch('/api/admin/teacher/' + encodeURIComponent(sub) + '/matrix?class_id=' + encodeURIComponent(classId), { credentials: 'same-origin' });
      var j = await r.json();
    } catch (e) { view.innerHTML = '<div class="empty">读不到数据</div>'; return; }

    if (!j || !j.ok) { view.innerHTML = '<div class="empty">读不到数据</div>'; return; }
    var b = (j.classes || []).filter(function (c) { return c.id === classId; })[0];
    if (!b) { view.innerHTML = '<div class="empty">班级不存在</div>'; return; }

    var h = '';
    h += '<div class="pagehead"><div class="ph-txt">' +
         '<div style="margin-bottom:8px">' + backBtn('返回 ' + (j.name || '老师')) + '</div>' +
         '<h2 style="margin:0">' + esc(b.name || '班级') +
         '　<span style="font-size:15px;color:var(--ink-3);font-weight:400">' +
         '只读 · ' + esc(b.levelName) + ' · ' + b.students.length + ' 学生 · 第 ' + b.lessonNo + ' 课</span></h2>' +
         '</div></div>';

    /* 顶部统计条：完成情况（与老师端同口径） */
    if (b.hasTpl && b.stat) {
      var done = b.stat.done || 0;
      var rate = b.dueTotal ? Math.round(done / b.dueTotal * 100) : 0;
      h += '<div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin-bottom:14px">';
      h += '<span style="font-size:14px;color:var(--ink-2)">已填 <b style="color:#5B8C4E">' + done + '</b> / ' + b.dueTotal + '</span>';
      h += '<span style="font-size:14px;color:var(--ink-2)">完成率 <b>' + rate + '%</b></span>';
      if (b.stat.overdue) h += '<span style="font-size:14px;color:#C0563E">逾期 ' + b.stat.overdue + '</span>';
      if (b.stat.lack) h += '<span style="font-size:14px;color:#C08A3E">缺证据 ' + b.stat.lack + '</span>';
      if (b.stat.todo) h += '<span style="font-size:14px;color:var(--ink-2)">待填 ' + b.stat.todo + '</span>';
      h += '</div>';
    }

    if (!b.hasTpl) {
      h += '<div class="td-hintbox"><b>这个级别还没发布待办清单</b><br>' +
           '管理员在「任务模板」里发布后，老师那边才会出现。现在看不到矩阵。</div>';
      view.innerHTML = h;
      return;
    }

    if (!b.students.length) {
      h += emptyState({ icon: '＋', title: '这个班还没有学生', desc: '', btns: '' });
      view.innerHTML = h;
      return;
    }

    /* 复用现有矩阵渲染函数：手机端卡片流 / 桌面端矩阵表 */
    var isMobile = false;
    try { isMobile = window.matchMedia('(max-width: 700px)').matches; } catch (e) { isMobile = false; }
    h += isMobile ? todoCardsHtml(b) : todoMatrixHtml(b);

    view.innerHTML = h;

    /* 只读：禁掉所有可点击格子 + 组级凭证，保证不能改动 */
    var cells = view.querySelectorAll('[data-tdcell], [data-tdproof]');
    for (var i = 0; i < cells.length; i++) {
      cells[i].removeAttribute('data-tdcell');
      cells[i].removeAttribute('data-tdproof');
      cells[i].style.cursor = 'default';
    }
    /* 照片缩略图：复用现有的批量签名填充（todoHydrateThumbs） */
    if (typeof todoHydrateThumbs === 'function') {
      todoHydrateThumbs();
    }
  }

  /* ==================== 数据 PK 榜（管理员，2026-12-06） ====================
   * 数据来自 /api/admin/rank。口径与老师端「升学」页 metricsOf 一致：
   *   应升 den = 星一有效人数＋星二有效人数（剔除星一已提前报星三）
   *   升学 enrolled = 星一单报＋星一连报＋星二新增单报，星三不参与
   * 榜单结构参照 campus-rank：Hero 大屏 + 维度切换 + 前三领奖台 + 并列名次 1,2,2,4。 */

  var RANK_VIEW = { dim: 'campus', scope: 'total', level: 'all', period: 'total', month: '' };

  function rankMonthOptions(selected) {
    var now = new Date(), y = now.getFullYear(), m = now.getMonth() + 1, out = '';
    for (var i = 0; i < 12; i++) {
      var value = y + '-' + String(m).padStart(2, '0');
      out += '<option value="' + value + '"' + (value === selected ? ' selected' : '') + '>' + value.replace('-', '年') + '月</option>';
      m--; if (m < 1) { m = 12; y--; }
    }
    return out;
  }

  function rankMedal(rank) {
    if (rank === 1) return 'background:var(--warn-soft);color:var(--warn-deep)';
    if (rank === 2) return 'background:rgba(110,140,102,.14);color:var(--brand-deep)';
    if (rank === 3) return 'background:rgba(172,106,88,.12);color:var(--danger-deep)';
    return 'background:var(--bg-c);color:var(--ink-3)';
  }

  function rankBar(widthPct) {
    var w = Math.max(0, Math.min(100, parseFloat(widthPct) || 0));
    return '<span style="display:inline-block;width:100%;height:8px;border-radius:4px;background:var(--bg-c);overflow:hidden">' +
           '<span style="display:block;height:100%;width:' + w + '%;background:var(--brand);border-radius:4px"></span></span>';
  }

  function rankHero(totals, stages) {
    var rate = totals.rate_pct;
    var bigRate = (rate && rate !== '—') ? rate.replace('%', '') : '—';
    var unit = (rate && rate !== '—') ? '%' : '';
    var h = '';
    h += '<div style="background:var(--brand);color:#fff;border-radius:var(--radius);padding:22px 24px;margin-bottom:18px">';
    h += '<div style="display:flex;flex-wrap:wrap;gap:24px;align-items:flex-start">';
    h += '<div style="flex:1;min-width:220px">';
    h += '<div style="font-size:14px;opacity:.82">' + (RANK_VIEW.level === 'star2' ? '星二→星三单报率' : RANK_VIEW.level === 'star1' ? '星一升学率' : '星一＋星二综合升学率') + '</div>';
    h += '<div style="display:flex;align-items:baseline;gap:6px;margin-top:6px">' +
         '<span style="font-size:52px;font-weight:700;line-height:1;letter-spacing:-.02em">' + bigRate + '</span>' +
         '<span style="font-size:22px;opacity:.85">' + unit + '</span></div>';
    h += '<div style="display:flex;gap:20px;margin-top:16px">';
    h += '<div><div style="font-size:20px;font-weight:600">' + totals.enrolled + '</div><div style="font-size:12px;opacity:.75">已升学</div></div>';
    h += '<div><div style="font-size:20px;font-weight:600">' + totals.den + '</div><div style="font-size:12px;opacity:.75">应升</div></div>';
    h += '<div><div style="font-size:20px;font-weight:600">' + totals.single + '</div><div style="font-size:12px;opacity:.75">单报</div></div>';
    if (RANK_VIEW.level !== 'star2') h += '<div><div style="font-size:20px;font-weight:600">' + totals.joint + '</div><div style="font-size:12px;opacity:.75">连报</div></div>';
    h += '</div></div>';
    h += '<div style="flex:1;min-width:220px;border-left:1px solid rgba(255,255,255,.2);padding-left:24px">';
    h += '<div style="font-size:14px;font-weight:600;opacity:.9;margin-bottom:12px">各阶段升学进度</div>';
    stages.forEach(function (s) {
      var w = (s.den > 0) ? Math.round(s.enrolled / s.den * 100) : 0;
      h += '<div style="margin-bottom:12px">';
      h += '<div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px">' +
           '<span>' + esc(s.name) + '</span>' +
           '<span style="opacity:.85">' + s.enrolled + ' / ' + s.den + ' · ' + s.rate_pct + '</span></div>';
      h += '<div style="font-size:12px;opacity:.85;margin-bottom:4px">单报 ' + s.single + (s.name === '星一' ? ' · 连报 ' + s.joint : '') + '</div>';
      h += '<div style="height:8px;border-radius:4px;background:rgba(255,255,255,.22);overflow:hidden">' +
           '<div style="height:100%;width:' + w + '%;background:#fff;border-radius:4px"></div></div>';
      h += '</div>';
    });
    h += '</div></div></div>';
    return h;
  }

  function rankOneCard(r, lead) {
    var medal = rankMedal(r.rank);
    return '<div style="background:var(--card);border:1px solid ' + (lead ? 'var(--brand-line)' : 'var(--line-soft)') + ';border-radius:var(--radius);padding:' + (lead ? '20px' : '16px') + '">' +
           '<div style="display:flex;align-items:center;gap:10px;margin-bottom:' + (lead ? '18px' : '12px') + '">' +
           '<span style="width:32px;height:32px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-weight:600;font-size:14px;' + medal + '">' + r.rank + '</span>' +
           '<span style="font-weight:600;font-size:' + (lead ? '20px' : '15px') + ';color:var(--ink)">' + esc(r.name) + '</span></div>' +
           '<div style="display:flex;align-items:flex-end;justify-content:space-between;gap:10px">' +
           '<span style="font-size:' + (lead ? '40px' : '28px') + ';font-weight:700;color:' + (lead ? 'var(--warn-deep)' : 'var(--brand-deep)') + ';letter-spacing:-.02em">' + r.rate_pct + '</span>' +
           '<span style="text-align:right;font-size:11px;color:var(--ink-3);line-height:1.6">' + r.enrolled + ' / ' + r.den + '<br>' + (r.teacher_count ? r.teacher_count + ' 老师' : '') + '</span></div>' +
           '<div style="margin-top:12px">' + rankBar(r.rate_pct) + '</div>' +
           '</div>';
  }

  function rankTopCards(rows) {
    var top = rows.filter(function (r) { return r.rank > 0; }).slice(0, 3);
    if (!top.length) return '';
    if (top.length === 1) return rankOneCard(top[0], true);
    if (top.length === 2) {
      return '<div style="display:grid;grid-template-columns:2fr 1fr;gap:12px">' +
             rankOneCard(top[0], true) + rankOneCard(top[1], false) + '</div>';
    }
    return '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
           rankOneCard(top[0], true) +
           '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
           rankOneCard(top[1], false) + rankOneCard(top[2], false) + '</div></div>';
  }

  function rankRow(r, dim, tied) {
    var medal = rankMedal(r.rank);
    return '<div style="display:grid;grid-template-columns:36px minmax(0,1fr) minmax(100px,160px) 90px 90px;align-items:center;gap:12px;padding:12px 16px;border-top:1px solid var(--line-soft);background:' + (tied ? 'var(--warn-soft)' : 'transparent') + '">' +
           '<span style="width:28px;height:28px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;' + medal + '">' + (r.rank || '—') + '</span>' +
           '<span style="font-weight:500;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(r.name) + '</span>' +
           '<span>' + rankBar(r.rate_pct) + '</span>' +
           '<span style="text-align:right;font-weight:600;color:var(--ink)">' + r.rate_pct + '</span>' +
           '<span style="text-align:right;font-size:12px;color:var(--ink-3)">' + r.enrolled + ' / ' + r.den + '</span>' +
           '</div>';
  }

  async function renderAdminRank() {
    var view = document.getElementById('view');
    if (!S.isAdmin) {
      view.innerHTML = emptyState({ icon: '🔒', title: '这个页面只有管理员能看', desc: '', btns: '' });
      return;
    }
    ADMIN_VIEW.mode = 'rank';
    view.innerHTML = '<div class="empty">正在汇总升学 PK 数据…</div>';
    if (!RANK_VIEW.month) RANK_VIEW.month = DB.today().slice(0, 7);

    var data = null;
    try {
      var query = new URLSearchParams({ level: RANK_VIEW.level, period: RANK_VIEW.period });
      if (RANK_VIEW.period === 'month') query.set('month', RANK_VIEW.month);
      var r = await fetch('/api/admin/rank?' + query.toString(), { credentials: 'same-origin' });
      var j = await r.json();
      if (j && j.ok) data = j;
    } catch (e) {}

    if (!data) {
      view.innerHTML = emptyState({ icon: '⚠', title: '读不到 PK 数据', desc: '检查网关是否正常，或稍后再试。', btns: '' });
      return;
    }

    var h = '';
    h += '<div class="pagehead"><div class="ph-txt"><h1>数据 PK 榜</h1>' +
         '<p class="ph-sub">' + (RANK_VIEW.period === 'month' ? esc(RANK_VIEW.month.replace('-', '年') + '月月榜') : '累计总榜') + ' · 星一：单报＋连报；星二：本级新增星三单报；星三不参与</p></div></div>';

    h += '<div class="segctrl" style="margin-bottom:12px">' +
         '<button class="' + (RANK_VIEW.period === 'month' ? 'on' : '') + '" data-rank-period="month">月榜</button>' +
         '<button class="' + (RANK_VIEW.period === 'total' ? 'on' : '') + '" data-rank-period="total">累计总榜</button></div>';
    if (RANK_VIEW.period === 'month') {
      h += '<div style="margin-bottom:14px"><select class="sel" data-rank-month="1">' + rankMonthOptions(RANK_VIEW.month) + '</select></div>';
    }

    h += '<div class="segctrl" style="margin-bottom:16px">';
    [{key:'all',name:'星一＋星二'}, {key:'star1',name:'星一班'}, {key:'star2',name:'星二班'}].forEach(function (item) {
      h += '<button class="' + (RANK_VIEW.level === item.key ? 'on' : '') + '" data-rank-level="' + item.key + '">' + item.name + '</button>';
    });
    h += '</div>';
    h += rankHero(data.totals, data.stages);
    h += '<p class="muted small">' + esc(data.denominator_basis || '') + '。按升学率排名，单报榜、连报榜按人数排名；综合率按应升人数加权。</p>';
    if (data.totals.undated) h += '<p class="muted small">有 ' + data.totals.undated + ' 条历史升学记录缺少具体日期，暂未归入月榜。累计总榜仍按现有状态统计。</p>';
    if (data.teachers.some(function (t) { return t.overridden; })) {
      h += '<p class="muted small">部分老师的综合榜使用管理员人工修正值；分级榜与阶段进度使用班级自动统计值。</p>';
    }

    var dims = [
      { key: 'campus', label: '校区榜', count: data.campuses.length },
      { key: 'region', label: '片区榜', count: data.regions.length },
      { key: 'teacher', label: '老师榜', count: data.teachers.length }
    ];
    h += '<div style="display:flex;gap:8px;margin-bottom:18px;flex-wrap:wrap">';
    dims.forEach(function (d) {
      var on = RANK_VIEW.dim === d.key;
      h += '<button style="padding:7px 16px;border-radius:var(--radius-btn);font-size:14px;cursor:pointer;' +
           (on ? 'background:var(--brand);color:#fff;border:1px solid var(--brand)' : 'background:var(--card);color:var(--ink-2);border:1px solid var(--line)') +
           '" data-rank-dim="' + d.key + '">' + d.label + ' <span style="opacity:.7">' + d.count + '</span></button>';
    });
    h += '</div>';

    var rows;
    if (RANK_VIEW.dim === 'campus') { rows = data.campuses; }
    else if (RANK_VIEW.dim === 'region') { rows = data.regions; }
    else { rows = data.teachers; }

    if (RANK_VIEW.dim === 'teacher') {
      var scopes = [
        { key: 'total', label: '总榜' },
        { key: 'single', label: RANK_VIEW.level === 'star2' ? '星二→星三单报榜' : '单报榜' },
        { key: 'joint', label: '连报榜' }
      ];
      h += '<div style="display:flex;gap:6px;margin-bottom:14px">';
      scopes = scopes.filter(function (s) { return RANK_VIEW.level !== 'star2' || s.key !== 'joint'; });
      scopes.forEach(function (s) {
        var on = RANK_VIEW.scope === s.key;
        h += '<button style="padding:5px 14px;border-radius:var(--radius-btn);font-size:13px;cursor:pointer;' +
             (on ? 'background:var(--brand-soft);color:var(--brand-deep);border:1px solid var(--brand-line);font-weight:600' : 'background:var(--card);color:var(--ink-3);border:1px solid var(--line)') +
             '" data-rank-scope="' + s.key + '">' + s.label + '</button>';
      });
      h += '</div>';

      var teacherRows = data.teachers.slice();
      if (RANK_VIEW.scope === 'single' || RANK_VIEW.scope === 'joint') {
        var field = RANK_VIEW.scope === 'single' ? 'single' : 'joint';
        teacherRows = teacherRows.map(function (t) {
          return { name: t.name, rate_pct: '—', enrolled: t[field], den: t.den, rank: 0, teacher_count: 0 };
        }).filter(function (t) { return t.enrolled > 0; });
        teacherRows.sort(function (a, b) { return b.enrolled - a.enrolled; });
        teacherRows.forEach(function (t, i) {
          t.rank = i + 1;
          t.rate_pct = (t.den ? Math.round(t.enrolled / t.den * 1000) / 10 : 0) + '%';
        });
      }
      rows = teacherRows;
    }

    var ranked = rows.filter(function (r) { return r.rank > 0; });
    var topRows = ranked.slice(0, 3);
    var restRows = ranked.slice(3);

    if (!rows.length) {
      h += emptyState({ icon: '▤', title: '还没有可排名数据', desc: '老师录入升学数据后，这里会出现。', btns: '' });
    } else {
      h += rankTopCards(topRows);
      if (restRows.length) {
        h += '<div style="margin-top:18px;background:var(--card);border:1px solid var(--line-soft);border-radius:var(--radius);overflow:hidden">';
        h += '<div style="display:grid;grid-template-columns:36px minmax(0,1fr) minmax(100px,160px) 90px 90px;gap:12px;padding:10px 16px;font-size:11px;color:var(--ink-3);background:var(--bg-c)">' +
             '<span style="text-align:center">名次</span><span>' + (RANK_VIEW.dim === 'teacher' ? '老师' : (RANK_VIEW.dim === 'campus' ? '校区' : '片区')) + '</span>' +
             '<span>升学率</span><span style="text-align:right">率</span><span style="text-align:right">升学 / 应升</span></div>';
        restRows.forEach(function (r, i) {
          var tied = (i > 0 && restRows[i - 1].rank === r.rank) || (i + 1 < restRows.length && restRows[i + 1].rank === r.rank);
          h += rankRow(r, RANK_VIEW.dim, tied);
        });
        h += '</div>';
      }
    }

    if (data.excluded && data.excluded.length) {
      h += '<div style="margin-top:16px;font-size:12px;color:var(--ink-3)">' + data.excluded.length + ' 位老师已被管理员排除，不参与 PK 统计。</div>';
    }

    view.innerHTML = h;
  }

  /* ==================== PK 配置（管理员） ==================== */
  async function renderAdminRankConfig() {
    var view = document.getElementById('view');
    if (!S.isAdmin) {
      view.innerHTML = emptyState({ icon: '🔒', title: '这个页面只有管理员能看', desc: '', btns: '' });
      return;
    }
    ADMIN_VIEW.mode = 'rank-config';
    view.innerHTML = '<div class="empty">正在读取配置…</div>';

    var cfg = null, ov = null;
    try {
      var r1 = await fetch('/api/admin/rank/config', { credentials: 'same-origin' });
      var j1 = await r1.json();
      if (j1 && j1.ok) cfg = j1;
      var r2 = await fetch('/api/admin/overview', { credentials: 'same-origin' });
      var j2 = await r2.json();
      if (j2 && j2.ok) ov = j2;
    } catch (e) {}

    if (!cfg) {
      view.innerHTML = emptyState({ icon: '⚠', title: '读不到配置', desc: '检查网关是否正常。', btns: '' });
      return;
    }

    var regions = cfg.regions || {};           // 校区 → 片区
    var regionList = cfg.region_list || [];    // 片区列表（独立实体）
    var campusList = cfg.campus_list || [];    // 校区列表（受控实体）
    var excluded = cfg.excluded || [];
    var teachers = (ov && ov.teachers) || [];
    /* 校区 = 受控列表 + 老师已有但还没进列表的值（兜底展示，便于指派后纳入受控） */
    var campusSet = {};
    campusList.forEach(function (c) { campusSet[c] = true; });
    teachers.forEach(function (t) { var c = String(t.campus || '').trim(); if (c) campusSet[c] = true; });
    var campuses = Object.keys(campusSet).sort();

    var h = '';
    h += '<div class="pagehead"><div class="ph-txt"><h1>PK 配置</h1>' +
         '<p class="ph-sub">排除名单、片区、校区。片区是校区的上一级分组，用于「片区榜」。</p></div></div>';

    /* ---- 1. 排除老师（放最前，最常改） ---- */
    h += '<div style="background:var(--card);border:1px solid var(--line-soft);border-radius:var(--radius);padding:20px;margin-bottom:18px">';
    h += '<div style="font-weight:600;font-size:16px;color:var(--ink);margin-bottom:6px">排除老师（不参与 PK）</div>';
    h += '<div style="font-size:13px;color:var(--ink-3);margin-bottom:16px">勾选的老师不会出现在 PK 榜上，也不计入集团/校区/片区汇总。</div>';
    if (!teachers.length) {
      h += '<div style="font-size:13px;color:var(--ink-3)">还没有老师数据。</div>';
    } else {
      teachers.forEach(function (t) {
        var ck = excluded.indexOf(t.sub) >= 0;
        h += '<label style="display:flex;align-items:center;gap:10px;padding:8px 0;cursor:pointer">' +
             '<input type="checkbox" data-rank-exclude="' + esc(t.sub) + '"' + (ck ? ' checked' : '') + '>' +
             '<span style="font-size:14px;color:var(--ink)">' + esc(t.name) + '</span>' +
             (t.campus ? '<span style="font-size:12px;color:var(--ink-3)">' + esc(t.campus) + '</span>' : '') +
             '</label>';
      });
    }
    h += '</div>';

    /* ---- 2. 片区管理（独立实体，可增删改） ---- */
    h += '<div style="background:var(--card);border:1px solid var(--line-soft);border-radius:var(--radius);padding:20px;margin-bottom:18px">';
    h += '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">' +
         '<div><div style="font-weight:600;font-size:16px;color:var(--ink)">片区管理</div>' +
         '<div style="font-size:13px;color:var(--ink-3);margin-top:2px">新建片区，或重命名 / 删除已有片区。</div></div>' +
         '<div style="display:flex;gap:8px;align-items:center">' +
         '<input type="text" placeholder="新片区名（如 华中片区）" data-region-new="1" style="padding:8px 12px;border-radius:var(--radius-btn);border:1px solid var(--line);font-size:14px;color:var(--ink);background:#fff;width:200px">' +
         '<button style="padding:8px 16px;border-radius:var(--radius-btn);background:var(--brand);color:#fff;border:none;font-size:14px;font-weight:600;cursor:pointer;white-space:nowrap" data-region-add="1">+ 新建片区</button>' +
         '</div></div>';
    if (!regionList.length) {
      h += '<div style="font-size:13px;color:var(--ink-3)">还没有片区。先新建一个，再给校区分派。</div>';
    } else {
      regionList.forEach(function (rn) {
        h += '<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--line-soft)">' +
             '<span style="font-size:14px;color:var(--ink);font-weight:500;min-width:140px">' + esc(rn) + '</span>' +
             '<input type="text" placeholder="改成新名" data-region-rename-old="' + esc(rn) + '" style="flex:1;padding:6px 10px;border-radius:6px;border:1px solid var(--line);font-size:13px;color:var(--ink);background:#fff">' +
             '<button style="padding:5px 12px;border-radius:6px;background:var(--brand-soft);color:var(--brand-deep);border:1px solid var(--brand-line);font-size:13px;cursor:pointer;white-space:nowrap" data-region-rename="' + esc(rn) + '">重命名</button>' +
             '<button style="padding:5px 12px;border-radius:6px;background:var(--danger-soft);color:var(--danger-deep);border:1px solid var(--danger-line);font-size:13px;cursor:pointer;white-space:nowrap" data-region-del="' + esc(rn) + '">删除</button>' +
             '</div>';
      });
    }
    h += '</div>';

    /* ---- 2. 校区管理（受控实体，可增删改） ---- */
    h += '<div style="background:var(--card);border:1px solid var(--line-soft);border-radius:var(--radius);padding:20px;margin-bottom:18px">';
    h += '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">' +
         '<div><div style="font-weight:600;font-size:16px;color:var(--ink)">校区管理</div>' +
         '<div style="font-size:13px;color:var(--ink-3);margin-top:2px">新建校区，或重命名 / 删除。老师设置校区时只能从这里选。</div></div>' +
         '<div style="display:flex;gap:8px;align-items:center">' +
         '<input type="text" placeholder="新校区名（如 武汉校区）" data-campus-new="1" style="padding:8px 12px;border-radius:var(--radius-btn);border:1px solid var(--line);font-size:14px;color:var(--ink);background:#fff;width:200px">' +
         '<button style="padding:8px 16px;border-radius:var(--radius-btn);background:var(--brand);color:#fff;border:none;font-size:14px;font-weight:600;cursor:pointer;white-space:nowrap" data-campus-add="1">+ 新建校区</button>' +
         '</div></div>';
    if (!campusList.length) {
      h += '<div style="font-size:13px;color:var(--ink-3)">还没有校区。先新建一个。</div>';
    } else {
      campusList.forEach(function (cn) {
        h += '<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--line-soft)">' +
             '<span style="font-size:14px;color:var(--ink);font-weight:500;min-width:140px">' + esc(cn) + '</span>' +
             '<input type="text" placeholder="改成新名" data-campus-rename-old="' + esc(cn) + '" style="flex:1;padding:6px 10px;border-radius:6px;border:1px solid var(--line);font-size:13px;color:var(--ink);background:#fff">' +
             '<button style="padding:5px 12px;border-radius:6px;background:var(--brand-soft);color:var(--brand-deep);border:1px solid var(--brand-line);font-size:13px;cursor:pointer;white-space:nowrap" data-campus-rename="' + esc(cn) + '">重命名</button>' +
             '<button style="padding:5px 12px;border-radius:6px;background:var(--danger-soft);color:var(--danger-deep);border:1px solid var(--danger-line);font-size:13px;cursor:pointer;white-space:nowrap" data-campus-del="' + esc(cn) + '">删除</button>' +
             '</div>';
      });
    }
    h += '</div>';

    /* ---- 3. 校区 → 片区（下拉指派） ---- */
    h += '<div style="background:var(--card);border:1px solid var(--line-soft);border-radius:var(--radius);padding:20px;margin-bottom:18px">';
    h += '<div style="font-weight:600;font-size:16px;color:var(--ink);margin-bottom:6px">校区 → 片区</div>';
    h += '<div style="font-size:13px;color:var(--ink-3);margin-bottom:16px">给每个校区指派所属片区。老师选校区后自动归入对应片区。</div>';
    if (!campuses.length) {
      h += '<div style="font-size:13px;color:var(--ink-3)">还没有校区数据。老师登录并设置校区后，这里会出现。</div>';
    } else if (!regionList.length) {
      h += '<div style="font-size:13px;color:var(--ink-3)">还没有片区，先在上面「新建片区」。</div>';
    } else {
      campuses.forEach(function (c) {
        var cur = regions[c] || '';
        var opts = '<option value="">未分片区</option>';
        regionList.forEach(function (rn) {
          opts += '<option value="' + esc(rn) + '"' + (rn === cur ? ' selected' : '') + '>' + esc(rn) + '</option>';
        });
        h += '<div style="display:flex;align-items:center;gap:12px;margin-bottom:10px">' +
             '<span style="font-size:14px;color:var(--ink);min-width:140px">' + esc(c) + '</span>' +
             '<select style="flex:1;padding:8px 12px;border-radius:var(--radius-btn);border:1px solid var(--line);font-size:14px;color:var(--ink);background:#fff" data-region-campus="' + esc(c) + '">' + opts + '</select>' +
             '</div>';
      });
    }
    h += '</div>';

    h += '<button style="padding:10px 24px;border-radius:var(--radius-btn);background:var(--brand);color:#fff;border:none;font-size:15px;font-weight:600;cursor:pointer" data-rank-config-save="1">保存校区指派与排除名单</button>';

    view.innerHTML = h;
  }

  async function saveRankConfig() {
    var regions = {};
    document.querySelectorAll('[data-region-campus]').forEach(function (sel) {
      var c = sel.getAttribute('data-region-campus');
      var v = sel.value;
      if (v) regions[c] = v;
    });
    var subs = [];
    document.querySelectorAll('[data-rank-exclude]').forEach(function (cb) {
      if (cb.checked) subs.push(cb.getAttribute('data-rank-exclude'));
    });

    var ok1 = false, ok2 = false;
    try {
      var r1 = await fetch('/api/admin/rank/config/regions', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ regions: regions })
      });
      var j1 = await r1.json();
      ok1 = j1 && j1.ok;
    } catch (e) {}
    try {
      var r2 = await fetch('/api/admin/rank/config/excluded', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subs: subs })
      });
      var j2 = await r2.json();
      ok2 = j2 && j2.ok;
    } catch (e) {}

    if (ok1 && ok2) {
      await renderAdminRankConfig();
    } else {
      alert('保存失败，请重试。');
    }
  }

  /* 操作成功后统一刷新：弹窗开着刷新弹窗面板，管理后台页开着刷新配置页。
   * 同时重新拉校区列表（S.campusOptions），让上方「校区」下拉立刻出现新建的校区。 */
  async function refreshRankUI() {
    /* 重新拉受控校区列表，刷新 S.campusOptions */
    try {
      if (typeof DB !== 'undefined' && DB.listManagedCampuses) {
        var cr = await DB.listManagedCampuses();
        if (cr && cr.ok) S.campusOptions = cr.items;
      }
    } catch (e) {}
    var box = document.getElementById('campusRegionAdmin');
    if (box) {
      if (typeof loadCampusRegionAdmin === 'function') { await loadCampusRegionAdmin(); }
    }
    if (ADMIN_VIEW.mode === 'rank-config') {
      await renderAdminRankConfig();
    }
    /* 设置弹窗开着就整体重渲染，让「校区」下拉同步更新 */
    if (S.dataOpen && typeof renderDataModal === 'function') {
      renderDataModal();
    }
  }

  /* 取输入框值：优先弹窗内的，否则全页 */
  function rankInputVal(sel) {
    var box = document.getElementById('campusRegionAdmin');
    var el = box ? box.querySelector(sel) : null;
    if (!el) el = document.querySelector(sel);
    return el ? el.value.trim() : '';
  }

  async function addRankRegion() {
    var name = rankInputVal('[data-region-new]');
    if (!name) { alert('先填片区名'); return; }
    try {
      var r = await fetch('/api/admin/rank/config/region/add', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name })
      });
      var j = await r.json();
      if (j && j.ok) { await refreshRankUI(); }
      else { alert('失败：' + ((j && j.error) || '未知错误')); }
    } catch (e) { alert('失败，请重试。'); }
  }

  async function renameRankRegion(oldName) {
    var inp = document.querySelector('[data-region-rename-old="' + oldName + '"]');
    var newName = inp ? inp.value.trim() : '';
    if (!newName) { alert('先填新片区名'); return; }
    try {
      var r = await fetch('/api/admin/rank/config/region/rename', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ old_name: oldName, new_name: newName })
      });
      var j = await r.json();
      if (j && j.ok) { await refreshRankUI(); }
      else { alert('失败：' + ((j && j.error) || '未知错误')); }
    } catch (e) { alert('失败，请重试。'); }
  }

  async function deleteRankRegion(name) {
    if (!confirm('删除片区「' + name + '」？指向它的校区会回到「未分片区」。')) return;
    try {
      var r = await fetch('/api/admin/rank/config/region/delete', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name })
      });
      var j = await r.json();
      if (j && j.ok) { await refreshRankUI(); }
      else { alert('失败：' + ((j && j.error) || '未知错误')); }
    } catch (e) { alert('失败，请重试。'); }
  }

  async function addRankCampus() {
    var name = rankInputVal('[data-campus-new]');
    if (!name) { alert('先填校区名'); return; }
    try {
      var r = await fetch('/api/admin/rank/config/campus/add', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name })
      });
      var j = await r.json();
      if (j && j.ok) { await refreshRankUI(); }
      else { alert('失败：' + ((j && j.error) || '未知错误')); }
    } catch (e) { alert('失败，请重试。'); }
  }

  async function renameRankCampus(oldName) {
    var inp = document.querySelector('[data-campus-rename-old="' + oldName + '"]');
    var newName = inp ? inp.value.trim() : '';
    if (!newName) { alert('先填新校区名'); return; }
    try {
      var r = await fetch('/api/admin/rank/config/campus/rename', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ old_name: oldName, new_name: newName })
      });
      var j = await r.json();
      if (j && j.ok) { await refreshRankUI(); }
      else { alert('失败：' + ((j && j.error) || '未知错误')); }
    } catch (e) { alert('失败，请重试。'); }
  }

  async function deleteRankCampus(name) {
    if (!confirm('删除校区「' + name + '」？')) return;
    try {
      var r = await fetch('/api/admin/rank/config/campus/delete', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name })
      });
      var j = await r.json();
      if (j && j.ok) { await refreshRankUI(); }
      else { alert('失败：' + ((j && j.error) || '未知错误')); }
    } catch (e) { alert('失败，请重试。'); }
  }

  /* ==================== 录入台（管理员） ==================== */
  async function renderAdminRankEntry() {
    var view = document.getElementById('view');
    if (!S.isAdmin) {
      view.innerHTML = emptyState({ icon: '🔒', title: '这个页面只有管理员能看', desc: '', btns: '' });
      return;
    }
    ADMIN_VIEW.mode = 'rank-entry';
    view.innerHTML = '<div class="empty">正在读取数据…</div>';

    var rank = null, ov = null;
    try {
      var r1 = await fetch('/api/admin/rank?level=' + encodeURIComponent(RANK_VIEW.level), { credentials: 'same-origin' });
      var j1 = await r1.json();
      if (j1 && j1.ok) rank = j1;
      var r2 = await fetch('/api/admin/rank/overrides', { credentials: 'same-origin' });
      var j2 = await r2.json();
      if (j2 && j2.ok) ov = j2;
    } catch (e) {}

    if (!rank) {
      view.innerHTML = emptyState({ icon: '⚠', title: '读不到数据', desc: '检查网关是否正常。', btns: '' });
      return;
    }

    var overrides = (ov && ov.overrides) || {};
    var teachers = rank.teachers || [];

    var h = '';
    h += '<div class="pagehead"><div class="ph-txt"><h1>录入台</h1>' +
         '<p class="ph-sub">人工修正老师的应升 / 升学。修正值会覆盖自动计算，只在 PK 榜上生效，不影响老师端数据。留空 = 恢复自动值。</p></div></div>';

    if (!teachers.length) {
      h += emptyState({ icon: '▤', title: '还没有老师数据', desc: '', btns: '' });
      view.innerHTML = h;
      return;
    }

    h += '<div style="background:var(--card);border:1px solid var(--line-soft);border-radius:var(--radius);overflow:hidden">';
    h += '<div style="display:grid;grid-template-columns:minmax(100px,1fr) 80px 80px 80px 80px 90px;gap:12px;padding:10px 16px;font-size:11px;color:var(--ink-3);background:var(--bg-c)">' +
         '<span>老师</span><span style="text-align:right">自动应升</span><span style="text-align:right">自动升学</span>' +
         '<span style="text-align:right">修正应升</span><span style="text-align:right">修正升学</span><span style="text-align:right">操作</span></div>';

    teachers.forEach(function (t) {
      var ovr = overrides[t.sub] || {};
      var hasDen = typeof ovr.den === 'number';
      var hasEnr = typeof ovr.enrolled === 'number';
      h += '<div style="display:grid;grid-template-columns:minmax(100px,1fr) 80px 80px 80px 80px 90px;gap:12px;padding:12px 16px;border-top:1px solid var(--line-soft);align-items:center">' +
           '<span style="font-size:14px;color:var(--ink);font-weight:500">' + esc(t.name) +
           (t.campus ? '<span style="font-size:12px;color:var(--ink-3);font-weight:400"> · ' + esc(t.campus) + '</span>' : '') + '</span>' +
           '<span style="text-align:right;font-size:14px;color:var(--ink-2)">' + t.den + '</span>' +
           '<span style="text-align:right;font-size:14px;color:var(--ink-2)">' + t.enrolled + '</span>' +
           '<input type="number" min="0" placeholder="自动" value="' + (hasDen ? ovr.den : '') + '" style="text-align:right;padding:6px 8px;border-radius:6px;border:1px solid var(--line);font-size:14px;width:100%" data-entry-den="' + esc(t.sub) + '">' +
           '<input type="number" min="0" placeholder="自动" value="' + (hasEnr ? ovr.enrolled : '') + '" style="text-align:right;padding:6px 8px;border-radius:6px;border:1px solid var(--line);font-size:14px;width:100%" data-entry-enr="' + esc(t.sub) + '">' +
           '<button style="padding:6px 12px;border-radius:6px;background:var(--brand-soft);color:var(--brand-deep);border:1px solid var(--brand-line);font-size:13px;cursor:pointer;font-weight:600" data-entry-save="' + esc(t.sub) + '">保存</button>' +
           '</div>';
    });
    h += '</div>';
    h += '<div style="margin-top:14px;font-size:12px;color:var(--ink-3)">带「修正」标记的老师在 PK 榜上会用修正值计算。</div>';

    view.innerHTML = h;
  }

  async function saveTeacherOverride(sub) {
    var denInp = document.querySelector('[data-entry-den="' + sub + '"]');
    var enrInp = document.querySelector('[data-entry-enr="' + sub + '"]');
    var denRaw = denInp ? denInp.value.trim() : '';
    var enrRaw = enrInp ? enrInp.value.trim() : '';
    var den = denRaw === '' ? null : parseInt(denRaw, 10);
    var enr = enrRaw === '' ? null : parseInt(enrRaw, 10);
    if (den !== null && (isNaN(den) || den < 0)) { alert('应升要是非负整数'); return; }
    if (enr !== null && (isNaN(enr) || enr < 0)) { alert('升学要是非负整数'); return; }

    try {
      var r = await fetch('/api/admin/rank/override', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject: sub, den: den, enrolled: enr, note: '' })
      });
      var j = await r.json();
      if (j && j.ok) {
        await renderAdminRankEntry();
      } else {
        alert('保存失败：' + ((j && j.error) || '未知错误'));
      }
    } catch (e) {
      alert('保存失败，请重试。');
    }
  }

  /* ==================== 审计（管理员） ==================== */
  async function renderAdminRankAudit() {
    var view = document.getElementById('view');
    if (!S.isAdmin) {
      view.innerHTML = emptyState({ icon: '🔒', title: '这个页面只有管理员能看', desc: '', btns: '' });
      return;
    }
    ADMIN_VIEW.mode = 'rank-audit';
    view.innerHTML = '<div class="empty">正在读取审计记录…</div>';

    var data = null;
    try {
      var r = await fetch('/api/admin/rank/audit', { credentials: 'same-origin' });
      var j = await r.json();
      if (j && j.ok) data = j;
    } catch (e) {}

    if (!data) {
      view.innerHTML = emptyState({ icon: '⚠', title: '读不到审计记录', desc: '检查网关是否正常。', btns: '' });
      return;
    }

    var h = '';
    h += '<div class="pagehead"><div class="ph-txt"><h1>审计</h1>' +
         '<p class="ph-sub">PK 相关的操作留痕：录入台改数、片区映射与排除名单的改动。</p></div></div>';

    if (!data.items.length) {
      h += emptyState({ icon: '▤', title: '还没有审计记录', desc: '', btns: '' });
    } else {
      var actName = {
        'rank.override': '录入台改数',
        'rank.config.regions': '改片区映射',
        'rank.config.excluded': '改排除名单'
      };
      h += '<div style="background:var(--card);border:1px solid var(--line-soft);border-radius:var(--radius);overflow:hidden">';
      data.items.forEach(function (it) {
        h += '<div style="display:flex;gap:14px;padding:12px 16px;border-bottom:1px solid var(--line-soft);align-items:flex-start">' +
             '<span style="font-size:12px;color:var(--ink-3);white-space:nowrap;min-width:130px">' + esc(String(it.at || '').slice(0, 16)) + '</span>' +
             '<span style="font-size:13px;color:var(--brand-deep);font-weight:600;min-width:110px">' + (actName[it.action] || it.action) + '</span>' +
             '<span style="flex:1;font-size:13px;color:var(--ink-2);word-break:break-all">' + esc(it.detail || '') + '</span>' +
             '</div>';
      });
      h += '</div>';
    }

    view.innerHTML = h;
  }

  /* 点击事件：总览点老师 → 老师页点班级 → 返回按钮回上一级 */
  document.addEventListener('change', async function (e) {
    var monthSelect = e.target && e.target.closest('[data-rank-month]');
    if (!monthSelect) return;
    RANK_VIEW.month = monthSelect.value;
    await renderAdminRank();
  });

  document.addEventListener('click', async function (e) {
    var t = e.target;
    if (!t || !t.closest) return;

    var back = t.closest('[data-admin-back]');
    if (back) {
      await adminGoBack();
      return;
    }

    var tea = t.closest('[data-admin-teacher]');
    if (tea) {
      await renderAdminTeacher(tea.getAttribute('data-admin-teacher'));
      return;
    }

    var cls = t.closest('[data-admin-class]');
    if (cls) {
      renderAdminClassView(cls.getAttribute('data-admin-class'));
      return;
    }

    var rl = t.closest('[data-rank-level]');
    if (rl) {
      RANK_VIEW.level = rl.getAttribute('data-rank-level');
      RANK_VIEW.scope = 'total';
      await renderAdminRank();
      return;
    }
    var rp = t.closest('[data-rank-period]');
    if (rp) {
      RANK_VIEW.period = rp.getAttribute('data-rank-period') === 'month' ? 'month' : 'total';
      RANK_VIEW.scope = 'total';
      await renderAdminRank();
      return;
    }
    var rd = t.closest('[data-rank-dim]');
    if (rd) {
      RANK_VIEW.dim = rd.getAttribute('data-rank-dim');
      await renderAdminRank();
      return;
    }

    var rs = t.closest('[data-rank-scope]');
    if (rs) {
      RANK_VIEW.scope = rs.getAttribute('data-rank-scope');
      await renderAdminRank();
      return;
    }

    var rcs = t.closest('[data-rank-config-save]');
    if (rcs) {
      await saveRankConfig();
      return;
    }

    var ra = t.closest('[data-region-add]');
    if (ra) {
      await addRankRegion();
      return;
    }

    var rn = t.closest('[data-region-rename]');
    if (rn) {
      await renameRankRegion(rn.getAttribute('data-region-rename'));
      return;
    }

    var rdl = t.closest('[data-region-del]');
    if (rdl) {
      await deleteRankRegion(rdl.getAttribute('data-region-del'));
      return;
    }

    var ca = t.closest('[data-campus-add]');
    if (ca) {
      await addRankCampus();
      return;
    }

    var crn = t.closest('[data-campus-rename]');
    if (crn) {
      await renameRankCampus(crn.getAttribute('data-campus-rename'));
      return;
    }

    var cdl = t.closest('[data-campus-del]');
    if (cdl) {
      await deleteRankCampus(cdl.getAttribute('data-campus-del'));
      return;
    }

    var csa = t.closest('[data-campus-region-save]');
    if (csa) {
      await saveCampusAssign();
      return;
    }

    var entry = t.closest('[data-entry-save]');
    if (entry) {
      await saveTeacherOverride(entry.getAttribute('data-entry-save'));
      return;
    }
  });
})();
