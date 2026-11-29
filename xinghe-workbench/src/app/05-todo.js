/* ==================== 待办（原生，仿示例工作台） ====================
 * 字段/添加逻辑沿用示例那份：title/date/time/source/genKey/status/owner/
 * due/waiting/nextStep/link/note。数据走工作台 DB（可云同步），不再用 iframe。
 */
var TD_WAITING = { '': '未指定', me: '等我', other: '等对方', exam: '待考核', audit: '待审核' };
var TD_STATUS = {
  pending_followup: '待跟进', in_progress: '进行中',
  pending_review: '待审核', completed: '已完成', skipped: '已跳过'
};
var TD_WD = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

function tdState() {
  if (!S.todo) {
    S.todo = { tab: 'today', cursor: '', more: false, showDone: false, showTpl: false, showHistory: true, editId: '', planAdd: false, pasteOpen: false };
  }
  if (!S.todo.cursor) S.todo.cursor = DB.today();
  return S.todo;
}
function tdIso(d) { var w = DB.weekday(d); return w === 0 ? 7 : w; }
function tdWeek() { var st = tdState(); return DB.weekStart(st.tab === 'calendar' ? st.cursor : DB.today()); }
function tdClosed(t) { return t.done || t.status === 'skipped'; }
function tdOverdue(t, today) { return !tdClosed(t) && !t.unconfirmed && t.due && t.due < today; }
function tdMD(d) { return d ? (d.slice(5, 7) + '/' + d.slice(8, 10)) : ''; }
function tdDayLabel(d) { return TD_WD[tdIso(d) - 1]; }
function tdDaysBetween(a, b) { return Math.round((new Date(a + 'T00:00:00') - new Date(b + 'T00:00:00')) / 86400000); }

function tdBadges(t, today) {
  var b = [];
  if (t.status === 'skipped') b.push('<i class="td-b gray">已跳过</i>');
  if (t.status === 'pending_review') b.push('<i class="td-b amber">待审核</i>');
  if (t.status === 'in_progress') b.push('<i class="td-b blue">进行中</i>');
  if (tdOverdue(t, today)) b.push('<i class="td-b red">逾期 ' + tdDaysBetween(today, t.due) + ' 天</i>');
  if (t.unconfirmed) b.push('<i class="td-b amber">待确认</i>');
  if (t.source !== 'fixed') b.push('<i class="td-b gray">临时</i>');
  return b.join('');
}

function tdMeta(t, today) {
  var m = [];
  if (t.time) m.push('<span>' + esc(t.time) + '</span>');
  if (t.owner) m.push('<span class="who">' + esc(t.owner) + '</span>');
  if (t.due) m.push('<span class="' + (tdOverdue(t, today) ? 'over' : '') + '">截止 ' + tdMD(t.due) + '</span>');
  if (t.waiting) m.push('<span class="who">' + esc(TD_WAITING[t.waiting] || '') + '</span>');
  if (t.link && t.link.url) m.push('<a class="td-link" href="' + esc(t.link.url) + '" target="_blank" rel="noopener">链接</a>');
  return m.join('');
}

function tdRow(t, today, st) {
  var cls = 'td-row';
  if (t.done) cls += ' done';
  if (tdOverdue(t, today)) cls += ' overdue';
  var h = '<div class="' + cls + '" data-id="' + esc(t.id) + '">';
  h += '<button class="td-chk' + (t.done ? ' on' : '') + '" data-td-toggle="' + esc(t.id) + '" title="' + (t.done ? '取消完成' : '标记完成') + '"></button>';
  h += '<div class="td-main"><div class="td-title">' + esc(t.text) + '</div>';
  h += '<div class="td-meta">' + tdBadges(t, today) + tdMeta(t, today) + '</div>';
  if (t.nextStep) h += '<div class="td-next"><b>下一步</b> · ' + esc(t.nextStep) + '</div>';
  if (t.note) h += '<div class="td-note">' + esc(t.note) + '</div>';
  h += '</div>';
  h += '<div class="td-ops"><button class="td-mini" data-td-detail="' + esc(t.id) + '">' + (st.editId === t.id ? '收起' : '详情') + '</button>' +
       '<button class="td-mini danger" data-td-del="' + esc(t.id) + '">删除</button></div>';
  h += '</div>';
  if (st.editId === t.id) h += tdEditor(t);
  return h;
}

