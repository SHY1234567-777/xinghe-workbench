  /* ============================================================
   * 管理后台 · 总览页（2026-12-05）
   *
   * 管理员看所有老师的教学数据 + 升学待办完成情况，按校区分组。
   * 三层结构：
   *   顶部汇总卡（全站 + 按校区）
   *   老师列表（按校区分组，组内按逾期降序）
   *   下钻：点老师看班级明细 → 点班级看老师自己的规划页面（只读）
   *
   * 数据来自网关 /api/admin/overview（后端已按校区分组、算好完成率）。
   * 完成率口径与老师端班级矩阵一致，这里不重复计算。
   * ============================================================ */

  /* 侧栏「管理后台」入口：登录后确认是管理员才显示，否则藏起来 */
  function updateAdminNav() {
    var el = document.getElementById('nav-admin');
    if (!el) return;
    el.hidden = !S.isAdmin;
  }

  var ADMIN_VIEW = { mode: 'overview', teacher: null };  // mode: overview | teacher

  function pctBar(rate) {
    var r = Math.max(0, Math.min(100, rate || 0));
    var color = r >= 80 ? '#5B8C4E' : (r >= 50 ? '#C08A3E' : '#C0563E');
    return '<span style="display:inline-flex;align-items:center;gap:6px">' +
      '<span style="width:64px;height:8px;border-radius:4px;background:var(--bg-c);overflow:hidden;display:inline-block">' +
      '<span style="display:block;height:100%;width:' + r + '%;background:' + color + ';border-radius:4px"></span>' +
      '</span><b style="font-size:13px;color:var(--ink)">' + r + '%</b></span>';
  }

  async function renderAdminOverview() {
    var view = document.getElementById('view');
    if (!S.isAdmin) {
      view.innerHTML = emptyState({ icon: '🔒', title: '这个页面只有管理员能看', desc: '', btns: '' });
      return;
    }
    ADMIN_VIEW.mode = 'overview';
    ADMIN_VIEW.teacher = null;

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
    h += '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px">';
    h += statCard('老师', t.teacher_count, '人');
    h += statCard('学生', t.student_count, '人');
    h += statCard('待办完成率', pctBar(t.todo_rate), '');
    h += statCard('逾期', t.overdue, '条');
    h += '</div>';

    /* ---- 校区汇总卡 ---- */
    if (data.campuses.length) {
      h += '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:16px">';
      data.campuses.forEach(function (c) {
        h += '<div style="flex:1;min-width:140px;background:var(--card);border:1px solid var(--line-soft,#eee);border-radius:10px;padding:10px 12px">' +
             '<div style="font-size:13px;font-weight:500;color:var(--ink);margin-bottom:6px">' + esc(c.name) + '</div>' +
             '<div style="font-size:12px;color:var(--ink-3);line-height:1.7">' +
             c.teacher_count + ' 老师 · ' + c.student_count + ' 学生</div>' +
             '<div style="margin-top:4px">' + pctBar(c.todo_rate) + '</div>' +
             (c.overdue ? '<div style="font-size:12px;color:#C0563E;margin-top:4px">逾期 ' + c.overdue + '</div>' : '') +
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
        h += '<div style="margin:18px 0 8px;font-size:14px;font-weight:500;color:var(--ink);display:flex;align-items:baseline;gap:8px">' +
             '<span>▍ ' + esc(c) + '</span>' +
             (g ? '<span style="font-size:12px;color:var(--ink-3);font-weight:400">' +
                  g.teacher_count + ' 老师 · ' + g.student_count + ' 学生 · 完成率 ' + g.todo_rate + '%</span>' : '') +
             '</div>';
      }
      h += '<div style="display:flex;align-items:center;gap:12px;background:var(--card);border:1px solid var(--line-soft,#eee);' +
           'border-radius:10px;padding:10px 14px;margin-bottom:8px;cursor:pointer" data-admin-teacher="' + esc(tc.sub) + '">' +
           '<span style="font-size:14px;font-weight:500;color:var(--ink);min-width:72px">' + esc(tc.name) + '</span>' +
           '<span style="font-size:12px;color:var(--ink-3);min-width:80px">' + tc.class_count + ' 班 / ' + tc.student_count + ' 学生</span>' +
           '<span style="flex:1">' + pctBar(tc.todo_rate) + '</span>' +
           (tc.overdue ? '<span style="font-size:12px;color:#C0563E;font-weight:500">逾期 ' + tc.overdue + '</span>' : '') +
           '<span style="font-size:12px;color:var(--ink-4)">›</span>' +
           '</div>';
    });

    view.innerHTML = h;
  }

  function statCard(label, value, unit) {
    return '<div style="flex:1;min-width:110px;background:var(--card);border:1px solid var(--line-soft,#eee);border-radius:10px;padding:12px 14px">' +
           '<div style="font-size:12px;color:var(--ink-3);margin-bottom:4px">' + label + '</div>' +
           '<div style="font-size:18px;font-weight:500;color:var(--ink)">' + value + (unit ? ' <span style="font-size:12px;color:var(--ink-3);font-weight:400">' + unit + '</span>' : '') + '</div>' +
           '</div>';
  }

  /* 下钻：看某个老师的班级明细 */
  async function renderAdminTeacher(sub) {
    var view = document.getElementById('view');
    ADMIN_VIEW.mode = 'teacher';
    ADMIN_VIEW.teacher = sub;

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
         '<span class="ph-sub" style="margin-top:0">' +
         '<a href="#/admin" style="color:var(--ink-2)">‹ 返回总览</a></span>' +
         '<h2 style="margin:6px 0 0">' + esc(data.name) +
         '　<span style="font-size:13px;color:var(--ink-3);font-weight:400">' +
         (data.campus ? esc(data.campus) + ' · ' : '') + classes.length + ' 班 · ' + students.length + ' 学生</span></h2>' +
         '</div></div>';

    if (!classes.length) {
      h += emptyState({ icon: '▤', title: '这位老师还没有班级', desc: '', btns: '' });
      view.innerHTML = h;
      return;
    }

    h += '<div style="font-size:13px;color:var(--ink-3);margin-bottom:10px">点某个班，看老师自己的升学规划页面（只读，不能改）</div>';

    classes.forEach(function (c) {
      var cnt = students.filter(function (s) { return s.class_id === c.id; }).length;
      var lvName = { star1: '星1', star2: '星2', star3: '星3' }[c.level] || (c.level || '未定级');
      h += '<div style="display:flex;align-items:center;gap:12px;background:var(--card);border:1px solid var(--line-soft,#eee);' +
           'border-radius:10px;padding:12px 14px;margin-bottom:8px;cursor:pointer" data-admin-class="' + esc(c.id) + '">' +
           '<span style="font-size:14px;font-weight:500;color:var(--ink)">' + esc(c.name) + '</span>' +
           '<span style="font-size:12px;color:var(--ink-3)">' + esc(lvName) + '</span>' +
           '<span style="font-size:12px;color:var(--ink-3)">' + cnt + ' 学生</span>' +
           '<span style="font-size:12px;color:var(--ink-3)">第 ' + (c.lesson_no || 1) + ' 课</span>' +
           (c.closed ? '<span style="font-size:12px;color:var(--ink-3)">已结课</span>' : '') +
           '<span style="flex:1"></span>' +
           '<span style="font-size:12px;color:var(--ink-4)">›</span>' +
           '</div>';
    });

    view.innerHTML = h;
  }

  /* 只读视角：看老师自己的升学规划页面（完整班级矩阵）。
   * 数据来自后端 /api/admin/teacher/{sub}/matrix（口径与老师端一致），
   * 复用现有的 todoMatrixHtml / todoCardsHtml 渲染，所以矩阵和老师端一模一样。
   * 渲染后禁掉所有交互（data-tdcell / data-tdproof / 照片缩略图），保证只读。 */
  async function renderAdminClassView(classId) {
    var view = document.getElementById('view');
    var sub = ADMIN_VIEW.teacher;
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
         '<span class="ph-sub" style="margin-top:0">' +
         '<a href="#/admin" style="color:var(--ink-2)">‹ 返回总览</a></span>' +
         '<h2 style="margin:6px 0 0">' + esc(b.name || '班级') +
         '　<span style="font-size:13px;color:var(--ink-3);font-weight:400">' +
         '只读 · ' + esc(b.levelName) + ' · ' + b.students.length + ' 学生 · 第 ' + b.lessonNo + ' 课</span></h2>' +
         '</div></div>';

    /* 顶部统计条：完成情况（与老师端同口径） */
    if (b.hasTpl && b.stat) {
      var done = b.stat.done || 0;
      var rate = b.dueTotal ? Math.round(done / b.dueTotal * 100) : 0;
      h += '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px">';
      h += '<span class="td-k" style="font-size:13px;color:var(--ink-2)">已填 <b style="color:#5B8C4E">' + done + '</b> / ' + b.dueTotal + '</span>';
      h += '<span class="td-k" style="font-size:13px;color:var(--ink-2)">完成率 <b>' + rate + '%</b></span>';
      if (b.stat.overdue) h += '<span class="td-bad" style="font-size:13px;color:#C0563E">逾期 ' + b.stat.overdue + '</span>';
      if (b.stat.lack) h += '<span class="td-warn" style="font-size:13px;color:#C08A3E">缺证据 ' + b.stat.lack + '</span>';
      if (b.stat.todo) h += '<span class="td-k" style="font-size:13px;color:var(--ink-2)">待填 ' + b.stat.todo + '</span>';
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
    /* 照片缩略图：复用现有的批量签名填充（todoHydrateThumbs），
     * 照片路径是 users/{老师uid}/todo/... 完整路径，签名的 URL 谁拿到谁可读，
     * 所以管理员能直接看到目标老师拍的照片。签不到就自动隐藏，不显示破图。 */
    if (typeof todoHydrateThumbs === 'function') {
      todoHydrateThumbs();
    }
  }

  /* 点击事件：总览点老师 → 老师页点班级 */
  document.addEventListener('click', async function (e) {
    var t = e.target;
    if (!t || !t.closest) return;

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
  });
})();
