  /* ==================== 今天（首页） ==================== */
  /* 这一页只回答三件事：今天几节课、今天要做什么、有什么等着我处理。
   *
   * 刻意不做的事：
   *   - 不放学期升学率（那是月度指标，去「复盘」看）
   *   - 不放班级大表格（去「学生」看）
   *   - 不自己算「待跟进 / 未交作业」（直接读提醒中心，避免两处数字对不上）
   */
  /* 导出备份，并记下"备份过了"，首页的提醒据此消失 */
  async function downloadBackup() {
    var dump = await DB.exportAll();
    try {
      var blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
      var ae = document.createElement('a');
      ae.href = URL.createObjectURL(blob);
      ae.download = '工作台备份_' + DB.today() + '.json';
      document.body.appendChild(ae);
      ae.click();
      document.body.removeChild(ae);
      setTimeout(function () { URL.revokeObjectURL(ae.href); }, 3000);
      await DB.markBackup();
      toast('备份已下载，存到网盘或发给自己');
      return true;
    } catch (e) {
      toast('下载被浏览器拦了，换个浏览器试试');
      return false;
    }
  }

  async function renderHome() {
    var classes = sortClassesForPick(await DB.listClasses());
    var today = DB.today();
    var ws = DB.weekStart(today);
    await DB.ensureRange(ws, DB.addDays(ws, 6));

    /* 没班级：先教第一步，别直接给一屏空白 */
    if (!classes.length) {
      document.getElementById('view').innerHTML = emptyState({
        icon: '+',
        title: '还没有班级',
        desc: '先建一个班，再把学生加进来。<br>升学率、作业统计、学生档案都从这个班开始。',
        btns: '<button class="btn-primary" data-newclass="1">新建班级</button>'
      });
      S.dbStats = { classes: 0, students: 0 };
      renderAllModals();
      return;
    }

    var taskList = await DB.listTasks();
    /* 排课自动生成的「上课」不放进待办：上面「今日课程」已经写得很清楚了，
     * 再列一遍只是噪音，而且它不是「要去做的一件事」。 */
    var pending = taskList.filter(function (t) {
      return !t.done && t.status !== 'completed' && t.status !== 'skipped' && t.tag !== '上课';
    });
    var todayTasks = pending.filter(function (t) { return t.date === today; });
    var overdueTasks = pending.filter(function (t) { return !t.unconfirmed && t.due && t.due < today; });

    /* 今日班级事项（2026-11-27）：直接读 classes[].plan，不生成 task。
     * 单日事项：start === today；咨询期：今天落在区间内。 */
    var classPlanToday = [];
    classes.forEach(function (c) {
      (c.plan || []).forEach(function (it) {
        if (!it.start) return;
        var hit = false, tag = '';
        if (it.kind === 'consult') {
          var e = it.end || it.start;
          if (today >= it.start && today <= e) {
            hit = true;
            tag = (today === it.start) ? '开始' : (today === e ? '明天截止' : '进行中');
          }
        } else if (it.start === today) {
          hit = true;
        }
        if (!hit) return;
        classPlanToday.push({
          id: it.id, classId: c.id, className: c.name,
          name: it.name, kind: it.kind, done: !!it.done, tag: tag
        });
      });
    });

    /* 今日课程：从排课读，不另存一份 */
    var view = await DB.weekSchedule(ws);
    var todayDay = view.days.filter(function (d) { return d.isToday; })[0] || { lessons: [] };
    var todayLessons = todayDay.lessons || [];
    var lessonTotal = 0;
    view.days.forEach(function (d) { lessonTotal += d.lessons.length; });

    /* 需要处理：直接用提醒中心的聚合结果。
     * 不在这里重算——否则首页说 12 人、提醒中心说 14 人，老师不知道该信谁。 */
    var att = null;
    try { att = await DB.attention(); } catch (e) { att = null; }
    if (att) { S.remindData = att; S.remindDataAt = Date.now(); }

    var health = await DB.storageHealth();
    var bk = await DB.backupStatus();
    var snoozed = false;
    try { snoozed = (localStorage.getItem('cici_bk_snooze') || '') === today; } catch (e2) {}

    var studentTotal = classes.reduce(function (n, c) { return n + (+c.total || 0); }, 0);

    var h = '';

    /* ---- 页头 ---- */
    var nm = teacherLabel();
    var hasNm = nm && nm !== '老师';   /* 没设姓名时只问候，不留「，空」 */
    h += '<div class="pagehead">';
    h += '  <div class="ph-txt"><h1>' + greetText() + (hasNm ? '，' + esc(nm) : '') + '</h1>' +
         '<p class="ph-sub">' + todayLabel() + ' · <b>' + classes.length + '</b> 个班 · <b>' + studentTotal + '</b> 个学生' +
         (todayLessons.length ? ' · 今天 <b>' + todayLessons.length + '</b> 节课' : ' · 今天没有课') + '</p></div>';
    h += '  <div class="ph-actions"><button class="btn-ghost" data-newclass="1">+ 新建班级</button></div>';
    h += '</div>';

    h += '<div class="home2">';

    /* ================= 左列：今天的事 ================= */
    h += '<div class="home2-main">';

    /* ---- 今日课程 ---- */
    h += '<section class="card hcard">';
    h += '<div class="hc-head"><h2>今日课程</h2><span class="hc-n">' + todayLessons.length + ' 节</span>' +
         '<span class="sp"></span><a class="hc-link" href="#/teach" data-nav="#/teach">排课与课次 ›</a></div>';
    if (!todayLessons.length) {
      h += '<div class="hc-empty">今天没有课。要加课点右上角「排课与课次」。</div>';
    } else {
      /* 时间轴轨道（2026-12-06 概念图版式）：课次按时间铺在小时刻度上。
       * 交互不变：整条 data-schrec，点一下记录这节课。
       * 时间解析不出来的课次退回原来的行式列表，保证不丢。 */
      var tl = [];
      todayLessons.forEach(function (l) {
        var m = /^(\d{1,2}):(\d{2})/.exec(l.time || '');
        if (m) tl.push({ min: (+m[1]) * 60 + (+m[2]), l: l });
      });
      if (tl.length) {
        var lo = Math.min.apply(null, tl.map(function (x) { return x.min; })) - 50;
        var hi = Math.max.apply(null, tl.map(function (x) { return x.min; })) + 70;
        /* 只有一两节课时轨道会缩成一团：强制最小 4 小时跨度，居中展开 */
        if (hi - lo < 240) {
          var mid = (lo + hi) / 2;
          lo = mid - 120; hi = mid + 120;
        }
        var span = Math.max(hi - lo, 60);
        var pct = function (v) { return Math.max(1.5, Math.min(96, (v - lo) / span * 100)); };
        h += '<div class="tl-track">';
        for (var hh = Math.ceil(lo / 60); hh <= Math.floor(hi / 60); hh++) {
          var tv = (hh * 60 - lo) / span * 100;
          if (tv < 1.5 || tv > 98.5) continue;
          h += '<div class="tl-tick" style="left:' + tv.toFixed(1) + '%"><span>' + hh + ':00</span></div>';
        }
        tl.forEach(function (x) {
          var lft = pct(x.min), w = 24;
          if (lft + w > 97.5) w = Math.max(14, 97.5 - lft);
          var l = x.l;
          h += '<div class="tl-lesson' + (l.recorded ? ' done' : '') + '" style="left:' + lft.toFixed(1) + '%;width:' + w.toFixed(1) + '%" ' +
               'data-schrec="' + l.classId + '|' + today + '" title="点一下记录这节课">' +
               '<i class="tl-dot"></i><b>' + esc(l.className) + '</b>' +
               '<span>' + esc(l.time || '—') + ' · ' + (l.recorded ? attendText(l) : '还没记') + '</span>' +
               '<em class="tl-act">' + (l.recorded ? '改' : '记录') + '</em>' +
               '</div>';
        });
        h += '</div>';
      } else {
        todayLessons.forEach(function (l) {
          h += '<div class="hrow hrow-lesson" data-schrec="' + l.classId + '|' + today + '" title="点一下记录这节课">' +
               '<span class="hr-time num">' + esc(l.time || '—') + '</span>' +
               '<span class="hr-main">' + esc(l.className) + '</span>' +
               '<span class="hr-st' + (l.recorded ? ' ok' : '') + '">' +
               (l.recorded ? attendText(l) : '还没记') + '</span>' +
               '<span class="hr-act">' + (l.recorded ? '改' : '记录') + '</span>' +
               '</div>';
        });
      }
    }
    h += '</section>';

    /* ---- 今日待办 ---- */
    var showTasks = overdueTasks.concat(todayTasks.filter(function (t) {
      return overdueTasks.every(function (o) { return o.id !== t.id; });
    })).slice(0, 5);
    h += '<section class="card hcard">';
    h += '<div class="hc-head"><h2>今日待办</h2>' +
         (overdueTasks.length ? '<span class="hc-warn">' + overdueTasks.length + ' 件逾期</span>' : '') +
         '<span class="sp"></span><a class="hc-link" href="#/todo" data-nav="#/todo">全部待办 ›</a></div>';
    if (!showTasks.length && !classPlanToday.length) {
      h += '<div class="hc-empty">今天没有待办。下面写一行就能加。</div>';
    } else {
      /* 班级事项排前面（日程性的），勾选写回 done，规划带里保留显示完成态 */
      classPlanToday.forEach(function (p) {
        h += '<div class="hrow hrow-task hrow-plan' + (p.done ? ' done' : '') + '">' +
             '<button class="hr-chk' + (p.done ? ' checked' : '') + '" data-plan-toggle="' +
             esc(p.classId) + '|' + esc(p.id) + '" title="' + (p.done ? '取消完成' : '标记完成') + '"></button>' +
             '<span class="hr-main"><span class="pl-pill c' + evColor(p.classId) + '">' + esc(p.className) + '</span>' +
             esc(p.name) + (p.tag ? '<span class="pl-tag">' + esc(p.tag) + '</span>' : '') + '</span>' +
             '<a class="hr-time" href="#/teach" data-nav="#/teach" title="到排课页查看">查看</a>' +
             '</div>';
      });
      showTasks.forEach(function (t) {
        var over = t.due && t.due < today;
        h += '<div class="hrow hrow-task">' +
             '<button class="hr-chk" data-td-toggle="' + esc(t.id) + '" title="标记完成"></button>' +
             '<span class="hr-main">' + esc(t.text || t.title || '未命名') + '</span>' +
             '<span class="hr-time' + (over ? ' over' : '') + '">' +
             (over ? '逾期 ' + esc(t.due.slice(5).replace('-', '/')) : (t.time ? esc(t.time) : '今天')) + '</span>' +
             '</div>';
      });
    }
    h += '<form class="hc-add" id="homeTaskForm"><input name="title" id="homeTaskTitle" autocomplete="off" ' +
         'placeholder="今天还要做什么？回车即添加">' +
         '<input type="hidden" name="date" value="' + today + '">' +
         '<button class="btn-ghost" type="submit">添加</button></form>';
    h += '</section>';

    h += '</div>'; /* /home2-main */

    /* ================= 右列：等着我处理的 ================= */
    h += '<div class="home2-side">';

    /* ---- 需要处理 ---- */
    var need = [];
    if (!health.ok) {
      need.push({ hot: true, txt: '现在存不住数据：' + health.error, act: '备份', route: '' });
    }
    if (bk.hasData && bk.need && !snoozed) {
      need.push({ hot: true, txt: (bk.lastAt ? '已 ' + bk.days + ' 天没备份' : '还没备份过'), act: '立即备份', bk: 1 });
    }
    var attItems = (att && att.items) ? att.items.slice() : [];
    /* 同类合并：一个班五个人都卡在同一个环节，列五条会把真正不同的事挤没。
     * 待办和上课不合并（每条都是具体的一件事 / 一节课）。 */
    var KIND_SUM = {
      status: '人升学状态 2 周没变',
      hw: '人作业欠交',
      profile: '人信息 2 周没变更',
      /* 2026-12-07 老师定规则：班级维度，两个班以上就合并成一条 */
      consult: '个咨询窗口到点没安排',
      consultnext: '个班下一咨没排日期',
      classplan: '个班今天有事项',
      todolack: '个班升学待办欠着'
    };
    var byKind = {};
    attItems.forEach(function (it) {
      /* 待办不进「需要处理」：左边「今日待办」已经完整列了一遍，
       * 同一件事占两个位置，老师会以为有两件事要做。 */
      if (it.kind === 'todo') return;
      (byKind[it.kind] = byKind[it.kind] || []).push(it);
    });
    var merged = [];
    Object.keys(byKind).forEach(function (k) {
      var arr = byKind[k];
      if (KIND_SUM[k] && arr.length >= 2) {
        merged.push({
          kind: k,
          hot: arr.some(function (x) { return x.level === 'high'; }),
          txt: arr.length + ' ' + KIND_SUM[k],
          sub: arr.slice(0, 3).map(function (x) { return x.title; }).join(' · ') +
               (arr.length > 3 ? ' 等' : ''),
          route: arr[0].route
        });
      } else {
        arr.forEach(function (x) {
          merged.push({ kind: k, hot: x.level === 'high', txt: x.title, sub: x.detail || '', route: x.route });
        });
      }
    });

    /* 排序：老师自己写的周待办排最前，逾期/高优先其次，上课排最后 ——
     * 上课不是「要去处理的事」，而是「待会儿要做的事」。
     * 但它仍留在列表里，14:30 提醒 16:00 有课不能省。 */
    merged.sort(function (a, b) {
      var w = function (x) {
        if (x.kind === 'routine') return -1;
        if (x.kind === 'class') return 3;
        return x.hot ? 0 : 1;
      };
      return w(a) - w(b);
    });
    merged.slice(0, 5).forEach(function (x) { need.push(x); });

    h += '<section class="card hcard">';
    h += '<div class="hc-head"><h2>需要处理</h2>' +
         '<span class="sp"></span>' +
         '<a class="hc-link" href="#/remind" data-nav="#/remind">全部提醒 ›</a>' +
         '</div>';
    if (!need.length) {
      h += '<div class="hc-empty">没有别的事要处理。今天要做的都在左边待办里。</div>';
    } else {
      need.forEach(function (n) {
        var tag = n.bk ? 'button' : 'div';
        var attr = n.bk
          ? ' class="hneed hneed-btn" data-bkbackup="1"'
          : (n.route ? ' class="hneed' + (n.hot ? ' hot' : '') + '" data-remindgo="' + esc(n.route) + '"' : ' class="hneed' + (n.hot ? ' hot' : '') + '"');
        h += '<' + tag + attr + '>' +
             '<span class="hn-dot"></span>' +
             '<span class="hn-txt">' + esc(n.txt) +
             (n.sub ? '<small>' + esc(n.sub) + '</small>' : '') + '</span>' +
             (n.bk ? '<span class="hn-act">备份</span>' : '') +
             '</' + tag + '>';
      });
    }
    h += '</section>';

    /* ---- 快速开始 ---- */
    h += '<section class="card hcard">';
    h += '<div class="hc-head"><h2>快速开始</h2></div>';
    h += '<div class="hquick">' +
         '<button class="hq" data-nav="#/homework"><b>录今天作业</b><span>点格子标未交</span></button>' +
         '<button class="hq" data-nav="#/teach/show"><b>评课堂展示</b><span>说一段，自动判档</span></button>' +
         '<button class="hq" data-nav="#/students"><b>找学生档案</b><span>周自评、聊天都在</span></button>' +
         '<button class="hq" data-nav="#/promo"><b>看升学情况</b><span>目标还差多少</span></button>' +
         '</div>';
    h += '</section>';

    h += '</div>'; /* /home2-side */
    h += '</div>'; /* /home2 */

    /* ---- 班级：一行条，不铺表格 ---- */
    h += '<div class="sec-head"><h2>我的班级</h2>' +
         '<span class="note">点班级看名单和升学情况 · 本周共 ' + lessonTotal + ' 节课</span></div>';
    h += '<div class="hclasses">';
    classes.forEach(function (c) {
      var cls_lessons = todayLessons.filter(function (l) { return l.classId === c.id; });
      /* 教务课次快照：已上 N / M 课（未同步则不显示） */
      var eduProg = DB.classEduProgress(c.id);
      var eduTxt = '';
      if (eduProg && eduProg.lesson_done != null) {
        eduTxt = '已上 ' + eduProg.lesson_done + (eduProg.lesson_total != null ? ' / ' + eduProg.lesson_total : '') + ' 课';
      }
      /* 教务班级级信息：班号 · 线上/线下 · 校区（有才显示，不硬塞占位） */
      var metaParts = [];
      if (c.edu_class_no) metaParts.push(esc(c.edu_class_no));
      if (c.edu_type) metaParts.push(c.edu_type === 'online' ? '线上' : '线下');
      if (c.campus) metaParts.push(esc(c.campus));
      var metaTxt = metaParts.join(' · ');
      var starLabel = { star1: '星1', star2: '星2', star3: '星3' }[c.level] || '';
      if (!starLabel) {
        var levelText = String(c.level || c.name || '');
        var starMatch = levelText.match(/星[一二三123]/);
        if (starMatch) starLabel = starMatch[0].replace('星一', '星1').replace('星二', '星2').replace('星三', '星3');
      }
      h += '<button class="hclass' + (c.closed ? ' closed' : '') + '" data-nav="#/class/' + c.id + '">' +
           '<span class="hcl-id"><span class="hcl-title"><span class="hcl-n">' + esc(c.name) + '</span>' +
           (starLabel ? '<em class="hcl-star">' + esc(starLabel) + '</em>' : '') +
           (c.closed ? '<em class="hcl-closed">已结课</em>' : '') + '</span>' +
           (metaTxt ? '<span class="hcl-meta">' + metaTxt + '</span>' : '') + '</span>' +
           '<span class="hcl-m num"><span><b>' + (+c.total || 0) + '</b> 名学生</span><span>已升学 <b>' + (+c.enrolled || 0) + '</b> 人</span>' +
           (eduTxt ? '<span>' + eduTxt + '</span>' : '') + '</span>' +
           '<span class="hcl-t' + (cls_lessons.length ? ' on' : '') + '">' +
           (c.closed ? '数据保留 · 不排新课' : (cls_lessons.length ? '今天 ' + esc(cls_lessons[0].time || '') + ' 有课' : '今天没课')) + '</span>' +
           '</button>';
    });
    h += '</div>';

    document.getElementById('view').innerHTML = h;
    renderAllModals();

    /* 首页快速添加待办：不跳页，回车就进今天的清单 */
    var hf = document.getElementById('homeTaskForm');
    if (hf) {
      hf.addEventListener('submit', async function (e) {
        e.preventDefault();
        var inp = document.getElementById('homeTaskTitle');
        var txt = inp ? String(inp.value || '').trim() : '';
        if (!txt) return;
        var r = await DB.addTask({ title: txt, date: today, sourceKind: 'adhoc' });
        if (!r.ok) { toast(r.error || '没加上'); return; }
        toast('已加到今天');
        await renderHome();
      });
    }

    S.dbStats = { classes: classes.length, students: studentTotal };
  }