function tdEditor(t) {
  var h = '<div class="td-edit" id="tdEdit">';
  h += '<div class="td-f"><label>标题</label><input id="tdE_title" value="' + esc(t.text) + '"></div>';
  h += '<div class="td-f"><label>日期</label><input id="tdE_date" type="date" value="' + esc(t.date) + '"></div>';
  h += '<div class="td-f"><label>时间</label><input id="tdE_time" type="time" value="' + esc(t.time) + '"></div>';
  h += '<div class="td-f"><label>归属</label><select id="tdE_kind"><option value="adhoc"' + (t.source !== 'fixed' ? ' selected' : '') + '>本周临时添加</option><option value="routine"' + (t.source === 'fixed' ? ' selected' : '') + '>每周例行</option></select></div>';
  h += '<div class="td-f"><label>负责人</label><input id="tdE_owner" value="' + esc(t.owner || '') + '"></div>';
  h += '<div class="td-f"><label>截止日</label><input id="tdE_due" type="date" value="' + esc(t.due) + '"></div>';
  h += '<div class="td-f"><label>等待方</label><select id="tdE_waiting">' +
    Object.keys(TD_WAITING).map(function (k) {
      return '<option value="' + k + '"' + (t.waiting === k ? ' selected' : '') + '>' + TD_WAITING[k] + '</option>';
    }).join('') + '</select></div>';
  h += '<div class="td-f"><label>状态</label><select id="tdE_status">' +
    Object.keys(TD_STATUS).map(function (k) {
      return '<option value="' + k + '"' + ((t.status || 'pending_followup') === k ? ' selected' : '') + '>' + TD_STATUS[k] + '</option>';
    }).join('') + '</select></div>';
  h += '<div class="td-f wide"><label>下一步</label><input id="tdE_next" value="' + esc(t.nextStep || '') + '"></div>';
  h += '<div class="td-f wide"><label>链接</label><input id="tdE_link" value="' + esc((t.link && t.link.url) || '') + '" placeholder="https://..."></div>';
  h += '<div class="td-f wide"><label>备注</label><input id="tdE_note" value="' + esc(t.note || '') + '"></div>';
  h += '<div class="td-edit-ops"><button class="btn-primary" data-td-save="' + esc(t.id) + '">保存</button>' +
       '<button class="btn-ghost" data-td-detail="' + esc(t.id) + '">取消</button></div>';
  return h + '</div>';
}

