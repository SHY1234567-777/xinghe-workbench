  /* ==================== 学生列表 + 全局搜索 ==================== */
  function hl(text, q) {
    var t = String(text || '');
    if (!q) return esc(t);
    var i = t.toLowerCase().indexOf(String(q).toLowerCase());
    if (i < 0) return esc(t);
    return esc(t.slice(0, i)) + '<mark>' + esc(t.slice(i, i + q.length)) + '</mark>' + esc(t.slice(i + q.length));
  }

  /* forceShell=true 时重建整页（页头/搜索框）；平时只换 #stuBody。
   * 搜索框必须「原地不动」——整页重渲染会把输入法的组词状态一起干掉，
   * 表现就是中文打不出来、敲一个字母冒一堆。 */
  async function renderStudents(forceShell) {
    var all = await DB.listAllStudents();
    var classes = sortClassesForPick(await DB.listClasses());
    var q = S.stuSearch || '';
    var h = '';

    if (!classes.length) {
      document.getElementById('view').innerHTML = emptyState({
        icon: '+',
        title: '还没有学生',
        desc: '先建一个班，再把学生加进来。<br>也可以只建班，学生以后再补。',
        btns: '<button class="btn-primary" data-newclass="1">新建班级</button>' +
              '<button class="btn-ghost" data-newstu="1">添加学生</button>'
      });
      S.dbStats = { classes: 0, students: 0 };
      renderAllModals();
      return;
    }

    /* 班级范围：没选过就落在第一个班，避免一进来 79 人全铺开 */
    var clsCount = {};
    all.forEach(function (x) { clsCount[x.classId] = (clsCount[x.classId] || 0) + 1; });
    var activeCls = S.stuClass;
    if (!activeCls || (activeCls !== 'all' && !classes.some(function (c) { return c.id === activeCls; }))) {
      activeCls = classes.length ? classes[0].id : 'all';
      S.stuClass = activeCls;
    }
    var single = activeCls !== 'all';
    var activeName = '';
    var activeClosed = false;
    classes.forEach(function (c) {
      if (c.id === activeCls) { activeName = c.name; activeClosed = !!c.closed; }
    });
    var scope;
    if (single) {
      scope = all.filter(function (x) { return x.classId === activeCls; });
    } else {
      /* 全部班级：结课班的学生整体排到后面，组内顺序不动 */
      var idx = {};
      all.forEach(function (x, i) { idx[x.id] = i; });
      scope = all.slice().sort(function (a, b) {
        var ca = a.classClosed ? 1 : 0;
        var cb = b.classClosed ? 1 : 0;
        return ca !== cb ? ca - cb : (idx[a.id] || 0) - (idx[b.id] || 0);
      });
    }

    /* 改状态前拍下当前页完整行序（不按资料筛选），确认前名单保持这个顺序 */
    S.rosterOrder = scope.map(function (x) { return x.id; });
    S.rosterOrderKey = S.currentHash || '';

    /* 骨架：页头 + 搜索框，只在没有或强制重建时铺一次 */
    if (forceShell || !document.getElementById('stuBody')) {
      var shell = '';
      shell += '<div class="pagehead"><div class="ph-txt"><h1>学生信息</h1>' +
               '<span class="muted num" id="stuHeadInfo">' +
               (single ? esc(activeName) + (activeClosed ? '（已结课）' : '') + ' · ' + scope.length + ' 人' : '全部 ' + all.length + ' 人 · ' + classes.length + ' 个班') +
               '</span></div><div class="ph-actions">' +
               '<button class="btn-ghost" data-wkopen="1" title="读的是这台电脑上登录的微信（需先跑 tools\\setup-wechat.bat 装一次）。换电脑或用手机打开时走不通，可以改用「粘贴识别周自评」">从微信拉周自评 · 仅本机</button>' +
               '<button class="btn-ghost" data-pfopen="1" title="读的是这台电脑上登录的微信（需先跑 tools\\setup-wechat.bat 装一次）。换电脑或用手机打开时走不通，可以改用「粘贴识别」">从微信拉信息表 · 仅本机</button>' +
               '<button class="btn-ghost" data-hoopen="1">交接学生</button>' +
               '<button class="btn-ghost" data-cjopen="1" title="教务发的晨讲表（Excel/截图），按姓名+学校专业对应到人，填进「晨讲」字段">导入晨讲表</button>' +
               '<button class="btn-ghost" data-newstu="1">+ 添加学生</button>' +
               '</div></div>';
      shell += '<div class="searchwrap"><span class="ic">⌕</span>' +
               '<input class="bigsearch" id="stuSearch" autocomplete="off" ' +
               'placeholder="搜姓名、学校、梦想、周自评、录音、聊天记录…" value="' + esc(q) + '">' +
               '<button class="clr" data-sclear="1"' + (q ? '' : ' style="display:none"') + '>×</button>' +
               '</div>';
      shell += '<div class="searchhint">心理疾病字段不参与搜索 · 搜「抑郁」「焦虑」不会命中任何学生</div>';
      shell += '<div id="stuBody"></div>';
      document.getElementById('view').innerHTML = shell;
      bindStuSearch();
    } else {
      var hi = document.getElementById('stuHeadInfo');
      if (hi) {
        hi.textContent = single ? (activeName + (activeClosed ? '（已结课）' : '') + ' · ' + scope.length + ' 人')
                                : ('全部 ' + all.length + ' 人 · ' + classes.length + ' 个班');
      }
    }

    if (q.trim()) {
      var r = await DB.searchAll(q);
      var total = r.students.length + r.weeklies.length + r.records.length;

      if (!total) {
        h += '<div class="sres-none">搜「' + esc(q) + '」什么都没找到<br>' +
             '<span class="small">换个词试试：学校名、家乡、梦想里的词、周自评里的说法都行</span></div>';
      }

      if (r.students.length) {
        h += '<div class="sres-block"><div class="sres-h">学生<span class="n">' + r.students.length + ' 人命中</span></div>';
        r.students.forEach(function (x) {
          h += '<div class="sres-item" data-nav="#/student/' + x.id + '">' +
               '<span class="who">' + esc(x.name) + '</span>' +
               '<span class="meta">' + esc(x.className) + ' · ' + esc(x.statusName) + '</span>' +
               '<span class="snip">命中字段：' + x.matched.map(function (m) { return hl(m, q); }).join('、') + '</span></div>';
        });
        h += '</div>';
      }

      if (r.weeklies.length) {
        h += '<div class="sres-block"><div class="sres-h">周自评<span class="n">' + r.weeklies.length + ' 条命中</span></div>';
        r.weeklies.forEach(function (w) {
          h += '<div class="sres-item" data-nav="#/student/' + w.studentId + '">' +
               '<span class="who">' + esc(w.who.name) + '</span>' +
               '<span class="meta">第 ' + w.weekNo + ' 周 · ' + esc(w.field) + '</span>' +
               '<span class="snip">' + hl(w.snippet, q) + '</span></div>';
        });
        h += '</div>';
      }

      if (r.records.length) {
        h += '<div class="sres-block"><div class="sres-h">录音 / 聊天<span class="n">' + r.records.length + ' 条命中</span></div>';
        r.records.forEach(function (d) {
          h += '<div class="sres-item" data-nav="#/student/' + d.studentId + '">' +
               '<span class="who">' + esc(d.who.name) + '</span>' +
               '<span class="meta">' + esc(d.typeName) + ' · ' + d.date.slice(5).replace('-', '/') + ' · ' + d.hitIn + '</span>' +
               '<span class="snip">' + hl(d.snippet, q) + '</span></div>';
        });
        h += '</div>';
      }

      var _b2 = document.getElementById('stuBody');
      if (_b2) _b2.innerHTML = h;
      renderAllModals();
      return;
    }

    /* 分班级切换 */
    h += '<div class="classtabs"><span class="ctl">班级</span>';
    classes.forEach(function (c) {
      h += '<button class="ctab' + (activeCls === c.id ? ' on' : '') + (c.closed ? ' closed' : '') + '" data-scls="' + c.id + '">' +
           '<span class="full">' + esc(c.name) + (c.closed ? '<i class="cltag">结课</i>' : '') + '</span>' +
           '<span class="short">' + esc(c.name.replace(/\s*班$/, '')) + (c.closed ? '·结' : '') + '</span>' +
           '<b>' + (clsCount[c.id] || 0) + '人</b></button>';
    });
    h += '<button class="ctab all' + (activeCls === 'all' ? ' on' : '') + '" data-scls="all">' +
         '<span class="full">全部班级</span><span class="short">全部</span>' +
         '<b>' + all.length + '人</b></button>';
    h += '</div>';

    /* 这里不放阶段筛选 —— 那是班级详情页的活（管转化）。
     * 这一页管档案，所以筛的是"资料收齐了没有"。 */
    var nFull = 0;
    scope.forEach(function (x) { if (x.filled >= x.filledTotal) nFull += 1; });
    h += '<div class="filterrow"><span class="fl">资料</span>';
    h += '<button class="fchip' + (S.stuFill === 'all' ? ' on' : '') + '" data-sfill="all">全部<b>' + scope.length + '</b></button>';
    h += '<button class="fchip' + (S.stuFill === 'full' ? ' on' : '') + '" data-sfill="full">已收齐<b>' + nFull + '</b></button>';
    h += '<button class="fchip' + (S.stuFill === 'gap' ? ' on' : '') + '" data-sfill="gap">待补<b>' + (scope.length - nFull) + '</b></button>';
    h += '<span class="fl" style="margin-left:auto;font-weight:400">资料 = 信息表 19 项（心理疾病不计）</span>';
    h += '</div>';

    /* 跟班级详情页同一套重点标记：父母不知道 / 父母不支持 */
    var urgentCnt = {};
    URGENT_IDS.forEach(function (id) { urgentCnt[id] = 0; });
    scope.forEach(function (x) { if (isUrgentStu(x)) urgentCnt[x.statusId] += 1; });
    var urgentTotal = URGENT_IDS.reduce(function (n, id) { return n + urgentCnt[id]; }, 0);

    if (urgentTotal) {
      h += '<div class="uhint"><span class="udot"></span>' +
           '<span>' + (S.stuUrgent
             ? '正在只看这 <b>' + urgentTotal + '</b> 人'
             : '这个班有 <b>' + urgentTotal + '</b> 人卡在沟通环节') + '</span>' +
           '<button class="ubtn" data-surgent="1">' + (S.stuUrgent ? '显示全部' : '只看他们 →') + '</button>' +
           '<span class="usub">父母不知道 ' + urgentCnt[9] + ' · 父母不支持 ' + urgentCnt[6] + '</span>' +
           '</div>';
    }

    var list = scope.filter(function (x) {
      if (S.stuUrgent && !isUrgentStu(x)) return false;
      if (S.stuFill === 'full' && x.filled < x.filledTotal) return false;
      if (S.stuFill === 'gap' && x.filled >= x.filledTotal) return false;
      return true;
    });

    if (!list.length) {
      h += '<div class="sres-none">' +
           (S.stuFill === 'gap' ? '这个班的资料都收齐了'
             : (S.stuUrgent ? '这个班没有卡在沟通环节的学生，都推进下去了' : '这个筛选下没有学生')) +
           '<br><span class="small">换个筛选，或者切到别的班</span></div>';
      var _b2 = document.getElementById('stuBody');
      if (_b2) _b2.innerHTML = h;
      renderAllModals();
      return;
    }

    /* 跟班级详情页同一张表（2026-11-27 统一），这里只多一列「资料」。
     * 全部班级时按班插分组行，单班时不插。
     * 结课去向：单班看这个班结没结课；全部班级混着在课班，按每人 classClosed 逐行判断。 */
    h += '<div id="stuTable">' +
         rosterTableHTML(list, { showClass: !single, showFill: true, showWeekly: true,
                                 showNew2: single ? activeClosed : 'row' }) +
         '</div>';

    var _body = document.getElementById('stuBody');
    if (_body) _body.innerHTML = h;
    renderAllModals();
  }

  function bindStuSearch() {
    var inp = document.getElementById('stuSearch');
    if (!inp) return;

    /* 中文输入法：拼音组词过程中（compositionstart → compositionend）
     * 一个字都还没确定，这时候绝不能重渲染，否则候选框会消失、
     * 每敲一个字母都变成一次新的输入。 */
    var composing = false;
    var timer = null;

    function apply() {
      var v = inp.value;
      S.stuSearch = v;
      var clr = document.querySelector('[data-sclear]');
      if (clr) clr.style.display = v ? '' : 'none';
      renderStudents();
    }

    inp.addEventListener('compositionstart', function () { composing = true; });
    inp.addEventListener('compositionend', function () {
      composing = false;
      if (timer) clearTimeout(timer);
      apply();
    });

    inp.addEventListener('input', function (e) {
      S.stuSearch = e.target.value;
      var clr2 = document.querySelector('[data-sclear]');
      if (clr2) clr2.style.display = S.stuSearch ? '' : 'none';
      if (composing || e.isComposing) return;   /* 组词中，等 compositionend */
      if (timer) clearTimeout(timer);
      timer = setTimeout(apply, 220);           /* 英文/粘贴走防抖，少刷几次 */
    });

    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        if (timer) clearTimeout(timer);
        composing = false;
        apply();
      }
    });
  }

