  /* ================= 待办 · 对外形状与状态同步 =================
   * 2026-11-13：待办从 8 字段的「小本子」扩成 23 字段。
   * 为了不让老代码全部改一遍，老字段（date/time/text/done/ref/sort）保持原名，
   * 新字段加在后面，并且 done 与 status 永远同步 —— 只认 done 的地方照常工作。 */

  var TASK_STATUSES = ['pending_followup', 'in_progress', 'pending_review', 'completed', 'skipped'];

  function taskStatus(status) {
    var aliases = { todo: 'pending_followup', doing: 'in_progress', review: 'pending_review', done: 'completed' };
    return Object.prototype.hasOwnProperty.call(aliases, status) ? aliases[status] : status;
  }

  /* 来源转换与实例一起提交，避免规则已保存而实例尚未落库。
   * 2026-11-23：kind=routine 支持指定多个星期几（原来只取当天一天）；
   * 新增 kind=daily（每天例行）。两种都写进 templates，由 ensureRange 统一生成。 */
  function taskSource(t, kind, adding, weekdays) {
    if (kind === 'routine' || kind === 'daily') {
      if (!adding && t.source === 'fixed' && t.genKey) return {};
      var isDaily = kind === 'daily';
      var days = isDaily ? [1, 2, 3, 4, 5, 6, 7]
        : (Array.isArray(weekdays) && weekdays.length
            ? weekdays.map(function (n) { return parseInt(n, 10); }).filter(function (n) { return n >= 1 && n <= 7; })
            : [isoWeekday(t.date)]);
      if (!days.length) days = [isoWeekday(t.date)];
      days = days.filter(function (n, i) { return days.indexOf(n) === i; }).sort(function (a, b) { return a - b; });
      var daysKey = days.join(',');
      var ruleType = isDaily ? 'daily' : 'weekly';
      var rules = db.templates || (db.templates = []);
      /* 复用同标题 + 同规则的已有规则，避免重复建 */
      var rule = rules.filter(function (x) {
        return x.title === t.text && x.rule && (x.rule.type === ruleType) && ruleWeekdays(x.rule).join(',') === daysKey;
      })[0];
      var key = rule ? rule.id + '|' + t.date : '';
      var dup = key && db.tasks.filter(function (x) { return x.id !== t.id && x.genKey === key; })[0];
      if (dup && !adding) return { error: '这一天已有同一例行待办' };
      if (!rule) {
        rule = {
          id: 'tp' + Date.now() + Math.floor(Math.random() * 1000),
          title: t.text, rule: isDaily ? { type: 'daily' } : { type: 'weekly', weekdays: days.slice() },
          start: '', end: '', tag: 'routine', owner: t.owner || '',
          waiting: t.waiting || '', next_step: t.next_step || '',
          confirmed: true, created_at: todayStr()
        };
        rules.push(rule);
      }
      rule.enabled = true;
      rule.time = t.time || '';
      rule.time_label = t.time_label || '';
      if (t.next_step) rule.next_step = t.next_step;
      t.source = 'fixed';
      t.genKey = rule.id + '|' + t.date;
      t.origin_date = t.date;
      db.tombstones = (db.tombstones || []).filter(function (k) { return k !== t.genKey; });
      return { dup: dup || null, rule: rule };
    }
    if (kind === 'adhoc') {
      var oldKey = t.genKey;
      if (oldKey) {
        (db.templates || []).forEach(function (r) { if (r.id === oldKey.split('|')[0]) r.enabled = false; });
        if (!db.tombstones) db.tombstones = [];
        if (db.tombstones.indexOf(oldKey) < 0) db.tombstones.push(oldKey);
      }
      t.source = 'adhoc';
      t.genKey = '';
      t.origin_date = '';
    }
    return {};
  }

  function taskOut(t) {
    return {
      id: t.id,
      date: t.date || '',
      time: t.time || '',
      text: t.text || '',
      title: t.text || '',
      done: !!t.done,
      doneAt: t.done_at || '',
      ref: t.ref || '',
      sort: (t.sort == null ? null : t.sort),
      status: t.status || (t.done ? 'completed' : 'pending_followup'),
      source: t.source || 'adhoc',
      sourceKind: t.source === 'fixed' ? 'routine' : 'adhoc',
      tag: t.tag || '',
      due: t.due || '',
      timeLabel: t.time_label || '',
      target: t.target || '',
      owner: t.owner || '',
      waiting: t.waiting || '',
      nextStep: t.next_step || '',
      followUp: t.follow_up || '',
      link: t.link || null,
      note: t.note || '',
      unconfirmed: !!t.unconfirmed,
      genKey: t.genKey || '',
      originDate: t.origin_date || ''
    };
  }

  /* 勾选 / 取消勾选时同时改 status。
   * 取消勾选不要把「进行中」误打回「待跟进」——只有原本是已完成才回落。 */
  function applyDone(t, done) {
    t.done = !!done;
    t.done_at = done ? todayStr() : '';
    if (done) t.status = 'completed';
    else if (t.status === 'completed') t.status = 'pending_followup';
  }

  /* ================= 固定规则 · 辅助 =================
   * 规则来自教研工作台那套（36 条真实规则）：一条规则 = 「每周几要做什么」。
   * 生成实例时不覆盖已有实例，删掉的记墓碑，避免"删了又长出来"。 */

  function isoWeekday(dateStr) {
    var w = weekday(dateStr);          /* 0 = 周日，1..6 = 周一到周六 */
    return w === 0 ? 7 : w;
  }

  function ruleWeekdays(rule) {
    var r = rule || {};
    if (r.type === 'daily') return [1, 2, 3, 4, 5, 6, 7];
    var days = (r.weekdays || []).map(function (n) { return parseInt(n, 10); })
      .filter(function (n) { return n >= 1 && n <= 7; });
    days = days.filter(function (n, i) { return days.indexOf(n) === i; });
    return days.sort(function (a, b) { return a - b; });
  }

  /* 这条规则今天该不该出现。待确认规则（confirmed=false）不生成。 */
  function matchRule(rule, dateStr) {
    if (!rule || rule.enabled === false || rule.confirmed === false) return false;
    if (rule.start && dateStr < rule.start) return false;
    if (rule.end && dateStr > rule.end) return false;
    return ruleWeekdays(rule.rule).indexOf(isoWeekday(dateStr)) >= 0;
  }

  function tplOut(t) {
    return {
      id: t.id,
      title: t.title || '',
      rule: { type: (t.rule && t.rule.type === 'daily') ? 'daily' : 'weekly', weekdays: ruleWeekdays(t.rule) },
      start: t.start || '',
      end: t.end || '',
      time: t.time || '',
      timeLabel: t.time_label || '',
      tag: t.tag || '',
      owner: t.owner || '',
      nextStep: t.next_step || '',
      waiting: t.waiting || '',
      enabled: t.enabled !== false,
      confirmed: t.confirmed !== false,
      createdAt: t.created_at || ''
    };
  }

  function planItemIn(x, i) {
    return {
      id: String(x.id || ('pl' + Date.now() + i)),
      title: String(x.title || '').slice(0, 120),
      done: !!x.done,
      parentId: x.parentId || null,
      order: (typeof x.order === 'number') ? x.order : i,
      due: /^\d{4}-\d{2}-\d{2}$/.test(String(x.due || '')) ? x.due : '',
      note: String(x.note || '').slice(0, 500)
    };
  }

  /* ================= 本机微信微信导入（接龙 / 周自评批量） =================
   * 数据流：server.js 调 hongyan CLI 拉群消息并解析模板结构（只碰微信侧）→
   * 这里把发送者群昵称对应到学生、把「每人转发表自己状态」合并成一份名单 →
   * 交给老师核对（复用接龙导入的三色预览），确认后才走 applyHomeworkImport 落库。 */

  var WX_TOKEN = 'tk_cfa84e25526639c20c93e5cb7f472af4';
  /* 分享码兜底自己存一份（页面导航会抹掉地址栏 query，参考 11-show.js 的做法） */
  var WX_SHARE = (function () {
    if (typeof location === 'undefined') return '';   /* Node 测试装置里没有 location */
    var m = /[?&]sharecode=([^&]+)/.exec(location.search);
    var v = m ? m[1] : '';
    if (v) { try { sessionStorage.setItem('cici_share', v); } catch (e) {} }
    return v;
  })();
  function wxShareCode() {
    if (WX_SHARE) return WX_SHARE;
    try { return sessionStorage.getItem('cici_share') || ''; } catch (e) { return ''; }
  }
  var WX_ENDPOINT = (function () {
    if (typeof location === 'undefined') return 'http://127.0.0.1:8848/api/wechat';
    var h = location.hostname;
    if (h === '127.0.0.1' || h === 'localhost') return 'http://127.0.0.1:8848/api/wechat';
    if (location.protocol === 'file:') return 'http://127.0.0.1:8848/api/wechat';  /* 双击打开本地文件 */
    return 'api/wechat';   /* 线上同源 */
  })();

  /* 微信拉取只能在本地版用：本机微信读的是「这台电脑」微信里的数据，云端沙箱里没有微信 */
  var WX_LOCAL = (function () {
    if (typeof location === 'undefined') return true;   /* Node 测试环境当作可用 */
    var h = location.hostname;
    return h === '127.0.0.1' || h === 'localhost' || location.protocol === 'file:';
  })();

  async function wxPost(body) {
    var sc = wxShareCode();
    var url = WX_ENDPOINT + (sc ? ((WX_ENDPOINT.indexOf('?') >= 0 ? '&' : '?') +
      'sharecode=' + encodeURIComponent(sc)) : '');
    try {
      var res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-asr-token': WX_TOKEN },
        body: JSON.stringify(body)
      });
      var j = null;
      try { j = await res.json(); } catch (e) { j = null; }
      if (!j) return { ok: false, message: '微信数据服务没返回内容（' + res.status + '）' };
      return j;
    } catch (e) {
      return { ok: false, code: 'Network', message: '连不上微信数据服务（' + String(e && e.message || e) +
        '）。请确认本地服务已启动：双击项目里的「启动工作台.bat」，或用浏览器打开 http://127.0.0.1:8848' };
    }
  }

  /* 发送者群昵称 → 学生。真实群昵称都是装饰性的（「懵逼的示例同学—Quinn6.17」），
   * 真名嵌在里面，所以按包含关系匹配：
   *   1) 全名 / 英文名完全相同（少见）
   *   2) 学生中文名出现在昵称里（主路径）
   *   3) 英文名（≥3 字母，防误伤）出现在昵称里
   * 多个命中时取名字最长的那个；长度并列才算歧义，留给老师手动对应。 */
  function matchSenderToStudent(senderName, mine) {
    var name = String(senderName || '').trim();
    if (!name) return null;
    var hits = mine.filter(function (s) {
      return s.name === name || (s.en_name && s.en_name.toLowerCase() === name.toLowerCase());
    });
    if (!hits.length) {
      hits = mine.filter(function (s) { return s.name && name.indexOf(s.name) >= 0; });
    }
    if (!hits.length) {
      hits = mine.filter(function (s) {
        return s.en_name && s.en_name.length >= 3 &&
          name.toLowerCase().indexOf(String(s.en_name).toLowerCase()) >= 0;
      });
    }
    if (!hits.length) return null;
    if (hits.length > 1) {
      hits = hits.slice().sort(function (a, b) { return (b.name || '').length - (a.name || '').length; });
      if (hits[0].name.length === hits[1].name.length) {
        return { student: hits[0], ambiguous: true, candidates: hits };
      }
    }
    return { student: hits[0], ambiguous: false };
  }

  /* 把一段时间内的「接龙转发」合并成一份名单。
   * 真实群里没有一张总表：老师发空模板，每个学生把整张表复制一遍、在自己名字后面补表情。
   * 合并规则：
   *   - 基线 = 最近一条转发里的整份名单（它包含它之前所有人的状态）
   *   - 每个学生自己的转发最权威：他自己的转发里他名下的表情数，覆盖基线里的数字
   *   - 老师自己发的（isSend）不算学生提交
   *   - 群昵称认不出人的转发忽略，只计总数；认出的学生若基线里没有，追加进来
   * 返回与 previewHomeworkImport 同形的结果，导入预览界面零改动直接用。 */
  function mergeJielongReposts(reposts, classId, students, aliases, senderAliases) {
    var mine = students.filter(function (s) { return s.class_id === classId; });
    var sorted = reposts.slice().sort(function (a, b) { return a.timeMs - b.timeMs; });
    if (!sorted.length) return null;
    var last = sorted[sorted.length - 1];

    /* 日期候选：学生复制粘贴常把日期搞错，界面要提示老师确认 */
    var dateCount = {};
    sorted.forEach(function (r) { if (r.date) dateCount[r.date] = (dateCount[r.date] || 0) + 1; });
    var dateCandidates = Object.keys(dateCount).map(function (d) {
      return { date: d, count: dateCount[d] };
    }).sort(function (a, b) { return b.count - a.count; });

    /* 基线：最近一条转发 */
    var base = matchHomeworkNames(
      { entries: last.entries, taskCount: last.taskCount, date: last.date },
      classId, students, aliases, last.taskCount);

    /* 自己的转发 → 自己的真实状态 */
    var own = {};
    sorted.forEach(function (r) {
      if (r.isSend) return;
      var hit = null;
      var aliasId = senderAliases && senderAliases[r.senderName];
      if (aliasId) {
        var st = mine.filter(function (x) { return x.id === aliasId; })[0];
        if (st) hit = { student: st, ambiguous: false };
      }
      if (!hit) hit = matchSenderToStudent(r.senderName, mine);
      if (!hit || hit.ambiguous) return;
      var m = matchHomeworkNames(
        { entries: r.entries, taskCount: r.taskCount, date: r.date },
        classId, students, aliases, r.taskCount);
      var row = m.filter(function (x) { return x.studentId === hit.student.id && !x.dup; })[0];
      if (row) {
        own[hit.student.id] = { marks: row.marks, senderName: r.senderName, timeMs: r.timeMs, msgId: r.id };
      }
    });

    var need = +last.taskCount || 0;
    var entries = base.map(function (e) {
      var o = e.studentId ? own[e.studentId] : null;
      var marks = o ? o.marks : (+e.marks || 0);
      var done = need > 0 ? (marks >= need) : (marks > 0);
      return {
        name: e.name, marks: marks, need: need,
        extra: need > 0 ? Math.max(0, marks - need) : 0,
        done: done,
        status: done ? 'done' : (marks > 0 ? 'partial' : 'none'),
        studentId: e.studentId, studentName: e.studentName, dup: e.dup,
        wxSource: o ? 'own' : 'chain',
        senderName: o ? o.senderName : ''
      };
    });

    /* 只在自己转发里出现、基线里没有的人，追加到表尾 */
    Object.keys(own).forEach(function (sid) {
      if (entries.some(function (e) { return e.studentId === sid; })) return;
      var st = mine.filter(function (s) { return s.id === sid; })[0];
      if (!st) return;
      var o = own[sid];
      var done = need > 0 ? (o.marks >= need) : (o.marks > 0);
      entries.push({
        name: st.name, marks: o.marks, need: need,
        extra: need > 0 ? Math.max(0, o.marks - need) : 0,
        done: done,
        status: done ? 'done' : (o.marks > 0 ? 'partial' : 'none'),
        studentId: st.id, studentName: st.name, dup: false, wxSource: 'own',
        senderName: o.senderName
      });
    });

    var roster = mine
      .filter(function (s) { return s.current_status !== 1; })
      .map(function (s) { return { id: s.id, name: s.name, enName: s.en_name }; });
    var inTable = {};
    entries.forEach(function (e) { if (e.studentId) inTable[e.studentId] = 1; });

    /* 给落库留的原文摘要：比贴原文短，但能看出这次导的是什么 */
    var rep = last;
    var rawText = '【微信群导入】' + (rep.date || '') + (rep.dayNo ? ' 第 ' + rep.dayNo + ' 天' : '') +
      ' · 合并 ' + sorted.length + ' 条转发（最近一条 ' + fmtWxTime(rep.timeMs) +
      '，来自 ' + (rep.senderName || '?') + '）';

    return {
      date: last.date,
      dayNo: last.dayNo,
      tasks: last.tasks || [],
      taskCount: need,
      entries: entries,
      ignored: [],
      raw: rawText,
      roster: roster,
      rosterSize: roster.length,
      notInTable: roster.filter(function (r) { return !inTable[r.id]; }),
      unmatchedCount: entries.filter(function (x) { return !x.studentId; }).length,
      doneCount: entries.filter(function (x) { return x.studentId && x.done && !x.dup; }).length,
      absentCount: entries.filter(function (x) { return x.studentId && !x.done && !x.dup; }).length,
      partialCount: entries.filter(function (x) {
        return x.studentId && !x.done && x.marks > 0 && !x.dup;
      }).length,
      wechat: {
        repostCount: sorted.length,
        ownCount: Object.keys(own).length,
        dateCandidates: dateCandidates,
        latestTimeMs: rep.timeMs,
        latestSender: rep.senderName,
        dateMismatch: dateCandidates.length > 1
      }
    };
  }

  /* 把窗口里的转发按「属于哪张接龙表」分组。
   * 关键：接龙会跨天——11.14 的表到 11.15 还有人在接，那些转发都归 11.14 的表。
   * 表的身份 = 表头里的「第 N 天」（每天一张新表，N 递增）；没有 dayNo 的退回用日期。
   * 学生复制粘贴可能把日期抄错，所以组内日期以出现最多的为准，候选全带给老师看。 */
  function groupJielongTables(reposts) {
    var g = {};
    (reposts || []).forEach(function (r) {
      var key = (r.dayNo !== null && r.dayNo !== undefined) ? 'D' + r.dayNo : 'X' + (r.date || '?');
      if (!g[key]) g[key] = { key: key, dayNo: r.dayNo, reposts: [] };
      g[key].reposts.push(r);
    });
    var out = Object.keys(g).map(function (k) {
      var grp = g[k];
      var rs = grp.reposts.slice().sort(function (a, b) { return a.timeMs - b.timeMs; });
      /* 组内日期按出现次数取主日期 */
      var dc = {};
      rs.forEach(function (r) { if (r.date) dc[r.date] = (dc[r.date] || 0) + 1; });
      var cands = Object.keys(dc).map(function (d) { return { date: d, count: dc[d] }; })
        .sort(function (a, b) { return b.count - a.count; });
      var last = rs[rs.length - 1];
      return {
        key: grp.key,
        dayNo: grp.dayNo,
        date: cands.length ? cands[0].date : null,
        dateCandidates: cands,
        dateMismatch: cands.length > 1,
        repostCount: rs.length,
        firstTimeMs: rs[0].timeMs,
        lastTimeMs: last.timeMs,
        latestSenderName: last.senderName || '',
        latestTaskCount: last.taskCount,
        reposts: rs
      };
    }).sort(function (a, b) { return b.lastTimeMs - a.lastTimeMs; });   /* 最近接龙的表排前面 */
    return out;
  }

  function fmtWxTime(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function fmtWxDate(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /* ================= 对外 API ================= */
  var DB = {
    STATUSES: STATUSES,
    FREQUENT_IDS: FREQUENT_IDS,
    today: todayStr,
    monthEnd: monthEnd,
    addDays: addDays,
    weekday: weekday,
    weekStart: weekStart,
    guessOpenDate: guessOpenDate,
    parseHomeworkText: parseHomeworkText,
    parseStudentBatch: parseStudentBatch,
    parseStudentLine: parseStudentLine,
    matchHomeworkNames: matchHomeworkNames,
    isWorkday: isWorkday,
    isWeekend: isWeekend,
    lastWorkday: lastWorkday,
    mmdd: mmdd,
    diffDays: diffDays,

    statusById: function (id) { return STATUS_BY_ID[id]; },

    /* 当前页面是否跑在本地版（微信拉取只在本地版可用） */
    wechatLocal: function () { return WX_LOCAL; },

    async init() { ensure(); return true; },
    async getSettings() {
      ensure();
      return JSON.parse(JSON.stringify(db.settings));
    },

    async setSetting(key, value) {
      ensure();
      db.settings[key] = value;
      save();
      return true;
    },

    async getSetting(key, dflt) {
      ensure();
      var v = db.settings ? db.settings[key] : undefined;
      return (v === undefined || v === null || v === '') ? (dflt === undefined ? '' : dflt) : v;
    },

    /* 学期开关：把某期班加入 / 移出本学期统计。
     * 系统不自动归期（7 月开班、9 月升学的班也要算进来），由老师手动勾选。 */
    async setClassInTerm(classId, val) {
      ensure();
      var cls = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!cls) return false;
      cls.in_term = !!val;
      save();
      return true;
    },

    /* ---------------- 课表与上课记录 ---------------- */

    /* 课表：days 用 ISO 星期（1=周一 … 7=周日），空数组 = 还没排课 */
    async setClassSchedule(classId, schedule) {
      ensure();
      var cls = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!cls) return { ok: false, error: '班级不存在' };
      var d = schedule || {};
      var days = (d.days || []).map(function (n) { return parseInt(n, 10); })
        .filter(function (n) { return n >= 1 && n <= 7; });
      days = days.filter(function (n, i) { return days.indexOf(n) === i; }).sort(function (a, b) { return a - b; });
      var time = String(d.time || '').trim();
      if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { ok: false, error: '时间要写成 19:00 这样' };
      /* 一节课多长（分钟）。老数据没有这个字段，一律按 120 分钟（2 小时） */
      var dur = parseInt(d.duration, 10);
      if (!dur || dur < 30 || dur > 360) dur = 120;
      if (days.length) cls.schedule = { days: days, time: time || '19:00', duration: dur };
      else delete cls.schedule;
      /* 课表改了，旧课表生成的未来例行任务要跟着清掉，否则待办里挂着一堆已经不存在的课。
       * 只清「cls|班id|」前缀、日期在未来、还没完成、也没被老师改过状态的（纯生成物）。
       * 不进墓碑：老师要是又把课表改回来，这些日子还能重新生成。 */
      var today = todayStr();
      var dropped = 0;
      db.tasks = (db.tasks || []).filter(function (t) {
        if (!t.genKey || String(t.genKey).indexOf('cls|' + cls.id + '|') !== 0) return true;
        if (!(t.date > today) || t.done || (t.status && t.status !== 'pending_followup')) return true;
        if (t.source !== 'fixed') return true;
        dropped += 1;
        return false;
      });
      save();
      return { ok: true, schedule: cls.schedule || null, droppedOld: dropped };
    },

    /* 下次课 / 已上次数 / 上次课：班级页和首页共用一份计算 */
    async lessonPlan(classId) {
      ensure();
      var cls = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!cls) return null;
      var sc = cls.schedule || null;
      var mine = (db.lessons || []).filter(function (x) { return x.class_id === classId; })
        .sort(function (a, b) { return a.date < b.date ? 1 : (a.date > b.date ? -1 : 0); });
      var done = {};
      mine.forEach(function (l) { done[l.date] = 1; });
      var next = null;
      if (sc && sc.days.length) {
        var t = todayStr();
        for (var i = 0; i < 21; i++) {
          var d = addDays(t, i);
          var iso = weekday(d) || 7;          /* weekday 里 0 = 周日，转成 ISO 的 7 */
          if (sc.days.indexOf(iso) < 0) continue;
          if (done[d]) continue;              /* 这天已经记过了，往后找 */
          next = { date: d, time: sc.time, isToday: d === t };
          break;
        }
      }
      var last = mine[0] || null;
      return {
        schedule: sc,
        count: mine.length,
        last: last ? { date: last.date, absentCount: (last.absent || []).length, note: last.note || '' } : null,
        next: next
      };
    },

    /* 上课记录：带上缺勤学生姓名，界面不用再查一遍 */
    async listLessons(classId, limit) {
      ensure();
      var byId = {};
      db.students.forEach(function (s) { byId[s.id] = s; });
      var out = (db.lessons || []).filter(function (x) { return x.class_id === classId; })
        .sort(function (a, b) { return a.date < b.date ? 1 : (a.date > b.date ? -1 : 0); })
        .map(function (l) {
          var ids = (l.absent || []).filter(function (id) { return byId[id]; });
          return {
            id: l.id, date: l.date, time: l.time || '',
            absent: ids, absentNames: ids.map(function (id) { return byId[id].name; }),
            note: l.note || ''
          };
        });
      return limit ? out.slice(0, limit) : out;
    },

    /* 记一次课：同班同一天只保留一条，再记就覆盖 */
    async saveLesson(classId, data) {
      ensure();
      var cls = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!cls) return { ok: false, error: '班级不存在' };
      var d = String((data || {}).date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return { ok: false, error: '日期不对' };
      var roster = {};
      db.students.forEach(function (s) { if (s.class_id === classId) roster[s.id] = 1; });
      var absent = ((data || {}).absent || []).filter(function (id) { return roster[id]; });
      var time = String((data || {}).time || (cls.schedule && cls.schedule.time) || '').trim();
      var note = String((data || {}).note || '').trim();
      var one = db.lessons.filter(function (x) { return x.class_id === classId && x.date === d; })[0];
      var wasExisting = !!one;
      if (one) {
        one.absent = absent; one.note = note; one.time = time;
      } else {
        one = {
          id: 'ls' + Date.now() + Math.floor(Math.random() * 1000),
          class_id: classId, date: d, time: time,
          absent: absent, note: note, created_at: todayStr()
        };
        db.lessons.push(one);
      }
      save();
      return { ok: true, id: one.id, updated: wasExisting };
    },

    async deleteLesson(id) {
      ensure();
      var i = -1;
      db.lessons.forEach(function (x, k) { if (x.id === id) i = k; });
      if (i < 0) return { ok: false, error: '这条上课记录不存在' };
      db.lessons.splice(i, 1);
      save();
      return { ok: true };
    },

    /* 某个学生累计缺了几次课（跨他待过的所有班） */
    async studentAbsence(studentId) {
      ensure();
      var mine = (db.lessons || []).filter(function (l) {
        return (l.absent || []).indexOf(studentId) >= 0;
      }).sort(function (a, b) { return a.date < b.date ? 1 : -1; });
      return {
        count: mine.length,
        dates: mine.slice(0, 5).map(function (l) { return l.date; })
      };
    },

    /* ---------------- 待办 ---------------- */

    async listTasks(from, to) {
      ensure();
      return (db.tasks || []).filter(function (t) {
        if (from && t.date < from) return false;
        if (to && t.date > to) return false;
        return true;
      }).sort(function (a, b) {
        /* 未完成永远在前 */
        if (!!a.done !== !!b.done) return a.done ? 1 : -1;
        /* 手动拖拽过的顺序优先（sort 越小越靠前；没拖过的排在后面按日期） */
        var as = (a.sort == null) ? 1e9 : a.sort;
        var bs = (b.sort == null) ? 1e9 : b.sort;
        if (as !== bs) return as - bs;
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        return (a.created_at || '') < (b.created_at || '') ? -1 : 1;
      }).map(taskOut);
    },

    /* 拖拽排序：把给定顺序写进 sort 字段（只动未完成的那批） */
    async reorderTasks(ids) {
      ensure();
      if (!Array.isArray(ids) || !ids.length) return { ok: false };
      ids.forEach(function (id, i) {
        var t = (db.tasks || []).filter(function (x) { return x.id === id; })[0];
        if (t) t.sort = i;
      });
      save();
      return { ok: true };
    },

    async addTask(data) {
      ensure();
      var d = data || {};
      /* ref = 来源标记（如 'fu:学生id:日期'）。同 ref 已存在就返回已有的那条，
       * 不新增 —— 跟进抽屉反复点「保存」不会堆出一串同名待办。 */
      var ref = String(d.ref || '').trim();
      if (ref) {
        var dup = (db.tasks || []).filter(function (x) { return x.ref === ref; })[0];
        if (dup) return { ok: true, dup: true, task: taskOut(dup) };
      }
      var text = String(('title' in d ? d.title : d.text) || '').trim();
      if (!text) return { ok: false, error: '写点东西' };
      if (text.length > 60) return { ok: false, error: '太长了，一句话就够' };
      var date = String(d.date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = todayStr();
      /* 时间可选：HH:MM，补零归一 */
      var time = String(d.time || '').trim();
      var tm = /^(\d{1,2}):(\d{2})$/.exec(time);
      if (tm && +tm[1] <= 23 && +tm[2] <= 59) {
        time = (tm[1].length < 2 ? '0' + tm[1] : tm[1]) + ':' + tm[2];
      } else time = '';

      var status = taskStatus(d.status);
      if (TASK_STATUSES.indexOf(status) < 0) status = 'pending_followup';
      var due = String(d.due || '').trim();
      if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) due = '';

      var t = {
        id: 'tk' + Date.now() + Math.floor(Math.random() * 1000),
        date: date,
        time: time,
        text: text,
        done: status === 'completed',
        done_at: status === 'completed' ? todayStr() : '',
        created_at: todayStr(),
        ref: ref,
        /* —— 以下为 2026-11-13 新增 —— */
        status: status,
        source: d.source === 'fixed' ? 'fixed' : 'adhoc',
        tag: String(d.tag || ''),
        due: due,
        time_label: String(d.timeLabel || ''),
        target: String(d.target || ''),
        owner: String(d.owner || ''),
        waiting: String(d.waiting || ''),
        next_step: String(d.nextStep || ''),
        follow_up: /^\d{4}-\d{2}-\d{2}$/.test(String(d.followUp || '')) ? String(d.followUp) : '',
        link: (d.link && d.link.url) ? { url: String(d.link.url), label: String(d.link.label || '') } : null,
        note: String(d.note || ''),
        unconfirmed: !!d.unconfirmed,
        genKey: String(d.genKey || ''),
        origin_date: String(d.originDate || date)
      };
      var sourceResult = taskSource(t, d.sourceKind, true, d.weekdays);
      if (sourceResult.dup) {
        save();
        return { ok: true, dup: true, task: taskOut(sourceResult.dup) };
      }
      var sameKey = t.genKey && db.tasks.filter(function (x) { return x.genKey === t.genKey; })[0];
      if (sameKey) return { ok: true, dup: true, task: taskOut(sameKey) };
      db.tasks.push(t);
      save();
      return { ok: true, dup: false, task: taskOut(t) };
    },

    async toggleTask(id) {
      ensure();
      var t = (db.tasks || []).filter(function (x) { return x.id === id; })[0];
      if (!t) return { ok: false, error: '这条待办不存在' };
      applyDone(t, !t.done);
      save();
      return { ok: true, done: t.done, status: t.status };
    },

    /* 显式改五态。和 toggleTask 的区别：这里能设「进行中 / 待审核 / 已跳过」。 */
    async setTaskStatus(id, status) {
      ensure();
      status = taskStatus(status);
      if (TASK_STATUSES.indexOf(status) < 0) return { ok: false, error: '没有这个状态' };
      var t = (db.tasks || []).filter(function (x) { return x.id === id; })[0];
      if (!t) return { ok: false, error: '这条待办不存在' };
      t.status = status;
      applyDone(t, status === 'completed');
      save();
      return { ok: true, task: taskOut(t) };
    },

    /* 详情抽屉保存：只改传进来的字段，没传的不动。 */
    async updateTask(id, patch) {
      ensure();
      var p = Object.assign({}, patch || {});
      if ('title' in p && !('text' in p)) p.text = p.title;
      if ('status' in p) p.status = taskStatus(p.status);
      var original = (db.tasks || []).filter(function (x) { return x.id === id; })[0];
      if (!original) return { ok: false, error: '这条待办不存在' };
      var t = Object.assign({}, original);
      if ('text' in p) {
        var text = String(p.text || '').trim();
        if (!text) return { ok: false, error: '标题不能空' };
        if (text.length > 60) return { ok: false, error: '太长了，一句话就够' };
        t.text = text;
      }
      if ('date' in p && /^\d{4}-\d{2}-\d{2}$/.test(String(p.date))) t.date = p.date;
      if ('time' in p) {
        var tm = /^(\d{1,2}):(\d{2})$/.exec(String(p.time || '').trim());
        t.time = (tm && +tm[1] <= 23 && +tm[2] <= 59)
          ? ((tm[1].length < 2 ? '0' + tm[1] : tm[1]) + ':' + tm[2]) : '';
      }
      if ('due' in p) t.due = /^\d{4}-\d{2}-\d{2}$/.test(String(p.due || '')) ? p.due : '';
      if ('timeLabel' in p) t.time_label = String(p.timeLabel || '');
      if ('tag' in p) t.tag = String(p.tag || '');
      if ('target' in p) t.target = String(p.target || '');
      if ('owner' in p) t.owner = String(p.owner || '').slice(0, 40);
      if ('waiting' in p) t.waiting = String(p.waiting || '');
      if ('nextStep' in p) t.next_step = String(p.nextStep || '');
      if ('followUp' in p) t.follow_up = /^\d{4}-\d{2}-\d{2}$/.test(String(p.followUp || '')) ? p.followUp : '';
      if ('note' in p) t.note = String(p.note || '');
      if ('unconfirmed' in p) t.unconfirmed = !!p.unconfirmed;
      if ('link' in p) t.link = (p.link && p.link.url) ? { url: String(p.link.url), label: String(p.link.label || '') } : null;
      if ('status' in p && TASK_STATUSES.indexOf(p.status) >= 0) {
        t.status = p.status;
        applyDone(t, p.status === 'completed');
      }
      var sourceResult = taskSource(t, p.sourceKind, false);
      if (sourceResult.error) return { ok: false, error: sourceResult.error };
      Object.assign(original, t);
      save();
      return { ok: true, task: taskOut(t) };
    },

    async deleteTask(id) {
      ensure();
      var i = -1;
      db.tasks.forEach(function (x, k) { if (x.id === id) i = k; });
      if (i < 0) return { ok: false, error: '这条待办不存在' };
      var t = db.tasks[i];
      /* 规则生成的实例要留墓碑，否则下次补生成会把它复活 */
      if (t.genKey) {
        if (!db.tombstones) db.tombstones = [];
        if (db.tombstones.indexOf(t.genKey) < 0) db.tombstones.push(t.genKey);
      }
      db.tasks.splice(i, 1);
      save();
      return { ok: true };
    },

    /* ---------------- 固定规则 ---------------- */

    async listTemplates() {
      ensure();
      return (db.templates || []).map(tplOut);
    },

    async saveTemplate(data) {
      ensure();
      var d = data || {};
      var title = String(d.title || '').trim();
      if (!title) return { ok: false, error: '给这条规则起个名字' };
      if (title.length > 60) return { ok: false, error: '名字太长' };
      var days = ruleWeekdays(d.rule);
      if (!days.length) return { ok: false, error: '选一下周几' };
      var time = String(d.time || '').trim();
      if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { ok: false, error: '时间写成 19:00 这样' };

      var list = db.templates || (db.templates = []);
      var one = d.id ? list.filter(function (x) { return x.id === d.id; })[0] : null;

      /* 没有 id 时先找「同名 + 同星期」的规则复用。
       * 不这么做的话，老师反复说"备课"会把规则表撑成几十条重复项。 */
      if (!one) {
        var key = days.join(',');
        one = list.filter(function (x) {
          return x.title === title && ruleWeekdays(x.rule).join(',') === key;
        })[0];
      }

      if (one) {
        one.title = title;
        one.rule = { type: (d.rule && d.rule.type === 'daily') ? 'daily' : 'weekly', weekdays: days };
        one.start = /^\d{4}-\d{2}-\d{2}$/.test(String(d.start || '')) ? d.start : '';
        one.end = /^\d{4}-\d{2}-\d{2}$/.test(String(d.end || '')) ? d.end : '';
        one.time = time;
        one.time_label = String(d.timeLabel || '');
        one.tag = String(d.tag || '');
        one.owner = String(d.owner || '');
        one.next_step = String(d.nextStep || '');
        one.waiting = String(d.waiting || '');
        if ('enabled' in d) one.enabled = d.enabled !== false;
        if ('confirmed' in d) one.confirmed = d.confirmed !== false;
        save();
        return { ok: true, dup: true, template: tplOut(one) };
      }

      var t = {
        id: 'tp' + Date.now() + Math.floor(Math.random() * 1000),
        title: title,
        rule: { type: (d.rule && d.rule.type === 'daily') ? 'daily' : 'weekly', weekdays: days },
        start: /^\d{4}-\d{2}-\d{2}$/.test(String(d.start || '')) ? d.start : '',
        end: /^\d{4}-\d{2}-\d{2}$/.test(String(d.end || '')) ? d.end : '',
        time: time,
        time_label: String(d.timeLabel || ''),
        tag: String(d.tag || ''),
        owner: String(d.owner || ''),
        next_step: String(d.nextStep || ''),
        waiting: String(d.waiting || ''),
        enabled: d.enabled !== false,
        confirmed: d.confirmed !== false,
        created_at: todayStr()
      };
      list.push(t);
      save();
      return { ok: true, dup: false, template: tplOut(t) };
    },

    async toggleTemplate(id, enabled) {
      ensure();
      var t = (db.templates || []).filter(function (x) { return x.id === id; })[0];
      if (!t) return { ok: false, error: '没有这条规则' };
      t.enabled = (enabled === undefined) ? (t.enabled === false) : !!enabled;
      save();
      return { ok: true, enabled: t.enabled };
    },

    /* 删规则：历史实例保留，以后不再生成。
     * 不写墓碑——墓碑是「这一天不要」，删规则是「以后都不要」，两件事。 */
    async deleteTemplate(id) {
      ensure();
      var i = -1;
      (db.templates || []).forEach(function (x, k) { if (x.id === id) i = k; });
      if (i < 0) return { ok: false, error: '没有这条规则' };
      db.templates.splice(i, 1);
      save();
      return { ok: true };
    },

    /* 补齐区间内的规则实例。
     * 三个保证：只补缺（已有 genKey 跳过）、墓碑不复活、待确认规则不生成。 */
    async ensureRange(from, to) {
      ensure();
      var a = String(from || ''), b = String(to || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) {
        return { ok: false, error: '区间日期不对' };
      }
      if (a > b) { var tmp = a; a = b; b = tmp; }

      var alive = {}, dead = {};
      (db.tasks || []).forEach(function (t) { if (t.genKey) alive[t.genKey] = 1; });
      (db.tombstones || []).forEach(function (k) { dead[k] = 1; });
      var rules = (db.templates || []).filter(function (t) {
        return t.enabled !== false && t.confirmed !== false;
      });
      /* 排课联动：班级课表（cls.schedule，ISO 星期 1=周一…7=周日）也要生成例行上课任务。
       * 以前只认「每周固定规则」，排课里设了周末的课待办却不出现，两边割裂。 */
      var scheduled = db.classes.filter(function (c) {
        return c.schedule && Array.isArray(c.schedule.days) && c.schedule.days.length;
      });

      var made = [], seq = 0;
      var d = a, guard = 0;
      while (d <= b && guard < 400) {
        guard += 1;
        var iso = weekday(d) || 7;            /* weekday() 0=周日 → ISO 7 */
        for (var i = 0; i < rules.length; i++) {
          var r = rules[i];
          if (!matchRule(r, d)) continue;
          var key = r.id + '|' + d;
          if (alive[key] || dead[key]) continue;
          seq += 1;
          db.tasks.push({
            id: 'tk' + Date.now() + seq,
            date: d, time: r.time || '', text: r.title,
            done: false, done_at: '', created_at: todayStr(),
            ref: '', status: 'pending_followup', source: 'fixed',
            tag: r.tag || '', due: '', time_label: r.time_label || '',
            target: '', owner: r.owner || '', waiting: r.waiting || '', next_step: r.next_step || '',
            follow_up: '', link: null, note: '', unconfirmed: false,
            genKey: key, origin_date: d
          });
          alive[key] = 1;
          made.push(key);
        }
        for (var ci = 0; ci < scheduled.length; ci++) {
          var cls = scheduled[ci];
          if (cls.schedule.days.indexOf(iso) < 0) continue;
          if (cls.open_date && d < cls.open_date) continue;   /* 开班前的课次不生成 */
          if (d < todayStr()) continue;   /* 课表是后来才设的，过去的课次不回补，免得逾期区突然冒一堆已上的课 */
          var ckey = 'cls|' + cls.id + '|' + d;
          if (alive[ckey] || dead[ckey]) continue;
          seq += 1;
          db.tasks.push({
            id: 'tk' + Date.now() + seq,
            date: d, time: cls.schedule.time || '', text: cls.name + ' · 上课',
            done: false, done_at: '', created_at: todayStr(),
            ref: '', status: 'pending_followup', source: 'fixed',
            tag: '上课', due: '', time_label: '',
            target: cls.id, owner: '', waiting: '', next_step: '',
            follow_up: '', link: null, note: '来自排课（' + cls.name + '）',
            unconfirmed: false,
            genKey: ckey, origin_date: d
          });
          alive[ckey] = 1;
          made.push(ckey);
        }
        d = addDays(d, 1);
      }
      if (made.length) save();
      return { ok: true, created: made.length, keys: made };
    },

    /* ---------------- 周计划（三层树） ---------------- */

    async getWeekPlan(weekOf) {
      ensure();
      var key = weekOf || weekStart(todayStr());
      var plan = (db.weekPlans || {})[key];
      var items = (plan && Array.isArray(plan.items)) ? plan.items : [];
      return { weekOf: key, items: items.slice() };
    },

    async saveWeekPlan(weekOf, items) {
      ensure();
      var key = weekOf || weekStart(todayStr());
      if (!db.weekPlans) db.weekPlans = {};
      var list = (Array.isArray(items) ? items : []).map(planItemIn);
      db.weekPlans[key] = { items: list };
      save();
      return { ok: true, weekOf: key, count: list.length };
    },

    async togglePlanItem(weekOf, id) {
      ensure();
      var key = weekOf || weekStart(todayStr());
      var plan = (db.weekPlans || {})[key];
      if (!plan || !Array.isArray(plan.items)) return { ok: false, error: '这周还没有计划' };
      var it = plan.items.filter(function (x) { return x.id === id; })[0];
      if (!it) return { ok: false, error: '没有这一条' };
      it.done = !it.done;
      save();
      return { ok: true, done: it.done };
    },

    /* ============================================================
     * 导入旧教研工作台的数据（那份单文件应用的备份 JSON）
     *
     * 为什么先 dryRun：36 条规则 + 21 条周计划 + 一堆任务，直接写进去
     * 出了错很难倒回来。先出一份报告，老师确认条数没差再真写。
     * ============================================================ */
    async importLegacy(legacy, opts) {
      ensure();
      var o = opts || {};
      var src = legacy || {};
      var report = {
        dryRun: !!o.dryRun,
        templates: 0, templatesSkipped: 0,
        tasks: 0, tasksSkipped: 0,
        weeks: 0, planItems: 0, tombstones: 0,
        conflicts: []
      };

      var tplMap = {};   /* 旧规则 id → 新规则 id */
      var now = Date.now();

      /* ---- 固定规则 ---- */
      (src.templates || []).forEach(function (t, i) {
        var title = String(t.title || '').trim();
        var rule = t.rule || {};
        var days = rule.type === 'daily' ? [1, 2, 3, 4, 5, 6, 7] : (rule.weekdays || []);
        days = days.map(function (n) { return parseInt(n, 10); })
          .filter(function (n) { return n >= 1 && n <= 7; });
        days = days.filter(function (n, k) { return days.indexOf(n) === k; }).sort();
        if (!title || !days.length) { report.templatesSkipped += 1; return; }

        var exist = (db.templates || []).filter(function (x) {
          return x.title === title && ruleWeekdays(x.rule).join(',') === days.join(',');
        })[0];
        if (exist) {
          tplMap[t.id] = exist.id;
          report.templatesSkipped += 1;
          return;
        }

        var nid = 'tp' + now + i;
        tplMap[t.id] = nid;
        if (!o.dryRun) {
          db.templates.push({
            id: nid,
            title: title,
            rule: { type: rule.type === 'daily' ? 'daily' : 'weekly', weekdays: days },
            start: /^\d{4}-\d{2}-\d{2}$/.test(String(t.start || '')) ? t.start : '',
            end: /^\d{4}-\d{2}-\d{2}$/.test(String(t.end || '')) ? t.end : '',
            time: '',
            time_label: String(t.timeLabel || ''),
            tag: String(t.tag || ''),
            owner: String(t.owner || ''),
            next_step: String(t.nextStep || ''),
            waiting: String(t.waiting || ''),
            enabled: t.enabled !== false,
            confirmed: t.confirmed !== false,
            created_at: todayStr()
          });
        }
        report.templates += 1;
      });

      /* ---- 待办 ---- */
      var alive = {};
      (db.tasks || []).forEach(function (t) { if (t.genKey) alive[t.genKey] = 1; });

      (src.tasks || []).forEach(function (t, i) {
        var text = String(t.title || '').trim();
        if (!text) { report.tasksSkipped += 1; return; }

        /* 旧 genKey 是「规则id|日期」，规则 id 换过了，这里一起换掉 */
        var oldGen = String(t.genKey || '');
        var newGen = oldGen;
        if (oldGen.indexOf('|') > 0) {
          var parts = oldGen.split('|');
          if (tplMap[parts[0]]) newGen = tplMap[parts[0]] + '|' + parts[1];
        }
        if (newGen && alive[newGen]) {
          report.tasksSkipped += 1;
          report.conflicts.push({ kind: 'task', title: text, date: t.date, reason: '同一天已有这条' });
          return;
        }
        /* 手工加的任务没有 genKey，重复导入只能靠「同一天 + 同标题」认。
         * 少了这一步，跑两次导入就会把手工任务堆成两份。 */
        if (!newGen) {
          var d0 = /^\d{4}-\d{2}-\d{2}$/.test(String(t.date || '')) ? t.date : '';
          var same = (db.tasks || []).filter(function (x) {
            return !x.genKey && x.text === text.slice(0, 60) && x.date === d0;
          })[0];
          if (same) {
            report.tasksSkipped += 1;
            report.conflicts.push({ kind: 'task', title: text, date: t.date, reason: '手动的这条已经导过' });
            return;
          }
        }

        var status = TASK_STATUSES.indexOf(t.status) >= 0
          ? t.status
          : (t.done ? 'completed' : 'pending_followup');

        if (!o.dryRun) {
          db.tasks.push({
            id: 'tk' + now + 'i' + i,
            date: /^\d{4}-\d{2}-\d{2}$/.test(String(t.date || '')) ? t.date : '',
            time: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t.start || '')) ? t.start : '',
            text: text.slice(0, 60),
            done: status === 'completed',
            done_at: status === 'completed' ? todayStr() : '',
            created_at: todayStr(),
            ref: '',
            status: status,
            source: t.source === 'fixed' ? 'fixed' : 'adhoc',
            /* 只迁真在用的两个 tag；campus / classic 从未进过界面，不搬 */
            tag: (t.tag === 'routine' || t.tag === 'temp') ? t.tag : '',
            due: /^\d{4}-\d{2}-\d{2}$/.test(String(t.due || '')) ? t.due : '',
            time_label: String(t.timeLabel || ''),
            target: String(t.target || ''),
            waiting: String(t.waiting || ''),
            next_step: String(t.nextStep || ''),
            follow_up: /^\d{4}-\d{2}-\d{2}$/.test(String(t.followUp || '')) ? t.followUp : '',
            link: (t.link && t.link.url) ? { url: String(t.link.url), label: String(t.link.label || '') } : null,
            note: String(t.note || ''),
            unconfirmed: !!t.unconfirmed,
            genKey: newGen,
            origin_date: /^\d{4}-\d{2}-\d{2}$/.test(String(t.originDate || '')) ? t.originDate : (t.date || ''),
            legacy_id: String(t.id || '')
          });
          if (newGen) alive[newGen] = 1;
        }
        report.tasks += 1;
      });

      /* ---- 周计划 ---- */
      var wp = src.weekPlans || {};
      Object.keys(wp).forEach(function (week) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) return;
        var items = (wp[week] && wp[week].items) || [];
        if (!items.length) return;
        var has = (db.weekPlans || {})[week];
        if (has && has.items && has.items.length) {
          report.conflicts.push({ kind: 'weekPlan', week: week, reason: '这周已有计划，跳过' });
          return;
        }
        if (!o.dryRun) {
          if (!db.weekPlans) db.weekPlans = {};
          db.weekPlans[week] = { items: items.map(planItemIn) };
        }
        report.weeks += 1;
        report.planItems += items.length;
      });

      /* ---- 墓碑 ---- */
      (src.tombstones || []).forEach(function (k) {
        var key = String(k || '');
        if (!key) return;
        if (key.indexOf('|') > 0) {
          var parts = key.split('|');
          if (tplMap[parts[0]]) key = tplMap[parts[0]] + '|' + parts[1];
        }
        if (!o.dryRun) {
          if (!db.tombstones) db.tombstones = [];
          if (db.tombstones.indexOf(key) < 0) db.tombstones.push(key);
        }
        report.tombstones += 1;
      });

      if (!o.dryRun) save();
      return { ok: true, report: report };
    },

    /* ============================================================
     * 课堂展示（批次 1）
     * 数据全部挂在既有 students / classes 上，不另存一套人。
     * ============================================================ */

    /* 当前评分表。老师改过就用改过的，没改过用默认 5 维 */
    async getAssessRubric() {
      ensure();
      var rb = db.settings.assessRubric || defaultRubric();
      return JSON.parse(JSON.stringify(rb));
    },

    /* 改评分表。只覆盖传进来的项，没传的保持原样。
     * 老记录不受影响：每条记录自己带当时的 rubric 快照。 */
    async setAssessRubric(patch) {
      ensure();
      var cur = db.settings.assessRubric || defaultRubric();
      var next = JSON.parse(JSON.stringify(cur));
      var p = patch || {};
      if (Array.isArray(p.dims) && p.dims.length) {
        next.dims = p.dims.map(function (d, i) {
          return {
            key: String(d.key || ('d' + i)),
            name: String(d.name || ('维度' + (i + 1))),
            max: Math.max(1, parseInt(d.max, 10) || 5)
          };
        });
      }
      if (Array.isArray(p.levelMap) && p.levelMap.length) next.levelMap = p.levelMap;
      if (Array.isArray(p.textFields) && p.textFields.length) next.textFields = p.textFields;
      if (p.name) next.name = String(p.name);
      db.settings.assessRubric = next;
      save();
      return { ok: true, rubric: JSON.parse(JSON.stringify(next)) };
    },

    /* 存一条课堂展示。
     * scores 用 {维度key: 分数}，不存数组 —— 以后加/删维度，老数据照样能读。
     * 另外算 pct = 得分/满分×100：换评分表后，历史平均分仍然可比（这是周报能用的前提）。
     * rubric 快照留在记录里：老记录永远按它当时那张表显示，不强行统一。 */
    async saveAssessment(data) {
      ensure();
      var d = data || {};
      var sid = String(d.studentId || '');
      var s = db.students.filter(function (x) { return x.id === sid; })[0];
      if (!s) return { ok: false, error: '学生不存在' };
      var rb = db.settings.assessRubric || defaultRubric();
      var dims = rb.dims || [];
      var sc = {}, total = 0, full = 0, has = false;
      dims.forEach(function (dm) {
        var raw = d.scores ? d.scores[dm.key] : undefined;
        if (raw === undefined || raw === null || String(raw).trim() === '') { sc[dm.key] = null; return; }
        var n = Number(raw);
        if (isNaN(n)) { sc[dm.key] = null; return; }
        var cap = Number(dm.max) || 5;
        n = Math.max(0, Math.min(cap, n));
        sc[dm.key] = n; total += n; full += cap; has = true;
      });
      if (!has) return { ok: false, error: '至少给一个维度打分' };
      var pct = full > 0 ? Math.round(total / full * 1000) / 10 : 0;
      var date = String(d.date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = todayStr();
      var texts = {};
      (rb.textFields || []).forEach(function (f) {
        var v = d.texts && d.texts[f.key] != null ? String(d.texts[f.key]).trim() : '';
        texts[f.key] = v.slice(0, 400);
      });
      var rec = {
        id: 'as' + Date.now() + Math.floor(Math.random() * 1000),
        student_id: sid,
        class_id: s.class_id || '',
        date: date,
        type: String(d.type || 'weekly'),
        scores: sc, total: total, full: full, pct: pct,
        level: levelOfRubric(rb, total),
        texts: texts,
        audio_id: String(d.audioId || ''),
        source: String(d.source || 'manual'),
        rubric: JSON.parse(JSON.stringify({ name: rb.name || '', dims: dims, textFields: rb.textFields || [] })),
        created_at: todayStr()
      };
      /* 同一个人同一天再存一次 = 覆盖（老师回头改分），不叠两条 */
      var i = -1;
      db.assessments.forEach(function (x, k) {
        if (x.student_id === sid && x.date === date) i = k;
      });
      if (i >= 0) { rec.id = db.assessments[i].id; db.assessments[i] = rec; }
      else db.assessments.push(rec);
      save();
      return { ok: true, id: rec.id, total: total, pct: pct, level: rec.level };
    },

    async getAssessment(studentId, date) {
      ensure();
      var a = (db.assessments || []).filter(function (x) {
        return x.student_id === studentId && x.date === date;
      })[0];
      if (!a) return null;
      return JSON.parse(JSON.stringify(a));
    },

    /* 查课堂展示。普通老师用法：按周 / 按班 / 按学生 */
    async listAssessments(opt) {
      ensure();
      var o = opt || {};
      var byId = {};
      db.students.forEach(function (s) { byId[s.id] = s; });
      return (db.assessments || []).filter(function (a) {
        if (o.studentId && a.student_id !== o.studentId) return false;
        if (o.classId && a.class_id !== o.classId) return false;
        if (o.from && a.date < o.from) return false;
        if (o.to && a.date > o.to) return false;
        return true;
      }).sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? 1 : -1;
        return (a.created_at || '') < (b.created_at || '') ? 1 : -1;
      }).map(function (a) {
        var s = byId[a.student_id] || {};
        return {
          id: a.id, studentId: a.student_id,
          studentName: s.name || '(已删除的学生)', enName: s.en_name || '',
          classId: a.class_id, date: a.date, type: a.type || 'weekly',
          scores: a.scores || {}, total: a.total || 0, full: a.full || 0,
          pct: typeof a.pct === 'number' ? a.pct : 0, level: a.level || '',
          texts: a.texts || {}, source: a.source || 'manual',
          rubric: a.rubric || null
        };
      });
    },

    async deleteAssessment(id) {
      ensure();
      var i = -1;
      db.assessments.forEach(function (x, k) { if (x.id === id) i = k; });
      if (i < 0) return { ok: false, error: '这条记录不存在' };
      db.assessments.splice(i, 1);
      save();
      return { ok: true };
    },

    /* ============================================================
     * 课堂展示（等级版）：两人一组，一条记录 = 一个组的考核
     * ============================================================ */
    /* 给页面算综合评定用（和存库时同一套算法，避免两处算出不同结果） */
    overallTier: function (vals) { return overallTier(vals); },

    async getShowRubric() {
      ensure();
      var rb = db.settings.showRubric || defaultShowRubric();
      return JSON.parse(JSON.stringify(rb));
    },

    async setShowRubric(patch) {
      ensure();
      var cur = db.settings.showRubric || defaultShowRubric();
      var next = JSON.parse(JSON.stringify(cur));
      var p = patch || {};
      ['dimensions', 'tiers', 'details', 'groupFields'].forEach(function (k) {
        if (Array.isArray(p[k]) && p[k].length) next[k] = p[k];
      });
      if (p.tierDesc) next.tierDesc = p.tierDesc;
      if (p.criteria) next.criteria = p.criteria;
      if (p.name) next.name = p.name;
      db.settings.showRubric = next;
      save();
      return { ok: true, rubric: next };
    },

    /* 两人一组：按班级名单顺序两两配对，只给建议，老师可以自己改组 */
    /* 旧接口：以前是"按名单顺序两人一组"的自动配对，
     * 现在分组完全由老师决定（保存过的配置），没配置就返回空 —— 保留方法名兼容旧测试。 */
    async showGroups(classId) {
      return this.getShowGrouping(classId);
    },

    /* 分组：老师自己划，或者一行两个学生粘接龙表。
     * 存在 settings.showGrouping[classId]，不动 students 表（不同考核可以不同分组）。 */
    async getShowGrouping(classId) {
      ensure();
      var list = db.students.filter(function (s) { return s.class_id === classId; });
      var byId = {};
      list.forEach(function (s) { byId[s.id] = s; });
      var groups = groupingIds(classId);
      return groups.map(function (ms, i) {
        return {
          index: i + 1,
          name: '第 ' + (i + 1) + ' 组',
          key: ms.join('+'),
          members: ms.map(function (id) {
            var s = byId[id];
            return { id: s.id, name: s.name, enName: s.en_name || '' };
          })
        };
      });
    },

    async setShowGrouping(classId, groups) {
      ensure();
      if (!db.settings.showGrouping) db.settings.showGrouping = {};
      db.settings.showGrouping[classId] = (groups || []).map(function (g) {
        return (g || []).filter(Boolean);
      }).filter(function (g) { return g.length; });
      save();
      return { ok: true, count: db.settings.showGrouping[classId].length };
    },

    /* 解析「一行 = 一组」，一行 1~5 人都行（不一定是两个人）。
     * 认中文名和英文名，认不出来的原样报回来；超过 5 人的行整行拒绝，
     * 让老师自己拆 —— 静默截断会把后面的学生悄悄扔掉，老师毫无感知。 */
    async parseGroupText(text, classId) {
      ensure();
      var list = db.students.filter(function (s) { return s.class_id === classId; });
      var byName = {};
      list.forEach(function (s) {
        if (s.name) byName[s.name] = s.id;
        if (s.en_name) byName[String(s.en_name).toLowerCase()] = s.id;
      });
      var lines = String(text || '').replace(/\r/g, '').split('\n');
      var groups = [], unknown = [], tooMany = [], used = {};
      var names = Object.keys(byName).sort(function (a, b) { return b.length - a.length; });
      lines.forEach(function (raw) {
        var line = raw.replace(/^\s*\d+[.、)）]\s*/, '').trim();
        if (!line) return;
        var ids = [];
        names.forEach(function (nm) {
          var re = new RegExp(nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
          if (!re.test(line)) return;
          var id = byName[nm];
          if (ids.indexOf(id) < 0 && !used[id]) ids.push(id);
        });
        if (!ids.length) { unknown.push(line); return; }
        if (ids.length > 5) { unknown.push(line); tooMany.push(line); return; }
        ids.forEach(function (id) { used[id] = 1; });
        groups.push(ids);
      });
      return { groups: groups, unknown: unknown, tooMany: tooMany, total: list.length };
    },

    /* 一段话按姓名切成每人一段（给页面用，纯计算）
     * opt.memberIds：分批录入用 —— 老师单独说某一组时，只在这一组的两个人里找名字，
     * 免得这段话里顺口提到别组同学，把人认串了。 */
    async splitShowText(raw, classId, opt) {
      ensure();
      var o = opt || {};
      var scopeIds = Array.isArray(o.memberIds) ? o.memberIds.filter(Boolean) : null;
      var all = db.students.filter(function (s) { return s.class_id === classId; })
        .map(function (s) { return { id: s.id, name: s.name, enName: s.en_name || '' }; });
      var students = scopeIds && scopeIds.length
        ? all.filter(function (s) { return scopeIds.indexOf(s.id) >= 0; })
        : all;
      var rb = db.settings.showRubric || defaultShowRubric();
      var segs = splitByStudent(raw, students);

      /* 一句话里一个学生名字都没有 —— 老师是对着人说的，整段就是共用的评价。
       * 这一步不能少：没有它，真实场景下永远是「拆到 0 人」。 */
      if (!Object.keys(segs).length) {
        var common = commonTiers(raw, rb);
        var out0 = {};
        students.forEach(function (s) {
          out0[s.id] = {
            text: String(raw || '').trim().slice(0, 700),
            tiers: JSON.parse(JSON.stringify(common)),
            details: parseDetails(raw, rb)
          };
        });
        var m0 = students.filter(function (s) {
          return Object.keys(out0[s.id].tiers).length > 0;
        }).length;
        return {
          segments: out0, matched: m0,
          total: students.length,
          totalAll: all.length,
          scopeIds: students.map(function (s) { return s.id; }),
          noName: true
        };
      }

      /* 两人一组的配对关系用老师自己划的那份，不按名单顺序猜 */
      var groupOf = {};
      groupingIds(classId).forEach(function (ms) {
        ms.forEach(function (id) {
          groupOf[id] = ms.filter(function (x) { return x !== id; });
        });
      });
      var tiers = assignTiers(raw, rb, students, groupOf);
      var out = {};
      students.forEach(function (s) {
        var seg = segs[s.id];
        var text = seg ? seg.strict : '';
        var got = tiers[s.id] || {};
        /* 没听到明确字母的维度，用评定标准的措辞兜底判档 */
        (rb.dimensions || []).forEach(function (d) {
          if (got[d.key]) return;
          var byHint = scoreDimByHints(text, d.key);
          if (byHint) got[d.key] = byHint;
        });
        out[s.id] = { text: text, tiers: got, details: seg ? parseDetails(text, rb) : {} };
      });
      var matched = students.filter(function (s) {
        return out[s.id] && Object.keys(out[s.id].tiers).length;
      }).length;
      return {
        segments: out, matched: matched,
        total: students.length,        /* 这一段覆盖的人 */
        totalAll: all.length,
        scopeIds: students.map(function (s) { return s.id; })
      };
    },

    /* 存一个组的考核。同一组同一天再存 = 覆盖。 */
    async saveShowRecord(data) {
      ensure();
      var d = data || {};
      var members = Array.isArray(d.members) ? d.members.filter(Boolean) : [];
      if (!members.length) return { ok: false, error: '先选学生' };
      var date = String(d.date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = todayStr();
      var rb = db.settings.showRubric || defaultShowRubric();
      var dims = rb.dimensions || [];
      var tierOk = {};
      (rb.tiers || []).forEach(function (t) { tierOk[t.key] = 1; });

      var scores = {}, details = {}, comments = {}, remarks = {};
      members.forEach(function (sid) {
        var one = (d.scores && d.scores[sid]) || {};
        var row = {}, vals = [];
        dims.forEach(function (dm) {
          var v = String(one[dm.key] || '').toUpperCase();
          if (!tierOk[v]) v = '';
          row[dm.key] = v;
          if (v) vals.push(v);
        });
        /* 四维没填全不算综合 —— 缺一维就下结论会给出偏高的档，宁可标"待补" */
        row.overall = (vals.length === dims.length) ? overallTier(vals) : '';
        scores[sid] = row;
        details[sid] = {};
        (rb.details || []).forEach(function (ft) {
          var v = d.details && d.details[sid] ? d.details[sid][ft.key] : '';
          details[sid][ft.key] = v ? String(v).slice(0, 200) : '';
        });
        comments[sid] = d.comments && d.comments[sid] ? String(d.comments[sid]).slice(0, 400) : '';
        remarks[sid] = d.remarks && d.remarks[sid] ? String(d.remarks[sid]).slice(0, 200) : '';
      });

      var g = {};
      (rb.groupFields || []).forEach(function (f) {
        var v = d.groupEval ? d.groupEval[f.key] : '';
        g[f.key] = v ? String(v).slice(0, 400) : '';
      });

      var payload = {
        class_id: String(d.classId || ''),
        date: date,
        group_key: String(d.groupKey || members.join('+')),
        group_name: String(d.groupName || ''),
        members: members,
        scores: scores,
        details: details,
        comments: comments,
        remarks: remarks,
        group_eval: g,
        lesson_topic: (function () {
          var t = String(d.lessonTopic == null ? '' : d.lessonTopic).trim();
          return t.slice(0, 120);
        })(),
        /* 本学期第几次考核：1–999 的整数，非法一律存 null（导出时留空） */
        assessment_no: (function () {
          var n = Number(d.assessmentNo);
          return (n >= 1 && n <= 999 && Math.floor(n) === n) ? n : null;
        })(),
        raw_text: String(d.rawText || '').slice(0, 4000),
        status: String(d.status || 'done'),
        updated_at: todayStr()
      };

      var hit = null;
      (db.showRecords || []).forEach(function (x) {
        if (x.date === date && x.group_key === payload.group_key) hit = x;
      });
      if (hit) {
        Object.keys(payload).forEach(function (k) { hit[k] = payload[k]; });
        save();
        return { ok: true, id: hit.id, updated: true };
      }
      payload.id = 'sh' + Date.now() + Math.floor(Math.random() * 1000);
      payload.created_at = todayStr();
      db.showRecords.push(payload);
      save();
      return { ok: true, id: payload.id };
    },

    async listShowRecords(opt) {
      ensure();
      var o = opt || {};
      var byStu = {}, byCls = {};
      db.students.forEach(function (s) { byStu[s.id] = s; });
      db.classes.forEach(function (c) { byCls[c.id] = c; });
      return (db.showRecords || []).filter(function (r) {
        if (o.classId && r.class_id !== o.classId) return false;
        if (o.groupKey && r.group_key !== o.groupKey) return false;
        if (o.from && r.date < o.from) return false;
        if (o.to && r.date > o.to) return false;
        if (o.studentId && (r.members || []).indexOf(o.studentId) < 0) return false;
        return true;
      }).sort(function (a, b) {
        return (a.date || '') < (b.date || '') ? 1 : -1;
      }).map(function (r) {
        return {
          id: r.id,
          classId: r.class_id,
          className: (byCls[r.class_id] || {}).name || '',
          date: r.date,
          groupKey: r.group_key,
          groupName: r.group_name || '',
          lessonTopic: String(r.lesson_topic || ''),
          assessmentNo: (typeof r.assessment_no === 'number' && r.assessment_no >= 1) ? r.assessment_no : null,
          members: (r.members || []).map(function (sid) {
            var s = byStu[sid] || {};
            return { id: sid, name: s.name || '(已删除)', enName: s.en_name || '' };
          }),
          scores: r.scores || {},
          details: r.details || {},
          comments: r.comments || {},
          remarks: r.remarks || {},
          groupEval: r.group_eval || {},
          rawText: r.raw_text || '',
          status: r.status || 'done'
        };
      });
    },

    async getShowRecord(id) {
      var all = await this.listShowRecords({});
      for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
      return null;
    },

    /* 「本学期第几次考核」：按 班级+组 维度数选定日期之前的记录。
     *   - 范围优先用学期起止（db.term），没设就退回该班开班以来；
     *   - 同一天已存过 → 直接读已存的值（persisted=true，老师改过的算数）；
     *   - 旧记录没存过这个字段 → 仍给建议值，但 legacyMissing=true 让页面知道；
     *   - 手改成 7 只影响这一条，下一条还是按"第几条记录"算，不按最大编号 +1。 */
    async getShowAssessmentOrdinal(opt) {
      ensure();
      var o = opt || {};
      var classId = String(o.classId || ''), groupKey = String(o.groupKey || '');
      var date = String(o.date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = todayStr();
      if (!classId || !groupKey) return { value: 1, persisted: false, legacyMissing: false };
      var cls = db.classes.filter(function (c) { return c.id === classId; })[0] || {};
      var term = db.term || {};
      var from = /^\d{4}-\d{2}-\d{2}$/.test(term.start_date || '') ? term.start_date
        : (/^\d{4}-\d{2}-\d{2}$/.test(cls.open_date || '') ? cls.open_date : '');
      var to = /^\d{4}-\d{2}-\d{2}$/.test(term.end_date || '') ? term.end_date : date;
      var rows = (db.showRecords || []).filter(function (r) {
        if (r.class_id !== classId || r.group_key !== groupKey) return false;
        if (from && r.date < from) return false;
        if (to && r.date > to) return false;
        return true;
      });
      var existing = rows.filter(function (r) { return r.date === date; })[0] || null;
      if (existing && typeof existing.assessment_no === 'number' && existing.assessment_no >= 1) {
        return { value: existing.assessment_no, persisted: true, legacyMissing: false };
      }
      var before = rows.filter(function (r) { return r.date < date; }).length;
      return { value: before + 1, persisted: false, legacyMissing: !!existing };
    },

    async deleteShowRecord(id) {
      ensure();
      var i = -1;
      db.showRecords.forEach(function (x, k) { if (x.id === id) i = k; });
      if (i < 0) return { ok: false };
      db.showRecords.splice(i, 1);
      save();
      return { ok: true };
    },

    /* ---------- 录音与转写 ----------
     * 音频本体不进数据库（几十 MB 会把云端存爆），这里只留转写文本和引用 id。
     * student_id 可以为空 —— 老师一口气点评全班时，原文不分到具体某个人。 */
    async saveShowAudio(data) {
      ensure();
      var d = data || {};
      var sid = String(d.studentId || '');
      var text = String(d.text || '').trim();
      if (!text) return { ok: false, error: '还没有转写文字' };
      var rec = {
        id: 'sa' + Date.now() + Math.floor(Math.random() * 1000),
        student_id: sid,
        class_id: String(d.classId || ''),
        date: (function () { var x = String(d.date || '').trim(); return /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : todayStr(); })(),
        source: String(d.source || 'paste'),   /* paste / record / upload / asr */
        text: text.slice(0, 8000),
        duration_sec: Number(d.durationSec) || 0,
        audio_url: String(d.audioUrl || ''),
        assessment_id: String(d.assessmentId || ''),
        /* 分批录入：这一段说的是谁。scope='all' 表示整班，
         * 否则是组的 key（'sid1+sid2'），只影响那两个人。 */
        scope: String(d.scope || 'all'),
        scope_name: String(d.scopeName || ''),
        parsed_count: Number(d.parsedCount) || 0,
        /* 快照：录这段话时的主题与第几次考核。整班（scope='all'）没有唯一组，
         * 次数只能空着，不编一个"全班共用"的值。 */
        lesson_topic: String(d.lessonTopic || '').trim().slice(0, 120),
        assessment_no: (function () {
          var n = Number(d.assessmentNo);
          return (n >= 1 && n <= 999 && Math.floor(n) === n) ? n : null;
        })(),
        created_at: todayStr(),
        created_ts: Date.now()
      };
      db.showAudios.push(rec);
      save();
      return { ok: true, id: rec.id };
    },

    async listShowAudios(opt) {
      ensure();
      var o = opt || {};
      return (db.showAudios || []).filter(function (a) {
        if (o.studentId && a.student_id !== o.studentId) return false;
        if (o.classId && a.class_id !== o.classId) return false;
        if (o.date && a.date !== o.date) return false;
        return true;
      }).sort(function (a, b) {
        var ta = a.created_ts || 0, tb = b.created_ts || 0;
        if (ta !== tb) return tb - ta;          /* 新的在上，分批录入按时间倒序看 */
        return (a.created_at || '') < (b.created_at || '') ? 1 : -1;
      }).map(function (a) {
        return {
          id: a.id, studentId: a.student_id, classId: a.class_id, date: a.date,
          source: a.source, text: a.text, durationSec: a.duration_sec || 0,
          audioUrl: a.audio_url || '', assessmentId: a.assessment_id || '',
          scope: a.scope || 'all', scopeName: a.scope_name || '',
          parsedCount: a.parsed_count || 0,
          lessonTopic: String(a.lesson_topic || ''),
          assessmentNo: (typeof a.assessment_no === 'number' && a.assessment_no >= 1) ? a.assessment_no : null,
          createdTs: a.created_ts || 0
        };
      });
    },

    /* 同一批重拆一次后，把「拆到几人」和原文更新掉（不新增一条） */
    async updateShowAudio(id, patch) {
      ensure();
      var one = (db.showAudios || []).filter(function (x) { return x.id === id; })[0];
      if (!one) return { ok: false };
      var d = patch || {};
      if (d.text != null) one.text = String(d.text).slice(0, 8000);
      if (d.scope != null) one.scope = String(d.scope);
      if (d.scopeName != null) one.scope_name = String(d.scopeName);
      if (d.parsedCount != null) one.parsed_count = Number(d.parsedCount) || 0;
      save();
      return { ok: true };
    },

    async deleteShowAudio(id) {
      ensure();
      var i = -1;
      db.showAudios.forEach(function (x, k) { if (x.id === id) i = k; });
      if (i < 0) return { ok: false };
      db.showAudios.splice(i, 1);
      save();
      return { ok: true };
    },

    /* ---------- 升学跟进 ----------
     * 一个人一条。状态本身不在这里存 —— 统一读 students.current_status，
     * 免得看板和「升学情况」列表各有一份、互相打架。改状态请调 setStatus。 */
    async getFollowUp(studentId) {
      ensure();
      var f = (db.followups || []).filter(function (x) { return x.student_id === studentId; })[0];
      if (!f) return { studentId: studentId, nextAction: '', nextDate: '', logs: [], updatedAt: '' };
      return {
        studentId: f.student_id,
        nextAction: f.next_action || '',
        nextDate: f.next_date || '',
        logs: (f.logs || []).slice().sort(function (a, b) { return (a.date || '') < (b.date || '') ? 1 : -1; }),
        updatedAt: f.updated_at || ''
      };
    },

    async saveFollowUp(data) {
      ensure();
      var d = data || {};
      var sid = String(d.studentId || '');
      var s = db.students.filter(function (x) { return x.id === sid; })[0];
      if (!s) return { ok: false, error: '学生不存在' };
      var f = db.followups.filter(function (x) { return x.student_id === sid; })[0];
      if (!f) {
        f = { id: 'fu' + Date.now() + Math.floor(Math.random() * 1000), student_id: sid, logs: [], created_at: todayStr() };
        db.followups.push(f);
      }
      if (d.nextAction !== undefined) f.next_action = String(d.nextAction || '').trim().slice(0, 200);
      if (d.nextDate !== undefined) {
        var nd = String(d.nextDate || '').trim();
        f.next_date = /^\d{4}-\d{2}-\d{2}$/.test(nd) ? nd : '';
      }
      f.updated_at = todayStr();
      save();
      return { ok: true, id: f.id };
    },

    /* 追加一条沟通记录。channel 用固定几项，方便统计 */
    async addFollowLog(studentId, log) {
      ensure();
      var l = log || {};
      var content = String(l.content || '').trim();
      if (!content) return { ok: false, error: '写点内容' };
      var f = db.followups.filter(function (x) { return x.student_id === studentId; })[0];
      if (!f) {
        f = { id: 'fu' + Date.now() + Math.floor(Math.random() * 1000), student_id: studentId, logs: [], created_at: todayStr() };
        db.followups.push(f);
      }
      f.logs = f.logs || [];
      f.logs.push({
        date: (function () { var x = String(l.date || '').trim(); return /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : todayStr(); })(),
        channel: String(l.channel || '微信'),
        content: content.slice(0, 500)
      });
      f.updated_at = todayStr();
      save();
      return { ok: true };
    },

    /* 全部跟进记录，带学生信息与「多久没联系」 */
    async listFollowUps(opt) {
      ensure();
      var o = opt || {};
      var bySid = {};
      (db.followups || []).forEach(function (f) { bySid[f.student_id] = f; });
      return db.students.filter(function (s) {
        return !o.classId || s.class_id === o.classId;
      }).map(function (s) {
        var f = bySid[s.id] || { logs: [], next_action: '', next_date: '', updated_at: '' };
        var logs = (f.logs || []).slice().sort(function (a, b) { return (a.date || '') < (b.date || '') ? 1 : -1; });
        var lastLog = logs[0] ? logs[0].date : '';
        /* 多久没联系：有沟通记录按最后一条算，没有就按状态最后变更算 */
        var base = lastLog || s.status_updated_at || '';
        var days = base ? Math.floor((new Date(todayStr()) - new Date(base)) / 86400000) : null;
        return {
          studentId: s.id, name: s.name, enName: s.en_name || '',
          classId: s.class_id,
          statusId: s.current_status,
          statusName: (STATUS_BY_ID[s.current_status] || {}).name || '',
          nextAction: f.next_action || '',
          nextDate: f.next_date || '',
          lastLogDate: lastLog,
          quietDays: days,
          logCount: logs.length,
          logs: logs
        };
      });
    },

    /* ---------- 备课资源 ----------
     * kind 区分：plan（完整教案）/ warmup（热身游戏）/ dialog（对话模板）/ image / audio
     * 统一放一张表，前端按 kind 分标签页，避免五张表各写一遍 CRUD */
    async savePlan(data) {
      ensure();
      var d = data || {};
      var title = String(d.title || '').trim();
      if (!title) return { ok: false, error: '写个标题' };
      var steps = Array.isArray(d.steps) ? d.steps.map(function (st, i) {
        return {
          name: String(st.name || ('环节' + (i + 1))),
          minutes: Math.max(0, parseInt(st.minutes, 10) || 0),
          content: String(st.content || '').slice(0, 2000)
        };
      }) : [];
      var mats = Array.isArray(d.materials) ? d.materials.map(function (m) {
        return { type: String(m.type || 'text'), value: String(m.value || '').slice(0, 2000) };
      }) : [];
      var rec = {
        id: String(d.id || ('pl' + Date.now() + Math.floor(Math.random() * 1000))),
        kind: String(d.kind || 'plan'),
        title: title.slice(0, 80),
        level: String(d.level || ''),
        topic: String(d.topic || ''),
        duration_min: Math.max(0, parseInt(d.durationMin, 10) || 0),
        steps: steps,
        materials: mats,
        tags: Array.isArray(d.tags) ? d.tags.slice(0, 10).map(function (x) { return String(x).slice(0, 20); }) : [],
        used_count: 0,
        last_used_at: '',
        created_at: todayStr()
      };
      var i = -1;
      db.plans.forEach(function (x, k) { if (x.id === rec.id) i = k; });
      if (i >= 0) {
        rec.used_count = db.plans[i].used_count || 0;
        rec.last_used_at = db.plans[i].last_used_at || '';
        rec.created_at = db.plans[i].created_at || todayStr();
        db.plans[i] = rec;
      } else db.plans.push(rec);
      save();
      return { ok: true, id: rec.id };
    },

    async listPlans(opt) {
      ensure();
      var o = opt || {};
      return (db.plans || []).filter(function (p) {
        if (o.kind && p.kind !== o.kind) return false;
        if (o.level && p.level !== o.level) return false;
        if (o.topic && p.topic !== o.topic) return false;
        return true;
      }).sort(function (a, b) {
        return (a.last_used_at || a.created_at || '') < (b.last_used_at || b.created_at || '') ? 1 : -1;
      }).map(function (p) {
        return {
          id: p.id, kind: p.kind, title: p.title, level: p.level || '',
          topic: p.topic || '', durationMin: p.duration_min || 0,
          steps: p.steps || [], materials: p.materials || [], tags: p.tags || [],
          usedCount: p.used_count || 0, lastUsedAt: p.last_used_at || '',
          createdAt: p.created_at || ''
        };
      });
    },

    async deletePlan(id) {
      ensure();
      var i = -1;
      db.plans.forEach(function (x, k) { if (x.id === id) i = k; });
      if (i < 0) return { ok: false };
      db.plans.splice(i, 1);
      save();
      return { ok: true };
    },

    /* 教案被用过一次（关联到某节课时调） */
    async touchPlanUsed(id) {
      ensure();
      var p = (db.plans || []).filter(function (x) { return x.id === id; })[0];
      if (!p) return { ok: false };
      p.used_count = (p.used_count || 0) + 1;
      p.last_used_at = todayStr();
      save();
      return { ok: true };
    },

    /* ---------- 每课资料（课包） ----------
     * 口语课每节讲的东西差不多，所以按「一节课」归拢：
     * 一个包 = 这节课要用的 PPT / 音频 / 视频 / 其它资料。
     * 文件本体不进数据库：本地文件存句柄在浏览器 IndexedDB，网盘/微信的存链接。
     * 这样云端 payload 不会因为几个 PPT 就撑爆，也就不用做上传和流量。 */
    async savePack(data) {
      ensure();
      var d = data || {};
      var title = String(d.title || '').trim();
      if (!title) return { ok: false, error: '给这节课起个名字' };
      var i = -1;
      if (d.id) db.packs.forEach(function (x, k) { if (x.id === d.id) i = k; });
      if (i >= 0) {
        var old = db.packs[i];
        old.title = title.slice(0, 60);
        if (d.level !== undefined) old.level = String(d.level || '').slice(0, 20);
        if (d.topic !== undefined) old.topic = String(d.topic || '').slice(0, 20);
        if (d.note !== undefined) old.note = String(d.note || '').slice(0, 300);
        save();
        return { ok: true, id: old.id, updated: true };
      }
      var rec = {
        id: 'pk' + Date.now() + Math.floor(Math.random() * 1000),
        title: title.slice(0, 60),
        level: String(d.level || '').slice(0, 20),
        topic: String(d.topic || '').slice(0, 20),
        note: String(d.note || '').slice(0, 300),
        files: [],
        used_count: 0, last_used_at: '',
        created_at: todayStr()
      };
      db.packs.push(rec);
      save();
      return { ok: true, id: rec.id };
    },

    async listPacks() {
      ensure();
      return (db.packs || []).slice().sort(function (a, b) {
        return (a.last_used_at || a.created_at || '') < (b.last_used_at || b.created_at || '') ? 1 : -1;
      }).map(function (p) {
        return {
          id: p.id,
          title: p.title || '',
          level: p.level || '',
          topic: p.topic || '',
          note: p.note || '',
          files: (p.files || []).map(function (f) {
            return {
              id: f.id, name: f.name || '', kind: f.kind || 'other',
              source: f.source || 'link', url: f.url || '',
              size: f.size || 0, addedAt: f.added_at || ''
            };
          }),
          usedCount: p.used_count || 0,
          lastUsedAt: p.last_used_at || '',
          createdAt: p.created_at || ''
        };
      });
    },

    async getPack(id) {
      ensure();
      var p = (db.packs || []).filter(function (x) { return x.id === id; })[0];
      if (!p) return null;
      return JSON.parse(JSON.stringify(p));
    },

    async deletePack(id) {
      ensure();
      var i = -1;
      db.packs.forEach(function (x, k) { if (x.id === id) i = k; });
      if (i < 0) return { ok: false };
      db.packs.splice(i, 1);
      save();
      return { ok: true };
    },

    /* 往课包里加一条资料。
     * source='local'：文件在老师电脑上，句柄由页面存 IndexedDB，这里只留名字和类型；
     * source='link'：网盘 / 微信分享的地址，存 url。 */
    async addPackFile(packId, file) {
      ensure();
      var p = (db.packs || []).filter(function (x) { return x.id === packId; })[0];
      if (!p) return { ok: false, error: '这个课包不见了，刷新一下' };
      var f = file || {};
      var name = String(f.name || '').trim();
      if (!name) return { ok: false, error: '文件没有名字' };
      var src = f.source === 'local' ? 'local' : 'link';
      var url = String(f.url || '').trim();
      if (src === 'link' && !/^https?:\/\//i.test(url)) {
        return { ok: false, error: '链接要以 http(s):// 开头' };
      }
      p.files = p.files || [];
      var rec = {
        id: 'pf' + Date.now() + Math.floor(Math.random() * 1000),
        name: name.slice(0, 80),
        kind: fileKind(name),
        source: src,
        url: src === 'link' ? url.slice(0, 500) : '',
        size: Math.max(0, parseInt(f.size, 10) || 0),
        added_at: todayStr()
      };
      p.files.push(rec);
      save();
      return { ok: true, fileId: rec.id, kind: rec.kind };
    },

    async removePackFile(packId, fileId) {
      ensure();
      var p = (db.packs || []).filter(function (x) { return x.id === packId; })[0];
      if (!p || !p.files) return { ok: false };
      var i = -1;
      p.files.forEach(function (f, k) { if (f.id === fileId) i = k; });
      if (i < 0) return { ok: false };
      p.files.splice(i, 1);
      save();
      return { ok: true };
    },

    async touchPackUsed(id) {
      ensure();
      var p = (db.packs || []).filter(function (x) { return x.id === id; })[0];
      if (!p) return { ok: false };
      p.used_count = (p.used_count || 0) + 1;
      p.last_used_at = todayStr();
      save();
      return { ok: true };
    },

    /* 手动标记档案刚更新过（补英文名 / 写备注时调） */
    async touchProfile(studentId) {
      ensure();
      if (!studentId) return { ok: false };
      db.profileTouchedAt = db.profileTouchedAt || {};
      db.profileTouchedAt[studentId] = todayStr();
      save();
      return { ok: true };
    },

    /* ============================================================
     * 提醒中心（5 条规则）
     * 周报里的「需要跟进」也走这里，两边同源 ——
     * 不会出现「侧边栏角标 8 人、周报写 5 人」这种前后不一致。
     * ============================================================ */
    async attention(opt) {
      ensure();
      var o = opt || {};
      var th = db.settings.attention || defaultAttention();
      var t0 = todayStr();
      var sn = db.settings.attentionSnooze || {};
      var items = [];
      /* 先把固定规则的实例补齐，否则「每周例行」的待办不会出现在提醒里 */
      try { await this.ensureRange(addDays(t0, -1), addDays(t0, 1)); } catch (e) {}
      function push(it) {
        if (!o.ignoreSnooze && sn[it.id] && sn[it.id] >= t0) return;
        items.push(it);
      }

      /* 当前时刻（分钟数）：待办「2 小时内」和上课倒计时都要用，统一在这里算 */
      var now = new Date();
      var nowMin = now.getHours() * 60 + now.getMinutes();
      var tTomorrow = addDays(t0, 1);

      /* 1. 待办：明天到期就先提（提前半天以上）；今天到期的，距截止时间
       *      2 小时内升级标红；过了截止日还没做完的一直标红。 */
      (db.tasks || []).forEach(function (t) {
        if (t.done || t.status === 'skipped' || t.unconfirmed) return;
        /* 排课自动生成的「上课」不是待办，是日程。
         * 它由下面第 2 条的上课提醒负责，这里再推一遍只会把真正要做的事挤下去。 */
        if (t.tag === '上课') return;
        var dd = t.due || t.date;
        if (!dd) return;
        /* 规则生成的实例会一次补上下周/上周；提醒只提「今天这条」，
         * 否则上周没做的例行会天天以「已过期」刷屏。手工填了截止日的按截止日提。 */
        if (t.source === 'fixed' && !t.due && t.date !== t0) return;
        /* 明确截止日的未完成事项持续提醒；无截止日的旧临时事项只回看一周。 */
        if (!t.due && dd < addDays(t0, -7)) return;
        if (dd > tTomorrow) return;
        var level = 'mid', when = '今天到期';
        if (dd < t0) { level = 'high'; when = '已经过期 · ' + dd; }
        else if (dd === tTomorrow) { level = 'low'; when = '明天到期'; }
        else {
          var tmm = /^(\d{1,2}):(\d{2})$/.exec(t.time || '');
          if (tmm) {
            var left2 = (+tmm[1] * 60 + +tmm[2]) - nowMin;
            if (left2 >= 0 && left2 <= 120) { level = 'high'; when = '2 小时内到期'; }
          }
        }
        push({
          id: 'todo:' + t.id + ':' + dd, kind: 'todo',
          level: level,
          title: t.text,
          detail: when + (t.time ? ' ' + t.time : ''),
          route: '#/todo', studentId: '', classId: '', date: dd,
          canDone: true, refId: t.id
        });
      });

      /* 2. 上课提醒：提前 1 天提（阈值 1440 分钟）。
       *      今天和明天两天的固定课都扫一遍，按「距现在多少分钟」统一比较。 */
      db.classes.forEach(function (cls) {
        var sc = cls.schedule;
        if (!sc || !sc.days || !sc.time) return;
        var hm = /^(\d{1,2}):(\d{2})$/.exec(sc.time || '');
        if (!hm) return;
        var st = +hm[1] * 60 + +hm[2];
        [0, 1].forEach(function (off) {
          var day = off ? tTomorrow : t0;
          if (sc.days.indexOf(weekday(day) || 7) < 0) return;
          var gap = off * 1440 + st - nowMin;
          if (gap < 0 || gap > th.classSoonMin) return;
          var whenTxt = off ? '明天' : '今天';
          var leftTxt = gap >= 60 ? (Math.floor(gap / 60) + ' 小时') : (gap + ' 分钟');
          push({
            id: 'class:' + cls.id + ':' + day, kind: 'class',
            level: gap <= 60 ? 'high' : 'mid',
            title: cls.name + ' ' + whenTxt + '有课',
            detail: whenTxt + ' ' + (sc.time || '') + ' 开始 · 还有 ' + leftTxt,
            route: '#/schedule', studentId: '', classId: cls.id, date: day
          });
        });
      });

      /* 3. 作业欠交：本周完成率低于阈值。
       * 必须先满足「本周已录天数 >= hwMinDays」，否则周一打开会全员告警。 */
      var ws = weekStart(t0);
      var hw = hwStatsByStudent(ws, t0);
      db.classes.forEach(function (cls) {
        var rd = hw.daysByClass[cls.id] || 0;
        if (rd < th.hwMinDays) return;
        var mine = db.students.filter(function (s) { return s.class_id === cls.id; });
        if (!mine.length) return;
        var e2 = 0, d2 = 0;
        mine.forEach(function (s) {
          var x = hw.byStudent[s.id];
          if (!x) return;
          e2 += x.expected; d2 += x.done;
        });
        if (!e2) return;
        var rate = d2 / e2 * 100;
        if (rate >= th.hwRateMin) return;
        var low = mine.filter(function (s) {
          var x = hw.byStudent[s.id];
          return x && x.expected && x.rate * 100 < th.hwRateMin;
        });
        push({
          id: 'hw:' + cls.id + ':' + ws, kind: 'hw', level: 'mid',
          title: cls.name + ' 本周作业 ' + Math.round(rate) + '%',
          detail: low.length
            ? ('低于 ' + th.hwRateMin + '% 的有 ' + low.length + ' 人：' + low.slice(0, 5).map(function (s) { return s.name; }).join('、') + (low.length > 5 ? ' 等' : ''))
            : ('已录 ' + rd + ' 天'),
          route: '#/homework', studentId: '', classId: cls.id, date: t0
        });
      });

      /* ---- 一次性取数：展示记录按学生分组 + 近 7 天作业统计 ----
       * 放在循环外面只算一次，避免「每个学生再查一遍库」的二次方开销。 */
      var TIER_ORDER = { A: 3, B: 2, C: 1, F: 0 };
      var showByStu = {};
      try {
        var allShow = await DB.listShowRecords({});   /* 已按日期降序 */
        allShow.forEach(function (r) {
          (r.members || []).forEach(function (m) {
            var mid = (m && m.id) ? m.id : m;
            var ov = ((r.scores || {})[mid] || {}).overall || '';
            if (!(ov in TIER_ORDER)) return;        /* 没打分 / 显示「待补」的跳过 */
            (showByStu[mid] || (showByStu[mid] = [])).push({ date: r.date, v: TIER_ORDER[ov], tier: ov });
          });
        });
      } catch (e) { showByStu = {}; }
      var hwFrom = addDays(t0, -6);                  /* 滚动 7 天，不是自然周 */
      var hw7 = hwStatsByStudent(hwFrom, t0);

      /* 4 / 5 / 6 / 7. 学生维度：状态停滞 + 未报名信息没更新 + 近 7 天作业偏少 + 展示档位没提升 */
      db.students.forEach(function (s) {
        var info = STATUS_BY_ID[s.current_status] || {};
        var enrolled = !!info.enrolled;              /* 只有「2 连报」和「3 单报」算已报名 */

        /* 4. 升学状态停滞（>statusStaleDays 天没动） */
        var sd = daysBetween(s.status_updated_at, t0);
        if (sd != null && sd > th.statusStaleDays) {
          push({
            id: 'status:' + s.id + ':' + (s.status_updated_at || ''),
            kind: 'status', level: 'mid',
            title: s.name + ' 升学状态 ' + sd + ' 天没动',
            detail: '现在停在「' + ((STATUS_BY_ID[s.current_status] || {}).name || '未知') + '」',
            route: '#/student/' + s.id, studentId: s.id, classId: s.class_id, date: t0
          });
        }

        /* 5. 非已报名学生：信息录入或更改后 2 周没动静就提醒。
         *      基准取「档案更新 / 状态变更 / 建档」里最晚的那个日期；
         *      老学生没有 created_at，靠另外两个兜底，都不成立就不提。 */
        if (!enrolled) {
          var cands = [(db.profileTouchedAt || {})[s.id] || '', s.status_updated_at || '', s.created_at || '']
            .filter(function (x) { return /^\d{4}-\d{2}-\d{2}$/.test(x); });
          var base = cands.length ? cands.sort().pop() : '';
          var pd = base ? daysBetween(base, t0) : null;
          if (pd != null && pd > th.profileStaleDays) {
            push({
              id: 'profile:' + s.id + ':stale', kind: 'profile', level: 'mid',
              title: s.name + ' 信息 ' + pd + ' 天没变化',
              detail: '还没报名，最近一次更新停在 ' + base,
              route: '#/student/' + s.id, studentId: s.id, classId: s.class_id, date: t0
            });
          }
        }

        /* 6. 近 7 天作业完成天数少于 3 天（只看已报名的在读学生） */
        if (enrolled) {
          var hx = hw7.byStudent[s.id];
          if (hx && hx.expected > 0 && hx.done < 3) {
            push({
              id: 'hwdays:' + s.id + ':' + hwFrom, kind: 'hwdays', level: 'mid',
              title: s.name + ' 近 7 天作业只完成 ' + hx.done + ' 天',
              detail: '这 7 天共录了 ' + hx.expected + ' 天，缺 ' + hx.absentDays.length + ' 天',
              route: '#/homework', studentId: s.id, classId: s.class_id, date: t0
            });
          }
        }

        /* 7. 课堂展示：最近 3 次考核的综合档位一次都没提升。
         *      序列里 seq[0] 是最近一次；持平或退步都算「没提升」。 */
        var seq = showByStu[s.id] || [];
        if (seq.length >= 3 && seq[0].v <= seq[1].v && seq[1].v <= seq[2].v) {
          push({
            id: 'showprog:' + s.id + ':' + seq[0].date, kind: 'showprog', level: 'mid',
            title: s.name + ' 展示档位连续 3 次没提升',
            detail: seq[2].tier + ' → ' + seq[1].tier + ' → ' + seq[0].tier,
            route: '#/show', studentId: s.id, classId: s.class_id, date: t0
          });
        }
      });

      var rank = { high: 0, mid: 1, low: 2 };
      items.sort(function (a, b) {
        if (rank[a.level] !== rank[b.level]) return (rank[a.level] || 0) - (rank[b.level] || 0);
        return (a.title || '') < (b.title || '') ? -1 : 1;
      });
      var counts = { total: items.length, todo: 0, class: 0, hw: 0, status: 0, profile: 0 };
      items.forEach(function (x) { counts[x.kind] = (counts[x.kind] || 0) + 1; });
      return { items: items, counts: counts, today: t0 };
    },

    /* 稍后处理：N 天内不再提这一条 */
    async snoozeAttention(id, days) {
      ensure();
      if (!id) return { ok: false };
      var n = parseInt(days, 10);
      if (isNaN(n) || n < 1) n = 7;
      if (n > 90) n = 90;
      db.settings.attentionSnooze = db.settings.attentionSnooze || {};
      db.settings.attentionSnooze[id] = addDays(todayStr(), n);
      save();
      return { ok: true, until: db.settings.attentionSnooze[id] };
    },

    /* 清空所有"稍后"（老师想重新看一遍全部提醒时用） */
    async resetSnooze() {
      ensure();
      db.settings.attentionSnooze = {};
      save();
      return { ok: true };
    },

    /* 清空当前全部提醒：把此刻列表里能看到的一律按「稍后」压下去。
     * 列表立即变空；N 天后这些具体条目才会重新出现，
     * 期间新产生的提醒（新的日期/新的待办/新的状态变化）完全不受影响。 */
    async clearAllAttention(days) {
      ensure();
      var n = parseInt(days, 10);
      if (isNaN(n) || n < 1) n = 7;
      if (n > 90) n = 90;
      var until = addDays(todayStr(), n);
      var res = await this.attention();
      db.settings.attentionSnooze = db.settings.attentionSnooze || {};
      var cnt = 0;
      (res.items || []).forEach(function (it) {
        if (!it || !it.id) return;
        db.settings.attentionSnooze[it.id] = until;
        cnt++;
      });
      save();
      return { ok: true, count: cnt, until: until };
    },

    /* ===== AI 审计 =====
     * 每次 AI 写入前拍一份快照（不含 aiAudit，避免自我嵌套），撤销时整体回滚。
     * 只允许撤销最近一次 applied，防止把后续改动一起冲掉。 */
    async aiSnapshot() {
      ensure();
      var copy = JSON.parse(JSON.stringify(db));
      delete copy.aiAudit;
      return copy;
    },
    async aiLog(entry) {
      ensure();
      db.aiAudit = db.aiAudit || [];
      var e = {
        id: 'ai' + Date.now() + Math.floor(Math.random() * 1000),
        ts: Date.now(),
        tool: String((entry && entry.tool) || ''),
        summary: String((entry && entry.summary) || ''),
        target: String((entry && entry.target) || ''),
        status: 'applied',
        before: null
      };
      /* 快照太大就不存（localStorage 有配额），撤销按钮会提示没有可回滚数据 */
      if (entry && entry.before) {
        try {
          var s = JSON.stringify(entry.before);
          if (s.length <= 300000) e.before = JSON.parse(s);
        } catch (err) { e.before = null; }
      }
      db.aiAudit.push(e);
      if (db.aiAudit.length > 30) db.aiAudit = db.aiAudit.slice(-30);
      save();
      return { ok: true, id: e.id };
    },
    async listAiAudit(limit) {
      ensure();
      var arr = (db.aiAudit || []).slice().sort(function (a, b) { return b.ts - a.ts; });
      return limit ? arr.slice(0, limit) : arr;
    },
    async aiUndo(id) {
      ensure();
      var arr = db.aiAudit || [];
      var e = arr.filter(function (x) { return x.id === id; })[0];
      if (!e) return { ok: false, error: '这条操作记录不存在' };
      if (e.status !== 'applied') return { ok: false, error: '这条已经撤销过了' };
      if (!e.before) return { ok: false, error: '这条没有可回滚的数据' };
      var applied = arr.filter(function (x) { return x.status === 'applied'; });
      if (applied.length && applied[applied.length - 1].id !== id) {
        return { ok: false, error: '只能撤销最近一次 AI 操作' };
      }
      /* 必须深拷贝再挂 aiAudit：直接把快照对象当 db 用、再挂回 arr，
       * 会形成 before→aiAudit→entry→before 的循环引用，之后 exportAll 直接崩。 */
      var snap = JSON.parse(JSON.stringify(e.before));
      if (snap.aiAudit) delete snap.aiAudit;
      db = snap;
      db.aiAudit = arr;
      e.status = 'undone';
      normalize();
      save();
      return { ok: true };
    },

    /* ============================================================
     * 周报（老师自己看）
     * 只出两组名单：需要跟进 / 表现优秀。不列全班，避免变成点名册。
     * ============================================================ */
    async weeklyReport(opt) {
      ensure();
      var o = opt || {};
      var th = db.settings.attention || defaultAttention();
      var to = o.to || todayStr();
      var from = o.from || weekStart(to);
      var self = this;

      /* 授课节数 / 出勤率：只认真正记过的课 */
      var lessons = (db.lessons || []).filter(function (l) { return l.date >= from && l.date <= to; });
      var seatTotal = 0, absentSeats = 0;
      lessons.forEach(function (l) {
        var roster = db.students.filter(function (s) { return s.class_id === l.class_id; }).length;
        seatTotal += roster;
        absentSeats += (l.absent || []).length;
      });
      var attendance = seatTotal ? Math.round((1 - absentSeats / seatTotal) * 1000) / 10 : null;

      /* 应上课节数：按班级固定上课时间推算。
       * 用来区分"这周没课"和"上了但没记"—— 不然只显示 0 节，老师会以为数据坏了。 */
      var scheduled = 0;
      for (var dd = from; dd <= to; dd = addDays(dd, 1)) {
        var isoD = weekday(dd) || 7;
        db.classes.forEach(function (c) {
          if (c.schedule && c.schedule.days && c.schedule.days.indexOf(isoD) >= 0) scheduled += 1;
        });
      }

      /* 作业完成率 */
      var hw = hwStatsByStudent(from, to);
      var exp = 0, done = 0;
      Object.keys(hw.byStudent).forEach(function (k) {
        exp += hw.byStudent[k].expected;
        done += hw.byStudent[k].done;
      });
      var hwRate = exp ? Math.round(done / exp * 1000) / 10 : null;

      /* 课堂展示：等级版没有分数，统计档位分布 + 平均档位分（A=4 B=3 C=2 F=1）。
       * 均档 3.5 的意思是"整体介于良和优之间"，比一个百分比更好读。 */
      var as = await self.listShowRecords({ from: from, to: to, classId: o.classId || '' });
      var showDist = { A: 0, B: 0, C: 0, F: 0 };
      var tierScore = { A: 4, B: 3, C: 2, F: 1 };
      var tSum = 0, tN = 0;
      as.forEach(function (r) {
        (r.members || []).forEach(function (m) {
          var sc = (r.scores || {})[m.id] || {};
          var ov = sc.overall || '';
          if (showDist[ov] != null) { showDist[ov] += 1; tSum += tierScore[ov]; tN += 1; }
        });
      });
      var showAvg = tN ? Math.round(tSum / tN * 10) / 10 : null;

      /* 上一段（等长）用于环比 */
      var span = (daysBetween(from, to) || 6) + 1;
      var prevTo = addDays(from, -1);
      var prevFrom = addDays(from, -span);
      var prevHw = hwStatsByStudent(prevFrom, prevTo);
      var pexp = 0, pdone = 0;
      Object.keys(prevHw.byStudent).forEach(function (k) {
        pexp += prevHw.byStudent[k].expected;
        pdone += prevHw.byStudent[k].done;
      });
      var prevHwRate = pexp ? Math.round(pdone / pexp * 1000) / 10 : null;
      var prevAs = await self.listShowRecords({ from: prevFrom, to: prevTo, classId: o.classId || '' });
      var pSum = 0, pN = 0;
      prevAs.forEach(function (r) {
        (r.members || []).forEach(function (m) {
          var sc = (r.scores || {})[m.id] || {};
          var ov = sc.overall || '';
          if (tierScore[ov]) { pSum += tierScore[ov]; pN += 1; }
        });
      });
      var prevShowAvg = pN ? Math.round(pSum / pN * 10) / 10 : null;

      /* 需要跟进：合并「规则命中」+「本人作业不达标」+「展示分下滑」 */
      var needMap = {};
      function addNeed(sid, reason, level) {
        if (!sid) return;
        var s = db.students.filter(function (x) { return x.id === sid; })[0];
        if (!s) return;
        var it = needMap[sid] || (needMap[sid] = {
          studentId: sid, name: s.name, enName: s.en_name || '',
          classId: s.class_id, reasons: [], level: 'mid'
        });
        if (it.reasons.indexOf(reason) < 0) it.reasons.push(reason);
        if (level === 'high') it.level = 'high';
      }

      var att = await self.attention({ ignoreSnooze: true });
      att.items.forEach(function (it) {
        if (!it.studentId) return;
        if (it.kind === 'status' || it.kind === 'profile') {
          addNeed(it.studentId, it.title.replace(/^.*?\s/, ''), it.level);
        }
      });
      /* 本人作业完成率不达标 */
      Object.keys(hw.byStudent).forEach(function (k) {
        var x = hw.byStudent[k];
        if (!x.expected) return;
        if (x.rate * 100 >= th.hwRateMin) return;
        addNeed(k, '作业 ' + Math.round(x.rate * 100) + '%（' + x.expected + ' 天缺 ' + x.absentDays.length + ' 天）', 'high');
      });
      /* 展示档位下滑：每个人按日期取最近两次 vs 之前两次的档位分（A=4…F=1） */
      function tiersOfStudent(sid) {
        var arr = [];
        as.forEach(function (r) {
          if ((r.members || []).indexOf(sid) < 0) return;
          var ov = ((r.scores || {})[sid] || {}).overall;
          if (tierScore[ov]) arr.push({ date: r.date, score: tierScore[ov], tier: ov });
        });
        return arr.sort(function (a, b) { return a.date < b.date ? 1 : -1; });
      }
      db.students.forEach(function (s) {
        var mine = tiersOfStudent(s.id);
        if (mine.length < 3) return;
        var last2 = (mine[0].score + mine[1].score) / 2;
        var prev2 = (mine[2].score + (mine[3] ? mine[3].score : mine[2].score)) / 2;
        if (prev2 - last2 >= 0.5) {   /* 均档降半档以上就算下滑 */
          addNeed(s.id, '课堂展示 ' + mine[2].tier + ' → ' + mine[0].tier, 'mid');
        }
      });

      var needFollow = Object.keys(needMap).map(function (k) { return needMap[k]; })
        .sort(function (a, b) {
          if (a.level !== b.level) return a.level === 'high' ? -1 : 1;
          return a.reasons.length < b.reasons.length ? 1 : -1;
        });

      /* 表现优秀：作业全交 / 完成率环比大涨 / 展示分高 / 出勤无缺 */
      var excellent = [];
      db.students.forEach(function (s) {
        var x = hw.byStudent[s.id];
        if (!x || !x.expected) return;
        var rs = [];
        if (x.done === x.expected && x.expected >= 2) rs.push('作业全交（' + x.expected + ' 天）');
        var mx = tiersOfStudent(s.id);
        if (mx.length) {
          var latest = mx[0];
          if (latest.tier === 'A') rs.push('课堂展示拿 A');
        }
        var prevX = prevHw.byStudent[s.id];
        if (prevX && prevX.expected && x.expected && (x.rate - prevX.rate) * 100 >= 15) {
          rs.push('作业从 ' + Math.round(prevX.rate * 100) + '% 升到 ' + Math.round(x.rate * 100) + '%');
        }
        if (rs.length) {
          excellent.push({
            studentId: s.id, name: s.name, enName: s.en_name || '',
            classId: s.class_id, reasons: rs
          });
        }
      });
      excellent.sort(function (a, b) { return b.reasons.length - a.reasons.length; });

      /* 下周要做：从提醒里数出来 */
      var next = {
        followCount: att.counts.status || 0,
        hwCount: (function () {
          var n = 0;
          Object.keys(hw.byStudent).forEach(function (k) {
            var x = hw.byStudent[k];
            if (x.expected && x.rate * 100 < th.hwRateMin) n += 1;
          });
          return n;
        })(),
        showPending: 0    /* 待补：按班级算「本周有课但没课堂展示」的人次 */
      };
      var classIds = {};
      db.classes.forEach(function (c) { classIds[c.id] = 1; });
      Object.keys(classIds).forEach(function (cid) {
        var rd = hw.daysByClass[cid] || 0;
        if (!rd) return;
        var mine = db.students.filter(function (s) { return s.class_id === cid; });
        var doneIds = {};
        as.forEach(function (r) {
          if (r.classId !== cid) return;
          (r.members || []).forEach(function (sid) { doneIds[sid] = 1; });
        });
        mine.forEach(function (s) { if (!doneIds[s.id]) next.showPending += 1; });
      });

      return {
        from: from, to: to,
        kpi: {
          lessons: lessons.length,
          scheduled: scheduled,
          attendance: attendance,
          hwRate: hwRate,
          showAvg: showAvg,
          showDist: showDist,
          showGroups: as.length,
          hwDelta: (hwRate != null && prevHwRate != null) ? Math.round((hwRate - prevHwRate) * 10) / 10 : null,
          showDelta: (showAvg != null && prevShowAvg != null) ? Math.round((showAvg - prevShowAvg) * 10) / 10 : null
        },
        needFollow: needFollow,
        excellent: excellent,
        next: next,
        generatedAt: todayStr()
      };
    },

    /* 一周课表：每天一格里放「这个班今天有没有课 + 记没记 + 当天的待办」 */
    async weekSchedule(fromDate) {
      ensure();
      var start = fromDate || weekStart(todayStr());
      var byId = {};
      db.students.forEach(function (s) { byId[s.id] = s; });
      var t0 = todayStr();
      var days = [];
      for (var i = 0; i < 7; i++) {
        var d = addDays(start, i);
        var iso = weekday(d) || 7;      /* weekday 里 0 = 周日 → ISO 的 7 */
        var lessons = [];
        db.classes.forEach(function (cls) {
          var sc = cls.schedule;
          if (!sc || !sc.days || sc.days.indexOf(iso) < 0) return;
          if (cls.open_date && d < cls.open_date) return;   /* 开班前不排课 */
          var rec = (db.lessons || []).filter(function (l) {
            return l.class_id === cls.id && l.date === d;
          })[0];
          var names = rec ? (rec.absent || []).map(function (id) {
            return byId[id] ? byId[id].name : '';
          }).filter(Boolean) : [];
          var tm = sc.time || '';
          var dur = parseInt(sc.duration, 10) || 120;
          var hm = /^(\d{1,2}):(\d{2})$/.exec(tm);
          var stMin = hm ? (+hm[1]) * 60 + (+hm[2]) : -1;
          lessons.push({
            classId: cls.id, className: cls.name, time: tm,
            duration: dur, startMin: stMin, endMin: stMin > 0 ? stMin + dur : -1,
            recorded: !!rec, lessonId: rec ? rec.id : null,
            absentCount: names.length, absentNames: names,
            note: rec ? (rec.note || '') : ''
          });
        });
        lessons.sort(function (a, b) { return (a.time || '') < (b.time || '') ? -1 : 1; });
        var tasks = (db.tasks || []).filter(function (t) { return t.date === d; })
          .sort(function (a, b) {
            if (!!a.done !== !!b.done) return a.done ? 1 : -1;
            return (a.created_at || '') < (b.created_at || '') ? -1 : 1;
          })
          .map(function (t) {
            var hm = /^(\d{1,2}):(\d{2})$/.exec(t.time || '');
            var sMin = hm ? (+hm[1]) * 60 + (+hm[2]) : -1;
            return { id: t.id, date: t.date, time: t.time || '', text: t.text, done: !!t.done, startMin: sMin };
          });
        days.push({
          date: d, iso: iso, isToday: d === t0, isWeekend: iso >= 6,
          lessons: lessons, tasks: tasks
        });
      }
      return { start: start, end: addDays(start, 6), days: days };
    },

    async getTerm() {
      ensure();
      return JSON.parse(JSON.stringify(db.term));
    },

    /* 首页：学期汇总。只统计被勾选进本学期、且在该口径下已经开班的班。
     * 未开班的班若也计入分母，会出现"卡片写着尚未开班、总率却算了它的人"的矛盾。 */
    async getSemester(cutoff) {
      ensure();
      var c = cutoff || todayStr();
      var logsByStudent = groupLogs();
      var inTerm = db.classes.filter(function (x) {
        return x.in_term && c >= x.open_date;
      });
      var sum = { classes: inTerm.length, den: 0, enrolled: 0, single: 0, joint: 0, refund: 0, postpone: 0 };
      inTerm.forEach(function (cls) {
        var m = metricsOf(cls, logsByStudent, c);
        sum.den += m.den;
        sum.enrolled += m.enrolled;
        sum.single += m.single;
        sum.joint += m.joint;
        sum.refund += m.refund;
        sum.postpone += m.postpone;
      });
      sum.rate = sum.den ? sum.enrolled / sum.den : 0;
      /* 目标口径是升学率百分比（0~1），不是人数。 */
      var tr = typeof db.settings.targetRate === 'number' ? db.settings.targetRate : 0;
      sum.targetRate = (tr > 0 && tr <= 1) ? tr : 0;
      sum.hasTarget = sum.targetRate > 0;
      /* 可正可负：负数 = 已超标几个百分点 */
      sum.gapRate = sum.hasTarget ? sum.targetRate - sum.rate : 0;
      sum.progress = sum.hasTarget ? Math.min(1, sum.rate / sum.targetRate) : 0;
      sum.met = sum.hasTarget && sum.rate >= sum.targetRate;
      /* 兼容旧字段（旧页面/旧备份脚本可能还在读） */
      sum.targetCount = sum.hasTarget ? Math.round(sum.den * sum.targetRate) : 0;
      sum.gapCount = Math.max(0, sum.targetCount - sum.enrolled);
      return sum;
    },

    async listClasses(cutoff) {
      ensure();
      var c = cutoff || todayStr();
      var logsByStudent = groupLogs();
      return db.classes.map(function (cls) {
        var m = metricsOf(cls, logsByStudent, c);
        m.inTerm = !!cls.in_term;
        m.openDate = cls.open_date;
        m.schedule = cls.schedule || null;
        return m;
      });
    },

    async getClass(classId, cutoff) {
      ensure();
      var c = cutoff || todayStr();
      var cls = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!cls) return null;
      var logsByStudent = groupLogs();
      var m = metricsOf(cls, logsByStudent, c);
      m.openDate = cls.open_date;
      m.inTerm = !!cls.in_term;
      m.termId = cls.term_id;
      m.schedule = cls.schedule || null;
      m.transfersOut = (cls.transfers_out || []).length;
      return m;
    },

    /* 班级名单：默认按 12 态优先级升序，同状态停留久的靠前。
     * 市场连报单独返回，不混进主名单（FR-C-6）。 */
    async listStudents(classId, cutoff) {
      ensure();
      var c = cutoff || todayStr();
      var logsByStudent = groupLogs();
      var out = [];
      db.students.filter(function (s) { return s.class_id === classId; })
        .forEach(function (s) {
          var st = statusAt(s, logsByStudent, c);
          var info = STATUS_BY_ID[st];
          var logs = logsByStudent[s.id] || [];
          var last = null;
          for (var i = 0; i < logs.length; i++) {
            if (logs[i].changed_at <= c) last = logs[i];
          }
          var revCls = db.classes.filter(function (x) { return x.id === s.revenue_class_id; })[0];
          out.push({
            id: s.id,
            name: s.name,
            enName: s.en_name,
            classId: s.class_id,
            revenueClassId: s.revenue_class_id,
            revenueClassName: revCls ? revCls.name : '',
            crossClass: s.class_id !== s.revenue_class_id,
            statusId: st,
            statusKey: info.key,
            statusName: info.name,
            enrolled: info.enrolled,
            isMarketJoint: st === 1,
            statusUpdatedAt: s.status_updated_at,
            days: diffDays(s.status_updated_at, c),
            lastLog: last ? {
              from: STATUS_BY_ID[last.from_status].name,
              to: STATUS_BY_ID[last.to_status].name,
              at: last.changed_at
            } : null,
            note: s.note
          });
        });
      out.sort(function (a, b) {
        if (a.statusId !== b.statusId) return a.statusId - b.statusId;
        return b.days - a.days;
      });
      return out;
    },

    async listLogs(studentId) {
      ensure();
      return db.status_logs
        .filter(function (l) { return l.student_id === studentId; })
        .sort(function (a, b) { return a.changed_at < b.changed_at ? 1 : -1; })
        .map(function (l) {
          return {
            id: l.id,
            from: STATUS_BY_ID[l.from_status].name,
            fromId: l.from_status,
            to: STATUS_BY_ID[l.to_status].name,
            toId: l.to_status,
            at: l.changed_at,
            by: l.changed_by,
            reason: l.reason
          };
        });
    },

    /* ---------- 学生档案 ---------- */

    async getStudent(studentId) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return null;
      var logsByStudent = groupLogs();
      var st = statusAt(s, logsByStudent, todayStr());
      var info = STATUS_BY_ID[st];
      var cls = db.classes.filter(function (x) { return x.id === s.class_id; })[0];
      var rev = db.classes.filter(function (x) { return x.id === s.revenue_class_id; })[0];
      var pf = db.profiles[s.id] || {};
      var profile = {};
      PROFILE_FIELDS.forEach(function (f) {
        if (f.key === 'name_cn') profile[f.key] = s.name;
        else if (f.key === 'name_en') profile[f.key] = s.en_name;
        else profile[f.key] = (pf[f.key] === undefined ? '' : pf[f.key]);
      });
      return {
        id: s.id,
        name: s.name,
        enName: s.en_name,
        classId: s.class_id,
        className: cls ? cls.name : '',
        revenueClassId: s.revenue_class_id,
        revenueClassName: rev ? rev.name : '',
        crossClass: s.class_id !== s.revenue_class_id,
        enrollLevel: s.enroll_level,
        statusId: st,
        statusKey: info.key,
        statusName: info.name,
        enrolled: info.enrolled,
        statusUpdatedAt: s.status_updated_at,
        days: diffDays(s.status_updated_at, todayStr()),
        note: s.note || '',
        profile: profile
      };
    },

    /* 改档案：name_cn / name_en 写主表，其余写 profiles */
    async updateProfile(studentId, patch) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return { ok: false, error: '学生不存在' };
      db.profiles[studentId] = db.profiles[studentId] || {};
      PROFILE_FIELDS.forEach(function (f) {
        if (!(f.key in patch)) return;
        var v = patch[f.key];
        if (f.key === 'name_cn') { s.name = String(v || '').trim() || s.name; return; }
        if (f.key === 'name_en') {
          /* 英文名两边同时写：主表给列表 / 接龙表用，资料给档案页回显用 */
          s.en_name = String(v || '').trim();
          db.profiles[studentId].name_en = s.en_name;
          return;
        }
        if (f.key === 'self_drive') {
          var n = parseInt(v, 10);
          v = isNaN(n) ? '' : Math.max(1, Math.min(10, n));   /* 超范围收敛到边界 */
        }
        db.profiles[studentId][f.key] = v;
      });
      /* 记一下这次改动时间：提醒中心的「档案 N 天没更新」靠它算 */
      db.profileTouchedAt = db.profileTouchedAt || {};
      db.profileTouchedAt[studentId] = todayStr();
      save();
      return { ok: true };
    },

    /* ---------- 学生对接表 ---------- */
    async getHandoff(studentId) {
      ensure();
      return buildHandoff(studentId);
    },

    /* 改一项。清空 = 删掉手填值，自动值回来。 */
    async setHandoffField(studentId, key, value) {
      ensure();
      var known = HANDOFF_FIELDS.some(function (f) { return f.key === key; });
      if (!known) return { ok: false, error: '没有这个字段' };
      if (!db.handoffs) db.handoffs = {};
      db.handoffs[studentId] = db.handoffs[studentId] || {};
      var v = (value === undefined || value === null) ? '' : String(value).trim();
      if (!v) delete db.handoffs[studentId][key];
      else db.handoffs[studentId][key] = v;
      save();
      return { ok: true };
    },

    /* 练习方法及时长：整组替换 */
    async setHandoffPractice(studentId, rows) {
      ensure();
      if (!db.handoffs) db.handoffs = {};
      db.handoffs[studentId] = db.handoffs[studentId] || {};
      /* 空行也留着：老师点了「加一行」却还没写，重绘时不该被吞掉 */
      var clean = (rows || []).slice(0, 20).map(function (r) {
        return {
          method: String(r.method || '').trim(),
          time: String(r.time || '').trim(),
          ok: r.ok === '×' ? '×' : '√'
        };
      });
      if (!clean.length) delete db.handoffs[studentId].practice;
      else db.handoffs[studentId].practice = clean;
      save();
      return { ok: true, count: clean.length };
    },

    /* 交接单纯文本，方便直接发给新老师 */
    async handoffText(studentId) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return '';
      var h = buildHandoff(studentId);
      var cls = db.classes.filter(function (c) { return c.id === s.class_id; })[0];
      var L = [];
      L.push('【学生对接表】' + s.name + (s.en_name ? '（' + s.en_name + '）' : '') +
             (cls ? ' · ' + cls.name : ''));
      L.push('');
      HANDOFF_GROUPS.forEach(function (g) {
        var fs = HANDOFF_FIELDS.filter(function (f) { return f.group === g.key; });
        var lines = [];
        fs.forEach(function (f) {
          var v = h.values[f.key];
          if (f.kind === 'ok' && v) v = (v === '×' ? '× 错' : '√ 对');
          if (v) lines.push('· ' + f.label + '：' + v);
        });
        if (lines.length) { L.push('— ' + g.name + ' —'); L = L.concat(lines); L.push(''); }
      });
      var miss = HANDOFF_FIELDS.filter(function (f) { return !h.values[f.key]; })
        .map(function (f) { return f.label; });
      if (miss.length) L.push('待补：' + miss.join('、'));
      return L.join('\n').trim();
    },

    /* 班级页名单的跟进备注：直接写学生主表 note 字段 */
    async setStudentNote(studentId, note) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return { ok: false, error: '学生不存在' };
      s.note = String(note || '').trim();
      save();
      return { ok: true, note: s.note };
    },

    async listRecords(studentId) {
      ensure();
      return db.records
        .filter(function (r) { return r.student_id === studentId; })
        .sort(function (a, b) { return a.date < b.date ? 1 : (a.date > b.date ? -1 : 0); })
        .map(function (r) {
          var t = RECORD_TYPES.filter(function (x) { return x.key === r.type; })[0];
          return {
            id: r.id, type: r.type, typeName: t ? t.name : r.type,
            date: r.date, title: r.title, body: r.body, stageScore: r.stage_score
          };
        });
    },

    /* 跟进记录累积不覆盖（FR-S-4） */
    async addRecord(studentId, data) {
      ensure();
      if (!data || (!String(data.title || '').trim() && !String(data.body || '').trim())) {
        return { ok: false, error: '标题和正文至少填一项' };
      }
      var rec = {
        id: 'r' + Date.now() + Math.floor(Math.random() * 1000),
        student_id: studentId,
        type: RECORD_TYPES.some(function (t) { return t.key === data.type; }) ? data.type : 'other',
        date: data.date || todayStr(),
        title: String(data.title).trim(),
        body: String(data.body || ''),
        stage_score: '',
        created_at: todayStr()
      };
      db.records.push(rec);
      save();
      return { ok: true, id: rec.id };
    },

    async updateRecord(recordId, patch) {
      ensure();
      var r = db.records.filter(function (x) { return x.id === recordId; })[0];
      if (!r) return { ok: false, error: '记录不存在' };
      if ('title' in patch) r.title = String(patch.title || '').trim();
      if ('body' in patch) r.body = String(patch.body || '');
      if ('type' in patch) r.type = patch.type;
      if ('date' in patch) r.date = patch.date;
      save();
      return { ok: true };
    },

    async deleteRecord(recordId) {
      ensure();
      var i = -1;
      db.records.forEach(function (x, k) { if (x.id === recordId) i = k; });
      if (i < 0) return { ok: false, error: '记录不存在' };
      db.records.splice(i, 1);
      save();
      return { ok: true };
    },

    PROFILE_FIELDS: PROFILE_FIELDS,
    HANDOFF_FIELDS: HANDOFF_FIELDS,
    HANDOFF_GROUPS: HANDOFF_GROUPS,
    PROFILE_GROUPS: PROFILE_GROUPS,
    RECORD_TYPES: RECORD_TYPES,

    /* 粘贴识别：纯计算，不落库。UI 先三色预览，用户确认后才调 applyRecognition */
    async recognizeProfile(text) {
      return recognizeWith(text, PROFILE_FIELDS);
    },

    async recognizeWeekly(text) {
      return recognizeWith(text, WEEKLY_FIELDS);
    },

    /* ---------- 周次评 ---------- */

    async listWeeklies(studentId) {
      ensure();
      return db.weeklies
        .filter(function (w) { return w.student_id === studentId; })
        .sort(function (a, b) { return (b.week_no || 0) - (a.week_no || 0); })
        .map(function (w) {
          return {
            id: w.id, date: w.date, weekNo: w.week_no,
            fields: JSON.parse(JSON.stringify(w.fields || {})),
            score: firstScore((w.fields || {}).score)
          };
        });
    },

    async addWeekly(studentId, data) {
      ensure();
      var f = data.fields || {};
      var hasAny = WEEKLY_FIELDS.some(function (x) { return String(f[x.key] || '').trim(); });
      if (!hasAny) return { ok: false, error: '所有字段都是空的，没东西可存' };
      /* 周自评不再按「天」限制：一天可以录几条，周次自动往下排。
       * 也不再拿日期当身份——date 只留作内部记录（备份、排序参考），界面只显示第几周。 */
      var dt = data.date || todayStr();
      var rec = {
        id: 'w' + Date.now() + Math.floor(Math.random() * 1000),
        student_id: studentId,
        date: dt,
        week_no: 0,
        fields: f,
        raw_text: String(data.rawText || ''),
        created_at: todayStr()
      };
      if (data.weekNo) rec.week_pinned = data.weekNo;   /* 老师指定「这是第 N 周」 */
      db.weeklies.push(rec);
      renumberWeeklies(studentId);
      db.pastes = db.pastes || [];
      if (data.rawText) {
        db.pastes.push({ id: 'p' + Date.now(), student_id: studentId, kind: 'weekly', raw_text: data.rawText, created_at: todayStr() });
      }
      save();
      return { ok: true, id: rec.id, weekNo: rec.week_no };
    },

    async updateWeekly(id, fields) {
      ensure();
      var w = db.weeklies.filter(function (x) { return x.id === id; })[0];
      if (!w) return { ok: false, error: '这条周自评不存在' };
      WEEKLY_FIELDS.forEach(function (f) {
        if (f.key in fields) w.fields[f.key] = String(fields[f.key] || '');
      });
      save();
      return { ok: true };
    },

    async deleteWeekly(id) {
      ensure();
      var i = -1, owner = null;
      db.weeklies.forEach(function (x, k) { if (x.id === id) { i = k; owner = x.student_id; } });
      if (i < 0) return { ok: false, error: '这条周自评不存在' };
      db.weeklies.splice(i, 1);
      /* 删掉中间一周后，后面的周次补上来，不留「第 1 周、第 3 周」这种跳号 */
      if (owner) renumberWeeklies(owner);
      save();
      return { ok: true };
    },

    WEEKLY_FIELDS: WEEKLY_FIELDS,

    /* 写入识别结果。
     * 默认只写空白字段（FR-3.4）；overwrite 为真才覆盖已有值（FR-3.5）。
     * 原文一律留档（6.8），用于字段识别出错时回查。 */
    async applyRecognition(studentId, fields, opts) {
      ensure();
      var o = opts || {};
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return { ok: false, error: '学生不存在' };
      db.profiles[studentId] = db.profiles[studentId] || {};
      var written = [], skipped = [];
      PROFILE_FIELDS.forEach(function (f) {
        if (!(f.key in fields)) return;
        var v = fields[f.key];
        if (v === undefined || v === null || String(v).trim() === '') return;
        var cur = f.key === 'name_cn' ? s.name
                : f.key === 'name_en' ? s.en_name
                : db.profiles[studentId][f.key];
        var has = cur !== undefined && cur !== null && String(cur).trim() !== '';
        if (has && !o.overwrite) { skipped.push(f.label); return; }
        if (f.key === 'name_cn') { s.name = String(v).trim(); }
        else if (f.key === 'name_en') { s.en_name = String(v).trim(); }
        else if (f.key === 'self_drive') {
          var n = parseInt(v, 10);
          db.profiles[studentId][f.key] = isNaN(n) ? '' : Math.max(1, Math.min(10, n));
        } else {
          db.profiles[studentId][f.key] = String(v).trim();
        }
        written.push(f.label);
      });
      db.pastes = db.pastes || [];
      db.pastes.push({
        id: 'p' + Date.now(),
        student_id: studentId,
        kind: 'profile',
        raw_text: String(o.rawText || ''),
        created_at: todayStr()
      });
      save();
      return { ok: true, written: written, skipped: skipped };
    },

    async listPastes(studentId) {
      ensure();
      return (db.pastes || [])
        .filter(function (x) { return x.student_id === studentId; })
        .sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; })
        .map(function (x) { return { id: x.id, kind: x.kind, at: x.created_at, raw: x.raw_text }; });
    },

    /* 改状态：单击即生效，只追加日志，不做二次确认。
     * 返回 { ok, fromId, toId, fromName, toName } 供界面做撤销入口。 */
    async setStatus(studentId, statusId, reason) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return { ok: false, error: '学生不存在' };
      if (!STATUS_BY_ID[statusId]) return { ok: false, error: '状态不存在' };
      var from = s.current_status;
      if (from === statusId) return { ok: false, error: '状态未变化' };
      s.current_status = statusId;
      s.status_updated_at = todayStr();
      db.status_logs.push({
        id: studentId + '-l' + db.status_logs.length,
        student_id: studentId,
        from_status: from,
        to_status: statusId,
        changed_at: todayStr(),
        changed_by: 'cici',
        reason: reason || ''
      });
      recalcClass(s.class_id);   /* 市场连报 / 退出市场连报都会改变有效人数，实时回写 */
      save();
      return {
        ok: true,
        fromId: from, toId: statusId,
        fromName: STATUS_BY_ID[from].name,
        toName: STATUS_BY_ID[statusId].name
      };
    },

    /* 首页待办 = 卡在转化漏斗中段、需要老师主动推的三类。
     * 口径与班级详情页的橙色标记完全一致（后续沟通 / 不同意 / 首次沟通），
     * 不再沿用需求文档 P1 的「不同意 + 同意未缴费」。 */
    async getTodos() {
      ensure();
      var logsByStudent = groupLogs();
      var c = todayStr();
      var followup = 0, disagree = 0, firstContact = 0;
      db.students.forEach(function (s) {
        var st = statusAt(s, logsByStudent, c);
        if (st === 5) followup += 1;
        if (st === 6) disagree += 1;
        if (st === 7) firstContact += 1;
      });
      /* 作业：取最近一个作业日，跨班汇总。只算「已录入」的班，
       * 一个都没录就返回 recorded=0，首页显示"还没录"而不是 0 人未交。 */
      var hwDate = isWorkday(c) ? c : lastWorkday(c);
      var recorded = 0, hwAbsent = 0, hwTotal = 0;
      var byClass = [], names = [];
      db.classes.forEach(function (cls) {
        var rec = (db.homework || []).filter(function (x) {
          return x.class_id === cls.id && x.date === hwDate;
        })[0];
        if (!rec) return;
        var roster = db.students.filter(function (st) {
          return st.class_id === cls.id && statusAt(st, logsByStudent, hwDate) !== 1;
        });
        recorded += 1;
        hwTotal += roster.length;
        hwAbsent += rec.absent.length;
        byClass.push({ id: cls.id, name: cls.name, absent: rec.absent.length, total: roster.length });
        roster.forEach(function (st) {
          if (rec.absent.indexOf(st.id) >= 0) {
            names.push({ id: st.id, name: st.name, className: cls.name });
          }
        });
      });

      return {
        followup: followup,
        disagree: disagree,
        firstContact: firstContact,
        total: followup + disagree + firstContact,
        homework: {
          date: hwDate,
          recorded: recorded,
          absent: hwAbsent,
          total: hwTotal,
          byClass: byClass,
          names: names
        }
      };
    },

    /* ---------- 建班 / 加人 ---------- */

    async createClass(data) {
      ensure();
      var d = data || {};
      var openDate = String(d.openDate || '').trim();
      /* 开班日期必须老师自己给：不再默认今天。
       * 班名能看出日期（1011 / 1011班 / 10.11）时界面会自动填，填不出来就得手选。 */
      if (!openDate) return { ok: false, error: '请选开班日期' };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(openDate)) return { ok: false, error: '开班日期格式不对' };

      var name = String(d.name || '').trim();
      if (!name) return { ok: false, error: '请填班级名称' };
      if (name.length > 24) return { ok: false, error: '班级名称太长' };
      if (db.classes.some(function (c) { return c.name === name; })) {
        return { ok: false, error: '已经有一个叫「' + name + '」的班了' };
      }

      var c = {
        id: 'c' + Date.now() + Math.floor(Math.random() * 100),
        name: name,
        term_id: (db.term && db.term.id) || 't1',
        in_term: d.inTerm !== false,
        start_date: openDate,
        open_date: openDate,
        total_students: 0,
        market_joint_count: 0,
        effective_count: 0,
        note: String(d.note || '')
      };
      db.classes.push(c);
      save();
      return { ok: true, class: c };
    },

    async updateClass(classId, patch) {
      ensure();
      var c = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!c) return { ok: false, error: '班级不存在' };
      if ('name' in patch) {
        var nm = String(patch.name || '').trim();
        if (!nm) return { ok: false, error: '班级名称不能为空' };
        if (db.classes.some(function (x) { return x.id !== classId && x.name === nm; })) {
          return { ok: false, error: '已经有同名的班了' };
        }
        c.name = nm;
      }
      if ('inTerm' in patch) c.in_term = !!patch.inTerm;
      if ('openDate' in patch && /^\d{4}-\d{2}-\d{2}$/.test(patch.openDate)) {
        c.open_date = patch.openDate;
        c.start_date = patch.openDate;
      }
      save();
      return { ok: true };
    },

    /* 删之前先算「会丢什么」。删班级是毁灭性操作，必须先让老师看清代价。 */
    async studentImpact(studentId) {
      ensure();
      var s0 = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s0) return null;
      var cls = db.classes.filter(function (c) { return c.id === s0.class_id; })[0];
      var pf = (db.profiles && db.profiles[studentId]) || {};
      var filled = 0;
      PROFILE_FIELDS.forEach(function (f) {
        if (f.key === 'mental_health') return;
        var v = f.key === 'name_cn' ? s0.name : (f.key === 'name_en' ? s0.en_name : pf[f.key]);
        if (v !== undefined && v !== null && String(v).trim() !== '') filled += 1;
      });
      return {
        id: s0.id, name: s0.name, enName: s0.en_name,
        classId: s0.class_id,
        className: cls ? cls.name : '',
        logs: db.status_logs.filter(function (l) { return l.student_id === studentId; }).length,
        records: (db.records || []).filter(function (r) { return r.student_id === studentId; }).length,
        weeklies: (db.weeklies || []).filter(function (w) { return w.student_id === studentId; }).length,
        filled: filled
      };
    },

    async classImpact(classId) {
      ensure();
      var c = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!c) return null;
      var sids = {};
      db.students.forEach(function (st) { if (st.class_id === classId) sids[st.id] = 1; });
      return {
        id: c.id, name: c.name,
        students: Object.keys(sids).length,
        homeworkDays: (db.homework || []).filter(function (h) { return h.class_id === classId; }).length,
        weeklies: (db.weeklies || []).filter(function (w) { return sids[w.student_id]; }).length,
        records: (db.records || []).filter(function (r) { return sids[r.student_id]; }).length,
        logs: db.status_logs.filter(function (l) { return sids[l.student_id]; }).length
      };
    },

    /* 删班：连同这个班的学生、状态日志、作业、周评、跟进记录一起删。
     * 不可恢复，UI 那边必须给足警告。 */
    async deleteClass(classId) {
      ensure();
      var c = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!c) return { ok: false, error: '班级不存在' };
      var sids = {};
      db.students.forEach(function (s) { if (s.class_id === classId) sids[s.id] = 1; });
      var n = Object.keys(sids).length;

      db.classes = db.classes.filter(function (x) { return x.id !== classId; });
      db.students = db.students.filter(function (s) { return s.class_id !== classId; });
      db.status_logs = db.status_logs.filter(function (l) { return !sids[l.student_id]; });
      db.records = (db.records || []).filter(function (r) { return !sids[r.student_id]; });
      db.weeklies = (db.weeklies || []).filter(function (w) { return !sids[w.student_id]; });
      db.homework = (db.homework || []).filter(function (h) { return h.class_id !== classId; });
      Object.keys(db.profiles || {}).forEach(function (k) { if (sids[k]) delete db.profiles[k]; });
      Object.keys(db.hwAliases || {}).forEach(function (k) {
        if (k.indexOf(classId + '||') === 0) delete db.hwAliases[k];
      });
      save();
      return { ok: true, removedStudents: n };
    },

    async createStudent(data) {
      ensure();
      var d = data || {};
      var classId = d.classId;
      var cls = db.classes.filter(function (c) { return c.id === classId; })[0];
      if (!cls) return { ok: false, error: '请先选择班级' };

      var name = String(d.name || '').trim();
      if (!name) return { ok: false, error: '姓名不能为空' };
      if (name.length > 20) return { ok: false, error: '姓名太长' };

      var statusId = +d.statusId || 9;
      if (!STATUS_BY_ID[statusId]) statusId = 9;

      /* 同名同班：允许，但提醒一下（真有两个同名学生的） */
      var n = 1, sid;
      do { sid = classId + '-s' + pad(n); n += 1; }
      while (db.students.some(function (x) { return x.id === sid; }));

      var stu = {
        id: sid,
        name: name,
        en_name: String(d.enName || '').trim(),
        class_id: classId,
        revenue_class_id: d.revenueClassId || classId,   /* 业绩归属班，延期跨班时才不同 */
        revenue_teacher_id: 'cici',
        enroll_level: d.enrollLevel || (statusId === 1 ? '双连报' : '星一'),
        initial_status: statusId,
        current_status: statusId,
        status_updated_at: String(d.joinDate || cls.open_date),
        note: '',
        /* 建档日期：提醒中心「信息 2 周无变化」的兜底基准之一。
         * 老学生没有这个字段，规则侧用 filter 跳过，不回填编造。 */
        created_at: todayStr()
      };
      db.students.push(stu);
      db.profiles = db.profiles || {};
      db.profiles[sid] = db.profiles[sid] || {};
      /* 建的时候填了英文名，档案里也要有——两边是同一份数据 */
      if (stu.en_name) db.profiles[sid].name_en = stu.en_name;
      recalcClass(classId);
      save();
      return { ok: true, student: stu };
    },

    /* 批量加人：一次传 [{name, enName, statusId, enrollLevel}] */
    async createStudents(list, classId) {
      ensure();
      var ok = 0, fail = [];
      for (var i = 0; i < list.length; i++) {
        var r = await this.createStudent({
          classId: classId,
          name: list[i].name,
          enName: list[i].enName,
          statusId: list[i].statusId,
          enrollLevel: list[i].enrollLevel
        });
        if (r.ok) ok += 1; else fail.push({ name: list[i].name, error: r.error });
      }
      return { ok: true, added: ok, failed: fail };
    },

    /* 整班升学：把选中的学生搬到目标班，原班留一份转出快照。
     * moves: [{studentId, action:'move'|'refund'|'postpone'|'skip'}] */
    async promoteClass(classId, opts) {
      ensure();
      var from = db.classes.filter(function (c) { return c.id === classId; })[0];
      if (!from) return { ok: false, error: '班级不存在' };
      var o = opts || {};
      var toId = o.toClassId || null;

      if (!toId && o.newClass) {
        var cr = await this.createClass(o.newClass);
        if (!cr.ok) return cr;
        toId = cr.class.id;
      }
      if (!toId) return { ok: false, error: '请选一个目标班，或者新建一个' };
      if (toId === classId) return { ok: false, error: '目标班不能就是这个班' };
      var to = db.classes.filter(function (c) { return c.id === toId; })[0];
      if (!to) return { ok: false, error: '目标班级不存在' };

      var moves = o.moves || [];
      var moved = 0, refunded = 0, postponed = 0;
      from.transfers_out = from.transfers_out || [];

      for (var i = 0; i < moves.length; i++) {
        var mv = moves[i] || {};
        var st = db.students.filter(function (x) { return x.id === mv.studentId; })[0];
        if (!st || st.class_id !== classId) continue;

        if (mv.action === 'refund') {
          if (st.current_status !== 11) { await this.setStatus(st.id, 11, '整班升学：标记退款'); refunded += 1; }
          continue;
        }
        if (mv.action === 'postpone') {
          if (st.current_status !== 12) { await this.setStatus(st.id, 12, '整班升学：标记延期'); postponed += 1; }
          continue;
        }
        if (mv.action !== 'move') continue;

        var cur = (st.current_status === undefined || st.current_status === null) ? st.initial_status : st.current_status;
        from.transfers_out.push({
          studentId: st.id, name: st.name, at: todayStr(),
          status: cur, toClassId: toId
        });
        st.class_id = toId;
        st.revenue_class_id = toId;
        st.status_updated_at = todayStr();
        db.status_logs.push({
          id: st.id + '-l' + db.status_logs.length,
          student_id: st.id,
          from_status: cur, to_status: cur,
          changed_at: todayStr(),
          changed_by: 'cici',
          reason: '整班升学：' + from.name + ' → ' + to.name
        });
        moved += 1;
      }

      /* 新班还没排课就沿用原班的课表，省得老师重设一遍 */
      if (!to.schedule && from.schedule) to.schedule = { days: from.schedule.days.slice(), time: from.schedule.time, duration: from.schedule.duration || 120 };

      recalcClass(classId);
      recalcClass(toId);
      save();
      return { ok: true, moved: moved, refunded: refunded, postponed: postponed, toId: toId, toName: to.name };
    },

    async deleteStudent(studentId) {
      ensure();
      var s2 = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s2) return { ok: false, error: '学生不存在' };
      var cid = s2.class_id;
      db.students = db.students.filter(function (x) { return x.id !== studentId; });
      db.status_logs = db.status_logs.filter(function (l) { return l.student_id !== studentId; });
      db.records = (db.records || []).filter(function (r) { return r.student_id !== studentId; });
      db.weeklies = (db.weeklies || []).filter(function (w) { return w.student_id !== studentId; });
      delete (db.profiles || {})[studentId];
      delete (db.handoffs || {})[studentId];
      /* 作业里把这个人从未交名单剔掉 */
      (db.homework || []).forEach(function (h) {
        h.absent = (h.absent || []).filter(function (id) { return id !== studentId; });
        if (h.reasons) delete h.reasons[studentId];
      });
      recalcClass(cid);
      save();
      return { ok: true };
    },

    /* ---------- 数据进出 ---------- */

    async exportAll() {
      ensure();
      return JSON.parse(JSON.stringify(db));
    },

    /* ---------- 备份台账 ----------
     * 数据只在老师这台电脑的浏览器里，清缓存 / 换电脑就没了。
     * 所以记一个"上次导出时间"，到点就在首页提醒她存一份。 */

    async backupStatus() {
      ensure();
      var hasData = (db.classes && db.classes.length) || (db.students && db.students.length);
      var remindDays = (db.meta && db.meta.remindDays) || 7;
      var lastAt = db.meta ? (db.meta.lastBackupAt || null) : null;
      var days = null;
      if (lastAt) days = Math.floor((Date.now() - lastAt) / 86400000);
      /* 从没备份过：等有数据满 3 天再催，别第一天就弹 */
      var need = false;
      if (hasData) {
        if (!lastAt) need = true;
        else need = days >= remindDays;
      }
      return {
        hasData: !!hasData,
        lastAt: lastAt,
        days: days,
        remindDays: remindDays,
        need: need,
        count: (db.meta && db.meta.backupCount) || 0
      };
    },

    async markBackup() {
      ensure();
      if (!db.meta) db.meta = { lastBackupAt: null, backupCount: 0 };
      db.meta.lastBackupAt = Date.now();
      db.meta.backupCount = (db.meta.backupCount || 0) + 1;
      save();
      return { ok: true, at: db.meta.lastBackupAt };
    },

    async setBackupReminder(days) {
      ensure();
      days = parseInt(days, 10);
      if (isNaN(days) || days < 1) days = 1;
      if (days > 90) days = 90;
      if (!db.meta) db.meta = { lastBackupAt: null, backupCount: 0 };
      db.meta.remindDays = days;
      save();
      return { ok: true, days: days };
    },

    /* 存不进去的时候要能让界面说出来，不然老师以为存好了 */
    async storageHealth() {
      ensure();
      return { ok: lastSaveOk, error: lastSaveError };
    },

    /* ---------- 云端账号与同步 ---------- */

    async cloudBoot() {
      ensure();
      var s = await refreshCloudState();
      if (!s) return { signedIn: false };
      var pulled = await pullFromCloud();
      return { signedIn: true, pulled: pulled };
    },

    async cloudState() {
      return {
        signedIn: cloudState.signedIn,
        user: cloudState.user,
        status: cloudState.status,
        error: cloudState.error,
        lastAt: cloudState.lastAt
      };
    },

    onCloudChange(fn) { onCloudChange = fn || null; },

    async cloudPull() { ensure(); return await pullFromCloud(); },

    async cloudPush() { ensure(); return await pushToCloud(); },

    /* 手机号验证码登录：先发码，再验码。
     * sendPhoneCode 会带回 isExistingUser（这号码注册过没有）——
     * 页面据此决定要不要让新用户顺手设置密码。 */
    async sendPhoneCode(phone) {
      if (!initCloud()) return { ok: false, error: '云服务没连上，检查网络' };
      var p = String(phone || '').trim();
      if (!/^1\d{10}$/.test(p)) return { ok: false, error: '请输入正确的 11 位手机号' };
      var sent = await cloud.auth.sendOtp({ phone: p });
      if (sent.error) return { ok: false, error: sent.error.message || '验证码没发出去，稍后再试' };
      pendingOtp = { phone: p, verificationId: sent.data.verificationId, isExistingUser: sent.data.isExistingUser };
      return { ok: true, isExistingUser: !!sent.data.isExistingUser };
    },

    /* opt.password：新用户第一次登录时顺手设置的密码。
     * SDK 的 verifyOtp 对新用户会自动走注册（建号+设密+建会话），
     * 一次调用完成「验证码 + 设密码 + 登录」。 */
    async verifyPhoneCode(code, opt) {
      if (!pendingOtp) return { ok: false, error: '请先点「获取验证码」' };
      var o = opt || {};
      var payload = {
        phone: pendingOtp.phone,
        verificationId: pendingOtp.verificationId,
        isExistingUser: pendingOtp.isExistingUser,
        token: String(code || '').trim()
      };
      if (o.password && pendingOtp.isExistingUser === false) payload.password = o.password;
      var done = await cloud.auth.verifyOtp(payload);
      if (done.error) return { ok: false, error: done.error.message || '验证码不对或已过期' };
      pendingOtp = null;
      await refreshCloudState();
      return { ok: true };
    },

    /* 忘记密码：给已注册手机号发"密码重置"用途的验证码。
     * 与登录验证码走同一个 /v1/verification 接口，但 usage=PASSWORD_RESET，
     * 后端会校验账号必须存在（没注册的号码直接报错，不会发短信）。 */
    async sendPhoneResetCode(phone) {
      var p = String(phone || '').trim();
      if (!/^1\d{10}$/.test(p)) return { ok: false, error: '请输入正确的 11 位手机号' };
      var r = await authFetch('/v1/verification', {
        phone_number: fmtCloudPhone(p), usage: 'PASSWORD_RESET', target: 'USER'
      });
      if (r.error) return { ok: false, error: cloudAuthErrMsg(r.error, '验证码没发出去，稍后再试') };
      pendingOtp = { phone: p, verificationId: r.data.verification_id, isExistingUser: true, reset: true };
      return { ok: true, isExistingUser: true };
    },

    /* 忘记密码第二步：验证码 + 新密码 → 重设密码 → 顺手用新密码登录。
     * 返回 ok:true 时会话已建立，页面直接进应用。 */
    async resetPasswordByPhone(code, password) {
      if (!pendingOtp || !pendingOtp.reset) return { ok: false, error: '请先点「获取验证码」' };
      var pwd = String(password || '');
      if (pwd.length < 8) return { ok: false, error: '密码至少 8 位' };
      var vr = await authFetch('/v1/verification/verify', {
        verification_id: pendingOtp.verificationId,
        verification_code: String(code || '').trim()
      });
      if (vr.error) return { ok: false, error: cloudAuthErrMsg(vr.error, '验证码不对或已过期') };
      var token = vr.data && vr.data.verification_token;
      if (!token) return { ok: false, error: '验证没通过，请重试' };
      var rr = await authFetch('/v1/reset', {
        phone_number: fmtCloudPhone(pendingOtp.phone),
        new_password: pwd,
        verification_token: token
      });
      if (rr.error) return { ok: false, error: cloudAuthErrMsg(rr.error, '密码重设没成功，稍后再试') };
      var phone = pendingOtp.phone;
      pendingOtp = null;
      var si = await this.signInWithPassword({ phone: phone, password: pwd });
      if (!si.ok) return { ok: true, signedIn: false, hint: '密码已重设，请用新密码登录' };
      return { ok: true, signedIn: true };
    },

    /* 手机号 + 密码登录（日常入口，不用再收验证码） */
    async signInWithPassword(o) {
      if (!initCloud()) return { ok: false, error: '云服务没连上，检查网络' };
      var oo = o || {};
      var p = String(oo.phone || '').trim();
      if (!/^1\d{10}$/.test(p)) return { ok: false, error: '请输入正确的 11 位手机号' };
      if (!oo.password) return { ok: false, error: '请输入密码' };
      /* SDK 的 signInWithPassword 认 email 或 phone 字段，不认 username ——
       * 之前传 username 导致密码登录永远报"requires exactly one of email or phone"。 */
      var r = await cloud.auth.signInWithPassword({ phone: p, password: oo.password });
      if (r.error) return { ok: false, error: r.error.message || '手机号或密码不对' };
      pendingOtp = null;
      await refreshCloudState();
      return { ok: true };
    },

    /* WorkBuddy 账号登录：返回要跳转的地址，界面负责跳 */
    async signInWithWorkBuddy() {
      if (!initCloud()) return { ok: false, error: '云服务没连上，检查网络' };
      var back = new URL(global.location.href);
      back.pathname = '/';
      ['code', 'state', 'provider'].forEach(function (k) { back.searchParams.delete(k); });
      var r = await cloud.auth.signInWithOAuth({ provider: 'workbuddy', redirectTo: back.toString() });
      if (r.error) return { ok: false, error: r.error.message || '拉起登录失败' };
      return { ok: true, url: r.data.url };
    },

    /* OAuth 回调：只有在地址栏带 code 时才处理 */
    async handleOAuthCallback() {
      if (!initCloud()) return { ok: false, none: true };
      var url = new URL(global.location.href);
      if (!url.searchParams.has('code') && !url.searchParams.has('error')) return { ok: false, none: true };
      var provider = url.searchParams.get('provider');
      var fn = (provider === 'wechat') ? cloud.auth.handleWechatWebCallback : cloud.auth.handleWorkBuddyCallback;
      if (typeof fn !== 'function') return { ok: false, error: '这个登录方式暂时不可用' };
      var r = await fn.call(cloud.auth);
      if (r.error) return { ok: false, error: r.error.message };
      if (r.data) { await refreshCloudState(); return { ok: true }; }
      return { ok: false, none: true };
    },

    async cloudSignOut() {
      if (cloud) { try { await cloud.auth.signOut(); } catch (e) { /* 登出失败也要清干净本地 */ } }
      try { global.localStorage.removeItem(STORAGE_KEY); } catch (e2) {}
      db = null;
      setCloudState({ signedIn: false, user: null, status: 'nologin', error: '', lastAt: 0 });
      return { ok: true };
    },

    async importAll(obj) {
      if (!obj || obj.version !== SCHEMA_VERSION) {
        return { ok: false, error: '这个文件的版本对不上，没法导入' };
      }
      if (!Array.isArray(obj.classes) || !Array.isArray(obj.students)) {
        return { ok: false, error: '文件内容不完整' };
      }
      db = obj;
      if (!db.pastes) db.pastes = [];
      if (!db.hwAliases) db.hwAliases = {};
      if (!db.weeklies) db.weeklies = [];
      if (!db.homework) db.homework = [];
      if (!db.profiles) db.profiles = {};
      if (!db.records) db.records = [];
      normalize();     /* 旧备份缺的字段在这里补齐 / 迁移，不然导入后要刷新一次才对 */
      save();
      return { ok: true, classes: db.classes.length, students: db.students.length };
    },

    async clearAll() {
      db = buildSeed();
      save();
      return { ok: true };
    },

    /* ---------- 作业 ---------- */

    /* 某班某天要交作业的人。市场连报的学生不在这个班上课，不算。 */
    async homeworkRoster(classId, date) {
      ensure();
      var logsByStudent = groupLogs();
      var cut = date || todayStr();
      return db.students
        .filter(function (s) {
          if (s.class_id !== classId) return false;
          if (statusAt(s, logsByStudent, cut) === 1) return false;   /* 市场连报 */
          if (s.join_date && s.join_date > cut) return false;
          return true;
        })
        .map(function (s) { return { id: s.id, name: s.name, enName: s.en_name }; });
    },

    /* 导入预览：解析 + 名字匹配，不落库 */
    async previewHomeworkImport(text, classId) {
      ensure();
      var parsed = parseHomeworkText(text);
      var matched = matchHomeworkNames(parsed, classId, db.students, db.hwAliases || {});
      var roster = await this.homeworkRoster(classId, parsed.date || todayStr());
      var inTable = {};
      matched.forEach(function (x) { if (x.studentId) inTable[x.studentId] = 1; });
      var notInTable = roster.filter(function (r) { return !inTable[r.id]; });
      var taskCount = parsed.taskCount || 0;
      return {
        date: parsed.date,
        dayNo: parsed.dayNo,
        tasks: parsed.tasks,
        taskCount: taskCount,
        entries: matched,
        ignored: parsed.ignored,
        raw: parsed.raw,
        roster: roster,
        rosterSize: roster.length,
        notInTable: notInTable,
        unmatchedCount: matched.filter(function (x) { return !x.studentId; }).length,
        doneCount: matched.filter(function (x) { return x.studentId && x.done && !x.dup; }).length,
        absentCount: matched.filter(function (x) { return x.studentId && !x.done && !x.dup; }).length,
        /* 只交了一部分的人：跟「一个都没交」分开算，方便老师催 */
        partialCount: matched.filter(function (x) {
          return x.studentId && !x.done && x.marks > 0 && !x.dup;
        }).length
      };
    },

    /* 落库：按接龙表重写这一天的未交名单，并记住昵称映射。
     * rows = [{ studentId, done, reason, tableName }] */
    async applyHomeworkImport(classId, date, rows, rawText) {
      ensure();
      db.hwAliases = db.hwAliases || {};
      db.homework = db.homework || [];

      var absent = [], reasons = {}, seen = {};
      rows.forEach(function (r) {
        if (!r.studentId || seen[r.studentId]) return;
        seen[r.studentId] = 1;
        if (r.tableName) db.hwAliases[classId + '||' + r.tableName] = r.studentId;
        /* 微信导入时把「发送者群昵称 → 学生」也记住，下次自动认 */
        if (r.senderName) {
          db.wkAliases = db.wkAliases || {};
          db.wkAliases[r.senderName] = r.studentId;
        }
        if (!r.done) {
          absent.push(r.studentId);
          var why = String(r.reason || '').trim();
          if (why) reasons[r.studentId] = why;
        }
      });

      var rec = db.homework.filter(function (x) {
        return x.class_id === classId && x.date === date;
      })[0];
      if (rec) {
        rec.absent = absent;
        rec.reasons = reasons;
        rec.source = 'import';
        rec.none = false;                    /* 真有作业导进来了，「无作业」标记自动解除 */
        rec.raw_text = String(rawText || '').slice(0, 8000);
        rec.created_at = date;
      } else {
        db.homework.push({
          id: 'h' + Date.now() + Math.floor(Math.random() * 1000),
          class_id: classId,
          date: date,
          absent: absent,
          reasons: reasons,
          source: 'import',
          raw_text: String(rawText || '').slice(0, 8000),
          created_at: date
        });
      }
      save();
      return { ok: true, absentCount: absent.length, reasonCount: Object.keys(reasons).length };
    },

    /* ---------- 本机微信微信导入 ---------- */

    /* 数一条周自评有多少个非空字段（同日多条时用来挑「最全的那条」） */
    weeklyFieldCount: function (fields) {
      return weeklyFieldCount(fields);
    },

    async wechatStatus() {
      return wxPost({ action: 'status' });
    },

    async wechatLogin() {
      return wxPost({ action: 'login' });
    },

    async wechatConversations(accountId) {
      return wxPost({ action: 'conversations', accountId: accountId });
    },

    /* 拉接龙：窗口里可能同时有好几天的表（跨天接龙），按表分组返回。
     * 每张表都算好合并预览（基线+本人转发优先）和原文，老师选定一张再导入。 */
    async wechatJielongPreview(accountId, conversation, hours, classId) {
      ensure();
      var r = await wxPost({ action: 'jielong', accountId: accountId, conversation: conversation, hours: hours });
      if (!r.ok) return r;
      var groups = groupJielongTables(r.reposts || []);
      var tables = groups.map(function (grp) {
        var merged = mergeJielongReposts(grp.reposts, classId, db.students, db.hwAliases || {}, db.wkAliases || {});
        /* 原文给老师核对：最新一条转发包含它之前所有人的状态，是最全的 */
        var raw = grp.reposts[grp.reposts.length - 1].raw || '';
        return {
          key: grp.key, dayNo: grp.dayNo, date: grp.date,
          dateCandidates: grp.dateCandidates, dateMismatch: grp.dateMismatch,
          repostCount: grp.repostCount,
          firstTimeMs: grp.firstTimeMs, lastTimeMs: grp.lastTimeMs,
          latestSenderName: grp.latestSenderName,
          preview: merged,
          raw: raw
        };
      }).filter(function (t) { return t.preview; });
      /* 兼容旧调用：preview = 最新一张表的合并结果 */
      return { ok: true, tables: tables, preview: tables.length ? tables[0].preview : null,
        totalReposts: (r.reposts || []).length, classId: classId };
    },

    mergeJielongReposts: mergeJielongReposts,
    groupJielongTables: groupJielongTables,

    /* 拉私聊周自评 + 按发送者匹配学生 → 批量预览行。
     * 传了 classId 就只匹配这个班的学生（其他班/不认识的人不算数），
     * 并把本班花名册一起返回，前端好显示「哪些人没拉到」。 */
    async wechatWeeklyPreview(accountId, hours, classId) {
      ensure();
      var r = await wxPost({ action: 'weekly', accountId: accountId, hours: hours || 72 });
      if (!r.ok) return r;
      var students = db.students.filter(function (s) {
        return !classId || classId === 'all' || s.class_id === classId;
      });
      var roster = students.map(function (s) { return { id: s.id, name: s.name, en_name: s.en_name || '' }; });
      var wkAliases = db.wkAliases || {};
      var rows = (r.weeklies || []).map(function (w) {
        var hit = null, fromAlias = false;
        /* 老师上次手动对应过的发送者直接复用（群昵称和花名册姓氏不一致时靠这个） */
        var aliasId = wkAliases[w.senderName];
        if (aliasId) {
          var st = students.filter(function (x) { return x.id === aliasId; })[0];
          if (st) hit = { student: st, ambiguous: false };
          fromAlias = !!st;
        }
        if (!hit) hit = matchSenderToStudent(w.senderName, students);
        var fields = {};
        (w.fields || []).forEach(function (f) { fields[f.key] = String(f.value || ''); });
        var d = fmtWxDate(w.timeMs);
        /* 该学生该日期库里是否已有一条（写入时会按周次规则去重/挪周），提前告诉老师 */
        var existsWeek = 0;
        if (hit && hit.student) {
          var old = db.weeklies.filter(function (x) {
            return x.student_id === hit.student.id && x.date === d;
          })[0];
          if (old) existsWeek = old.week_pinned || old.week_no || 0;
        }
        return {
          msgId: w.id, senderName: w.senderName, conversationName: w.conversationName,
          timeMs: w.timeMs, date: d,
          titleName: w.titleName, titleWeek: w.titleWeek,
          hitCount: w.hitCount, highCount: w.highCount,
          raw: String(w.raw || ''),
          fields: fields,
          fieldList: w.fields || [],
          studentId: hit && hit.student ? hit.student.id : null,
          studentName: hit && hit.student ? hit.student.name : '',
          classId: hit && hit.student ? hit.student.class_id : '',
          ambiguous: !!(hit && hit.ambiguous),
          fromAlias: fromAlias,
          taken: !!(hit && hit.student),
          existsWeek: existsWeek
        };
      });
      return { ok: true, rows: rows, roster: roster, classId: classId || 'all' };
    },

    /* 批量落库：跳过没对应上/没勾选的。去重规则分三种情况：
     * ① 同一个学生同一天发了几条（重发/补发）→ 只写字段最全的那条，打平取发得晚的；
     * ② 库里同日期已有一条，且这次没钉周次（按顺序自动排）→ 真重复，跳过；
     * ③ 库里同日期已有一条，但老师这次钉了别的周次 → 老师是想把这批归到那一周：
     *    把旧记录挪到目标周次（week_pinned），不重复插行，也不覆盖旧内容。
     * 这次手动对应过的发送者记进 wkAliases，下次自动认。 */
    async applyWeeklyBatch(rows, weekNo) {
      ensure();
      db.wkAliases = db.wkAliases || {};
      var pin = +weekNo || 0;
      var applied = [], skippedNoMatch = 0, skippedDup = 0, skippedEmpty = 0, skippedOff = 0, movedCount = 0;

      /* 先过筛选，挑出可写的行 */
      var cands = [];
      (rows || []).forEach(function (r) {
        if (!r.taken) { skippedOff += 1; return; }
        if (!r.studentId) { skippedNoMatch += 1; return; }
        if (r.senderName) db.wkAliases[r.senderName] = r.studentId;
        var f = r.fields || {};
        var hasAny = WEEKLY_FIELDS.some(function (x) { return String(f[x.key] || '').trim(); });
        if (!hasAny) { skippedEmpty += 1; return; }
        cands.push(r);
      });

      /* 同学生同日多条 → 每组挑一条最好的（字段最多，打平取发得晚的） */
      var bestIdx = {};
      (function () {
        var g = {};
        cands.forEach(function (r, i) {
          var k = r.studentId + '|' + r.date;
          var n = weeklyFieldCount(r.fields);
          if (!g[k]) { g[k] = { i: i, n: n, t: r.timeMs || 0 }; return; }
          if (n > g[k].n || (n === g[k].n && (r.timeMs || 0) >= g[k].t)) g[k] = { i: i, n: n, t: r.timeMs || 0 };
        });
        Object.keys(g).forEach(function (k) { bestIdx[g[k].i] = 1; });
      })();

      for (var i = 0; i < cands.length; i++) {
        var r = cands[i];
        if (!bestIdx[i]) { skippedDup += 1; continue; }   /* 同日另一条更全的已在批里 */
        var mine = db.weeklies.filter(function (w) { return w.student_id === r.studentId; });
        var old = mine.filter(function (w) { return w.date === r.date; })[0];
        if (old) {
          if (!pin || (old.week_pinned || old.week_no) === pin) { skippedDup += 1; continue; }
          old.week_pinned = pin;
          renumberWeeklies(r.studentId);
          movedCount += 1;
          applied.push({ studentId: r.studentId, weekNo: pin, moved: true });
          continue;
        }
        var res = await this.addWeekly(r.studentId, {
          fields: r.fields, date: r.date, rawText: String(r.raw || ''),
          weekNo: pin
        });
        if (res.ok) applied.push({ studentId: r.studentId, weekNo: res.weekNo });
      }
      return { ok: true, applied: applied, appliedCount: applied.length,
        skippedNoMatch: skippedNoMatch, skippedDup: skippedDup,
        skippedEmpty: skippedEmpty, skippedOff: skippedOff, movedCount: movedCount };
    },

    /* AI 精修：把没识别好/没对应上的行交给服务端大模型重抠一遍。
     * items=[{id,senderName,raw}]（从预览行里挑出来的），fields 用哪个 kind 就传哪套。 */
    async wechatRefine(kind, fields, items, students) {
      ensure();
      var r = await wxPost({ action: 'refine', kind: kind, fields: fields, items: items, students: students });
      return r;
    },

    /* 接龙 AI 复核：整张表原文交给模型独立重抠一遍，和本地解析对比报差异。
     * localRows=[{name,marks}]，students=本班花名册。 */
    async wechatJielongVerify(raw, localRows, students) {
      ensure();
      return wxPost({
        action: 'refine', kind: 'jielong',
        raw: String(raw || ''),
        local: (localRows || []).map(function (r) { return { name: r.name, marks: r.marks }; }),
        students: students || []
      });
    },

    /* 微信私聊联系人列表（收件箱聚合）：名字、消息数、最后联系时间。
     * 问 AI 用它把学生名字对应到微信联系人，再拿名字搜原文。仅本地版。 */
    async wechatChatContacts(accountId) {
      ensure();
      return wxPost({ action: 'chatContacts', accountId: accountId });
    },

    /* 搜聊天原文：contact（联系人/会话名模糊匹配）+ hours + keyword。仅本地版。 */
    async wechatChatSearch(accountId, opts) {
      ensure();
      var o = opts || {};
      return wxPost({
        action: 'chatSearch', accountId: accountId,
        contact: o.contact || '', keyword: o.keyword || '',
        hours: +o.hours || 168, limit: +o.limit || 80
      });
    },

    /* 已经拉到的行换一个班级重新对应（不重新拉微信，秒回）。
     * weekly/profile 两种行结构一样，通用。 */
    async wechatRematch(rows, classId) {
      ensure();
      var students = db.students.filter(function (s) {
        return !classId || classId === 'all' || s.class_id === classId;
      });
      var roster = students.map(function (s) { return { id: s.id, name: s.name, en_name: s.en_name || '' }; });
      var wkAliases = db.wkAliases || {};
      var out = (rows || []).map(function (r) {
        var hit = null, fromAlias = false;
        var aliasId = wkAliases[r.senderName];
        if (aliasId) {
          var st = students.filter(function (x) { return x.id === aliasId; })[0];
          if (st) hit = { student: st, ambiguous: false };
          fromAlias = !!st;
        }
        if (!hit) hit = matchSenderToStudent(r.senderName, students);
        r.studentId = hit && hit.student ? hit.student.id : null;
        r.studentName = hit && hit.student ? hit.student.name : '';
        r.classId = hit && hit.student ? hit.student.class_id : '';
        r.ambiguous = !!(hit && hit.ambiguous);
        r.fromAlias = fromAlias;
        r.taken = !!(hit && hit.student);
        r.existsWeek = 0;
        if (hit && hit.student) {
          var old = db.weeklies.filter(function (x) {
            return x.student_id === hit.student.id && x.date === r.date;
          })[0];
          if (old) r.existsWeek = old.week_pinned || old.week_no || 0;
        }
        return r;
      });
      return { ok: true, rows: out, roster: roster };
    },

    /* 拉私聊信息表 + 按发送者匹配学生 → 批量预览行（和周自评同一个套路）。 */
    async wechatProfilePreview(accountId, hours, classId) {
      ensure();
      var r = await wxPost({ action: 'profile', accountId: accountId, hours: hours || 168 });
      if (!r.ok) return r;
      var students = db.students.filter(function (s) {
        return !classId || classId === 'all' || s.class_id === classId;
      });
      var roster = students.map(function (s) { return { id: s.id, name: s.name, en_name: s.en_name || '' }; });
      var wkAliases = db.wkAliases || {};
      var rows = (r.profiles || []).map(function (w) {
        var hit = null, fromAlias = false;
        var aliasId = wkAliases[w.senderName];
        if (aliasId) {
          var st = students.filter(function (x) { return x.id === aliasId; })[0];
          if (st) hit = { student: st, ambiguous: false };
          fromAlias = !!st;
        }
        if (!hit) hit = matchSenderToStudent(w.senderName, students);
        var fields = {};
        (w.fields || []).forEach(function (f) { fields[f.key] = String(f.value || ''); });
        return {
          msgId: w.id, senderName: w.senderName, conversationName: w.conversationName,
          timeMs: w.timeMs, date: fmtWxDate(w.timeMs),
          hitCount: w.hitCount, highCount: w.highCount,
          raw: String(w.raw || ''),
          fields: fields,
          fieldList: w.fields || [],
          studentId: hit && hit.student ? hit.student.id : null,
          studentName: hit && hit.student ? hit.student.name : '',
          classId: hit && hit.student ? hit.student.class_id : '',
          ambiguous: !!(hit && hit.ambiguous),
          fromAlias: fromAlias,
          taken: !!(hit && hit.student)
        };
      });
      return { ok: true, rows: rows, roster: roster, classId: classId || 'all' };
    },

    /* 信息表批量落库：每个学生走 applyRecognition（默认只写空白字段，不覆盖已有的）。
     * profileExists 用于界面提示「这个学生已有信息表，本次只会补空字段」。 */
    async applyProfileBatch(rows) {
      ensure();
      var applied = [], skippedNoMatch = 0, skippedEmpty = 0, skippedOff = 0;
      for (var i = 0; i < (rows || []).length; i++) {
        var r = rows[i];
        if (!r.taken) { skippedOff += 1; continue; }
        if (!r.studentId) { skippedNoMatch += 1; continue; }
        if (r.senderName) { db.wkAliases = db.wkAliases || {}; db.wkAliases[r.senderName] = r.studentId; }
        var hasAny = Object.keys(r.fields || {}).some(function (k) { return String(r.fields[k] || '').trim(); });
        if (!hasAny) { skippedEmpty += 1; continue; }
        var res = await this.applyRecognition(r.studentId, r.fields, { rawText: String(r.raw || '') });
        if (res.ok) applied.push({ studentId: r.studentId, written: res.written.length, skipped: res.skipped.length });
        else skippedEmpty += 1;
      }
      return { ok: true, applied: applied, appliedCount: applied.length,
        skippedNoMatch: skippedNoMatch, skippedEmpty: skippedEmpty, skippedOff: skippedOff };
    },

    /* 导入后补写/修改某人的未交原因 */
    async setHomeworkReason(classId, date, studentId, reason) {      ensure();
      var rec = (db.homework || []).filter(function (x) {
        return x.class_id === classId && x.date === date;
      })[0];
      if (!rec) return { ok: false, error: '这天还没有记录' };
      rec.reasons = rec.reasons || {};
      var v = String(reason || '').trim();
      if (v) rec.reasons[studentId] = v; else delete rec.reasons[studentId];
      save();
      return { ok: true };
    },

    async getHomeworkDay(classId, date) {
      ensure();
      var rec = (db.homework || []).filter(function (x) {
        return x.class_id === classId && x.date === date;
      })[0];
      var roster = await this.homeworkRoster(classId, date);
      var absentSet = {};
      if (rec) rec.absent.forEach(function (id) { absentSet[id] = 1; });
      var reasonMap = (rec && rec.reasons) ? rec.reasons : {};
      return {
        classId: classId,
        date: date,
        exists: !!rec,
        none: !!(rec && rec.none),          /* 老师标记「这天没作业」 */
        total: roster.length,
        absentCount: rec ? rec.absent.length : 0,
        /* 没录入时界面默认全员已交（格子全绿），数字要跟着一致，
         * 否则会出现"格子全绿、却写着已交 0 人" */
        submitted: rec ? Math.max(0, roster.length - rec.absent.length) : roster.length,
        fromImport: !!(rec && rec.source === 'import'),
        students: roster.map(function (s) {
          return {
            id: s.id, name: s.name, enName: s.enName,
            absent: !!absentSet[s.id],
            reason: reasonMap[s.id] || ''
          };
        })
      };
    },

    /* 保存某天。absentIds 为空数组也算"录过了，全员已交"，跟"没录"是两件事。
     * 老师开始正常录入（点格子/导入）就自动解除「无作业」标记。 */
    async saveHomeworkDay(classId, date, absentIds) {
      ensure();
      db.homework = db.homework || [];
      var roster = await this.homeworkRoster(classId, date);
      var valid = {};
      roster.forEach(function (s) { valid[s.id] = 1; });
      var clean = (absentIds || []).filter(function (id) { return valid[id]; });

      var rec = db.homework.filter(function (x) {
        return x.class_id === classId && x.date === date;
      })[0];
      if (rec) {
        rec.absent = clean;
        rec.none = false;
        rec.created_at = date;
      } else {
        db.homework.push({
          id: 'h' + Date.now(),
          class_id: classId,
          date: date,
          absent: clean,
          created_at: date
        });
      }
      save();
      return { ok: true, absentCount: clean.length };
    },

    /* 标记/取消「这天没作业」。标记后这天不算进完成率的应完成人次，
     * 也不会再出现在「未录入」提醒里。 */
    async setHomeworkNone(classId, date, on) {
      ensure();
      db.homework = db.homework || [];
      var rec = db.homework.filter(function (x) {
        return x.class_id === classId && x.date === date;
      })[0];
      if (on) {
        if (rec) {
          rec.none = true;
          rec.absent = [];
          rec.reasons = {};
        } else {
          db.homework.push({
            id: 'h' + Date.now(),
            class_id: classId,
            date: date,
            absent: [],
            none: true,
            created_at: date
          });
        }
      } else if (rec) {
        delete rec.none;
      }
      save();
      return { ok: true, none: !!on };
    },

    /* 删掉某天的记录（录错了想撤销） */
    async clearHomeworkDay(classId, date) {
      ensure();
      var i = -1;
      (db.homework || []).forEach(function (x, k) {
        if (x.class_id === classId && x.date === date) i = k;
      });
      if (i >= 0) { db.homework.splice(i, 1); save(); }
      return { ok: true };
    },

    /* 一周汇总。应完成人次只乘「真正录过的天数」——
     * 漏录的那几天不能当成全员已交，否则完成率会虚高到 100%。
     * 老师标记「无作业」的天：显示出来但**不计入应完成人次**（那天没人需要交）。 */
    async getHomeworkWeek(classId, ws) {
      ensure();
      var start = ws || weekStart(todayStr());
      var roster = await this.homeworkRoster(classId, addDays(start, 4));
      var cls = db.classes.filter(function (c) { return c.id === classId; })[0];
      var today = todayStr();

      var days = [], missing = [], recordedDays = 0, noneDays = 0;
      /* 这个班是每天打卡（含周末），所以按整周 7 天算。 */
      for (var i = 0; i < 7; i++) {
        var d = addDays(start, i);
        if (d > today) continue;                     /* 未来不算 */
        var rec = (db.homework || []).filter(function (x) {
          return x.class_id === classId && x.date === d;
        })[0];
        /* 开班前的空白天不算，但**有记录的日期一定要显示** ——
         * 老师手动补录 / 导入的开班前作业，不能因为开班日期设在后面就凭空消失。 */
        if (!rec && cls && d < cls.open_date) continue;
        if (rec && rec.none) {
          noneDays += 1;
          days.push({ date: d, recorded: true, none: true, absentCount: 0 });
        } else if (rec) {
          recordedDays += 1;
          days.push({ date: d, recorded: true, none: false, absentCount: rec.absent.length });
        } else {
          missing.push(d);
          days.push({ date: d, recorded: false, none: false, absentCount: 0 });
        }
      }

      var absentByStudent = {}, reasonByStudent = {};
      roster.forEach(function (s) { absentByStudent[s.id] = []; reasonByStudent[s.id] = []; });
      days.forEach(function (day) {
        if (!day.recorded || day.none) return;
        var rec = db.homework.filter(function (x) {
          return x.class_id === classId && x.date === day.date;
        })[0];
        (rec.absent || []).forEach(function (id) {
          if (absentByStudent[id]) absentByStudent[id].push(day.date);
          var why = rec.reasons && rec.reasons[id];
          if (why) reasonByStudent[id].push({ date: day.date, reason: why });
        });
      });

      var total = recordedDays * roster.length;
      var absentTotal = 0;
      roster.forEach(function (s) { absentTotal += absentByStudent[s.id].length; });

      return {
        classId: classId,
        className: cls ? cls.name : '',
        weekStart: start,
        weekEnd: addDays(start, 6),
        days: days,
        recordedDays: recordedDays,
        noneDays: noneDays,
        missingDays: missing,
        total: total,
        done: Math.max(0, total - absentTotal),
        rate: total ? (total - absentTotal) / total : null,
        perStudent: roster.map(function (s) {
          var miss = absentByStudent[s.id];
          return {
            id: s.id, name: s.name, enName: s.enName,
            absentDays: miss,
            reasons: reasonByStudent[s.id],
            expected: recordedDays,
            done: recordedDays - miss.length,
            rate: recordedDays ? (recordedDays - miss.length) / recordedDays : null
          };
        }).sort(function (a, b) {
          if (a.rate !== b.rate) return a.rate - b.rate;
          return a.name < b.name ? -1 : 1;
        })
      };
    },

    /* 单人最近 N 周完成率，给档案页「作业表现」用（FR-W-11，弱化展示） */
    async getStudentHomework(studentId, weeks) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return { weeks: [], rate: null };
      var n = weeks || 4;
      var out = [];
      var start = weekStart(todayStr());
      for (var i = n - 1; i >= 0; i--) {
        var ws = addDays(start, -7 * i);
        var wk = await this.getHomeworkWeek(s.class_id, ws);
        var me = wk.perStudent.filter(function (p) { return p.id === studentId; })[0];
        out.push({
          weekStart: ws,
          weekEnd: addDays(ws, 6),
          expected: me ? me.expected : 0,
          done: me ? me.done : 0,
          rate: me ? me.rate : null,
          absentDays: me ? me.absentDays : []
        });
      }
      var tot = 0, don = 0;
      out.forEach(function (w) { tot += w.expected; don += w.done; });
      return { weeks: out, rate: tot ? don / tot : null, total: tot, done: don };
    },

    /* ---------- 学生总表（跨班） ---------- */
    /* 可选：全局搜索。只搜可公开字段，心理疾病刻意不进索引（FR-7.4） */
    async listAllStudents() {
      ensure();
      var logsByStudent = groupLogs();
      var weeklies = db.weeklies || [];
      var recs = db.records || [];
      var out = [];
      db.students.forEach(function (s) {
        var st = statusAt(s, logsByStudent, todayStr());
        var info = STATUS_BY_ID[st];
        var cls = db.classes.filter(function (x) { return x.id === s.class_id; })[0];
        var rev = db.classes.filter(function (x) { return x.id === s.revenue_class_id; })[0];
        var mine = weeklies.filter(function (w) { return w.student_id === s.id; });
        var myRecs = recs.filter(function (r) { return r.student_id === s.id; });
        var lastRec = myRecs.map(function (r) { return r.date; }).sort().pop() || '';
        var lastWk = mine.map(function (w) { return w.date; }).sort().pop() || '';

        /* 资料完整度：只算 19 个常规字段。
         * 心理疾病那个字段刻意不计入 —— 否则界面会变成"去问学生有没有抑郁症"的催办单。 */
        var pf = db.profiles[s.id] || {};
        var filler = 0;
        PROFILE_FIELDS.forEach(function (f) {
          if (f.key === 'mental_health') return;
          var v = f.key === 'name_cn' ? s.name : (f.key === 'name_en' ? s.en_name : pf[f.key]);
          if (v !== undefined && v !== null && String(v).trim() !== '') filler += 1;
        });

        out.push({
          id: s.id, name: s.name, enName: s.en_name,
          classId: s.class_id,
          className: cls ? cls.name : '',
          revenueClassName: rev ? rev.name : '',
          crossClass: s.class_id !== s.revenue_class_id,
          enrollLevel: s.enroll_level,
          statusId: st, statusName: info.name, statusKey: info.key,
          weeklyCount: mine.length,
          recordCount: myRecs.length,
          filled: filler,
          filledTotal: 19,
          lastRecordDate: lastRec > lastWk ? lastRec : lastWk,
          note: s.note || ''
        });
      });
      out.sort(function (a, b) {
        if (a.classId !== b.classId) return a.classId < b.classId ? -1 : 1;
        if (a.statusId !== b.statusId) return a.statusId - b.statusId;
        return a.name < b.name ? -1 : 1;
      });
      return out;
    },

    /* 全局搜索：学生字段 + 周自评 9 项 + 录音/聊天标题正文。
     * 心理疾病字段不在索引里 —— 搜「抑郁」必须命中 0 个学生。 */
    async searchAll(keyword) {
      ensure();
      var q = String(keyword || '').trim().toLowerCase();
      if (!q) return { q: '', students: [], weeklies: [], records: [] };

      var SEARCHABLE = ['school', 'major', 'grade', 'hometown', 'dream', 'why_oral',
                        'self_problem', 'breakthrough', 'stage2_expect', 'proudest',
                        'idol', 'english_history', 'college_plan'];
      /* 刻意排除：mental_health（心理疾病） */

      function hit(text) {
        return String(text || '').toLowerCase().indexOf(q) >= 0;
      }
      function snippet(text) {
        var t = String(text || '');
        var i = t.toLowerCase().indexOf(q);
        if (i < 0) return t.slice(0, 40);
        var a = Math.max(0, i - 18), b = Math.min(t.length, i + q.length + 26);
        return (a > 0 ? '…' : '') + t.slice(a, b) + (b < t.length ? '…' : '');
      }
      function who(id) {
        var s = db.students.filter(function (x) { return x.id === id; })[0];
        return s ? { id: s.id, name: s.name, enName: s.en_name } : { id: id, name: '?', enName: '' };
      }

      var stuRes = [], wkRes = [], recRes = [];

      db.students.forEach(function (s) {
        var pf = db.profiles[s.id] || {};
        var fields = [];
        if (hit(s.name)) fields.push('姓名');
        if (hit(s.en_name)) fields.push('英文名');
        SEARCHABLE.forEach(function (k) {
          if (hit(pf[k])) fields.push((PROFILE_FIELDS.filter(function (f) { return f.key === k; })[0] || {}).label || k);
        });
        if (fields.length) {
          var cls = db.classes.filter(function (x) { return x.id === s.class_id; })[0];
          stuRes.push({
            id: s.id, name: s.name, enName: s.en_name,
            className: cls ? cls.name : '',
            statusId: s.current_status,
            statusName: STATUS_BY_ID[s.current_status].name,
            matched: fields.slice(0, 4)
          });
        }
      });

      (db.weeklies || []).forEach(function (w) {
        WEEKLY_FIELDS.forEach(function (f) {
          if (!hit(w.fields[f.key])) return;
          wkRes.push({
            id: w.id, studentId: w.student_id, who: who(w.student_id),
            date: w.date, weekNo: w.week_no,
            field: f.label, snippet: snippet(w.fields[f.key])
          });
        });
      });

      (db.records || []).forEach(function (r) {
        if (!hit(r.title) && !hit(r.body)) return;
        recRes.push({
          id: r.id, studentId: r.student_id, who: who(r.student_id),
          type: r.type, typeName: (RECORD_TYPES.filter(function (t) { return t.key === r.type; })[0] || {}).name || r.type,
          date: r.date, title: r.title,
          hitIn: hit(r.title) ? '标题' : '正文',
          snippet: snippet(hit(r.title) ? r.title : r.body)
        });
      });

      return { q: q, students: stuRes, weeklies: wkRes, records: recRes };
    },

    async hasStudent(id) {
      ensure();
      return db.students.some(function (s) { return s.id === id; });
    },

    async exportJSON() {
      ensure();
      return JSON.stringify(db, null, 2);
    },

    async reset() {
      db = buildSeed();
      save();
      return true;
    },

    async stats() {
      ensure();
      return {
        classes: db.classes.length,
        students: db.students.length,
        logs: db.status_logs.length
      };
    }
  };

  global.CiciDB = DB;

})(window);