function tdQuickForm(st) {
  var dft = st.tab === 'calendar' ? st.cursor : DB.today();
  var ph = st.tab === 'calendar' ? '这一天临时要跟进什么？（回车即添加）' : '一句话：今天要跟进什么？（回车即添加）';
  var h = '<form id="tdForm" class="td-quick">';
  h += '<div class="td-q-row"><input name="title" id="tdTitle" placeholder="' + ph + '" autocomplete="off">' +
       '<input name="date" id="tdDate" type="date" value="' + dft + '">' +
       '<button class="btn-primary" type="submit">添加</button>' +
       '<button class="btn-ghost" type="button" data-td-more="1">' + (st.more ? '收起' : '更多选项') + '</button></div>';
  if (st.more) {
    h += '<div class="td-q-more">';
    h += '<div><label>归属</label><select name="sourceKind" id="tdSourceKind">' +
      '<option value="adhoc">本周临时添加</option>' +
      '<option value="routine">每周例行（选星期）</option>' +
      '<option value="daily">每天例行</option></select></div>';
    /* 每周例行：展开周一~周日勾选，默认勾任务日期那天 */
    var dftIso = tdIso(dft);
    h += '<div class="wide td-week-pick" id="tdWeekPick" style="display:none"><label>在哪些天重复</label>' +
      '<span class="td-week-chks">' + TD_WD.map(function (w, i) {
        return '<label><input type="checkbox" name="tdWeekday" value="' + (i + 1) + '"' +
          ((i + 1) === dftIso ? ' checked' : '') + '>' + w.slice(1) + '</label>';
      }).join('') + '</span></div>';
    h += '<div><label>时间</label><input name="time" type="time"></div>';
    h += '<div><label>负责人</label><input name="owner" placeholder="谁在做 / 谁在等"></div>';
    h += '<div><label>截止日</label><input name="due" type="date"></div>';
    h += '<div><label>等待方</label><select name="waiting">' +
      Object.keys(TD_WAITING).map(function (k) { return '<option value="' + k + '">' + TD_WAITING[k] + '</option>'; }).join('') + '</select></div>';
    h += '<div class="wide"><label>下一步</label><input name="nextStep" placeholder="找谁、做什么"></div>';
    h += '<div class="wide"><label>链接</label><input name="link" placeholder="https://..."></div>';
    h += '<div class="wide"><label>备注</label><input name="note"></div>';
    h += '</div>';
  }
  return h + '</form>';
}

function tdSection(title, n, body, extra) {
  /* 分区色：对齐参考稿——例行=绿、临时=紫、逾期=红、已完成=灰 */
  var tone = 'plain';
  if (title.indexOf('逾期') >= 0) tone = 'warn';
  else if (title.indexOf('每周例行') >= 0) tone = 'green';
  else if (title.indexOf('临时') >= 0) tone = 'purple';
  else if (title.indexOf('已完成') >= 0) tone = 'gray';
  return '<div class="td-sec tone-' + tone + '"><div class="td-sec-h"><b>' + esc(title) + '</b><span class="td-n">' + n + ' 项</span>' +
    (extra || '') + '</div>' + body + '</div>';
}

function tdPlanRows(items) {
  var byParent = {};
  items.forEach(function (it) { var p = it.parentId || ''; (byParent[p] = byParent[p] || []).push(it); });
  var out = [];
  (function walk(pid, depth) {
    (byParent[pid] || []).sort(function (a, b) { return (a.order || 0) - (b.order || 0); }).forEach(function (it) {
      out.push({ it: it, depth: depth });
      walk(it.id, Math.min(3, depth + 1));
    });
  })('', 1);
  return out;
}

function tdPlanCard(plan, st) {
  var items = plan.items || [];
  var done = items.filter(function (x) { return x.done; }).length;
  var label = st.tab === 'calendar' && plan.weekOf !== DB.weekStart(DB.today()) ? tdMD(plan.weekOf) + ' 当周计划' : '本周计划';
  var h = '<div class="td-card"><div class="td-card-h"><b>' + label + '</b><span class="td-n">' + done + '/' + items.length + '</span></div>';
  h += '<div class="td-plan-ops"><button class="td-mini" data-td-planaddopen="1">＋ 加一条</button>' +
       '<button class="td-mini" data-td-pasteopen="1">粘贴清单</button></div>';
  if (st.planAdd) {
    h += '<div class="td-plan-add"><input id="tdPlanNew" placeholder="这一周要做什么"><button class="td-mini" data-td-planadd="1">添加</button></div>';
  }
  if (st.pasteOpen) {
    h += '<div class="td-plan-add"><textarea id="tdPlanPaste" placeholder="整段粘进来，缩进表示层级"></textarea>' +
         '<button class="td-mini" data-td-planpaste="1">解析并保存</button></div>';
  }
  if (!items.length) {
    h += '<div class="td-empty">这周还没有计划。点「粘贴清单」整段导入，或「加一条」。</div>';
  } else {
    h += '<div class="td-plan">';
    tdPlanRows(items).forEach(function (r) {
      var it = r.it;
      h += '<div class="td-pi d' + r.depth + (it.done ? ' done' : '') + '">' +
        '<button class="td-chk sm' + (it.done ? ' on' : '') + '" data-td-plantoggle="' + esc(it.id) + '"></button>' +
        '<span class="td-pi-t">' + esc(it.title) + '</span>' +
        (it.due ? '<span class="td-pi-d">截止 ' + tdMD(it.due) + '</span>' : '') + '</div>';
    });
    h += '</div>';
  }
  return h + '</div>';
}

