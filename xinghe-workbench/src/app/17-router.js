  /* ==================== 路由 ==================== */
  /* 主动路由：不依赖 hashchange 事件。
   * 预览面板 / iframe 环境下 hashchange 可能不触发，靠事件就会点不动。 */
  async function go(h) {
    /* 带着未确认改动离开页面：先落库，别把老师改的东西吞掉 */
    if (S.pendingEdit && S.pendingEdit.ops.length) await applyPendingEdit();
    S.currentHash = h;
    S.scrollY = 0;
    S.openPanel = null;
    S.editingProfile = false;
    S.recForm = false;
    S.editingRecord = null;
    S.statusPanel = false;
    /* 升学待办的填写面板是独立打开的，切页要收掉，否则会盖在新页面上 */
    S.todoCell = null;
    /* 地址栏的 ?sharecode= 是平台网关的通行证。
     * 以前这里只写 hash，query 当场被抹掉 —— 老师刷新、收藏、
     * 或者从微信里二次打开链接，就没了分享码，所有接口请求一律 403。
     * 这里 pathname + search + hash 一起写回去。 */
    try {
      var hh = String(h || '');
      history.replaceState(null, '', location.pathname + location.search + (hh.charAt(0) === '#' ? hh : ('#' + hh)));
    } catch (e) { /* file:// 或 sandbox 下可能被拒，忽略 */ }
    route(h);
  }

  /* 六个区 = 六个导航项。教学和升学是「一组多页」，用二级 tab 切，
   * 所以给新地址做了别名：老链接（#/schedule 等）照样能开，
   * 收藏过的旧地址不会失效。 */
  var HASH_ALIAS = {
    '#/teach': '#/schedule',
    '#/teach/show': '#/show',
    /* 老的资料页地址重定向回教学首页，收藏链接不会白屏 */
    '#/teach/plans': '#/teach',
    '#/plans': '#/teach',
    '#/promo/follow': '#/follow'
  };

  var SUBNAV_GROUPS = [
    {
      test: /^#\/(teach|schedule|show)/,
      tabs: [
        { h: '#/teach', n: '排课与课次' },
        { h: '#/teach/show', n: '课堂展示' },
        { h: '#/teach/attendance', n: '出勤汇总' }
      ]
    },
    {
      test: /^#\/(promo|follow)/,
      tabs: [
        { h: '#/promo', n: '数据视角' },
        { h: '#/promo/mine', n: '我的数据' },
        { h: '#/promo/follow', n: '跟进视角' },
        { h: '#/promo/todo', n: '升学待办' }
      ]
    },
    {
      test: /^#\/admin/,
      tabs: [
        { h: '#/admin/rank', n: '数据PK榜' },
        { h: '#/admin/rank-entry', n: '录入台' },
        { h: '#/admin/rank-config', n: 'PK配置' },
        { h: '#/admin/rank-audit', n: '审计' },
        { h: '#/admin', n: '总览' }
      ]
    }
  ];

  /* 二级 tab：教学组 / 升学组内部切页。
   * 放在 #view 外面，页面整体重渲染也不会把它冲掉。 */
  function renderSubnav(rawHash) {
    var box = document.getElementById('subnav');
    if (!box) return;
    var cur = HASH_ALIAS[rawHash] || rawHash;
    var grp = null;
    for (var i = 0; i < SUBNAV_GROUPS.length; i++) {
      if (SUBNAV_GROUPS[i].test.test(cur)) { grp = SUBNAV_GROUPS[i]; break; }
    }
    if (!grp) { box.className = ''; box.innerHTML = ''; return; }
    /* 带班级 id 的待办地址（#/promo/todo/c123）也要点亮「升学待办」这个 tab */
    if (cur.indexOf('#/promo/todo') === 0) cur = '#/promo/todo';
    box.className = 'subnav on';
    box.innerHTML = grp.tabs.map(function (t) {
      var target = HASH_ALIAS[t.h] || t.h;
      return '<button class="sntab' + (cur === target ? ' on' : '') + '" data-nav="' + t.h + '">' + t.n + '</button>';
    }).join('');
  }

  /* AI 悬浮球：在 AI 页时它变成「回到今天」，等于一个出口。
   * 否则老师进了 AI 只能靠侧栏回去，容易迷路。 */
  function updateAiFab() {
    var fab = document.getElementById('aiFab');
    if (!fab) return;
    var onAi = (S.currentHash === '#/ai');
    fab.setAttribute('data-nav', onAi ? '#/' : '#/ai');
    fab.innerHTML = onAi
      ? '<span class="fab-ic">&lsaquo;</span><span>回到今天</span>'
      : '<span class="fab-ic">星</span><span>问小星</span>';
  }

  async function route(passedHash) {
    var raw = passedHash || location.hash || '#/';
    var hash = HASH_ALIAS[raw] || raw;
    if (hash.indexOf('#/student/') === 0 && S.studentPageHash !== hash) {
      S.studentPageHash = hash;
      S.tab = 'overview';
      S.weeklyForm = false; S.weeklyEditId = null;
      S.recForm = false; S.editLogId = null; S.recAi = false;
    } else if (hash.indexOf('#/student/') !== 0) {
      S.studentPageHash = '';
    }
    S.currentHash = hash;
    /* 登录门禁：没登录不许进任何页面。
     * 不加这道判断的话，从侧栏点「学生信息 / 作业」就绕过去了，
     * 老师会以为进去了、然后开始建班，其实一条都存不上（写入会被云端拒绝）。 */
    if (!S.cloudSignedIn) { renderSubnav(''); renderLogin(); return; }
    /* 管理后台只给管理员。非管理员不该看到那个「只有管理员能看」的占位页，
     * 连地址栏里的 #/admin 也一并抹掉，直接回今天。
     * 用 replaceState 而不是 location.hash=：不触发第二次路由，避免渲染两遍。 */
    if (hash.indexOf('#/admin') === 0 && !S.isAdmin) {
      try {
        history.replaceState(null, '', location.pathname + location.search + '#/');
      } catch (e3) { /* file:// 下可能不让改，忽略 */ }
      raw = '#/'; hash = '#/'; S.currentHash = '#/';
    }
    /* 登录成功后把整幅登录版式摘掉，侧栏和内容区回到正常布局 */
    document.body.classList.remove('login-mode');
    var view = document.getElementById('view');
    /* 侧栏高亮：路由前缀 → 菜单项。抽成表，以后加页面只加一行 */
    var NAV_MAP = [
      ['#/teach', 'nav-teach'],
      ['#/schedule', 'nav-teach'],
      ['#/show', 'nav-teach'],
      ['#/students', 'nav-students'],
      ['#/student/', 'nav-students'],
      ['#/promo', 'nav-promo'],
      ['#/follow', 'nav-promo'],
      ['#/forms', 'nav-forms'],
      ['#/form/', 'nav-forms'],
      ['#/homework', 'nav-homework'],
      ['#/report', 'nav-report'],
      ['#/todo', 'nav-today'],
      ['#/remind', 'nav-remind'],
      ['#/remindpush', 'nav-remind'],
      ['#/admin', 'nav-admin']
    ];
    var hitNav = '';
    for (var ni = 0; ni < NAV_MAP.length; ni++) {
      if (hash.indexOf(NAV_MAP[ni][0]) === 0) { hitNav = NAV_MAP[ni][1]; break; }
    }
    /* 首页的 hash 是 '#/'，用什么前缀都匹配得上，单独判。
     * AI 页不属于任何一区，干脆不高亮，避免"明明在 AI 页，今天却亮着"。 */
    var isHome = (hash === '#/' || hash === '#' || hash === '');
    var onNav = hitNav || (isHome ? 'nav-today' : '');
    ['nav-today', 'nav-teach', 'nav-students', 'nav-promo', 'nav-forms', 'nav-homework', 'nav-report', 'nav-remind', 'nav-admin'
    ].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.className = (id === onNav) ? 'on' : '';
    });

    renderSubnav(raw);
    window.scrollTo(0, S.scrollY);

    if (hash === '#/todo' || hash === '#/todo/') {
      await renderTodo();
    } else if (hash === '#/schedule' || hash === '#/schedule/') {
      await renderSchedule();
    } else if (hash === '#/teach/attendance' || hash === '#/teach/attendance/') {
      await renderAttendance();
    } else if (hash === '#/homework' || hash === '#/homework/') {
      await renderHomework();
    } else if (hash === '#/students' || hash === '#/students/') {
      await renderStudents(true);
    } else if (hash === '#/promo' || hash === '#/promo/') {
      await renderPromo();
    } else if (hash === '#/promo/mine' || hash === '#/promo/mine/') {
      await renderPromoMine();
    } else if (hash.indexOf('#/promo/todo') === 0) {
      /* 支持 #/promo/todo/<classId>：首页提醒点进来要直接落到那个班 */
      var todoCid = hash.replace('#/promo/todo', '').replace(/^\//, '');
      if (todoCid) S.todoClass = todoCid;
      await renderTodoBoard();
    } else if (hash === '#/show' || hash === '#/show/') {
      await renderShow();
    } else if (hash === '#/follow' || hash === '#/follow/') {
      await renderFollow();
    } else if (hash === '#/forms' || hash === '#/forms/') {
      await renderForms();
    } else if (hash === '#/form/new') {
      await renderFormNew();
    } else if (hash.indexOf('#/form/') === 0) {
      await renderFormDetail(hash.replace('#/form/', ''));
    } else if (hash === '#/ai' || hash === '#/ai/') {
      await renderAi();
    } else if (hash === '#/remind' || hash === '#/remind/') {
      await renderRemind();
    } else if (hash === '#/remindpush' || hash === '#/remindpush/') {
      await renderRemindPush();
    } else if (hash === '#/admin' || hash === '#/admin/') {
      await renderAdminOverview();
    } else if (hash === '#/admin/rank' || hash === '#/admin/rank/') {
      await renderAdminRank();
    } else if (hash === '#/admin/rank-entry' || hash === '#/admin/rank-entry/') {
      await renderAdminRankEntry();
    } else if (hash === '#/admin/rank-config' || hash === '#/admin/rank-config/') {
      await renderAdminRankConfig();
    } else if (hash === '#/admin/rank-audit' || hash === '#/admin/rank-audit/') {
      await renderAdminRankAudit();
    } else if (hash === '#/report' || hash === '#/report/') {
      await renderReport();
    } else if (hash.indexOf('#/student/') === 0) {
      await renderStudent(hash.replace('#/student/', ''));
    } else if (hash.indexOf('#/class/') === 0) {
      await renderClass(hash.replace('#/class/', ''));
    } else {
      S.openPanel = null;
      await renderHome();
    }
    /* 提醒角标：切页时顺手刷新，不阻塞渲染 */
    updateRemindBadge();
    updateAiFab();
  }
