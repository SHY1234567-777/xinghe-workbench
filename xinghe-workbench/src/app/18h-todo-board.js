  /* ============================================================
   * 升学待办 · 页面（2026-11-28）
   *
   * 三个视图：
   *   班级矩阵  老师日常填（默认）
   *   我的待办  跨班清单，一天过一遍用
   *   任务模板  只有 Cici 看得到
   *
   * 判定全部在数据层做完（17-todo-log.js），这里只负责上色和摆位置。
   * 界面里不要再写一遍"算不算完成"，否则两处口径迟早对不上。
   * ============================================================ */

  var TODO_STATE_LABEL = {
    done: '已填', lack: '缺证据', overdue: '逾期', todo: '待填',
    future: '未到', dup: '重复', skip: '不纳入'
  };

  function todoStateLabel(st) { return TODO_STATE_LABEL[st] || ''; }

  function todoDl(name, text, mime) {
    try {
      var blob = new Blob([text], { type: mime || 'text/csv;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); if (a.parentNode) a.parentNode.removeChild(a); }, 800);
    } catch (e) { toast('下载失败，换个浏览器试试'); }
  }

  /* ---------- 入口 ---------- */
  async function renderTodoBoard() {
    var view = document.getElementById('view');
    var adm = { admin: false };
    try { adm = await DB.todoIsAdmin(); } catch (e) {}
    if (S.todoView === 'tpl' && !adm.admin) S.todoView = 'board';
    if (!S.todoView) S.todoView = 'board';

    /* 模板同步：进页面拉一次，5 分钟内不重复拉 */
    if (!S.todoSyncedAt || Date.now() - S.todoSyncedAt > 5 * 60 * 1000) {
      S.todoSyncedAt = Date.now();
      try { await DB.todoSyncTemplates(); } catch (e) {}
    }

    if (S.todoView === 'tpl') { await renderTodoTpl(adm); return; }
    if (S.todoView === 'mine') { await renderTodoMine(adm); return; }
    await renderTodoMatrix(adm);
  }

  function todoViewTabs(admin) {
    var t = function (k, n) {
      return '<button class="' + (S.todoView === k ? 'on' : '') + '" data-tdview="' + k + '">' + n + '</button>';
    };
    return '<div class="segctrl">' + t('board', '班级矩阵') + t('mine', '我的待办') +
           (admin ? t('tpl', '任务模板') : '') + '</div>';
  }

  /* ---------- 视图一：班级矩阵 ---------- */
  async function renderTodoMatrix(adm) {
    var view = document.getElementById('view');
    var classes = await DB.listClasses();
    if (!classes.length) {
      view.innerHTML = emptyState({
        icon: '▤', title: '还没有班级',
        desc: '升学待办挂在班级学生上。先建一个班，建的时候要选星几。',
        btns: '<button class="btn-primary" data-newclass="1">新建班级</button>'
      });
      return;
    }
    var clsId = (S.todoClass && classes.some(function (c) { return c.id === S.todoClass; }))
      ? S.todoClass : classes[0].id;
    S.todoClass = clsId;
    var b = await DB.todoBoard(clsId);
    if (!b) { view.innerHTML = '<div class="empty">班级不存在</div>'; return; }

    var h = '';
    h += '<div class="pagehead"><div class="ph-txt">' +
         '<span class="ph-sub" style="margin-top:0">每个学生每一步都要留痕：照片或文字。' +
         '红=逾期，黄=缺证据，灰虚线=该填没填</span></div>' +
         '<div class="ph-ops">' + todoViewTabs(adm.admin) + '</div></div>';

    /* 没定级别：先拦住，让他补 —— 不猜 */
    if (!b.cls.level) {
      h += '<div class="td-hintbox"><b>这个班还没选级别</b>　' +
           '待办清单按星1 / 星2 / 星3 分三套，不选就不知道该给哪个。<br>' +
           '<span style="display:inline-flex;gap:8px;align-items:center;margin-top:8px">' +
           '<select class="sel" id="tdPickLevel" data-tdpicklevel="1">' +
           '<option value="">选级别</option>' +
           (DB.TODO_LEVELS || []).map(function (lv) {
             return '<option value="' + lv.id + '">' + esc(lv.name) + '（' + esc(lv.full) + '）</option>';
           }).join('') + '</select>' +
           '<span class="small">选完立刻生效</span></span></div>';
      view.innerHTML = h;
      return;
    }

    /* 顶部信息条 */
    h += '<div class="td-bar">' +
         '<span><span class="td-k">班级</span> <select class="sel" data-tdcls="1" style="margin-left:4px">' +
         classes.map(function (c) {
           return '<option value="' + c.id + '"' + (c.id === clsId ? ' selected' : '') + '>' +
                  esc(c.name) + (c.closed ? '（已结课）' : '') + '</option>';
         }).join('') + '</select></span>' +
         '<span class="td-level">' + esc(b.levelName) + '</span>' +
         '<span class="td-lesson"><span class="td-k">当前第</span>' +
         '<input type="number" min="1" max="200" value="' + b.lessonNo + '" data-tdlesson="1" title="每周一自动 +2 课。这里手改一个数字，就从本周重新按每周 +2 算">' +
         '<span class="td-k">课</span><span class="td-k" title="按现实自然周推进，每周一自动 +2；手改数字可重设基准" style="opacity:.72">· 每周自动 +2</span></span>' +
         '<span class="td-lesson" title="第几课之前的不纳入考核、不催">' +
         '<span class="td-k">考核自</span>' +
         '<input type="number" min="1" max="200" value="' + b.todoFrom + '" data-tdfrom="1">' +
         '<span class="td-k">课起</span></span>' +
         '<span class="td-k">已填 <b class="td-num td-ok">' + b.stat.done + '</b> / ' + b.dueTotal + '</span>' +
         (b.stat.overdue ? '<span class="td-bad">逾期 ' + b.stat.overdue + '</span>' : '') +
         (b.stat.lack ? '<span class="td-warn">缺证据 ' + b.stat.lack + '</span>' : '') +
         (b.stat.todo ? '<span class="td-k">待填 ' + b.stat.todo + '</span>' : '') +
         '<span style="margin-left:auto"><button class="btn-ghost" data-tdexport="1">导出表格</button></span>' +
         '</div>';

    /* 中途开始用的班：给一次「从当前课次开始考核」的选项。
     * 没这条，老师第一次打开看到满屏逾期，会以为系统坏了。 */
    if (b.todoFrom === 1 && b.lessonNo > 3 && b.doneTotal === 0 && b.hasTpl) {
      h += '<div class="td-hintbox" style="background:var(--warn-soft);border-color:var(--warn-line);color:var(--warn-deep)">' +
           '这个班已经上到第 <b>' + b.lessonNo + '</b> 课了，前面的步骤一条都没填。' +
           '如果是<b>中途才开始用</b>，把考核起点设成当前课次，之前的就不算逾期了。' +
           '<br><button class="mx-mini" style="margin-top:6px" data-tdfromcur="1">从第 ' + b.lessonNo + ' 课开始考核</button>' +
           '</div>';
    }

    /* 待上传提示 */
    var qn = 0;
    try { qn = await DB.todoQueueCount(); } catch (e) {}
    if (qn) {
      h += '<div class="td-queue">有 <b>' + qn + '</b> 张照片没传上去（网络问题），' +
           '联网后会自己补。<a class="mx-link" data-tdflush="1">现在重试</a></div>';
    }

    if (!b.hasTpl) {
      h += '<div class="td-hintbox"><b>管理员还没发布' + esc(b.levelName) + '的待办清单</b><br>' +
           '清单由管理员在「任务模板」里编辑并发布，发布后这里会自动出现。' +
           (adm.admin ? '<br><span class="mx-link" data-tdview="tpl">去编辑</span>' : '') +
           '</div>';
      view.innerHTML = h;
      return;
    }

    if (!b.students.length && !(b.teacherFlat && b.teacherFlat.length)) {
      h += emptyState({ icon: '＋', title: '这个班还没有学生', desc: '加了学生，待办格子才会出现。', btns: '' });
      view.innerHTML = h;
      return;
    }

    /* 手机屏塞 11 列只会横着滑到烦，窄屏改成「一个学生一张卡」 */
    var isMobile = false;
    try { isMobile = window.matchMedia('(max-width: 700px)').matches; } catch (e) { isMobile = false; }
    if (isMobile) {
      h += todoCardsHtml(b);
    } else {
      /* 老师考核上半区 + 学生跟进下半区（学生任务为空时只显示老师考核） */
      h += todoProofZoneHtml(b);
      if (b.flat && b.flat.length) h += todoMatrixHtml(b);
    }
    view.innerHTML = h;    renderAllModals();
    todoHydrateThumbs();
  }

  /* ---------- 上半区：老师考核（任务组结构，一个班一份） ----------
   * 渲染老师任务组里的任务，跟学生任务结构对称：组 → 任务。
   * 每个任务一个格子，点开填写（照片/文字/打勾），状态上色。 */
  function todoProofZoneHtml(b) {
    if (!b.teacherFlat || !b.teacherFlat.length) return '';
    var h = '<div class="td-proof-zone">';
    h += '<div class="td-zone-h">老师考核 <span class="td-zone-sub">一个班一份 · 交教总或校长</span></div>';
    h += '<div class="mx-wrap"><table class="td-matrix td-teacher"><thead>';

    /* 阶段行 */
    var spans = todoSpans(b.teacherFlat);
    h += '<tr><th class="td-name" rowspan="2">老师考核</th>';
    spans.forEach(function (p, i) {
      h += '<th colspan="' + p.span + '" class="td-p' + ((i % 4) + 1) + '">' +
           esc(p.name) + ' <span style="font-weight:400">L' + p.from + '-' + p.to + '</span></th>';
    });
    h += '</tr>';

    /* 任务组行 */
    h += '<tr>';
    spans.forEach(function (p) {
      p.groups.forEach(function (g) {
        h += '<th colspan="' + g.span + '">' + esc(g.name) + '</th>';
      });
    });
    h += '</tr>';

    /* 任务行：老师任务一行（一个班一份，不是每学生一行） */
    h += '</thead><tbody><tr><td class="td-name">考核留痕</td>';
    b.teacherFlat.forEach(function (x) {
      var cell = (b.teacherCells || {})[x.task.id] || { state: 'todo' };
      var inner = todoCellInner(cell, x);
      h += '<td><span class="td-cell s-' + cell.state + inner.cls + '" data-tdteachercell="1" ' +
           'data-task="' + esc(x.task.id) + '" title="' + esc(inner.title) + '">' + inner.html + '</span></td>';
    });
    h += '</tr></tbody></table></div></div>';
    return h;
  }

  /* 把列按阶段/任务组切成 span，表头要合并单元格 */
  function todoSpans(cols) {
    var out = [];
    cols.forEach(function (x) {
      var P = out[out.length - 1];
      if (!P || P.id !== x.periodId) {
        P = { id: x.periodId, name: x.periodName, from: x.periodFrom, to: x.periodTo, span: 0, groups: [] };
        out.push(P);
      }
      P.span += 1;
      var G = P.groups[P.groups.length - 1];
      if (!G || G.id !== x.groupId) {
        G = { id: x.groupId, name: x.groupName, span: 0 };
        P.groups.push(G);
      }
      G.span += 1;
    });
    return out;
  }

  /* 手机卡片流：一个学生一张卡，只列「该做和已做」的步骤。
   * 未到 / 不纳入的步数收成一行小字，避免卡片太长。
   * 点任意一行开同一个填写面板，跟表格版共用 data-tdcell。 */
  function todoCardsHtml(b) {
    var h = '<div class="mx-cards">';
    b.students.forEach(function (s) {
      var rows = '';
      var due = 0, done = 0, hidden = 0;
      b.cols.forEach(function (x) {
        var cell = (b.cells[s.id] || {})[x.task.id] || { state: 'todo' };
        if (cell.state === 'future' || cell.state === 'skip') { hidden += 1; return; }
        due += 1;
        if (cell.state === 'done' || cell.state === 'dup') done += 1;
        rows += '<button class="td-crow s-' + cell.state + '" data-tdcell="1" ' +
                'data-stu="' + esc(s.id) + '" data-task="' + esc(x.task.id) + '">' +
                '<span class="td-cr-main"><b>' + esc(x.task.name) + '</b>' +
                '<em>' + esc(x.groupName) + ' · L' + x.task.lessonFrom + '-' + x.task.lessonTo + '</em></span>' +
                '<span class="td-cr-st s-' + cell.state + '">' + esc(todoStateLabel(cell.state)) + '</span>' +
                '<span class="td-cr-go">›</span>' +
                '</button>';
      });
      h += '<div class="mx-card">' +
           '<div class="mx-card-h"><b>' + esc(s.name) + '</b>' +
           '<span class="td-ed-s">' + done + ' / ' + due + '</span></div>' +
           rows +
           (hidden ? '<div class="mx-card-f">另有 ' + hidden + ' 步还没到，或不在考核范围内</div>' : '') +
           '</div>';
    });
    h += '</div>';
    return h;
  }

  function todoMatrixHtml(b) {
    var spans = todoSpans(b.cols);
    var h = '<div class="mx-wrap"><table class="td-matrix"><thead>';

    /* 第一行：阶段 */
    h += '<tr><th class="td-name" rowspan="2">学生</th>';
    spans.forEach(function (p, i) {
      h += '<th colspan="' + p.span + '" class="td-p' + ((i % 4) + 1) + '">' +
           esc(p.name) + ' <span style="font-weight:400">L' + p.from + '-' + p.to + '</span></th>';
    });
    h += '</tr>';

    /* 第二行：任务组 */
    h += '<tr>';
    spans.forEach(function (p) {
      p.groups.forEach(function (g) {
        h += '<th colspan="' + g.span + '">' + esc(g.name) + '</th>';
      });
    });
    h += '</tr>';

    /* 第三行：任务名 */
    h += '<tr>';
    b.cols.forEach(function (x) {
      h += '<th title="' + esc(x.groupName + ' · ' + x.task.name) + '">' + esc(x.task.name) + '</th>';
    });
    h += '</tr></thead><tbody>';

    b.students.forEach(function (s) {
      h += '<tr><td class="td-name" title="' + esc(s.name) + '">' + esc(s.name) + '</td>';
      b.cols.forEach(function (x) {
        var cell = (b.cells[s.id] || {})[x.task.id] || { state: 'todo' };
        var inner = todoCellInner(cell, x);
        h += '<td><span class="td-cell s-' + cell.state + inner.cls + '" data-tdcell="1" ' +
             'data-stu="' + esc(s.id) + '" data-task="' + esc(x.task.id) + '" ' +
             'title="' + esc(inner.title) + '">' + inner.html + '</span></td>';
      });
      h += '</tr>';
    });

    h += '</tbody></table></div>';
    return h;
  }

  /* 一个格子里面放什么（2026-11-28）：有图就显示缩略图，没图就显示文字摘要。
   * choice 类型显示选择结果（是/否），不显示图。
   * 老师之前只能看到「1 图」，还得点进去才知道拍的是啥，等于没有留痕。
   * 图片链接是渲染完再批量换上的（签名链接），这里只放占位。 */
  function todoCellInner(cell, col) {
    var stateLabel = todoStateLabel(cell.state);
    var rec = cell.rec;
    var out = { cls: '', html: esc(stateLabel), title: cell.why || '' };
    if (cell.state !== 'done' && cell.state !== 'dup') return out;

    var ty = col.task.type || col.task.evidence || 'either';

    /* choice 类型：直接显示选择结果 */
    if (ty === 'choice') {
      var choice = rec && rec.choice;
      if (choice) {
        out.cls = ' has-choice';
        out.html = '<span class="td-choice">' + esc(choice) + '</span>';
        out.title = '选「' + choice + '」';
        return out;
      }
      return out;
    }

    var photos = rec && Array.isArray(rec.photos) ? rec.photos : [];
    var real = photos.filter(function (p) { return p && p.path; });
    var pend = photos.filter(function (p) { return p && p.pending; }).length;
    var note = String((rec && rec.note) || '').trim();

    if (real.length) {
      var first = real[0];
      out.cls = ' has-photo';
      out.html = '<img class="td-thumb" data-tdthumb="' + esc(first.thumb || first.path) + '" alt="">' +
                 (real.length > 1 ? '<em class="td-more">' + real.length + '</em>' : '');
      out.title = (note || '') + (real.length > 1 ? ('　共 ' + real.length + ' 张') : '');
      if (cell.state === 'dup') out.cls += ' is-dup';
      return out;
    }
    if (note.length >= 2) {
      out.cls = ' has-text';
      out.html = '<span class="td-text">' + esc(note.slice(0, 16)) + (note.length > 16 ? '…' : '') + '</span>' +
                 (pend ? '<em class="td-more">' + pend + ' 待传</em>' : '');
      out.title = note;
      return out;
    }
    if (pend) {
      out.cls = ' has-text';
      out.html = '<span class="td-text">' + pend + ' 张待传</span>';
      out.title = '照片还没传上去，联网后自动补';
      return out;
    }
    return out;
  }

  /* 渲染完再批量换图片地址：几十张图一次签名，别一格子一个请求 */
  async function todoHydrateThumbs() {
    var els = Array.prototype.slice.call(document.querySelectorAll('[data-tdthumb]'));
    if (!els.length) return;
    var paths = [];
    els.forEach(function (el) {
      var p = el.getAttribute('data-tdthumb');
      if (p && paths.indexOf(p) < 0) paths.push(p);
    });
    var map = {};
    try { map = await DB.todoPhotoUrls(paths); } catch (e) { map = {}; }
    els.forEach(function (el) {
      var p = el.getAttribute('data-tdthumb');
      var url = map[p];
      if (url) {
        el.src = url;
      } else {
        /* 拿不到链接（离线 / 文件丢了）就别显示破图标 */
        el.addEventListener('error', function () { el.style.visibility = 'hidden'; });
        el.src = '';
      }
    });
  }

  /* ---------- 视图二：我的待办 ---------- */
  async function renderTodoMine(adm) {
    var view = document.getElementById('view');
    var list = await DB.todoMyList();
    var h = '';
    h += '<div class="pagehead"><div class="ph-txt">' +
         '<span class="ph-sub" style="margin-top:0">按「逾期 → 待填 → 缺证据」排，一天过一遍就够了</span></div>' +
         '<div class="ph-ops">' + todoViewTabs(adm.admin) + '</div></div>';

    if (!list.length) {
      h += emptyState({ icon: '✓', title: '都填完了', desc: '当前没有欠着的待办。新课次开始后会重新出现。', btns: '' });
      view.innerHTML = h;
      return;
    }
    h += '<div class="td-list">';
    list.slice(0, 200).forEach(function (it) {
      h += '<div class="td-item" data-tdopen="1" data-cls="' + esc(it.classId) + '" ' +
           'data-stu="' + esc(it.studentId) + '" data-task="' + esc(it.taskId) + '">' +
           '<span class="td-tag s-' + it.state + '">' + todoStateLabel(it.state) + '</span>' +
           '<span class="td-who">' + esc(it.studentName) + '</span>' +
           '<span class="td-what">' + esc(it.periodName) + ' · ' + esc(it.groupName) + ' · ' + esc(it.taskName) +
           '　<span class="td-ed-s">' + esc(it.className) + ' 第 ' + it.lessonNo + ' 课</span></span>' +
           '</div>';
    });
    if (list.length > 200) {
      h += '<div class="td-item"><span class="td-what">还有 ' + (list.length - 200) + ' 条没列出来，先在班级矩阵处理</span></div>';
    }
    h += '</div>';
    view.innerHTML = h;
  }

  /* ---------- 视图三：任务模板（仅 Cici） ---------- */
  async function renderTodoTpl(adm) {
    var view = document.getElementById('view');
    if (!adm.admin) {
      view.innerHTML = '<div class="empty">这个页面只有管理员能看</div>';
      return;
    }
    var level = S.todoTplLevel || 'star1';
    if (!S.todoTplEdit || S.todoTplEdit.level !== level) {
      var st = await DB.todoTemplate(level);
      if (!st.ok) { view.innerHTML = '<div class="empty">' + esc(st.error || '模板读不出来') + '</div>'; return; }
      S.todoTplEdit = {
        level: level, working: st.working, version: st.version,
        hasDraft: st.hasDraft, isSeed: st.isSeed, dirty: false
      };
    }
    var e = S.todoTplEdit;

    /* 历史版本按需拉，别每次渲染都打一次网络 */
    if (S.todoTplHistOpen && (!S.todoTplHist || S.todoTplHist.level !== level)) {
      var hh = await DB.todoTplHistory(level);
      S.todoTplHist = hh.ok
        ? { level: level, rows: hh.rows, current: hh.current }
        : { level: level, rows: [], current: 0 };
    }

    var stats = { periods: e.working.periods.length, tasks: 0, teacherTasks: 0 };
    e.working.periods.forEach(function (p) {
      (p.groups || []).forEach(function (g) {
        stats.tasks += (g.tasks || []).filter(function (t) { return !t.archived; }).length;
      });
      (p.teacherGroups || []).forEach(function (g) {
        stats.teacherTasks += (g.tasks || []).filter(function (t) { return !t.archived; }).length;
      });
    });

    var h = '';
    h += '<div class="pagehead"><div class="ph-txt">' +
         '<span class="ph-sub" style="margin-top:0">星1 / 星2 / 星3 各一套，互不影响。改完点「保存草稿」，' +
         '确认没问题再「发布」—— 发布前老师那边看不到</span></div>' +
         '<div class="ph-ops">' + todoViewTabs(true) + '</div></div>';

    h += '<div class="td-tpl-tabs">' +
         (DB.TODO_LEVELS || []).map(function (lv) {
           return '<button class="td-tpl-tab' + (lv.id === level ? ' on' : '') + '" ' +
                  'data-tdtpllevel="' + lv.id + '">' + esc(lv.name) + '</button>';
         }).join('') + '</div>';

    h += '<div class="td-bar">' +
         '<span class="td-k">' + (e.version ? ('线上版本 v' + e.version) : '还没发布过') + '</span>' +
         '<span class="td-k">阶段 ' + stats.periods + ' · 学生任务 ' + stats.tasks + ' · 老师考核 ' + stats.teacherTasks + '</span>' +
         (e.isSeed ? '<span class="td-warn">当前是预置草稿，还没发布</span>' : '') +
         (e.dirty ? '<span class="td-warn" id="tdDirty">有改动没保存</span>' : '<span class="td-ok" id="tdDirty">已保存</span>') +
         '</div>';

    if (e.isSeed) {
      h += '<div class="td-hintbox">这是一份<b>预置草稿</b>（由管理员整理）。' +
           '改完点下面的「保存草稿」→「发布」，老师那边才会出现。' +
           (level === 'star1' ? '' : '<br>星' + (level === 'star2' ? '2' : '3') + ' 是空的，可以点右上角「从星1 复制」当起点。') +
           '</div>';
    }

    h += '<div class="td-ed-foot" style="border-top:0;padding-top:0;margin-bottom:12px">' +
         (level !== 'star1' ? '<button class="mx-mini" data-tdcopy="star1">从星1 复制过来</button>' : '') +
         '<button class="mx-mini" data-tdcopy="star2">从星2 复制</button>' +
         '<button class="mx-mini" data-tdcopy="star3">从星3 复制</button>' +
         '<button class="mx-mini" data-tdhist="1">历史版本</button>' +
         '<span class="sp" style="flex:1"></span>' +
         '<button class="mx-mini" data-tdpreview="1">预览老师视角</button>' +
         '</div>';

    /* 历史版本面板：改坏了从这儿挑一版重建草稿，不用手抄 */
    if (S.todoTplHistOpen) {
      var H = S.todoTplHist || { rows: [], current: 0 };
      h += '<div class="td-hist">' +
           '<div class="td-hist-h">历史版本 <span class="td-ed-s">共 ' + H.rows.length + ' 条，回滚＝从旧版重建一份新草稿，历史不会丢</span>' +
           '<span class="sp" style="flex:1"></span>' +
           '<button class="mx-mini" data-tdhist="0">收起</button></div>';
      if (!H.rows.length) {
        h += '<div class="td-ed-s" style="padding:8px 0">还没有任何版本（没保存过草稿也没发布过）</div>';
      }
      H.rows.forEach(function (r) {
        h += '<div class="td-ed-row">' +
             '<b style="min-width:38px">v' + r.version + '</b>' +
             '<span class="td-hstat ' + (r.status === 'published' ? 'ok' : 'draft') + '">' +
             (r.status === 'published' ? '已发布' : '草稿') + '</span>' +
             '<span class="td-ed-s">' + esc(String(r.published_at || r.updated_at || '').slice(0, 16).replace('T', ' ')) + '</span>' +
             '<span class="td-ed-s">' + r.periods + ' 阶段 / ' + r.tasks + ' 任务</span>' +
             (r.version === H.current ? '<span class="td-ed-s td-ok">← 老师现在看到的</span>' : '') +
             '<span style="flex:1"></span>' +
             '<button class="mx-mini" data-tdroll="' + r.version + '">用这版重建草稿</button>' +
             '</div>';
      });
      h += '</div>';
    }

    if (!e.working.periods.length) {
      h += '<div class="td-hintbox">还没有任何阶段。点下面「＋ 加阶段」从头建，或者从别的级别复制一份再改。</div>';
    }

    e.working.periods.forEach(function (p, pi) {
      h += '<div class="td-ed">';
      h += '<div class="td-ed-h">' +
           '<input type="text" class="td-ed-name" value="' + esc(p.name) + '" data-tdp="' + pi + '" data-tdfield="name" maxlength="30">' +
           '<span class="td-ed-s">L</span>' +
           '<input type="number" min="1" max="200" value="' + p.lessonFrom + '" data-tdp="' + pi + '" data-tdfield="lessonFrom">' +
           '<span class="td-ed-s">-</span>' +
           '<input type="number" min="1" max="200" value="' + p.lessonTo + '" data-tdp="' + pi + '" data-tdfield="lessonTo">' +
           '<button class="mx-mini danger" data-tddelperiod="' + pi + '">删阶段</button>' +
           '</div>';

      /* 老师考核任务组（2026-12-06：与学生任务组对称，一个班一份） */
      h += '<div style="padding:8px 0 4px;border-top:1px solid var(--brand-line)">';
      h += '<div class="td-ed-s" style="color:var(--brand-deep);font-weight:500">老师考核（一个班一份）</div>';
      (p.teacherGroups || []).forEach(function (tg, tgi) {
        h += '<div class="td-ed-row" style="border-top:0">' +
             '<span class="td-ed-s">老师组</span>' +
             '<input type="text" value="' + esc(tg.name) + '" data-tdp="' + pi + '" data-tdtg="' + tgi + '" data-tdfield="name" maxlength="30">' +
             '<button class="mx-mini danger" data-tddelteachergroup="' + pi + ',' + tgi + '">删组</button>' +
             '</div>';

        (tg.tasks || []).forEach(function (tt, tti) {
          var tty = tt.type || tt.evidence || 'either';
          var tnote = tt.note || 'optional';
          h += '<div class="td-ed-row' + (tt.archived ? ' td-ed-archived' : '') + '">' +
               '<input type="text" value="' + esc(tt.name) + '" data-tdp="' + pi + '" data-tdtg="' + tgi + '" data-tdtt="' + tti + '" data-tdfield="name" maxlength="40">' +
               '<span class="td-ed-s">L</span>' +
               '<input type="number" min="1" max="200" value="' + tt.lessonFrom + '" data-tdp="' + pi + '" data-tdtg="' + tgi + '" data-tdtt="' + tti + '" data-tdfield="lessonFrom">' +
               '<span class="td-ed-s">-</span>' +
               '<input type="number" min="1" max="200" value="' + tt.lessonTo + '" data-tdp="' + pi + '" data-tdtg="' + tgi + '" data-tdtt="' + tti + '" data-tdfield="lessonTo">' +
               '<select data-tdp="' + pi + '" data-tdtg="' + tgi + '" data-tdtt="' + tti + '" data-tdfield="type">' +
               '<option value="photo"' + (tty === 'photo' ? ' selected' : '') + '>必须照片</option>' +
               '<option value="either"' + (tty === 'either' ? ' selected' : '') + '>图或文字</option>' +
               '<option value="text"' + (tty === 'text' ? ' selected' : '') + '>必须文字</option>' +
               '<option value="choice"' + (tty === 'choice' ? ' selected' : '') + '>打勾选择</option>' +
               '</select>' +
               '<select data-tdp="' + pi + '" data-tdtg="' + tgi + '" data-tdtt="' + tti + '" data-tdfield="note">' +
               '<option value="optional"' + (tnote === 'optional' ? ' selected' : '') + '>备注选填</option>' +
               '<option value="required"' + (tnote === 'required' ? ' selected' : '') + '>备注必填</option>' +
               '<option value="none"' + (tnote === 'none' ? ' selected' : '') + '>无备注</option>' +
               '</select>' +
               '<button class="mx-mini danger" data-tddelteachertask="' + pi + ',' + tgi + ',' + tti + '">删</button>' +
               '</div>';

          /* choice 类型：选项配置 */
          if (tty === 'choice') {
            var toptsStr = (Array.isArray(tt.options) ? tt.options : ['是', '否']).join(',');
            h += '<div class="td-ed-row" style="padding-left:12px">' +
                 '<span class="td-ed-s">选项</span>' +
                 '<input type="text" style="flex:1" value="' + esc(toptsStr) + '" ' +
                 'data-tdp="' + pi + '" data-tdtg="' + tgi + '" data-tdtt="' + tti + '" data-tdfield="options" maxlength="60">' +
                 '<span class="td-ed-s">逗号分隔</span>' +
                 '</div>';
          }
        });

        h += '<div class="td-ed-row" style="border-top:0;padding-top:2px">' +
             '<button class="mx-mini" data-tdaddteachertask="' + pi + ',' + tgi + '">＋ 加老师任务</button>' +
             '</div>';
      });

      h += '<div class="td-ed-row" style="border-top:0">' +
           '<button class="mx-mini" data-tdaddteachergroup="' + pi + '">＋ 加老师任务组</button>' +
           '</div></div>';

      (p.groups || []).forEach(function (g, gi) {
        h += '<div style="padding:8px 0 4px;border-top:1px solid var(--line-soft)">';
        h += '<div class="td-ed-row" style="border-top:0">' +
             '<span class="td-ed-s">任务组</span>' +
             '<input type="text" value="' + esc(g.name) + '" data-tdp="' + pi + '" data-tdg="' + gi + '" data-tdfield="name" maxlength="30">' +
             '<button class="mx-mini danger" data-tddelgroup="' + pi + ',' + gi + '">删组</button>' +
             '</div>';

        (g.tasks || []).forEach(function (t, ti) {
          var ty = t.type || t.evidence || 'either';
          var notePolicy = t.note || 'optional';
          h += '<div class="td-ed-row' + (t.archived ? ' td-ed-archived' : '') + '">' +
               '<input type="text" value="' + esc(t.name) + '" data-tdp="' + pi + '" data-tdg="' + gi + '" data-tdt="' + ti + '" data-tdfield="name" maxlength="40">' +
               '<span class="td-ed-s">L</span>' +
               '<input type="number" min="1" max="200" value="' + t.lessonFrom + '" data-tdp="' + pi + '" data-tdg="' + gi + '" data-tdt="' + ti + '" data-tdfield="lessonFrom">' +
               '<span class="td-ed-s">-</span>' +
               '<input type="number" min="1" max="200" value="' + t.lessonTo + '" data-tdp="' + pi + '" data-tdg="' + gi + '" data-tdt="' + ti + '" data-tdfield="lessonTo">' +
               '<select data-tdp="' + pi + '" data-tdg="' + gi + '" data-tdt="' + ti + '" data-tdfield="type">' +
               '<option value="photo"' + (ty === 'photo' ? ' selected' : '') + '>必须照片</option>' +
               '<option value="either"' + (ty === 'either' ? ' selected' : '') + '>图或文字</option>' +
               '<option value="text"' + (ty === 'text' ? ' selected' : '') + '>必须文字</option>' +
               '<option value="choice"' + (ty === 'choice' ? ' selected' : '') + '>打勾选择</option>' +
               '</select>' +
               '<select data-tdp="' + pi + '" data-tdg="' + gi + '" data-tdt="' + ti + '" data-tdfield="note">' +
               '<option value="optional"' + (notePolicy === 'optional' ? ' selected' : '') + '>备注选填</option>' +
               '<option value="required"' + (notePolicy === 'required' ? ' selected' : '') + '>备注必填</option>' +
               '<option value="none"' + (notePolicy === 'none' ? ' selected' : '') + '>无备注</option>' +
               '</select>' +
               (t.archived
                 ? '<button class="mx-mini" data-tdunarch="' + pi + ',' + gi + ',' + ti + '">恢复</button>'
                 : '<button class="mx-mini danger" data-tdarch="' + pi + ',' + gi + ',' + ti + '">归档</button>') +
               '</div>';

          /* choice 类型：选项配置 */
          if (ty === 'choice') {
            var optsStr = (Array.isArray(t.options) ? t.options : ['是', '否']).join(',');
            h += '<div class="td-ed-row" style="padding-left:12px">' +
                 '<span class="td-ed-s">选项</span>' +
                 '<input type="text" style="flex:1" value="' + esc(optsStr) + '" ' +
                 'data-tdp="' + pi + '" data-tdg="' + gi + '" data-tdt="' + ti + '" data-tdfield="options" maxlength="60">' +
                 '<span class="td-ed-s">逗号分隔</span>' +
                 '</div>';
          }
        });

        h += '<div class="td-ed-row" style="border-top:0;padding-top:2px">' +
             '<button class="mx-mini" data-tdaddtask="' + pi + ',' + gi + '">＋ 加任务</button>' +
             '</div></div>';
      });

      h += '<div class="td-ed-row" style="border-top:0">' +
           '<button class="mx-mini" data-tdaddgroup="' + pi + '">＋ 加任务组</button>' +
           '</div></div>';
    });

    h += '<div class="td-ed-foot">' +
         '<button class="btn-ghost" data-tdaddperiod="1">＋ 加阶段</button>' +
         '<span style="flex:1"></span>' +
         '<button class="btn-ghost" data-tddiscard="1">丢弃未保存的改动</button>' +
         '<button class="btn-ghost" data-tdsavedraft="1">保存草稿</button>' +
         '<button class="btn-primary" data-tdpublish="1">发布</button>' +
         '</div>';

    view.innerHTML = h;
  }

  /* ---------- 填写面板 ---------- */
  function openTodoCell(classId, studentId, taskId) {
    S.todoCell = { classId: classId, studentId: studentId, taskId: taskId };
    renderTodoCellModal();
  }

  function closeTodoCell() {
    S.todoCell = null;
    /* 同样只在「所有弹层都关了」时才清空，避免把同帧其它弹层误清 */
    var root = document.getElementById('modalRoot');
    if (root && typeof anyModalOpen === 'function' && !anyModalOpen()) root.innerHTML = '';
  }

  async function renderTodoCellModal() {
    var root = document.getElementById('modalRoot');
    if (!root) return;
    var c = S.todoCell;
    if (!c) {
      if (typeof anyModalOpen === 'function' && !anyModalOpen()) root.innerHTML = '';
      return;
    }

    var b = await DB.todoBoard(c.classId);
    if (!b) { closeTodoCell(); return; }
    var isTeacher = c.studentId === '__teacher__';
    var col = (isTeacher ? b.teacherFlat : b.flat).filter(function (x) { return x.task.id === c.taskId; })[0];
    if (!col) { closeTodoCell(); return; }
    var stu = isTeacher
      ? { name: '老师考核' }
      : (b.students.filter(function (s) { return s.id === c.studentId; })[0] || { name: '学生' });
    var cell = isTeacher
      ? ((b.teacherCells || {})[c.taskId] || { state: 'todo' })
      : ((b.cells[c.studentId] || {})[c.taskId] || { state: 'todo' });
    var rec = cell.rec;

    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="formbox" style="width:min(520px,100%)">';
    h += '<div class="pm-head"><b>' + esc(stu.name) + ' · ' + esc(col.task.name) + '</b>' +
         '<span class="sp"></span><button class="x" data-tdclosecell="1">×</button></div>';
    h += '<div class="fb-body">';

    var ty = col.task.type || col.task.evidence || 'either';
    var notePolicy = col.task.note || 'optional';

    h += '<div class="td-cellinfo">' +
         esc(col.periodName) + ' · ' + esc(col.groupName) +
         '　L' + col.task.lessonFrom + '-' + col.task.lessonTo +
         '（现在第 ' + b.lessonNo + ' 课）<br>' +
         '这一步要：<b>' + (ty === 'photo' ? '照片'
           : ty === 'text' ? '文字说明'
             : ty === 'choice' ? '打勾选择'
               : '照片或文字都行') + '</b>' +
         (cell.why ? '<br><span class="td-why">' + esc(cell.why) + '</span>' : '') +
         '</div>';

    /* choice 类型：选项按钮，不显示照片墙 */
    if (ty === 'choice') {
      var opts = col.task.options || ['是', '否'];
      var curChoice = (rec && rec.choice) || '';
      h += '<div class="td-choice-field">';
      opts.forEach(function (o) {
        h += '<button class="td-choice-btn' + (curChoice === o ? ' on' : '') + '" ' +
             'data-tdchoice="' + esc(o) + '">' + esc(o) + '</button>';
      });
      h += '</div>';
    } else {
      /* 照片墙（photo / either） */
      var photos = (rec && rec.photos) ? rec.photos : [];
      h += '<div class="td-ph" id="tdPhotoWall">';
      photos.forEach(function (p, i) {
        if (p.pending) {
          h += '<div class="td-ph-item"><span class="td-ph-pending">待上传</span>' +
               '<span class="td-ph-x" data-tdphotodel="' + i + '">×</span></div>';
        } else if (p.path) {
          h += '<div class="td-ph-item" data-tdphoto="' + esc(p.path) + '" title="点开看原图">' +
               '<img alt="照片" data-tdimg="' + esc(p.thumb || p.path) + '">' +
               '<span class="td-ph-x" data-tdphotodel="' + i + '">×</span></div>';
        }
      });
      if (ty !== 'text') {
        h += '<div class="td-ph-add" data-tdpickphoto="1">＋ 拍照<br>或上传</div>';
      }
      h += '</div>';
    }

    /* 备注：按策略显隐 */
    if (notePolicy !== 'none') {
      var noteLabel = notePolicy === 'required' ? '备注（必填）' : '说明（选填，检查时会看）';
      h += '<div class="td-fld"><label>' + noteLabel + '</label>' +
           '<textarea id="tdNote" rows="3" maxlength="300" placeholder="比如：妈妈在场，确认连报，已发资料">' +
           esc((rec && rec.note) || '') + '</textarea></div>';
    }

    h += '</div><div class="fb-foot">';
    if (rec && !rec.revoked) {
      h += '<button class="btn-ghost danger" data-tdrevoke="1">撤销这条记录</button>';
    }
    h += '<span class="sp"></span>' +
         '<button class="btn-ghost" data-tdclosecell="1">关闭</button>' +
         '<button class="btn-primary" data-tdsavecell="1">保存</button>' +
         '</div></div></div>';
    root.innerHTML = h;

    /* 签名链接后填：一次只开一个面板，不会刷屏 */
    var imgs = root.querySelectorAll('[data-tdimg]');
    for (var i = 0; i < imgs.length; i++) {
      (function (el) {
        var p = el.getAttribute('data-tdimg');
        DB.todoPhotoUrl(p).then(function (url) {
          if (url && el.parentNode) el.src = url;
        });
      })(imgs[i]);
    }
    bindTodoPhotoDrop();
  }