function tdTemplateCard(tpls, st) {
  var h = '<div class="td-card"><div class="td-card-h"><b>每周固定任务</b><span class="td-n">' + tpls.length + ' 条</span>' +
    '<button class="td-mini" data-td-showtpl="1">' + (st.showTpl ? '收起' : '展开') + '</button></div>';
  if (st.showTpl) {
    h += '<div class="td-tpl-add"><input id="tdTplTitle" placeholder="任务名，如 备课">' +
      '<span class="td-days">' + TD_WD.map(function (w, i) {
        return '<label><input type="checkbox" name="tdTplDay" value="' + (i + 1) + '">' + w.slice(1) + '</label>';
      }).join('') + '</span>' +
      '<input id="tdTplTime" type="time"><button class="td-mini" data-td-tpladd="1">新增</button></div>';
    if (!tpls.length) h += '<div class="td-empty">还没有任务。选好星期和时间，新增后每周那天会自动出现。</div>';
    tpls.forEach(function (t) {
      var days = (t.rule.weekdays || []).map(function (d) { return TD_WD[d - 1]; }).join('、');
      h += '<div class="td-tpl' + (t.enabled === false ? ' off' : '') + '">' +
        '<div class="td-tpl-t"><b>' + esc(t.title) + '</b><span>' + days + (t.time ? ' · ' + t.time : '') + (t.owner ? ' · ' + esc(t.owner) : '') + '</span></div>' +
        '<button class="td-mini" data-td-tpltoggle="' + esc(t.id) + '">' + (t.enabled === false ? '启用' : '停用') + '</button>' +
        '<button class="td-mini danger" data-td-tpldel="' + esc(t.id) + '">删</button></div>';
    });
  }
  return h + '</div>';
}

/* 近期完成历史：近 14 天已完成/已跳过的任务，按日期倒序分组。 */
function tdDoneHistory(tasks, st) {
  var today = DB.today();
  var from = DB.addDays(today, -13);
  var done = tasks.filter(function (t) { return tdClosed(t) && t.date >= from && t.date <= today; });
  var groups = {};
  done.forEach(function (t) { (groups[t.date] || (groups[t.date] = [])).push(t); });
  var dates = Object.keys(groups).sort(function (a, b) { return a < b ? 1 : -1; });
  var h = '<div class="td-card"><div class="td-card-h"><b>近期完成历史</b><span class="td-n">' + done.length + ' 条 / 14 天</span>' +
    '<button class="td-mini" data-td-histtoggle="1">' + (st.showHistory ? '收起' : '展开') + '</button></div>';
  if (st.showHistory) {
    if (!dates.length) h += '<div class="td-empty">这 14 天还没有完成记录。勾掉任务后会出现在这里。</div>';
    else {
      h += '<div class="td-hist-list">';
      dates.slice(0, 14).forEach(function (d) {
        h += '<div class="td-hist-day"><div class="td-hist-dt">' + tdMD(d) + ' ' + tdDayLabel(d) + '</div>';
        groups[d].forEach(function (t) {
          h += '<div class="td-hist-row"><span class="td-hist-ck">✓</span><span>' + esc(t.text) + '</span>' +
            (t.doneAt ? '<em>' + tdMD(t.doneAt) + ' 完成</em>' : '') + '</div>';
        });
        h += '</div>';
      });
      h += '</div>';
    }
  }
  return h + '</div>';
}

