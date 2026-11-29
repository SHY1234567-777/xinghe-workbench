  /* ==================== 全局搜索（Ctrl+K） ====================
   * 解决的不是「功能藏在哪」，而是「根本记不住」。
   * 六个区仍然有分区逻辑，但老师不用先想「这功能属于哪一区」，
   * 打两个关键字就能到。
   *
   * 两类结果：
   *   1. 功能（静态索引，覆盖所有可达页面）
   *   2. 学生（走 DB.searchAll，命中姓名/学校/周自评/聊天原文）
   */
  var SEARCH_FEATURES = [
    { n: '今天', d: '今日课程·待办·需要处理', h: '#/', k: 'home today 首页 待办 课程' },
    { n: '全部待办', d: '本周计划·固定任务·日历', h: '#/todo', k: 'todo 待办 计划 日历' },
    { n: '提醒中心', d: '所有提醒·稍后处理', h: '#/remind', k: 'remind 提醒 消息' },
    { n: '排课与课次', d: '周视图·记录上课', h: '#/teach', k: 'schedule 排课 课表 记录' },
    { n: '课堂展示', d: '点评录入·评分·反馈单', h: '#/teach/show', k: 'show 展示 评分 反馈单 录音' },
    { n: '学生信息', d: '班级名单·资料完整度', h: '#/students', k: 'students 学生 名单 档案' },
    { n: '升学情况', d: '目标达成·各班构成', h: '#/promo', k: 'promo 升学 转化 目标' },
    { n: '升学跟进', d: '阶段看板·下次跟进', h: '#/promo/follow', k: 'follow 跟进 看板 状态' },
    { n: '班级作业', d: '录今天作业·完成率·热力图', h: '#/homework', k: 'homework 作业 接龙 完成率' },
    { n: '复盘', d: '周报·名单·升学达成', h: '#/report', k: 'report 复盘 周报 数据' },
    { n: '问问小星', d: 'AI 助教：查、析、出方案', h: '#/ai', k: 'ai 小星 助手 提问' },
    { n: '设置与数据', d: '校区·备份·回收站·清空', act: 'data', k: 'settings 设置 数据 备份 校区 回收站' }
  ];

  var SK = { open: false, q: '', idx: 0, stu: null, items: [], timer: null };

  function skMatch(f, q) {
    var s = (f.n + ' ' + f.d + ' ' + f.k).toLowerCase();
    return s.indexOf(q.toLowerCase()) >= 0;
  }

  function skBuild() {
    var q = String(SK.q || '').trim();
    var feats = q ? SEARCH_FEATURES.filter(function (f) { return skMatch(f, q); }) : SEARCH_FEATURES.slice(0, 6);
    var out = feats.map(function (f) {
      return { kind: 'feat', title: f.n, sub: f.d, h: f.h, act: f.act };
    });
    var stu = (SK.stu && SK.stu.students) ? SK.stu.students.slice(0, 5) : [];
    stu.forEach(function (s) {
      out.push({
        kind: 'stu',
        title: s.name + (s.enName ? ' ' + s.enName : ''),
        sub: (s.className || '') + ' · ' + (s.statusName || ''),
        h: '#/student/' + s.id
      });
    });
    if (q && (!out.length)) {
      out.push({ kind: 'none', title: '没找到「' + q + '」', sub: '试试功能名、学生姓名、学校' });
    }
    SK.items = out;
    if (SK.idx >= out.length) SK.idx = 0;
  }

  function skRender() {
    var box = document.getElementById('skRoot');
    if (!box) return;
    var q = String(SK.q || '');
    var h = '<div class="sk-mask" data-skclose="1"><div class="sk-panel" data-skstop="1">';
    h += '<div class="sk-in">' +
         '<svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="7" cy="7" r="4.6"/><path d="M10.6 10.6 14 14"/></svg>' +
         '<input id="skInput" autocomplete="off" placeholder="搜功能、学生、学校…　例如「作业」「跟进」「王雨桐」" value="' + esc(q) + '">' +
         '<span class="sk-esc">Esc</span></div>';
    h += '<div class="sk-list">';
    SK.items.forEach(function (it, i) {
      var tag = it.kind === 'stu'
        ? '<span class="sk-tag stu">学生</span>'
        : '<span class="sk-dot"></span>';
      h += '<button class="sk-item' + (i === SK.idx ? ' on' : '') + '" data-skpick="' + i + '">' +
           tag +
           '<span class="sk-n">' + esc(it.title) +
           (it.sub ? '<em>' + esc(it.sub) + '</em>' : '') + '</span>' +
           (it.h ? '<span class="sk-go">↵</span>' : '') +
           '</button>';
    });
    h += '</div>';
    h += '<div class="sk-hint"><span>↑↓ 选择</span><span>↵ 打开</span><span>Ctrl K 随时唤出</span></div>';
    h += '</div></div>';
    box.innerHTML = h;

    var inp = document.getElementById('skInput');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
      inp.addEventListener('input', function (e) {
        SK.q = e.target.value;
        SK.idx = 0;
        skBuild();
        skRender();
        if (SK.timer) clearTimeout(SK.timer);
        var qq = String(SK.q || '').trim();
        if (!qq) { SK.stu = null; return; }
        SK.timer = setTimeout(async function () {
          try { SK.stu = await DB.searchAll(qq); } catch (e2) { SK.stu = null; }
          skBuild();
          skRender();
        }, 180);
      });
    }
  }

  function skOpen() {
    if (SK.open) return;
    SK.open = true; SK.q = ''; SK.idx = 0; SK.stu = null;
    var box = document.createElement('div');
    box.id = 'skRoot';
    document.body.appendChild(box);
    skBuild();
    skRender();
  }

  function skClose() {
    SK.open = false;
    var box = document.getElementById('skRoot');
    if (box) box.remove();
  }

  function skPick(i) {
    var it = SK.items[i];
    if (!it) return;
    skClose();
    if (it.h) { go(it.h); return; }
    if (it.act === 'data') {
      S.dataOpen = true;
      renderAllModals();
    }
  }

  /* 全局快捷键：Ctrl/Cmd+K 唤出，Esc 关闭，↑↓ 选择，Enter 打开 */
  document.addEventListener('keydown', function (e) {
    var k = e.key || '';
    if ((e.ctrlKey || e.metaKey) && (k === 'k' || k === 'K')) {
      e.preventDefault();
      if (SK.open) skClose(); else skOpen();
      return;
    }
    if (!SK.open) return;
    if (k === 'Escape') { e.preventDefault(); skClose(); return; }
    if (k === 'ArrowDown') { e.preventDefault(); SK.idx = Math.min(SK.items.length - 1, SK.idx + 1); skRender(); return; }
    if (k === 'ArrowUp') { e.preventDefault(); SK.idx = Math.max(0, SK.idx - 1); skRender(); return; }
    if (k === 'Enter') { e.preventDefault(); skPick(SK.idx); return; }
  });

  /* 面板内的点击：选结果 / 点遮罩关闭 / 侧栏搜索按钮 */
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t.closest) return;
    if (t.closest('[data-skopen]')) { e.preventDefault(); skOpen(); return; }
    if (!SK.open) return;
    var pick = t.closest('[data-skpick]');
    if (pick) { e.preventDefault(); skPick(+pick.getAttribute('data-skpick')); return; }
    if (t.closest('[data-skclose]') && !t.closest('[data-skstop]')) { skClose(); return; }
  }, true);