function tdCalendar(tasks, today, st) {
  var anchor = DB.weekStart(st.cursor);
  var days = [];
  for (var i = 0; i < 7; i++) days.push(DB.addDays(anchor, i));
  var h = '<div class="td-cal-nav"><button class="td-mini" data-td-week="-1">← 上一周</button>' +
    '<b>' + tdMD(days[0]) + ' – ' + tdMD(days[6]) + '</b>' +
    '<button class="td-mini" data-td-week="1">下一周 →</button>' +
    '<button class="td-mini" data-td-week="0">本周</button></div>';
  h += '<div class="td-cal">';
  days.forEach(function (d) {
    var ds = tasks.filter(function (t) { return t.date === d; });
    var open = ds.filter(function (t) { return !tdClosed(t); });
    var closed = ds.filter(tdClosed);
    var openTxt = open.length ? open.length + ' 项未完成' : '无待办';
    var doneTxt = closed.length ? ' · ' + closed.length + ' 已完成' : '';
    /* 未完成排前、已完成排后；完成的打勾+划线，留痕不消失。
     * 不再 slice 截断——卡片列表区可滚动，全部任务都放进去才能滚到看全。 */
    var shown = open.concat(closed);
    h += '<div class="td-day' + (d === today ? ' today' : '') + (d === st.cursor ? ' sel' : '') + '" data-td-day="' + d + '">' +
      '<div class="td-day-h"><b>' + tdDayLabel(d) + '</b><span>' + tdMD(d) + '</span></div>' +
      '<div class="td-day-n">' + openTxt + '<span class="td-day-done">' + doneTxt + '</span></div>' +
      '<div class="td-day-l">' + shown.map(function (t) {
        return '<div class="' + (tdClosed(t) ? 'is-done' : '') + '">' + (tdClosed(t) ? '✓ ' : '· ') + esc(t.text) + '</div>';
      }).join('') + '</div></div>';
  });
  h += '</div>';
  return h;
}

async function renderTodo() {
  var st = tdState();
  var today = DB.today();
  var ws = tdWeek();
  await DB.ensureRange(ws, DB.addDays(ws, 6));
  var tasks = await DB.listTasks();
  var tpls = await DB.listTemplates();
  var plan = await DB.getWeekPlan(ws);

  var h = '<div class="pagehead"><div class="ph-txt"><h1>待办</h1>' +
    '<span class="ph-sub">' + today + ' ' + tdDayLabel(today) + ' · 今日与本周计划</span></div>' +
    '<div class="ph-ops">' +
    (st.tab === 'today' && st.cursor === today ? '' :
      '<button class="btn-ghost" data-td-gotoday="1">回到今日</button>') +
    '<a class="btn-ghost" href="#/schedule">排课与课次</a></div></div>';

  h += '<div class="td-tabs"><button class="' + (st.tab === 'today' ? 'on' : '') + '" data-td-tab="today">今日</button>' +
       '<button class="' + (st.tab === 'calendar' ? 'on' : '') + '" data-td-tab="calendar">日历</button></div>';

  h += '<div class="td-wrap">';

  if (st.tab === 'today') {
    var todayTasks = tasks.filter(function (t) { return t.date === today && !tdClosed(t); });
    var fixed = todayTasks.filter(function (t) { return t.source === 'fixed'; });
    var adhoc = todayTasks.filter(function (t) { return t.source !== 'fixed'; });
    var overdue = tasks.filter(function (t) { return tdOverdue(t, today) && t.date !== today; });
    var doneToday = tasks.filter(function (t) { return t.date === today && tdClosed(t); });

    h += '<div class="td-maincol">' + tdQuickForm(st);
    /* 空分区不占位置。原来三个 0 项的分区各显示一条「今天没有…」，
     * 明明什么都没做，页面却被三段空话撑满。 */
    var hasAny = (overdue.length + fixed.length + adhoc.length + doneToday.length) > 0;
    if (!hasAny) {
      h += '<div class="td-empty-all">今天没有待办。上面写一句话就能加；' +
           '排了课的班级会自动出现在上课日，固定任务在「每周固定任务」里设。</div>';
    } else {
      if (overdue.length) h += tdSection('逾期', overdue.length, overdue.map(function (t) { return tdRow(t, today, st); }).join(''));
      if (fixed.length) h += tdSection('每周例行', fixed.length, fixed.map(function (t) { return tdRow(t, today, st); }).join(''));
      if (adhoc.length) h += tdSection('本周临时添加', adhoc.length, adhoc.map(function (t) { return tdRow(t, today, st); }).join(''));
      if (doneToday.length) h += tdSection('已完成 / 已跳过', doneToday.length, doneToday.map(function (t) { return tdRow(t, today, st); }).join(''));
    }
    h += '</div>';

    h += '<div class="td-side">' + tdPlanCard(plan, st) + tdTemplateCard(tpls, st) + tdDoneHistory(tasks, st) + '</div>';
  } else {
    h += '<div class="td-maincol">' + tdCalendar(tasks, today, st) + tdQuickForm(st);
    var dayTasks = tasks.filter(function (t) { return t.date === st.cursor; });
    h += tdSection(st.cursor + ' ' + tdDayLabel(st.cursor), dayTasks.length,
      dayTasks.length ? dayTasks.map(function (t) { return tdRow(t, today, st); }).join('') :
      '<div class="td-empty">这一天还没有待办。</div>');
    h += '</div>';
    h += '<div class="td-side">' + tdPlanCard(plan, st) + tdTemplateCard(tpls, st) + tdDoneHistory(tasks, st) + '</div>';
  }

  h += '</div>';
  document.getElementById('view').innerHTML = h;
}

/* ---------------- 写操作 ---------------- */

async function tdAddFromForm(form) {
  var fd = new FormData(form);
  var title = String(fd.get('title') || '').trim();
  if (!title) { toast('写点东西'); return; }
  var date = String(fd.get('date') || DB.today());
  var owner = String(fd.get('owner') || '');
  var due = String(fd.get('due') || '');
  var waiting = String(fd.get('waiting') || '');
  var nextStep = String(fd.get('nextStep') || '');
  var link = String(fd.get('link') || '');
  var kind = String(fd.get('sourceKind') || 'adhoc');
  var weekdays = fd.getAll('tdWeekday').map(function (x) { return parseInt(x, 10); }).filter(function (n) { return n >= 1 && n <= 7; });
  if (kind === 'routine' && !weekdays.length) { toast('每周例行要选至少一天'); return; }

  var result = await DB.addTask({
    title: title, date: date, sourceKind: kind, weekdays: weekdays, owner: owner, due: due,
    time: String(fd.get('time') || ''), note: String(fd.get('note') || ''),
    waiting: waiting, nextStep: nextStep, link: link ? { url: link } : null
  });
  if (!result.ok) { toast(result.error || '没加上'); return; }
  toast(kind === 'routine' ? '已设为每周例行' : (kind === 'daily' ? '已设为每天例行' : '已添加'), null, 'ok');
  await renderTodo();
}

async function tdSaveEdit(id) {
  function val(k) { var el = document.getElementById(k); return el ? el.value : ''; }
  var patch = {
    title: val('tdE_title'), date: val('tdE_date'), time: val('tdE_time'), sourceKind: val('tdE_kind'),
    owner: val('tdE_owner'), due: val('tdE_due'), waiting: val('tdE_waiting'),
    status: val('tdE_status'), nextStep: val('tdE_next'),
    note: val('tdE_note'), link: val('tdE_link') ? { url: val('tdE_link') } : null
  };
  var r = await DB.updateTask(id, patch);
  if (!r.ok) { toast(r.error || '没保存'); return; }
  tdState().editId = '';
  toast('已保存', null, 'ok');
  await renderTodo();
}

async function tdToggle(id) {
  var r = await DB.toggleTask(id);
  if (!r.ok) { toast(r.error || '操作失败'); return; }
  await renderTodo();
}
async function tdDelete(id) {
  if (!confirm('删掉这条待办？')) return;
  var r = await DB.deleteTask(id);
  if (!r.ok) { toast(r.error || '删不掉'); return; }
  if (tdState().editId === id) tdState().editId = '';
  await renderTodo();
}

function tdParsePlan(text) {
  var out = [], stack = [];
  String(text || '').split('\n').forEach(function (raw) {
    if (!raw.trim()) return;
    var m = /^(\s*)(.*)$/.exec(raw.replace(/\t/g, '  '));
    var depth = Math.min(3, Math.floor(m[1].length / 2));
    while (stack.length > depth) stack.pop();
    var id = 'pl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    out.push({ id: id, title: m[2].trim(), done: false, parentId: stack[depth - 1] || null, order: out.length, due: '', note: '' });
    stack[depth] = id;
    stack.length = depth + 1;
  });
  return out;
}

async function tdPlanAdd() {
  var el = document.getElementById('tdPlanNew');
  var title = el ? String(el.value || '').trim() : '';
  if (!title) { toast('写点东西'); return; }
  var ws = tdWeek();
  var plan = await DB.getWeekPlan(ws);
  var items = plan.items || [];
  items.push({ id: 'pl' + Date.now().toString(36), title: title, done: false, parentId: null, order: items.length, due: '', note: '' });
  await DB.saveWeekPlan(ws, items);
  tdState().planAdd = false;
  await renderTodo();
}

async function tdPlanPaste() {
  var el = document.getElementById('tdPlanPaste');
  var items = tdParsePlan(el ? el.value : '');
  if (!items.length) { toast('没解析出内容'); return; }
  var ws = tdWeek();
  await DB.saveWeekPlan(ws, items);
  tdState().pasteOpen = false;
  toast('已保存 ' + items.length + ' 条', null, 'ok');
  await renderTodo();
}

async function tdPlanToggle(id) {
  var ws = tdWeek();
  var r = await DB.togglePlanItem(ws, id);
  if (!r.ok) { toast(r.error || '操作失败'); return; }
  await renderTodo();
}

async function tdTplAdd() {
  var title = String((document.getElementById('tdTplTitle') || {}).value || '').trim();
  if (!title) { toast('给任务起个名字'); return; }
  var days = [];
  Array.prototype.forEach.call(document.querySelectorAll('input[name="tdTplDay"]:checked'), function (el) { days.push(+el.value); });
  if (!days.length) { toast('选周几'); return; }
  var time = String((document.getElementById('tdTplTime') || {}).value || '');
  var r = await DB.saveTemplate({ title: title, rule: { type: 'weekly', weekdays: days }, time: time });
  if (!r.ok) { toast(r.error || '没建成'); return; }
  await renderTodo();
}

async function tdTplToggle(id) {
  var r = await DB.toggleTemplate(id);
  if (!r.ok) { toast(r.error || '操作失败'); return; }
  await renderTodo();
}
async function tdTplDel(id) {
  if (!confirm('删掉这条固定任务？已经生成的待办会保留。')) return;
  var r = await DB.deleteTemplate(id);
  if (!r.ok) { toast(r.error || '删不掉'); return; }
  await renderTodo();
}

async function tdNavWeek(delta) {
  var st = tdState();
  if (delta === 0) st.cursor = DB.today();
  else st.cursor = DB.addDays(DB.weekStart(st.cursor), delta * 7);
  await renderTodo();
}
