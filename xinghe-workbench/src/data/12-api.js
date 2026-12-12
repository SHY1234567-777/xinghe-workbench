  /* ================= 待办 · 对外形状与状态同步 =================
   * 2026-11-13：待办从 8 字段的「小本子」扩成 23 字段。
   * 为了不让老代码全部改一遍，老字段（date/time/text/done/ref/sort）保持原名，
   * 新字段加在后面，并且 done 与 status 永远同步 —— 只认 done 的地方照常工作。 */

  var TASK_STATUSES = ['pending_followup', 'in_progress', 'pending_review', 'completed', 'skipped'];

  /* 班级规划事项形状归一（2026-11-27）。
   * 字段开放：{id, kind, name, start, end, done, note}。
   * kind: consult=跨天区间（要 end）/ todo=单日（只用 start）。 */
  function normalizePlanItems(list) {
    if (!Array.isArray(list)) return [];
    return list.map(function (it) {
      var x = it || {};
      var kind = (x.kind === 'consult') ? 'consult' : 'todo';
      var start = /^\d{4}-\d{2}-\d{2}$/.test(String(x.start || '')) ? String(x.start) : '';
      var end = (kind === 'consult' && /^\d{4}-\d{2}-\d{2}$/.test(String(x.end || ''))) ? String(x.end) : '';
      if (kind === 'consult' && !end && start) end = start;
      return {
        id: String(x.id || ('it' + Date.now() + Math.floor(Math.random() * 10000))),
        kind: kind,
        name: String(x.name || '未命名事项').slice(0, 24),
        start: start,
        end: end,
        done: x.done === true,
        note: String(x.note || '')
      };
    });
  }

  function taskStatus(status) {
    var aliases = { todo: 'pending_followup', doing: 'in_progress', review: 'pending_review', done: 'completed' };
    return Object.prototype.hasOwnProperty.call(aliases, status) ? aliases[status] : status;
  }

  /* 课表归一（2026-12-08）：把任何形态的 cls.schedule 统一成「规则数组」。
   * 老数据是单对象 {days,time,duration}，新数据是 [{days,time,duration}, ...]。
   * 读取方永远调用它，就不用到处判断 Array.isArray。 */
  function normSchedule(sc) {
    if (!sc) return [];
    if (Array.isArray(sc)) return sc;
    /* 单对象：老数据，包成一条规则 */
    var days = (sc.days || []).map(function (n) { return parseInt(n, 10); })
      .filter(function (n) { return n >= 1 && n <= 7; });
    if (!days.length) return [];
    var dur = parseInt(sc.duration, 10);
    if (!dur || dur < 30 || dur > 360) dur = 120;
    return [{ days: days, time: String(sc.time || '19:00'), duration: dur }];
  }

  /* 排课规则的稳定指纹（2026-12-08）：用来把「单次覆盖」挂到具体某条规则上。
   * 同一天同一时间同时长 = 同一条规则，改规则时间/天数后指纹会变（覆盖随之失效，符合直觉）。
   * 分隔符用 @：days 是数字、time 是 HH:MM、duration 是数字，都不会含 @，
   * 避免和 data-lessonedit 属性里的 | 分隔符冲突。 */
  function ruleFingerprint(r) {
    return ((r.days || []).slice().sort(function (a, b) { return a - b; }).join(',') +
      '@' + (r.time || '') + '@' + (parseInt(r.duration, 10) || 120));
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
  /* 微信数据只存在老师自己那台电脑上，所以地址分两种：
   * - 页面就在本机（localhost / file://）：同源，直接找本机服务
   * - 页面在服务器：跨域找她本机的「小助手」（127.0.0.1:8848）。
   *   https 页面访问 http://127.0.0.1 不算混合内容 —— 浏览器把 localhost 当可信源，
   *   所以这条路在多老师部署下是通的。前提是老师电脑上装了本地助手。 */
  function isLocalHost() {
    if (typeof location === 'undefined') return false;
    var h = location.hostname;
    return h === '127.0.0.1' || h === 'localhost' || location.protocol === 'file:';
  }
  /* 微信数据永远只能来自老师自己那台电脑，所以一律打本机小助手 8848。
   * 不再区分「页面在哪」—— 容器部署也好、服务器部署也好，路径都一样，
   * 少一条分支就少一类「为什么本机能用、别人不能用」的怪问题。 */
  var WX_ENDPOINT = 'http://127.0.0.1:8848/api/wechat';

  /* 模板解读端点：和 /api/wechat 同 server、同 token，只是路径不同。 */
  var TMPL_ENDPOINT = (function () {
    if (typeof location === 'undefined') return 'http://127.0.0.1:8848/api/template/parse';
    if (location.protocol === 'file:') return 'http://127.0.0.1:8848/api/template/parse';
    return 'api/template/parse';   /* 纯 AI，服务端就能做，不需要本机微信 */
  })();

  /* 微信拉取靠老师电脑上的「本地小助手」（见 local-agent）。
   * 以前这里按域名直接禁用，多老师部署下等于把功能砍掉；
   * 现在一律允许尝试，连不上再给「装/启动小助手」的提示。 */
  var WX_LOCAL = true;

  async function wxPost(body) {
    var sc = wxShareCode();
    /* refine 是「把原文交给模型精修」，不需要本机微信数据，走服务器更稳；
     * 其余动作都要读老师电脑上的微信，必须打到本地小助手。 */
    var base = (String((body && body.action) || '') === 'refine') ? 'api/wechat' : WX_ENDPOINT;
    var url = base + (sc ? ((base.indexOf('?') >= 0 ? '&' : '?') +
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
      /* 桥接层把失败装进 { ok:false, error:{code,message} }，而各弹层只读顶层 message。
       * 不提升的话老师只看到「拉取失败」四个字，真实原因全被吞掉（2026-12-11）。 */
      if (j.ok === false && !j.message && j.error && j.error.message) {
        j.message = '[' + (j.error.code || 'Error') + '] ' + j.error.message;
      }
      return j;
    } catch (e) {
      return { ok: false, code: 'Network', message: '连不上本地小助手（' + String(e && e.message || e) +
        '）。请在你自己的电脑上双击「启动本地助手.bat」，然后再试一次。' };
    }
  }

  /* 备注和微信昵称通常会在真名前后加描述，名册也可能只录了简称。
   * 先认精确姓名，再按包含关系认简称/全名。 */
  function matchSenderToStudent(senderName, mine) {
    var name = String(senderName || '').trim();
    if (!name) return null;
    var compact = compactStudentMatchName(name);
    var exactHits = mine.filter(function (s) {
      return compact && (compactStudentMatchName(s.name) === compact ||
        (compactStudentMatchName(s.en_name).length >= 3 && compactStudentMatchName(s.en_name) === compact));
    });
    var hits = exactHits.length ? exactHits : mine.filter(function (s) {
      var cn = compactStudentMatchName(s.name);
      var en = compactStudentMatchName(s.en_name);
      return (cn && compact.indexOf(cn) >= 0) || (en.length >= 3 && compact.indexOf(en) >= 0);
    });
    if (!hits.length) return null;
    if (hits.length > 1 && !exactHits.length) {
      var score = function (s) {
        return Math.max(compactStudentMatchName(s.name).length, compactStudentMatchName(s.en_name).length);
      };
      hits = hits.slice().sort(function (a, b) { return score(b) - score(a); });
      if (score(hits[0]) === score(hits[1])) return { student: null, ambiguous: true, candidates: hits };
    }
    if (hits.length > 1 && exactHits.length) return { student: null, ambiguous: true, candidates: hits };
    return { student: hits[0], ambiguous: false };
  }

  /* 私聊表单可能把真实姓名写在正文标题/姓名字段里，微信备注则来自会话联系人。
   * 先用表单里的自报姓名，再用备注和会话名兜底。忽略空格和标点，兼容「张 小明」「张小明同学」等写法。 */
  function matchWechatSubmissionToStudent(row, mine) {
    var fields = row.fields || {};
    var candidates = [fields.name_cn, row.titleName, row.senderName, row.conversationName];
    var ambiguous = null;
    for (var i = 0; i < candidates.length; i++) {
      var raw = String(candidates[i] || '').trim();
      if (!raw) continue;
      var hit = matchSenderToStudent(raw, mine);
      if (hit && hit.student) return hit;
      if (hit && hit.ambiguous) ambiguous = hit;
    }
    return ambiguous;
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
      .filter(function (s) { return !s.market_joint; })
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

  /* ================= 跨表自动补全 =================
   * 把学生的四张表打包给 11b-autofill.js 的识别函数。
   * profile 是「界面看到的那份」：name_cn / name_en 来自主表，其余来自 profiles。 */
  function autoFillBundle(s) {
    var pf = db.profiles[s.id] || {};
    var profile = {};
    PROFILE_FIELDS.forEach(function (f) {
      if (f.key === 'name_cn') profile[f.key] = s.name;
      else if (f.key === 'name_en') profile[f.key] = s.en_name;
      else profile[f.key] = (pf[f.key] === undefined ? '' : pf[f.key]);
    });
    var cls = db.classes.filter(function (c) { return c.id === s.class_id; })[0];
    return {
      student: { id: s.id, name: s.name, enName: s.en_name, className: cls ? cls.name : '' },
      profile: profile,
      records: (db.records || []).filter(function (r) { return r.student_id === s.id; }),
      weeklies: (db.weeklies || []).filter(function (w) { return w.student_id === s.id; }),
      handoff: buildHandoff(s.id)
    };
  }

  /* ================= 问卷收集 · 辅助 =================
   * 三份数据分工：
   *   db.forms            问卷定义（随主数据同步）
   *   db.formEntries[id]  学生提交的本地缓存（统计只读它，离线可用）
   *   云表 form_publish   学生端读题目用（匿名只读、只开放 open 状态）
   *   云表 form_submissions 收件箱（匿名只写，老师拉回后标记 pulled） */

  var FORM_PUBLIC_TABLE = 'form_publish';
  var FORM_INBOX_TABLE = 'form_submissions';

  /* 口令字母表去掉 I O 0 1（手抄易混），12 位随机 */
  function formToken() {
    var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var s = '';
    for (var i = 0; i < 12; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
    return s;
  }

  function formOut(f) {
    return {
      id: f.id, title: f.title || '', note: f.note || '',
      classes: (f.classes || []).slice(),
      audience: f.audience || 'all',
      token: f.token || '',
      status: f.status || 'draft',
      fields: (f.fields || []).map(function (x) {
        return {
          id: x.id, type: x.type, label: x.label || '',
          required: !!x.required, hint: x.hint || '',
          options: (x.options || []).slice()
        };
      }),
      createdAt: f.created_at || '', updatedAt: f.updated_at || ''
    };
  }

  /* 这份问卷「应该填」的人。audience：
   *   all      目标班全部在读（退款的人不算）
   *   enrolled 只算报名中的（三咨·单报 / 三咨·连报 / 市场连报标记）——升学时间统计用这个 */
  function formExpectStudents(f) {
    var cids = f.classes || [];
    var aud = f.audience || 'all';
    return db.students.filter(function (s) {
      if (cids.indexOf(s.class_id) < 0) return false;
      var cur = stageIdOf(s.current_status === undefined || s.current_status === null ? s.initial_status : s.current_status);
      if (aud === 'enrolled') return cur === 3 || cur === 2 || !!s.market_joint;
      return cur !== 11;
    });
  }

  function entryKeyOf(classId, name) {
    return String(classId || '') + '||' + String(name || '').trim();
  }

  /* 学生端提交的答案要收敛成 [{fieldId, value}]，value 是字符串或字符串数组 */
  function formAnswersIn(list) {
    var out = [];
    (Array.isArray(list) ? list : []).slice(0, 60).forEach(function (a) {
      if (!a || !a.fieldId) return;
      var v = a.value;
      if (Array.isArray(v)) v = v.map(function (x) { return String(x == null ? '' : x).slice(0, 200); }).slice(0, 30);
      else v = String(v == null ? '' : v).slice(0, 1000);
      out.push({ fieldId: String(a.fieldId).slice(0, 60), value: v });
    });
    return out;
  }

  /* ================= 已报级别：跨表读取（2026-12-10） =================
   * 学生身上存 enroll_levels（数组，是唯一事实来源），enroll_level 只当展示文案。
   * 老数据 / 手机 App 来的学生可能只有 status 或老文案，读取时按下面顺序兜底：
   *   1) 有 enroll_levels 数组（哪怕是空数组）→ 直接用
   *   2) 当前状态是单报/连报 → 由状态 + 班级级别反推
   *   3) 老文案（星一 / 双连报 / 三连报）→ 映射
   * 只在读的时候兜底，不偷偷写库；回填交给 normalize 的迁移。 */
  function classStarOf(s) {
    var cls = s && db.classes ? db.classes.filter(function (x) { return x.id === s.class_id; })[0] : null;
    if (!cls) return -1;
    var byLevel = classStarIndex(cls.level);
    return byLevel >= 0 ? byLevel : classStarIndex(cls.name);
  }

  function levelsOfStudent(s, cls) {
    if (!s) return [];
    if (Array.isArray(s.enroll_levels)) return normalizeEnrollLevels(s.enroll_levels);
    var star = cls ? (classStarIndex(cls.level) >= 0 ? classStarIndex(cls.level) : classStarIndex(cls.name)) : classStarOf(s);
    var st = stageIdOf(s.current_status === undefined || s.current_status === null ? s.initial_status : s.current_status);
    if (st === 3 || st === 2) return levelsFromStatus(st, star);
    return levelsFromLegacyLabel(s.enroll_level);
  }

  /* 保存原始资料后排队补全。每个学生串行核验，写入前重新扫描，
   * 防止核验期间资料被修改后仍写入旧候选。映射与置信度沿用原规则。 */
  var autoFillVerifier = null;
  var autoFillObserver = null;
  var autoFillQueues = {};

  function queueStudentAutoFill(studentId) {
    ensure();
    var ownerDb = db;
    var previous = autoFillQueues[studentId] || Promise.resolve();
    var pending = previous.then(async function () {
      if (db !== ownerDb) return { ok: true, count: 0 };
      var scan = await DB.scanAutoFill(studentId);
      var items = scan.items.filter(function (it) { return it.confidence !== 'low'; });
      if (!items.length) return { ok: true, count: 0 };
      if (autoFillObserver) autoFillObserver({ studentId: studentId, busy: true });
      var check = autoFillVerifier ? await autoFillVerifier(items, scan.evidence) : { ok: false };
      if (db !== ownerDb) return { ok: true, count: 0 };
      var accepted = check.ok
        ? check.kept.map(function (index) { return items[index]; })
        : items.filter(function (it) { return it.confidence === 'high'; });
      var current = await DB.scanAutoFill(studentId);
      accepted = accepted.filter(function (it) {
        return current.evidence === scan.evidence && current.items.some(function (now) {
          return now.key === it.key && now.value === it.value && now.source === it.source &&
            now.confidence === it.confidence;
        });
      });
      var result = await DB.applyAutoFill(studentId, accepted);
      result.studentId = studentId;
      result.fallback = !check.ok;
      if (autoFillObserver) autoFillObserver(result);
      return result;
    }).catch(function () {
      var result = { ok: false, studentId: studentId, count: 0 };
      if (autoFillObserver) autoFillObserver(result);
      return result;
    });
    autoFillQueues[studentId] = pending;
    pending.then(function () {
      if (autoFillQueues[studentId] === pending) delete autoFillQueues[studentId];
    });
    return pending;
  }

  /* ================= 对外 API ================= */
  var DB = {
    configureAutoFill(options) {
      autoFillVerifier = options.verify;
      autoFillObserver = options.onResult;
    },

    autoFillStudent(studentId) {
      return queueStudentAutoFill(studentId);
    },
    STATUSES: STATUSES,
    FLAGS: FLAGS,
    NEW2_STARS: NEW2_STARS,
    CAMPUSES: CAMPUSES,
    new2Of: new2Of,
    new2Label: new2Label,
    STAGE_GROUPS: STAGE_GROUPS,
    STAR_LEVELS: STAR_LEVELS,
    CONSULT3_OPTIONS: CONSULT3_OPTIONS,
    normalizeConsult3: normalizeConsult3,
    consult3Stage: consult3Stage,
    promotionOutcome: promotionOutcome,
    promotionMetricsOf: promotionMetricsOf,
    promotionLevel: promotionLevel,
    classStarIndex: classStarIndex,
    normalizeEnrollLevels: normalizeEnrollLevels,
    levelsFromStatus: levelsFromStatus,
    levelsFromLegacyLabel: levelsFromLegacyLabel,
    enrollLevelsLabel: enrollLevelsLabel,
    enrollKindOf: enrollKindOf,
    enrollKindLabel: enrollKindLabel,
    CLASS_PLAN_PRESETS: CLASS_PLAN_PRESETS,
    today: todayStr,
    monthEnd: monthEnd,
    addDays: addDays,
    weekday: weekday,
    weekStart: weekStart,
    lessonAdvanceByWeek: lessonAdvanceByWeek,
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
    stageOf: stageOf,
    stageIdOf: stageIdOf,
    isStageId: isStageId,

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
      if (key === 'teacherName') hoSyncSoon();
      return true;
    },

    async getCampus() {
      ensure();
      return String((db.settings && db.settings.campus) || '');
    },

    async setCampus(value) {
      ensure();
      var c = String(value || '').trim().slice(0, 40);
      db.settings.campus = c;
      save();
      hoSyncSoon();
      return c;
    },

    /* ---------------- 学生交接（多老师 / 多校区） ----------------
     * 目录与交接单都在云端共享表里；这里只做本账号内的写入。 */

    async syncDirectory() { return await hoSyncDirectory(); },

    /* 校区候选：所有人可读，管理员可增删。后端 RLS 会再挡一次。 */
    async isAdmin() { return await hoIsAdmin(); },
    async listCampusOptions() { return await hoListCampuses(); },
    async addCampusOption(name) { return await hoAddCampus(name); },
    async removeCampusOption(name) { return await hoRemoveCampus(name); },

    /* 受控校区列表（2026-12-06 起）：从后端 /api/campus-list 读，
     * 管理员在 PK 配置页维护，老师设置校区只能从这里选。 */
    async listManagedCampuses() {
      try {
        var r = await fetch('/api/campus-list', { credentials: 'same-origin' });
        var j = await r.json();
        if (j && j.ok) return { ok: true, items: j.items || [] };
        return { ok: false, error: j && j.error };
      } catch (e) {
        return { ok: false, error: '读不到校区列表' };
      }
    },

    /* 我的校区排名（2026-12-06）：只返回自己的名次和校区人数，不泄露他人。 */
    async getMyRank(opts) {
      try {
        var o = opts || {};
        var query = new URLSearchParams();
        if (o.period) query.set('period', o.period);
        if (o.month) query.set('month', o.month);
        var suffix = query.toString();
        var r = await fetch('/api/my/rank' + (suffix ? '?' + suffix : ''), { credentials: 'same-origin' });
        var j = await r.json();
        return (j && j.ok) ? j : { ok: false };
      } catch (e) {
        return { ok: false };
      }
    },

    /* 本地快照 / 本地落库。界面不用，给离线测试用。 */
    buildHandoffPayload: function (studentId) { ensure(); return hoPayload(studentId, todayStr()); },
    applyHandoffLocal: function (row) { return hoApplyLocal(row); },

    async listHandoffTeachers(campus) { return await hoListTeachers(campus); },

    async listHandoffClasses(teacherUid) { return await hoListClasses(teacherUid); },

    /* 一次性把选中的学生转交到目标老师的班。
     * 源学生不删除，只打「已转出 + 结课去向」标记，原班统计分母不变。 */
    async sendHandoff(opts) {
      ensure();
      var o = opts || {};
      var sids = Array.isArray(o.studentIds) ? o.studentIds.slice() : [];
      if (!sids.length) return { ok: false, error: '先选学生' };
      var to = o.to || {};
      var toUid = String(to.uid || '');
      var toClassId = String(to.classId || '');
      if (!toUid || !toClassId) return { ok: false, error: '先选目标老师和班级' };

      var sess = await hoSession();
      if (!sess || !sess.user) return { ok: false, error: '还没登录' };
      var uid = String(sess.user.id || '');
      var fromName = String((db.settings && db.settings.teacherName) || sess.user.name || '').slice(0, 30);
      var fromCampus = String((db.settings && db.settings.campus) || '').slice(0, 40);
      var fromClassId = String(o.fromClassId || '');
      var fromCls = (db.classes || []).filter(function (c) { return c.id === fromClassId; })[0];
      if (!fromCls) {
        var firstStu = (db.students || []).filter(function (x) { return x.id === sids[0]; })[0];
        fromCls = firstStu ? (db.classes || []).filter(function (c) { return c.id === firstStu.class_id; })[0] : null;
      }
      if (!fromCls) return { ok: false, error: '找不到来源班级' };

      var at = todayStr();
      var sent = [], failed = [];
      fromCls.transfers_out = fromCls.transfers_out || [];

      for (var i = 0; i < sids.length; i++) {
        var sid = sids[i];
        var st = (db.students || []).filter(function (x) { return x.id === sid; })[0];
        if (!st) { failed.push({ id: sid, name: sid, error: '学生不存在' }); continue; }
        if (st.transferred_out) { failed.push({ id: sid, name: st.name, error: '已经转出过了' }); continue; }
        var payload = hoPayload(sid, at);
        if (!payload) { failed.push({ id: sid, name: st.name, error: '读不到档案' }); continue; }
        var tid = 'ho' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
        var row = {
          transfer_id: tid,
          from_teacher: fromName,
          from_campus: fromCampus,
          from_class_id: String(fromCls.id || ''),
          from_class_name: String(fromCls.name || ''),
          to_uid: toUid,
          to_teacher: String(to.teacher || '').slice(0, 30),
          to_campus: String(to.campus || '').slice(0, 40),
          to_class_id: toClassId,
          to_class_name: String(to.className || '').slice(0, 60),
          payload: payload,
          status: 'pending'
        };
        var ir = await hoInsertHandoff(row);
        if (!ir.ok) { failed.push({ id: sid, name: st.name, error: ir.error }); continue; }

        st.transferred_out = true;
        st.new2_status = 'started';
        st.new2_star = String(to.star || '');
        st.new2_teacher = String(to.teacher || '').slice(0, 12);
        fromCls.transfers_out.push(Object.assign(promotionSnapshot(st, fromCls), {
          toClassId: toClassId, transferId: tid, toTeacher: String(to.teacher || '')
        }));
        sent.push({ id: st.id, name: st.name, transferId: tid });
      }
      save();
      return { ok: true, sent: sent, failed: failed };
    },

    /* 接收方自动落库：拉取待接收单 → 先取最新云端数据 → 建学生 + 档案 + 对接表。
     * transfer_id 记在 appliedHandoffs 里，重复推送不会建第二个。 */
    async pollHandoffs() {
      if (hoApplying) return { ok: true, applied: 0, skipped: 1 };
      hoApplying = true;
      try {
        var sess = await hoSession();
        if (!sess || !sess.user) return { ok: false, error: '还没登录' };
        var uid = String(sess.user.id || '');
        var list = await hoPendingHandoffs(uid);
        if (!list.ok) return list;
        if (!list.items.length) return { ok: true, applied: 0, names: [] };

        await pullFromCloud();
        ensure();
        db.appliedHandoffs = db.appliedHandoffs || [];

        var applied = 0, names = [], failed = [];
        for (var i = 0; i < list.items.length; i++) {
          var row = list.items[i];
          var tid = String(row.transfer_id || '');
          if (db.appliedHandoffs.indexOf(tid) >= 0) {
            await hoMarkApplied(row.id, uid);
            continue;
          }
          var cls = (db.classes || []).filter(function (c) { return c.id === row.to_class_id; })[0];
          if (!cls) { failed.push({ name: String(row.to_class_name || ''), error: '目标班不存在' }); continue; }

          var local = hoApplyLocal(row);
          if (!local.ok) { failed.push({ name: String(row.to_class_name || ''), error: local.error }); continue; }
          if (local.duplicate) {
            await hoMarkApplied(row.id, uid);
            continue;
          }
          var mk = await hoMarkApplied(row.id, uid);
          if (!mk.ok) failed.push({ name: local.name, error: mk.error });
          applied += 1;
          names.push(local.name);
        }
        save();
        return { ok: true, applied: applied, names: names, failed: failed };
      } finally {
        hoApplying = false;
      }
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
      cls.term_id = val ? currentTerm() : 'none';
      save();
      return true;
    },

    /* ---------------- 课表与上课记录 ---------------- */

    /* 课表：days 用 ISO 星期（1=周一 … 7=周日），空数组 = 还没排课。
     * 2026-12-08 起 schedule 是「多条排课规则」的数组：
     *   [{ days:[6,7], time:'19:00', duration:120 }, { days:[2], time:'15:00', duration:90 }]
     * 这样同一班的周六、周日可以各自不同时间，新增规则也不会覆盖旧规则。
     * 老数据是单对象 { days, time, duration }，读取时统一走 normSchedule() 包成数组。 */
    async setClassSchedule(classId, schedule) {
      ensure();
      var cls = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!cls) return { ok: false, error: '班级不存在' };
      var d = schedule || {};

      /* 三种写入形态都认：
       *  1. 数组：直接当「要保存的完整规则集」替换 —— 覆盖式（改某条规则时用）
       *  2. 单对象带 days：老调用，当成一条规则
       *  3. { append: 规则 }：只新增一条，不碰已有规则（排课弹窗「加时间段」用） */
      var rules;
      if (Array.isArray(d.rules)) {
        rules = d.rules;
      } else if (Array.isArray(d)) {
        rules = d;
      } else {
        rules = [d];
      }
      var isAppend = !!d.append;

      /* 校验 + 规范化每条规则 */
      var cleaned = [];
      for (var ri = 0; ri < rules.length; ri++) {
        var rr = rules[ri] || {};
        var days = (rr.days || []).map(function (n) { return parseInt(n, 10); })
          .filter(function (n) { return n >= 1 && n <= 7; });
        days = days.filter(function (n, i) { return days.indexOf(n) === i; }).sort(function (a, b) { return a - b; });
        if (!days.length) continue;               /* 没勾天的规则直接丢弃 */
        var time = String(rr.time || '').trim();
        if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { ok: false, error: '时间要写成 19:00 这样' };
        var dur = parseInt(rr.duration, 10);
        if (!dur || dur < 30 || dur > 360) dur = 120;
        cleaned.push({ days: days, time: time || '19:00', duration: dur });
      }

      if (isAppend) {
        /* 追加模式：把新规则并进已有规则集（去掉和现有重复的），不清旧 */
        var cur = normSchedule(cls.schedule);
        var existKey = {};
        cur.forEach(function (r) { existKey[r.days.join(',') + '|' + r.time + '|' + r.duration] = 1; });
        cleaned.forEach(function (r) {
          var k = r.days.join(',') + '|' + r.time + '|' + r.duration;
          if (!existKey[k]) { cur.push(r); existKey[k] = 1; }
        });
        cleaned = cur;
      }

      if (cleaned.length) cls.schedule = cleaned;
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

    /* 课表单次覆盖（2026-12-08）：给「某一天某一节」单独改时间/时长/删除。
     * 只影响那一周那一天，不碰每周重复规则本身。
     * override 定位 = classId + date + ruleKey（规则指纹）。
     * setClassOverride 三种动作：upsert（改时间/时长）、delete（删这一节）、
     * 以及 add（在某一天单独加一节临时课，ruleKey='extra' 表示不是来自任何规则）。 */
    async setClassOverride(classId, date, opt) {
      ensure();
      var cls = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!cls) return { ok: false, error: '班级不存在' };
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: '日期不对' };
      var o = opt || {};
      if (!Array.isArray(db.classOverrides)) db.classOverrides = [];

      var ruleKey = o.ruleKey || 'extra';
      var idx = -1;
      for (var i = 0; i < db.classOverrides.length; i++) {
        var ov = db.classOverrides[i];
        if (ov.classId === classId && ov.date === date && ov.ruleKey === ruleKey) { idx = i; break; }
      }

      /* 删除这一节 */
      if (o.deleted) {
        if (idx >= 0) db.classOverrides.splice(idx, 1);
        /* 来自规则的课要「删」需要留一条 deleted 标记，否则下次展开规则又冒出来 */
        if (ruleKey !== 'extra') {
          db.classOverrides.push({
            id: 'ov' + Date.now() + Math.floor(Math.random() * 1000),
            classId: classId, date: date, ruleKey: ruleKey,
            time: '', duration: 0, deleted: true
          });
        }
        save();
        return { ok: true };
      }

      /* 改时间 / 时长（或新增临时课） */
      var time = String(o.time || '').trim();
      if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { ok: false, error: '时间要写成 19:00 这样' };
      var dur = parseInt(o.duration, 10);
      if (!dur || dur < 30 || dur > 360) dur = 120;
      var rec = {
        id: 'ov' + Date.now() + Math.floor(Math.random() * 1000),
        classId: classId, date: date, ruleKey: ruleKey,
        time: time || '19:00', duration: dur, deleted: false
      };
      if (idx >= 0) { db.classOverrides[idx] = rec; }
      else db.classOverrides.push(rec);
      save();
      return { ok: true };
    },

    /* 读某班的单次覆盖，返回 { ruleKey: {time,duration,deleted} }，供展开课表时合并 */
    async classOverridesOf(classId) {
      ensure();
      var out = {};
      if (!Array.isArray(db.classOverrides)) return out;
      db.classOverrides.forEach(function (ov) {
        if (ov.classId !== classId) return;
        var key = ov.date + '|' + ov.ruleKey;
        out[key] = { time: ov.time || '', duration: ov.duration || 0, deleted: !!ov.deleted, date: ov.date, ruleKey: ov.ruleKey };
      });
      return out;
    },

    /* 下次课 / 已上次数 / 上次课：班级页和首页共用一份计算 */
    async lessonPlan(classId) {
      ensure();
      var cls = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!cls) return null;
      var sc = normSchedule(cls.schedule);
      var mine = (db.lessons || []).filter(function (x) { return x.class_id === classId; })
        .sort(function (a, b) { return a.date < b.date ? 1 : (a.date > b.date ? -1 : 0); });
      var done = {};
      mine.forEach(function (l) { done[l.date] = 1; });
      var next = null;
      if (sc.length) {
        var t = todayStr();
        /* 多条规则：找未来 21 天里最近的一天，按时间取该天最早的一节 */
        var found = [];
        for (var i = 0; i < 21 && !found.length; i++) {
          var d = addDays(t, i);
          var iso = weekday(d) || 7;          /* weekday 里 0 = 周日，转成 ISO 的 7 */
          if (done[d]) continue;              /* 这天已经记过了，往后找 */
          sc.forEach(function (r) {
            if (r.days.indexOf(iso) >= 0) found.push({ date: d, time: r.time });
          });
        }
        if (found.length) {
          found.sort(function (a, b) { return a.time < b.time ? -1 : 1; });
          next = { date: found[0].date, time: found[0].time, isToday: found[0].date === t };
        }
      }
      var last = mine[0] || null;
      return {
        schedule: sc,
        count: mine.length,
        last: last ? {
          date: last.date,
          absentCount: (last.absent || []).length,
          leaveCount: (last.leave || []).length,
          note: last.note || ''
        } : null,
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
          /* 请假：只留还在册的 id，老记录没这个字段当空 */
          var lids = (l.leave || []).filter(function (id) { return byId[id]; });
          return {
            id: l.id, date: l.date, time: l.time || '',
            absent: ids, absentNames: ids.map(function (id) { return byId[id].name; }),
            leave: lids, leaveNames: lids.map(function (id) { return byId[id].name; }),
            /* 每人原因（2026-12-07）：缺勤和请假共用一张表，key = 学生 id */
            reasons: l.reasons || {},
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
      /* 请假：也必须在册；同一个人不能既算缺勤又算请假，请假优先把缺勤剔掉 */
      var leave = ((data || {}).leave || []).filter(function (id) { return roster[id]; });
      if (leave.length) {
        absent = absent.filter(function (id) { return leave.indexOf(id) < 0; });
      }
      var time = String((data || {}).time || (normSchedule(cls.schedule).length ? normSchedule(cls.schedule)[0].time : '') || '').trim();
      var note = String((data || {}).note || '').trim();
      /* 每人原因（2026-12-07）：只给「缺勤 / 请假」的人存，最长 40 字。
       * 空字符串直接丢掉 —— 不填就是不填，别在 JSON 里堆一堆空键。 */
      var reasons = {};
      var srcR = (data && data.reasons) || {};
      absent.concat(leave).forEach(function (id) {
        var r = String(srcR[id] || '').trim().slice(0, 40);
        if (r) reasons[id] = r;
      });
      var one = db.lessons.filter(function (x) { return x.class_id === classId && x.date === d; })[0];
      var wasExisting = !!one;
      var advanced = false;
      if (one) {
        one.absent = absent; one.leave = leave; one.note = note; one.time = time;
        one.reasons = reasons;
      } else {
        /* 课次推进已改按现实自然周自动 +2（2026-12-07，见 01-base.js
         * lessonAdvanceByWeek）。这里不再「记一节课 +1」——否则记一次课
         * 加一次、周推进再加一次，课次会被顶飞，跟老师说的「下周到第 6 课」对不上。
         * lesson_no 仍作为当时的快照存进记录，只用于回看，不再反过来改班级进度。 */
        var latest = '';
        db.lessons.forEach(function (x) {
          if (x.class_id === classId && String(x.date) > latest) latest = String(x.date);
        });
        advanced = (!latest || d >= latest);
        one = {
          id: 'ls' + Date.now() + Math.floor(Math.random() * 1000),
          class_id: classId, date: d, time: time,
          lesson_no: advanced ? (parseInt(cls.lesson_no, 10) || 1) : null,
          absent: absent, leave: leave, note: note, reasons: reasons, created_at: todayStr()
        };
        db.lessons.push(one);
      }
      save();
      return { ok: true, id: one.id, updated: wasExisting, advanced: advanced, lessonNo: cls.lesson_no };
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

    /* 某个学生的课堂考勤：应到 / 到课 / 缺勤 / 出勤率 + 逐条明细。
     *
     * 口径（2026-12-06 定版）：
     * - 分母只算「他当前所在班」记过的课。上课记录本身没有到场名单，
     *   只存缺席名单，所以当前班每一条 lesson 都算一次应到。
     * - 三态：到课 / 请假 / 缺勤。请假与缺勤并列存（leave / absent），互斥。
     * - 出勤率 = 到课 ÷（应到 − 请假）。请假不参加计算：既不扣分也不加分，
     *   单独显示次数——请假多本身就是流失信号，别让它被百分比盖住。
     * - 转班前在旧班的缺勤仍列进明细（标 otherClass），但不进当前班的率：
     *   分母分子必须同一个班，否则百分比没有意义。
     */
    async studentAttendance(studentId) {
      ensure();
      var stu = null;
      db.students.forEach(function (s) { if (s.id === studentId) stu = s; });
      if (!stu) return { total: 0, attended: 0, leave: 0, absent: 0, rate: null, otherAbsent: 0, items: [] };

      var clsName = {};
      db.classes.forEach(function (c) { clsName[c.id] = c.name; });

      /* 当前班：按日期升序编号（第 N 节），再倒序输出。
       * 三态（2026-12-06）：到课 on / 请假 leave / 缺勤 off。
       * 请假和缺勤分开存，请假的人不在 absent 里。 */
      var cur = (db.lessons || []).filter(function (l) { return l.class_id === stu.class_id; })
        .sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });
      var items = [];
      var offCur = 0, leaveCur = 0;
      cur.forEach(function (l, i) {
        var isOff = (l.absent || []).indexOf(studentId) >= 0;
        var isLeave = !isOff && (l.leave || []).indexOf(studentId) >= 0;
        if (isOff) offCur += 1;
        if (isLeave) leaveCur += 1;
        items.push({
          id: l.id, date: l.date, time: l.time || '', seq: i + 1,
          className: clsName[l.class_id] || '',
          state: isOff ? 'off' : (isLeave ? 'leave' : 'on'),
          absent: isOff, leave: isLeave, otherClass: false, note: l.note || '',
          reason: (l.reasons || {})[studentId] || ''
        });
      });

      /* 其他班：只收他缺席的那些，供明细参考（请假不跨班提醒） */
      var other = (db.lessons || []).filter(function (l) {
        return l.class_id !== stu.class_id && (l.absent || []).indexOf(studentId) >= 0;
      });
      other.forEach(function (l) {
        items.push({
          id: l.id, date: l.date, time: l.time || '', seq: null,
          className: clsName[l.class_id] || '',
          state: 'off', absent: true, leave: false, otherClass: true, note: l.note || ''
        });
      });

      items.sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? 1 : -1;
        return a.otherClass === b.otherClass ? 0 : (a.otherClass ? 1 : -1);
      });

      var total = cur.length;
      var attended = total - offCur - leaveCur;
      /* 请假不参加计算：分母是「该来的课」，即应到减去请假。
       * 全都请假时没有分母，出勤率给 null，别伪造 100%。 */
      var base = total - leaveCur;
      return {
        total: total,
        attended: attended,
        leave: leaveCur,
        absent: offCur,
        rate: base > 0 ? attended / base : null,
        otherAbsent: other.length,
        items: items
      };
    },

    /* ============================================================
     * 出勤汇总（2026-12-07）
     * 一屏回答四个问题：哪个班 / 哪天哪个时段 / 谁没来 / 为什么。
     * 纯读，不改数据。口径与 weeklyReport、studentAttendance 一致：
     *  - 应到人次 = 已记录的课 × 该班当前在册人数
     *  - 出勤率 = 到课 ÷（应到 − 请假），请假不参加计算
     *  - 未记录的课不进分母，单独计数（区分「没课」和「上了没记」）
     * 已知口径缺陷：没存「当时在册名单」，转班 / 退款会让历史分母按今天人数算。
     * 页面必须把这句写出来，别装精确。
     * ============================================================ */
    async attendanceOverview(opt) {
      ensure();
      var o = opt || {};
      var to = o.to || todayStr();
      var from = o.from || weekStart(to);
      var onlyClass = o.classId || '';
      var t0 = todayStr();

      var clsById = {};
      db.classes.forEach(function (c) { clsById[c.id] = c; });
      var stuById = {};
      db.students.forEach(function (s) { stuById[s.id] = s; });

      /* 每班在册人数：分母的唯一来源 */
      var rosterN = {};
      db.students.forEach(function (s) { rosterN[s.class_id] = (rosterN[s.class_id] || 0) + 1; });

      /* 缺席名单里的 id 转成「姓名 + 原因」。已删除的学生不显示也不计数。 */
      function detailOf(ids, reasons) {
        var out = [];
        (ids || []).forEach(function (id) {
          var s = stuById[id];
          if (!s) return;
          out.push({ id: id, name: s.name, reason: (reasons || {})[id] || '' });
        });
        return out;
      }

      var rows = (db.lessons || []).filter(function (l) {
        return l && l.date && l.date >= from && l.date <= to && clsById[l.class_id];
      }).filter(function (l) { return !onlyClass || l.class_id === onlyClass; });

      var seat = 0, absent = 0, leave = 0;
      var clsAgg = {};
      var detail = [];
      var topMap = {};

      rows.forEach(function (l) {
        var roster = rosterN[l.class_id] || 0;
        var absD = detailOf(l.absent, l.reasons);
        var leaD = detailOf(l.leave, l.reasons);
        seat += roster;
        absent += absD.length;
        leave += leaD.length;

        var a = clsAgg[l.class_id] ||
          (clsAgg[l.class_id] = { classId: l.class_id, className: clsById[l.class_id].name,
                                  lessons: 0, seat: 0, absent: 0, leave: 0, ids: {} });
        a.lessons += 1; a.seat += roster; a.absent += absD.length; a.leave += leaD.length;
        absD.concat(leaD).forEach(function (p) { a.ids[p.id] = 1; });

        absD.forEach(function (p) {
          var m = topMap[p.id] || (topMap[p.id] = { id: p.id, name: p.name, absent: 0, leave: 0 });
          m.absent += 1;
        });
        leaD.forEach(function (p) {
          var m = topMap[p.id] || (topMap[p.id] = { id: p.id, name: p.name, absent: 0, leave: 0 });
          m.leave += 1;
        });

        detail.push({
          lessonId: l.id, date: l.date, time: l.time || '', classId: l.class_id,
          className: clsById[l.class_id].name, roster: roster,
          absent: absD, leave: leaD, note: l.note || ''
        });
      });

      detail.sort(function (x, y) {
        if (x.date !== y.date) return x.date < y.date ? 1 : -1;
        return (x.time || '') < (y.time || '') ? 1 : -1;
      });

      var clsList = Object.keys(clsAgg).map(function (k) {
        var a = clsAgg[k];
        var b = a.seat - a.leave;
        return {
          classId: a.classId, className: a.className, lessons: a.lessons,
          seat: a.seat, absent: a.absent, leave: a.leave,
          studentCount: Object.keys(a.ids).length,
          rate: b > 0 ? ((b - a.absent) / b) : null
        };
      }).sort(function (x, y) {
        if (y.absent !== x.absent) return y.absent - x.absent;
        return x.className < y.className ? -1 : 1;
      });

      var topAbsent = Object.keys(topMap).map(function (k) {
        var m = topMap[k];
        var s = stuById[m.id];
        return { id: m.id, name: m.name, absent: m.absent, leave: m.leave,
                 className: s && clsById[s.class_id] ? clsById[s.class_id].name : '' };
      }).sort(function (x, y) {
        return (y.absent + y.leave) - (x.absent + x.leave);
      }).slice(0, 10);

      /* 未记录的课：只算昨天之前。今天的课还没到点就去催，纯属打扰。 */
      var missing = [];
      var recordedKey = {};
      (db.lessons || []).forEach(function (l) {
        if (l && l.class_id && l.date) recordedKey[l.class_id + '|' + l.date] = 1;
      });
      for (var d = from; d <= to && d < t0; d = addDays(d, 1)) {
        var iso = weekday(d) || 7;
        db.classes.forEach(function (c) {
          if (onlyClass && c.id !== onlyClass) return;
          if (c.closed) return;                    /* 结课班没有新课 */
          var cRules = normSchedule(c.schedule);
          if (!cRules.length) return;
          var hit = null;
          cRules.forEach(function (r) { if (r.days.indexOf(iso) >= 0 && !hit) hit = r; });
          if (!hit) return;
          if (c.open_date && d < c.open_date) return;
          if (recordedKey[c.id + '|' + d]) return;
          missing.push({ classId: c.id, className: c.name, date: d, time: hit.time || '' });
        });
      }
      missing.sort(function (x, y) { return x.date < y.date ? -1 : 1; });

      var base = seat - leave;
      return {
        from: from, to: to, onlyClass: onlyClass,
        kpi: {
          lessons: rows.length, seat: seat, absent: absent, leave: leave,
          attended: Math.max(0, seat - absent - leave),
          rate: base > 0 ? ((base - absent) / base) : null,
          missing: missing.length
        },
        classes: clsList,
        detail: detail,
        topAbsent: topAbsent,
        missing: missing
      };
    },

    /* ---------------- 教务同步 ---------------- */

    /* 教务快照（eduSync）：给 UI 层读最近一次同步结果。UI 层访问不到 db，只能走这里。 */
    getEduSnapshot() {
      ensure();
      return db.eduSync || { at: '', classes: [] };
    },

    /* 锁状态：某班级 / 某学生是否上锁（上锁后刷新不覆盖教务值） */
    isClassLocked(classId) {
      ensure();
      return !!(db.eduLocks && db.eduLocks.classes && db.eduLocks.classes[classId]);
    },
    isStudentLocked(studentId) {
      ensure();
      return !!(db.eduLocks && db.eduLocks.students && db.eduLocks.students[studentId]);
    },
    async toggleClassLock(classId) {
      ensure();
      var cur = !DB.isClassLocked(classId);
      db.eduLocks.classes[classId] = cur;
      save();
      return cur;
    },
    async toggleStudentLock(studentId) {
      ensure();
      var cur = !DB.isStudentLocked(studentId);
      db.eduLocks.students[studentId] = cur;
      save();
      return cur;
    },

    /* 班级的上课次数 / 出勤，来自教务快照（未同步返回 null） */
    classEduProgress(classId) {
      ensure();
      var snap = (db.eduSync && db.eduSync.classes || []).filter(function (c) {
        return c.classId === classId;
      })[0];
      return snap || null;
    },
    /* 学生的已上课次，来自教务快照（未同步返回 null） */
    studentEduDone(studentId) {
      ensure();
      var found = null;
      (db.eduSync && db.eduSync.classes || []).forEach(function (c) {
        (c.students || []).forEach(function (s) {
          if (s.studentId === studentId) found = s;
        });
      });
      return found;
    },

    /* ================= 教务同步（2026-12-09 重做） =================
     * 场景重定义：
     *   1. 首次登录（db.classes 为空）→ 大同步：全量建班级 + 建学生。
     *   2. 之后点「同步」→ 轻同步：只更新班级名 / 学生名 / 课次快照。
     * 只同步「班级 + 学生 + 已上课次/总课时」，不做排课（教务没 sessions 接口）。
     * 班名规则：取该班学生 assign_date 中「人数最多、并列取最早」的日期，拼 MMDD。
     * 对齐锚点：班级 edu_class_id / 学生 edu_id 存教务 UUID，同名判断靠它。
     * 冲突（同名 / 新增）不静默处理，返回给前端弹窗让老师确认。 */

    /* 从教务班级对象算出班名（MMDD）和开班日期（openDate）。
     * 教务班名 = 老师中文名 + 级别 + 日期（如「武汉校区线上一周-易析伶0725班」），
     * 老师本地班名是纯数字日期（0725）。所以从班名里提取 4 位连续数字当班名，
     * 才能和本地纯数字班名对上。提不出数字时，退回按学生 assign_date 取最多。 */
    eduClassInfo(ec) {
      var mmdd = '';
      var m = String((ec && ec.name) || '').match(/(\d{4})/);
      if (m) mmdd = m[1];
      var openDate = '';
      if (/^\d{4}$/.test(mmdd)) {
        var mo = mmdd.slice(0, 2), dy = mmdd.slice(2, 4);
        openDate = todayStr().slice(0, 4) + '-' + mo + '-' + dy;
      } else {
        /* 班名提不出数字，退回学生入班日期（人数最多、并列取最早） */
        var tally = {};
        ((ec && ec.students) || []).forEach(function (s) {
          var d = String(s.assign_date || '').trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
          tally[d] = (tally[d] || 0) + 1;
        });
        var best = '', bestN = -1;
        Object.keys(tally).forEach(function (d) {
          var n = tally[d];
          if (n > bestN || (n === bestN && (best === '' || d < best))) { best = d; bestN = n; }
        });
        if (!best) best = todayStr();
        mmdd = best.slice(5, 7) + best.slice(8, 10);
        openDate = best;
      }
      return { name: mmdd, openDate: openDate };
    },

    /* 从教务班级的级别字段、课程名称或班名识别星级。 */
    eduClassLevel(ec) {
      if (!ec) return '';
      var course = ec.course || {};
      var candidates = [ec.level, course.level, ec.course_name, course.name, ec.name];
      for (var i = 0; i < candidates.length; i++) {
        var value = String(candidates[i] || '').trim();
        if (/^star[123]$/.test(value)) return value;
        var inferred = todoLevelFromName(value);
        if (inferred) return inferred;
      }
      return '';
    },

    /* 由教务班级列表重建 eduSync 快照（首页班级卡片读它显示「已上 N/M 课」）。
     * 快照里的 classId 是本地班级 id，按 edu_class_id 对齐；对不上的班不进快照。 */
    buildEduSnapshot(eduList) {
      var byEdu = {};
      db.classes.forEach(function (c) { if (c.edu_class_id) byEdu[c.edu_class_id] = c.id; });
      return (eduList || []).map(function (ec) {
        var localId = byEdu[ec.id];
        if (!localId) return null;
        return {
          classId: localId,
          eduClassId: ec.id,
          name: ec.name || '',
          lesson_done: (ec.progress && typeof ec.progress.done === 'number') ? ec.progress.done : null,
          lesson_total: (ec.progress && typeof ec.progress.total === 'number') ? ec.progress.total : null
        };
      }).filter(function (x) { return !!x; });
    },

    /* 判断两个班名是否「日期相近」：都是纯数字 MMDD 时，换算成日期比较，
     * 相差 ≤ 3 天就算接近（教务录 0704、老师记 0705 这种差一天的，问老师是不是同班）。 */
    eduNameClose(a, b) {
      var sa = String(a || '').trim(), sb = String(b || '').trim();
      if (!/^\d{4}$/.test(sa) || !/^\d{4}$/.test(sb)) return false;
      var y = todayStr().slice(0, 4);
      var da = new Date(y + '-' + sa.slice(0, 2) + '-' + sa.slice(2, 4));
      var db2 = new Date(y + '-' + sb.slice(0, 2) + '-' + sb.slice(2, 4));
      var diff = Math.abs((da - db2) / 86400000);
      return diff <= 3;
    },

    /* 拉教务数据 + 检测冲突。不落库，返回 {ok, mode, conflicts, eduClasses, ...}。 */
    async eduSyncAll() {
      ensure();
      var r;
      try {
        var resp = await fetch('/api/edu/sync', { method: 'POST', credentials: 'same-origin' });
        r = await resp.json().catch(function () { return {}; });
      } catch (e) {
        return { ok: false, message: (e && e.message) || '同步失败，请稍后再试' };
      }
      if (!r || !r.ok) {
        return { ok: false, message: (r && r.message) || '教务信息暂不可用' };
      }

      var eduClasses = r.classes || [];
      var isFirst = (db.classes || []).length === 0;

      /* 冲突检测 */
      var conflicts = { duplicateClasses: [], duplicateStudents: [], newClasses: [], newStudents: [] };
      var byEduClassId = {};
      db.classes.forEach(function (c) { if (c.edu_class_id) byEduClassId[c.edu_class_id] = c; });
      var byEduStuId = {};
      db.students.forEach(function (s) { if (s.edu_id) byEduStuId[s.edu_id] = s; });
      var byClassName = {};
      db.classes.forEach(function (c) { byClassName[String(c.name || '').trim()] = c; });

      eduClasses.forEach(function (ec) {
        var eduCid = ec.id;
        var existing = byEduClassId[eduCid];
        if (!existing) {
          /* 没按 edu_class_id 对上，再按班名对 */
          var eduName = DB.eduClassInfo(ec).name;
          var nameHit = byClassName[eduName];
          if (nameHit && !nameHit.edu_class_id) {
            conflicts.duplicateClasses.push({ edu: ec, local: nameHit, openDate: DB.eduClassInfo(ec).openDate });
          } else {
            /* 班名完全对不上，再按「日期相近」找（0704 vs 0705 这种差几天的） */
            var closeHit = null;
            db.classes.forEach(function (c) {
              if (closeHit) return;
              if (c.edu_class_id) return;   /* 已关联过的班不参与相近匹配 */
              if (DB.eduNameClose(eduName, c.name)) closeHit = c;
            });
            if (closeHit) {
              conflicts.duplicateClasses.push({ edu: ec, local: closeHit, openDate: DB.eduClassInfo(ec).openDate, close: true });
            } else {
              conflicts.newClasses.push(ec);
            }
          }
          return;
        }
        /* 已对上：检查名单里有没有新增学生 */
        (ec.students || []).forEach(function (es) {
          if (!byEduStuId[es.id]) {
            /* 再按姓名在本班找 */
            var sameName = db.students.filter(function (s) { return s.class_id === existing.id && s.name === es.name; })[0];
            if (sameName && !sameName.edu_id) {
              conflicts.duplicateStudents.push({ edu: es, local: sameName, classId: existing.id });
            } else {
              conflicts.newStudents.push({ edu: es, classId: existing.id });
            }
          }
        });
      });

      /* 首次空库：没有可冲突的本地数据，全部按 new 处理，直接落库 */
      if (isFirst) {
        var imp = await DB.eduImportResolve({ mode: 'full', classes: eduClasses.map(function (ec) {
          return { edu: ec, action: 'import' };
        }) });
        return imp;
      }

      var hasConflict = conflicts.duplicateClasses.length || conflicts.duplicateStudents.length ||
        conflicts.newClasses.length || conflicts.newStudents.length;

      return {
        ok: true,
        mode: 'light',
        eduClasses: eduClasses,
        hasConflict: hasConflict,
        conflicts: conflicts,
        pending: true,   /* 有冲突时等前端确认再落库 */
        message: hasConflict
          ? '发现需要确认的改动'
          : '教务数据没有变化'
      };
    },

    /* 按老师决定落库。decisions：
     *  - 全量模式：{ mode:'full', classes:[{edu, action:'import'}] }
     *  - 轻同步：   { mode:'light', classActions:{eduClassId: {action, name?}}, studentActions:[{eduId, action, classId, name?}] }
     * action: import=新建 / merge=合并(补 edu_id) / skip=跳过 / rename=改名 */
    async eduImportResolve(decisions) {
      ensure();
      var d = decisions || {};
      var importedClass = 0, importedStu = 0, mergedStu = 0, updatedClass = 0,
        updatedClassLevel = 0, updatedStu = 0, skipped = 0;

      if (d.mode === 'full' || !d.classActions) {
        /* 大同步：全量建班 + 建学生 */
        (d.classes || []).forEach(function (item) {
          if (!item || item.action === 'skip') { skipped += 1; return; }
          var ec = item.edu;
          var nm = DB.eduClassInfo(ec);
          /* 只在教务信息能明确识别时设置星级，避免未知课程被误标为星1。 */
          var lvl = DB.eduClassLevel(ec);
          var c = {
            id: 'c' + Date.now() + Math.floor(Math.random() * 100),
            name: nm.name,
            edu_class_id: ec.id || '',
            /* 教务班级级信息（2026-12-09）：校区是班级自己的，不是老师账号的；
             * 线上/线下 + 班号展示在班级卡片。 */
            campus: (ec.campus && ec.campus.name) || '',
            edu_type: (ec.type === 'online') ? 'online' : 'offline',
            edu_class_no: ec.class_no || '',
            term_id: termOf(nm.openDate) || termOf(todayStr()),
            in_term: true,
            start_date: nm.openDate,
            open_date: nm.openDate,
            level: lvl,
            lesson_no: 1,
            lesson_anchor_week: weekStart(todayStr()),
            lesson_base_no: 1,
            todo_from: 1,
            total_students: 0,
            market_joint_count: 0,
            effective_count: 0,
            closed: false,
            plan: [],
            note: ''
          };
          db.classes.push(c);
          importedClass += 1;
          /* 建学生 */
          var n = 1;
          (ec.students || []).forEach(function (es) {
            var sid;
            do { sid = c.id + '-s' + pad(n); n += 1; }
            while (db.students.some(function (x) { return x.id === sid; }));
            var stu = {
              id: sid,
              name: String(es.name || '').trim(),
              edu_id: es.id || '',
              en_name: '',
              class_id: c.id,
              revenue_class_id: c.id,
              revenue_teacher_id: String((db.settings && db.settings.teacherName) || ''),
              enroll_level: '星一',
              initial_status: 9,
              current_status: 9,
              market_joint: false,
              maker: false,
              growth_confirmed: false,
              status_updated_at: String(es.assign_date || c.open_date),
              note: '',
              new2_status: 'none',
              new2_star: '',
              new2_teacher: '',
              created_at: todayStr()
            };
            db.students.push(stu);
            db.profiles = db.profiles || {};
            db.profiles[sid] = db.profiles[sid] || {};
            importedStu += 1;
          });
          recalcClass(c.id);
        });
        db.eduSync = { at: todayStr(), classes: DB.buildEduSnapshot(d.classes || []) };
        save();
        return {
          ok: true, mode: 'full',
          importedClass: importedClass, importedStu: importedStu,
          message: '已导入 ' + importedClass + ' 个班、' + importedStu + ' 名学生'
        };
      }

      /* 轻同步：按 classActions / studentActions 执行 */
      var classActions = d.classActions || {};
      var studentActions = d.studentActions || [];
      /* 课次快照重建：用本次拉到的 eduClasses */
      var snapClasses = DB.buildEduSnapshot(d.eduClasses || []);

      Object.keys(classActions).forEach(function (eduCid) {
        var a = classActions[eduCid];
        if (a.action === 'skip') { skipped += 1; return; }
        var existing = db.classes.filter(function (c) { return c.edu_class_id === eduCid; })[0];
        if (a.action === 'link' && a.localId) {
          /* 关联：本地已有同名班，把教务 UUID + 班级级信息补上去。只补空值，不改名、不覆盖老师已填的。 */
          var lc = db.classes.filter(function (c) { return c.id === a.localId; })[0];
          if (lc) {
            if (!lc.edu_class_id) { lc.edu_class_id = eduCid; updatedClass += 1; }
            var ec2 = a.edu || {};
            if (!lc.campus && ec2.campus && ec2.campus.name) lc.campus = ec2.campus.name;
            if (!lc.edu_type && ec2.type) lc.edu_type = (ec2.type === 'online') ? 'online' : 'offline';
            if (!lc.edu_class_no && ec2.class_no) lc.edu_class_no = ec2.class_no;
          }
          return;
        }
        if (a.action === 'rename' && existing && a.name) {
          existing.name = String(a.name).trim(); updatedClass += 1;
        }
        if (a.action === 'import') {
          /* 新建班 */
          var ec = a.edu;
          if (!ec) return;
          var nm = DB.eduClassInfo(ec);
          var lvl = DB.eduClassLevel(ec);
          var c = {
            id: 'c' + Date.now() + Math.floor(Math.random() * 100),
            name: nm.name, edu_class_id: ec.id || '',
            campus: (ec.campus && ec.campus.name) || '',
            edu_type: (ec.type === 'online') ? 'online' : 'offline',
            edu_class_no: ec.class_no || '',
            term_id: termOf(nm.openDate) || termOf(todayStr()),
            in_term: true, start_date: nm.openDate, open_date: nm.openDate,
            level: lvl, lesson_no: 1, lesson_anchor_week: weekStart(todayStr()), lesson_base_no: 1,
            todo_from: 1, total_students: 0, market_joint_count: 0, effective_count: 0,
            closed: false, plan: [], note: ''
          };
          db.classes.push(c);
          importedClass += 1;
          var nn = 1;
          (ec.students || []).forEach(function (es) {
            var sid;
            do { sid = c.id + '-s' + pad(nn); nn += 1; }
            while (db.students.some(function (x) { return x.id === sid; }));
            db.students.push({
              id: sid, name: String(es.name || '').trim(), edu_id: es.id || '', en_name: '',
              class_id: c.id, revenue_class_id: c.id,
              revenue_teacher_id: String((db.settings && db.settings.teacherName) || ''),
              enroll_level: '星一', initial_status: 9, current_status: 9,
              market_joint: false, maker: false, growth_confirmed: false,
              status_updated_at: String(es.assign_date || c.open_date), note: '',
              new2_status: 'none', new2_star: '', new2_teacher: '', created_at: todayStr()
            });
            importedStu += 1;
          });
          recalcClass(c.id);
        }
      });

      studentActions.forEach(function (a) {
        if (a.action === 'skip') { skipped += 1; return; }
        if (a.action === 'merge' && a.localId) {
          var stu = db.students.filter(function (s) { return s.id === a.localId; })[0];
          if (stu) { stu.edu_id = a.eduId || ''; mergedStu += 1; }
        } else if (a.action === 'import' && a.classId) {
          var es = a.edu;
          if (!es) return;
          var cls = db.classes.filter(function (c) { return c.id === a.classId; })[0];
          var sid;
          var nn = 1;
          do { sid = a.classId + '-s' + pad(nn); nn += 1; }
          while (db.students.some(function (x) { return x.id === sid; }));
          db.students.push({
            id: sid, name: String(es.name || '').trim(), edu_id: es.id || '', en_name: '',
            class_id: a.classId, revenue_class_id: a.classId,
            revenue_teacher_id: String((db.settings && db.settings.teacherName) || ''),
            enroll_level: '星一', initial_status: 9, current_status: 9,
            market_joint: false, maker: false, growth_confirmed: false,
            status_updated_at: String(es.assign_date || (cls ? cls.open_date : todayStr())), note: '',
            new2_status: 'none', new2_star: '', new2_teacher: '', created_at: todayStr()
          });
          importedStu += 1;
          recalcClass(a.classId);
        } else if (a.action === 'rename' && a.localId && a.name) {
          var s2 = db.students.filter(function (x) { return x.id === a.localId; })[0];
          if (s2) { s2.name = String(a.name).trim(); updatedStu += 1; }
        }
      });

      /* 统一补缺失字段：已关联的班按教务数据补上班级信息和可识别的星级。
       * 只补空值，不覆盖老师已填的值。 */
      (d.eduClasses || []).forEach(function (ec) {
        var linked = db.classes.filter(function (c) { return c.edu_class_id && c.edu_class_id === ec.id; })[0];
        if (!linked) return;
        if (!linked.level) {
          var eduLevel = DB.eduClassLevel(ec);
          if (eduLevel) {
            linked.level = eduLevel;
            updatedClass += 1;
            updatedClassLevel += 1;
          }
        }
        if (!linked.campus && ec.campus && ec.campus.name) linked.campus = ec.campus.name;
        if (!linked.edu_type && ec.type) linked.edu_type = (ec.type === 'online') ? 'online' : 'offline';
        if (!linked.edu_class_no && ec.class_no) linked.edu_class_no = ec.class_no;
      });

      db.eduSync = { at: todayStr(), classes: snapClasses };
      save();
      return {
        ok: true, mode: 'light',
        importedClass: importedClass, importedStu: importedStu,
        mergedStu: mergedStu, updatedClass: updatedClass, updatedStu: updatedStu, skipped: skipped,
        updatedClassLevel: updatedClassLevel,
        message: '同步完成' +
          (importedClass ? '：新增 ' + importedClass + ' 个班' : '') +
          (updatedClassLevel ? '、补齐 ' + updatedClassLevel + ' 个班级星级' : '') +
          (importedStu ? '、' + importedStu + ' 名学生' : '') +
          (mergedStu ? '、合并 ' + mergedStu + ' 名学生' : '') +
          (skipped ? '、跳过 ' + skipped + ' 项' : '')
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
        return normSchedule(c.schedule).length > 0;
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
          /* 一个班可能有多条规则（同一天不同时间），逐条生成课次 */
          var crules = normSchedule(cls.schedule);
          for (var cr = 0; cr < crules.length; cr++) {
            var crule = crules[cr];
            if (crule.days.indexOf(iso) < 0) continue;
            if (cls.open_date && d < cls.open_date) continue;   /* 开班前的课次不生成 */
            if (d < todayStr()) continue;   /* 课表是后来才设的，过去的课次不回补，免得逾期区突然冒一堆已上的课 */
            var ckey = 'cls|' + cls.id + '|' + d + '|' + crule.time;
            if (alive[ckey] || dead[ckey]) continue;
            seq += 1;
            db.tasks.push({
              id: 'tk' + Date.now() + seq,
              date: d, time: crule.time || '', text: cls.name + ' · 上课',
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

    /* 全部跟进记录，带学生信息与「多久没变更」
     * 已结课班的学生照样返回（老师可能还想看），但 quietDays 给 null：
     * 结课了就不用再催跟进，也不用再算几天没变更。 */
    async listFollowUps(opt) {
      ensure();
      var o = opt || {};
      var bySid = {};
      (db.followups || []).forEach(function (f) { bySid[f.student_id] = f; });
      var closedSet = closedClassSet();
      return db.students.filter(function (s) {
        return !o.classId || s.class_id === o.classId;
      }).map(function (s) {
        var f = bySid[s.id] || { logs: [], next_action: '', next_date: '', updated_at: '' };
        var logs = (f.logs || []).slice().sort(function (a, b) { return (a.date || '') < (b.date || '') ? 1 : -1; });
        var lastLog = logs[0] ? logs[0].date : '';
        var closed = !!closedSet[s.class_id];
        /* 多久没变更：档案 / 状态 / 跟进 / 建档里最晚的一天（口径见 infoChangedAt）。
         * 结课班不算天数，直接 null。 */
        var base = infoChangedAt(s, f);
        var days = (!closed && base) ? Math.floor((new Date(todayStr()) - new Date(base)) / 86400000) : null;
        var fl = flagsOf(s);
        var sta = stageOf(s.current_status);
        return {
          studentId: s.id, name: s.name, enName: s.en_name || '',
          classId: s.class_id,
          closed: closed,
          statusId: sta.id,
          statusName: studentStatusName(s, sta.id),
          consult3: consult3Of(s),
            promotion: promotionOutcome(s, db.classes.filter(function (c) { return c.id === s.class_id; })[0]),
          flags: fl,
          nextAction: f.next_action || '',
          nextDate: f.next_date || '',
          lastLogDate: lastLog,
          changedAt: base,
          quietDays: days,
          logCount: logs.length,
          logs: logs
        };
      });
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
        var scRules = normSchedule(cls.schedule);
        scRules.forEach(function (sc) {
          if (!sc.time) return;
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
              id: 'class:' + cls.id + ':' + day + ':' + sc.time, kind: 'class',
              level: gap <= 60 ? 'high' : 'mid',
              title: cls.name + ' ' + whenTxt + '有课',
              detail: whenTxt + ' ' + (sc.time || '') + ' 开始 · 还有 ' + leftTxt,
              route: '#/schedule', studentId: '', classId: cls.id, date: day
            });
          });
        });
      });

      /* 3. 下课了还没记出勤（2026-12-07 新增）
       *    过了下课时间 + 缓冲（默认 30 分钟）今天这节课还没录，就提醒。
       *    只提今天的 —— 昨天漏记由「今日课程」的历史入口补，不在提醒里堆。 */
      db.classes.forEach(function (cls) {
        normSchedule(cls.schedule).forEach(function (sc) {
          if (!sc.time) return;
          if (sc.days.indexOf(weekday(t0) || 7) < 0) return;
          if (cls.open_date && t0 < cls.open_date) return;
          var hm3 = /^(\d{1,2}):(\d{2})$/.exec(sc.time || '');
          if (!hm3) return;
          var dur3 = parseInt(sc.duration, 10) || 120;
          var endMin = (+hm3[1]) * 60 + (+hm3[2]) + dur3;
          if (nowMin < endMin + (th.attendLagMin || 30)) return;
          var hasRec = (db.lessons || []).some(function (l) {
            return l.class_id === cls.id && l.date === t0;
          });
          if (hasRec) return;
          push({
            id: 'attend:' + cls.id + ':' + t0 + ':' + sc.time, kind: 'attend', level: 'high',
            title: cls.name + ' 下课了还没记出勤',
            detail: sc.time + ' 开始 · ' + dur3 + ' 分钟，点一下补上',
            route: '#/schedule', classId: cls.id, date: t0
          });
        });
      });

      /* 4. 作业欠交：本周完成率低于阈值。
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

      /* ---- 学生维度 ----
       * 2026-12-07 老师定规则：只留「状态两周没变」，
       * 「作业天数偏少」「展示档位没提升」两条学生级提醒撤掉 ——
       * 一报就是十几条，老师不会每天处理，纯噪音。 */

      /* 4 / 5. 学生维度：状态停滞 + 未报名信息没变更
       * 已结课班的学生一律跳过：课都上完了，老师不用再跟进。 */
      var closedSet = closedClassSet();
      db.students.forEach(function (s) {
        if (closedSet[s.class_id]) return;
        var stage = stageOf(s.current_status);
        var enrolled = !!stage.enrolled;             /* 只有「三咨·单报」和「三咨·连报」算已报名 */

        /* 4. 已报名学生的升学状态停滞（>statusStaleDays 天没动，默认 14 天）。
         *    只对已报名生效：未报名的由第 5 条按「信息没变更」管，
         *    两条都命中会变成同一个人两条提醒，纯噪音。 */
        var sd = daysBetween(s.status_updated_at, t0);
        if (enrolled && sd != null && sd > th.statusStaleDays) {
          push({
            id: 'status:' + s.id + ':' + (s.status_updated_at || ''),
            kind: 'status', level: 'mid',
            title: s.name + ' 升学状态 ' + sd + ' 天没动',
            detail: '现在停在「' + stage.name + '」',
            route: '#/student/' + s.id, studentId: s.id, classId: s.class_id, date: t0
          });
        }

        /* 5. 未报名学生：信息 2 周没变更就提醒。
         *      基准走 infoChangedAt（档案 / 状态 / 跟进 / 建档里最晚的一天），
         *      和跟进看板的「N 天没变更」同一口径。 */
        if (!enrolled) {
          var base = infoChangedAt(s);
          var pd = base ? daysBetween(base, t0) : null;
          if (pd != null && pd >= th.profileStaleDays) {
            push({
              id: 'profile:' + s.id + ':stale', kind: 'profile', level: 'mid',
              title: s.name + ' 信息 ' + pd + ' 天没变更',
              detail: '还没报名，最近一次更新停在 ' + base,
              route: '#/student/' + s.id, studentId: s.id, classId: s.class_id, date: t0
            });
          }
        }
      });

      /* 8. 升学待办 + 班级规划 + 班级当前咨询阶段（2026-12-07 重写）
       * 老师规定「需要处理」里要能看到：这个班现在走到哪一咨、今天有什么班级事项、
       * 该推进的阶段有没有卡住。三条各管一件事，不做模糊映射：
       *   consult     —— 咨询窗口到点了还没排日期（日程问题）
       *   consultnext —— 上一咨做完了，下一咨迟迟没排（转化卡住）
       *   classplan   —— 班级规划里今天这件事还没勾完成（当天要做的）
       *   todolack    —— 该班升学待办有格子过了课次还没填（留痕问题） */
      (db.classes || []).forEach(function (c) {
        if (c.closed) return;
        var plan = c.plan || [];

        /* 当前咨询阶段：按 一咨 → 二咨 → 三咨 顺序，第一个没勾完成的就是现在所处的阶段。
         * 这个值只作提醒文案的上下文（「现在停在二咨」），不单独成一条提醒 ——
         * 班级阶段是状态，不是待办，天天报一遍没人看。
         * 排序不能用字符串比较：「一 U+4E00 < 三 U+4E09 < 二 U+4E8C」，
         * 中文按码位排会得到 一→三→二，一咨做完直接跳到三咨。 */
        function consultRank(name) {
          var s = String(name || '');
          if (s.indexOf('一咨') >= 0) return 1;
          if (s.indexOf('二咨') >= 0) return 2;
          if (s.indexOf('三咨') >= 0) return 3;
          return 9;
        }
        var consults = plan.filter(function (it) {
          return it.kind === 'consult' && /[一二三]咨/.test(String(it.name || ''));
        }).sort(function (a, b) {
          return consultRank(a.name) - consultRank(b.name);
        });
        var curStage = '';
        consults.forEach(function (it) {
          if (!curStage && !it.done) curStage = it.name;
        });

        /* 8.1 到点还没排日期的咨询窗口 */
        plan.forEach(function (it) {
          if (it.done || it.kind !== 'consult' || !it.start) return;
          if (String(it.start) > t0) return;
          var late = daysBetween(it.start, t0);
          push({
            id: 'consult:' + c.id + ':' + (it.id || it.name) + ':' + it.start,
            kind: 'consult', level: (late >= 3 ? 'high' : 'mid'),
            title: c.name + ' · ' + it.name + ' 还没安排',
            detail: it.start + ' 就该做了' + (late > 0 ? ('，已过 ' + late + ' 天') : ''),
            route: '#/class/' + c.id, classId: c.id, date: it.start
          });
        });

        /* 8.2 上一咨完成很久，下一咨还没排日期 —— 转化卡住的信号。
         *      只在「下一咨确实还没排（start 为空）」时提，
         *      已经排了日期的由 8.1 按到点提，不重复。 */
        var lastDone = consults.filter(function (it) {
          return it.done && (it.end || it.start);
        }).sort(function (a, b) {
          return String(b.end || b.start) < String(a.end || a.start) ? -1 : 1;
        })[0];
        var nextOpen = consults.filter(function (it) { return !it.done && !it.start; })[0];
        if (lastDone && nextOpen) {
          var gapDays = daysBetween(lastDone.end || lastDone.start, t0);
          if (gapDays != null && gapDays >= (th.consultNextDays || 3)) {
            push({
              id: 'consultnext:' + c.id + ':' + nextOpen.name + ':' + (lastDone.end || lastDone.start),
              kind: 'consultnext', level: (gapDays >= 7 ? 'high' : 'mid'),
              title: c.name + ' · ' + nextOpen.name + ' 还没排日期',
              detail: lastDone.name + ' 做完 ' + gapDays + ' 天了，现在停在「' + (curStage || nextOpen.name) + '」',
              route: '#/class/' + c.id, classId: c.id, date: t0
            });
          }
        }

        /* 8.3 今天班级有事：规划里今天的单日事项还没勾完成。
         *      consult 由 8.1 管，这里只取非 consult，避免同一件事报两遍。 */
        plan.forEach(function (it) {
          if (it.done || it.kind === 'consult') return;
          if (it.start !== t0) return;
          push({
            id: 'classplan:' + c.id + ':' + (it.id || it.name) + ':' + it.start,
            kind: 'classplan', level: 'mid',
            title: c.name + ' 今天 · ' + it.name,
            detail: '班级规划里今天这件事还没勾完成',
            route: '#/class/' + c.id, classId: c.id, date: t0
          });
        });

        /* 8.4 升学待办欠账 */
        /* 没选级别或模板还没拉下来的班不参与，避免每班都白算一遍 */
        if (!c.level) return;
        var b = null;
        try { b = todoBoard(c.id); } catch (e) { b = null; }
        if (!b || !b.hasTpl) return;
        var over = b.stat.overdue || 0;
        if (!over) return;
        push({
          id: 'todolack:' + c.id + ':' + b.lessonNo + ':' + over,
          kind: 'todolack', level: (over >= 5 ? 'high' : 'mid'),
          title: c.name + ' 升学待办欠 ' + over + ' 项',
          detail: '当前第 ' + b.lessonNo + ' 课，点进去补',
          route: '#/promo/todo/' + c.id, classId: c.id, date: t0
        });
      });

      /* 9. 本周例行（老师自己写的周待办）：今天该做还没做的，汇总成一条。
       *    不逐条刷屏 —— 逐条在首页左栏「今日待办」已经完整列了，
       *    右栏只负责告诉老师「今天还有几件例行事没动」。 */
      var routineLeft = (db.tasks || []).filter(function (t) {
        if (t.done || t.status === 'skipped' || t.unconfirmed) return false;
        if (t.source !== 'fixed') return false;      /* fixed = 每周/每天例行 */
        return t.date === t0;
      });
      if (routineLeft.length) {
        push({
          id: 'routine:' + t0, kind: 'routine',
          level: routineLeft.some(function (t) { return t.time; }) ? 'mid' : 'low',
          title: '今天还有 ' + routineLeft.length + ' 项例行没做',
          detail: routineLeft.slice(0, 3).map(function (t) { return t.text; }).join(' · ') +
                  (routineLeft.length > 3 ? ' 等' : ''),
          route: '#/todo', date: t0
        });
      }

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

      /* 授课节数 / 出勤率：只认真正记过的课。
       * 出勤率口径与学生页一致：到课 ÷（应到 − 请假），请假不参加计算。 */
      var lessons = (db.lessons || []).filter(function (l) { return l.date >= from && l.date <= to; });
      var seatTotal = 0, absentSeats = 0, leaveSeats = 0;
      lessons.forEach(function (l) {
        var roster = db.students.filter(function (s) { return s.class_id === l.class_id; }).length;
        seatTotal += roster;
        absentSeats += (l.absent || []).length;
        leaveSeats += (l.leave || []).length;
      });
      var seatBase = seatTotal - leaveSeats;
      var attendance = seatBase > 0
        ? Math.round(((seatBase - absentSeats) / seatBase) * 1000) / 10
        : null;

      /* 应上课节数：按班级固定上课时间推算。
       * 用来区分"这周没课"和"上了但没记"—— 不然只显示 0 节，老师会以为数据坏了。 */
      var scheduled = 0;
      for (var dd = from; dd <= to; dd = addDays(dd, 1)) {
        var isoD = weekday(dd) || 7;
        db.classes.forEach(function (c) {
          normSchedule(c.schedule).forEach(function (r) {
            if (r.days.indexOf(isoD) >= 0) scheduled += 1;
          });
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
      var closedSet = closedClassSet();
      function addNeed(sid, reason, level) {
        if (!sid) return;
        var s = db.students.filter(function (x) { return x.id === sid; })[0];
        if (!s) return;
        /* 已结课班的学生不进周报名单：课都上完了，再列进「需要跟进」是噪音。
         * 卡在入口统一拦，作业和展示两条路径一起管住。 */
        if (closedSet[s.class_id]) return;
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

      /* 表现优秀：作业全交 / 完成率环比大涨 / 展示分高 / 出勤无缺。
       * 结课班同样不进名单——表扬名单是给还在上的班用的。 */
      var excellent = [];
      db.students.forEach(function (s) {
        if (closedSet[s.class_id]) return;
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

      /* 下周要做：从提醒里数出来。跟进人数 = 升学状态停滞 + 信息没变更，两个 kind 都算。 */
      var next = {
        followCount: (att.counts.status || 0) + (att.counts.profile || 0),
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
      /* 结课班不参与：没有新课，也就没有「待补」这回事 */
      db.classes.forEach(function (c) {
        if (c.closed) return;
        var cid = c.id;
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
          var crules = normSchedule(cls.schedule);
          var ovMap = {};
          (db.classOverrides || []).forEach(function (ov) {
            if (ov.classId === cls.id && ov.date === d) ovMap[ov.ruleKey] = ov;
          });
          crules.forEach(function (sc) {
            if (sc.days.indexOf(iso) < 0) return;
            if (cls.open_date && d < cls.open_date) return;   /* 开班前不排课 */
            var rkey = ruleFingerprint(sc);
            var ov = ovMap[rkey];
            /* 这一节被单次删掉了 → 跳过（不影响其它周的重复课） */
            if (ov && ov.deleted) return;
            var rec = (db.lessons || []).filter(function (l) {
              return l.class_id === cls.id && l.date === d;
            })[0];
            var names = rec ? (rec.absent || []).map(function (id) {
              return byId[id] ? byId[id].name : '';
            }).filter(Boolean) : [];
            /* 请假（2026-12-06）：和缺勤并列存，老记录没有这个字段就当空 */
            var leaveNames = rec ? (rec.leave || []).map(function (id) {
              return byId[id] ? byId[id].name : '';
            }).filter(Boolean) : [];
            /* 单次覆盖：改了时间/时长就用覆盖值，否则用规则默认值 */
            var tm = (ov && ov.time) ? ov.time : (sc.time || '');
            var dur = (ov && ov.duration) ? ov.duration : (parseInt(sc.duration, 10) || 120);
            var hm = /^(\d{1,2}):(\d{2})$/.exec(tm);
            var stMin = hm ? (+hm[1]) * 60 + (+hm[2]) : -1;
            lessons.push({
              classId: cls.id, className: cls.name, time: tm,
              duration: dur, startMin: stMin, endMin: stMin > 0 ? stMin + dur : -1,
              recorded: !!rec, lessonId: rec ? rec.id : null,
              ruleKey: rkey, isOverride: !!ov,
              absentCount: names.length, absentNames: names,
              leaveCount: leaveNames.length, leaveNames: leaveNames,
              /* 每人明细（2026-12-07）：列表里跟在名字后面显示原因，老师记完能立刻核对。
               * 已删除的学生不进明细（和 absentNames 口径一致）。 */
              absentDetail: rec ? (rec.absent || []).filter(function (id) { return byId[id]; })
                .map(function (id) {
                  return { id: id, name: byId[id].name, reason: (rec.reasons || {})[id] || '' };
                }) : [],
              leaveDetail: rec ? (rec.leave || []).filter(function (id) { return byId[id]; })
                .map(function (id) {
                  return { id: id, name: byId[id].name, reason: (rec.reasons || {})[id] || '' };
                }) : [],
              note: rec ? (rec.note || '') : ''
            });
          });
          /* 单次临时课（ruleKey='extra'，不是任何规则生成，只在某一天加一节） */
          (db.classOverrides || []).forEach(function (ov) {
            if (ov.classId !== cls.id || ov.date !== d) return;
            if (ov.ruleKey !== 'extra' || ov.deleted) return;
            var rec2 = (db.lessons || []).filter(function (l) {
              return l.class_id === cls.id && l.date === d;
            })[0];
            var tm2 = ov.time || '19:00';
            var dur2 = ov.duration || 120;
            var hm2 = /^(\d{1,2}):(\d{2})$/.exec(tm2);
            var stMin2 = hm2 ? (+hm2[1]) * 60 + (+hm2[2]) : -1;
            lessons.push({
              classId: cls.id, className: cls.name, time: tm2,
              duration: dur2, startMin: stMin2, endMin: stMin2 > 0 ? stMin2 + dur2 : -1,
              recorded: !!rec2, lessonId: rec2 ? rec2.id : null,
              ruleKey: 'extra', isOverride: true, isExtra: true,
              absentCount: 0, absentNames: [], leaveCount: 0, leaveNames: [],
              absentDetail: [], leaveDetail: [], note: ''
            });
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
      /* 本周班级规划事项（2026-11-27）：与课次同源返回，前端不用自己遍历全部班级。
       * 收录规则：单日事项 start 落在本周；区间事项与本周有交集。
       * 这样做跨周区间也能在两端各画一段。 */
      var weekEnd = addDays(start, 6);
      var planItems = [];
      db.classes.forEach(function (cls) {
        (cls.plan || []).forEach(function (it) {
          if (!it.start) return;
          var s = it.start, e = (it.kind === 'consult' && it.end) ? it.end : it.start;
          if (e < s) e = s;
          if (e < start || s > weekEnd) return;   /* 与本周无交集 */
          planItems.push({
            id: it.id, classId: cls.id, className: cls.name,
            kind: it.kind, name: it.name,
            start: s, end: s === e ? '' : e,
            done: !!it.done, note: it.note || ''
          });
        });
      });
      return { start: start, end: weekEnd, days: days, planItems: planItems };
    },

    async getTerm() {
      ensure();
      return JSON.parse(JSON.stringify(db.term));
    },

    /* 首页：学期汇总（重构后 = 当前学期的学期升学率）。
     * 分子按学生升学时间归学期，分母 = 计入当前学期的班总人数。
     * 保留 targetRate / gapRate / progress / targetCount 等字段兼容旧界面。 */
    async getSemester(cutoff) {
      ensure();
      var c = cutoff || todayStr();
      var list = termMetricsOf(db.classes, db.students, c);
      var cur = termOf(c);
      var tm = list.filter(function (x) { return x.term === cur; })[0];
      var sum = tm ? {
        classes: tm.classes, den: tm.den, enrolled: tm.enrolled,
        single: tm.single, joint: tm.joint,
        refund: tm.refund, postpone: tm.postpone,
        star1Den: tm.star1Den, star1Single: tm.star1Single, star1Joint: tm.star1Joint,
        star2Den: tm.star2Den, star2Single: tm.star2Single, prepaid: tm.prepaid
      } : {
        classes: 0, den: 0, enrolled: 0, single: 0, joint: 0, refund: 0, postpone: 0,
        star1Den: 0, star1Single: 0, star1Joint: 0, star2Den: 0, star2Single: 0, prepaid: 0
      };
      sum.rate = sum.den ? sum.enrolled / sum.den : 0;
      /* 目标口径是升学率百分比（0~1），不是人数。 */
      var tr = typeof db.settings.targetRate === 'number' ? db.settings.targetRate : 0;
      sum.targetRate = (tr > 0 && tr <= 1) ? tr : 0;
      sum.hasTarget = sum.targetRate > 0;
      /* 可正可负：负数 = 已超标几个百分点 */
      sum.gapRate = sum.hasTarget ? sum.targetRate - sum.rate : 0;
      sum.progress = sum.hasTarget ? Math.min(1, sum.rate / sum.targetRate) : 0;
      sum.met = sum.hasTarget && sum.rate >= sum.targetRate;
      /* 兼容旧字段（旧页面/旧备份脚本可能还在读）。
       * 人数目标必须向上取整：111 人 × 75% = 83.25，升 83 人只有 74.77%，
       * 用 Math.round 会少算 1 人，导致「说还差 49 人，升够了却还没达标」。 */
      sum.targetCount = sum.hasTarget ? Math.ceil(sum.den * sum.targetRate - 1e-9) : 0;
      sum.gapCount = Math.max(0, sum.targetCount - sum.enrolled);
      sum.term = cur;
      return sum;
    },

    /* 学期升学率（重构后）：按学生升学时间归学期，跨班聚合。
     * 返回按学期排序的数组，每项含 den/enrolled/single/joint/rate + 学期区间。
     * 与 getSemester（旧班级累加口径）并存，新页面用这个。 */
    async getTermMetrics(cutoff) {
      ensure();
      return termMetricsOf(db.classes, db.students, cutoff || todayStr());
    },

    async getPromotionMetrics(period, month, cutoff) {
      ensure();
      return promotionMetricsOf(db.classes, db.students, period || 'total', month || '', cutoff || todayStr());
    },

    async listClasses(cutoff) {
      ensure();
      var c = cutoff || todayStr();
      var logsByStudent = groupLogs();
      return db.classes.map(function (cls) {
        var m = metricsOf(cls, logsByStudent, c);
        m.inTerm = classTermOf(cls) !== 'none';
        m.closed = !!cls.closed;
        m.openDate = cls.open_date;
        m.termId = classTermOf(cls);
        m.schedule = cls.schedule || null;
        m.plan = cls.plan || [];   /* 班级规划事项（2026-11-27），全程视图要用 */
        /* 教务班级级信息（2026-12-09）：校区 / 线上线下 / 班号，首页班级卡片要显示 */
        m.campus = cls.campus || '';
        m.edu_type = cls.edu_type || '';
        m.edu_class_no = cls.edu_class_no || '';
        /* 升学待办（2026-11-28）：级别和课次必须带出来，
         * 少了这两个，待办页拿不到「这个班是星几」，预览也匹配不到班 */
        m.level = cls.level || '';
        m.lesson_no = typeof cls.lesson_no === 'number' ? cls.lesson_no : 1;
        m.todo_from = typeof cls.todo_from === 'number' ? cls.todo_from : 1;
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
      m.inTerm = classTermOf(cls) !== 'none';
      m.closed = !!cls.closed;
      m.termId = classTermOf(cls);
      m.schedule = cls.schedule || null;
      m.plan = cls.plan || [];
      m.transfersOut = (cls.transfers_out || []).length;
      m.level = cls.level || '';
      m.lesson_no = typeof cls.lesson_no === 'number' ? cls.lesson_no : 1;
      m.todo_from = typeof cls.todo_from === 'number' ? cls.todo_from : 1;
      return m;
    },

    /* 班级名单：默认按漏斗顺序，同阶段停留久的靠前。
     * 市场连报的人照常留在名单里，带「市场」标记，只是不进有效人数。 */
    async listStudents(classId, cutoff) {
      ensure();
      var c = cutoff || todayStr();
      var logsByStudent = groupLogs();
      var out = [];
      db.students.filter(function (s) { return s.class_id === classId; })
        .forEach(function (s) {
          var st = statusAt(s, logsByStudent, c);
          var info = STATUS_BY_ID[st];
          var fl = flagsOf(s);
          var n2 = new2Of(s);
          var logs = logsByStudent[s.id] || [];
          var last = null;
          for (var i = 0; i < logs.length; i++) {
            if (logs[i].changed_at <= c) last = logs[i];
          }
          var revCls = db.classes.filter(function (x) { return x.id === s.revenue_class_id; })[0];
          /* 班级页现在也用同一张表（含资料 / 周自评列），这里补齐这两列要的字段。
           * 口径跟 listAllStudents 完全一致：心理疾病字段不计入 19 项。 */
          var pf = (db.profiles && db.profiles[s.id]) || {};
          var filled = 0;
          PROFILE_FIELDS.forEach(function (f) {
            if (f.key === 'mental_health') return;
            var v = f.key === 'name_cn' ? s.name : (f.key === 'name_en' ? s.en_name : pf[f.key]);
            if (v !== undefined && v !== null && String(v).trim() !== '') filled += 1;
          });
          var wkCount = (db.weeklies || []).filter(function (w) { return w.student_id === s.id; }).length;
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
            statusName: studentStatusName(s, st),
            consult3: consult3Of(s),
            promotion: promotionOutcome(s, db.classes.filter(function (c) { return c.id === s.class_id; })[0]),
            statusShort: info.short,
            statusOrder: info.order,
            enrolled: info.enrolled,
            flags: fl,
            isMarketJoint: !!fl.market_joint,
            isMaker: !!fl.maker,
            statusUpdatedAt: s.status_updated_at,
            days: diffDays(s.status_updated_at, c),
            lastLog: last ? logText(last) : null,
            note: s.note,
            new2Status: n2.status,
            new2Star: n2.star,
            new2Teacher: n2.teacher,
            new2Text: new2Label(n2.status, n2.star, n2.teacher),
            transferredOut: !!s.transferred_out,
            transferId: String(s.transfer_id || ''),
            weeklyCount: wkCount,
            filled: filled,
            filledTotal: 19
          });
        });
      out.sort(function (a, b) {
        if (a.statusOrder !== b.statusOrder) return a.statusOrder - b.statusOrder;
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
          var tx = logText(l);
          return {
            id: l.id,
            dim: tx.dim,
            from: tx.from,
            fromId: l.from_status,
            to: tx.to,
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
      var fl = flagsOf(s);
      var n2 = new2Of(s);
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
        enrollLevels: levelsOfStudent(s, cls),
        classStar: (function () {
          if (!cls) return -1;
          var k = classStarIndex(cls.level);
          return k >= 0 ? k : classStarIndex(cls.name);
        })(),
        enrollKind: (function () {
          var lv = levelsOfStudent(s, cls);
          var k = cls ? (classStarIndex(cls.level) >= 0 ? classStarIndex(cls.level) : classStarIndex(cls.name)) : -1;
          return enrollKindOf(lv, k);
        })(),
        statusId: st,
        statusKey: info.key,
        statusName: studentStatusName(s, st),
        consult3: consult3Of(s),
            promotion: promotionOutcome(s, db.classes.filter(function (c) { return c.id === s.class_id; })[0]),
        statusShort: info.short,
        enrolled: info.enrolled,
        flags: fl,
        isMarketJoint: !!fl.market_joint,
        isMaker: !!fl.maker,
        statusUpdatedAt: s.status_updated_at,
        promotedAt: s.promoted_at || '',
        promotedTerm: s.promoted_term || '',
        days: diffDays(s.status_updated_at, todayStr()),
        note: s.note || '',
        classClosed: !!(cls && cls.closed),
        new2Status: n2.status,
        new2Star: n2.star,
        new2Teacher: n2.teacher,
        new2Text: new2Label(n2.status, n2.star, n2.teacher),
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
      queueStudentAutoFill(studentId);
      return { ok: true };
    },

    /* ---------- 跨表自动补全 ----------
     * 录音信息表 / 学生对接表 / 周自评里已经写过、信息表还空着的字段，自动补上。
     * 只补空、不覆盖、不改原文；scanAutoFill 识别，applyAutoFill 落库。 */

    async scanAutoFill(studentId) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return { ok: false, error: '学生不存在', items: [], total: 0, direct: 0 };
      var bundle = autoFillBundle(s);
      var r = afScanStudent(bundle);
      r.evidence = afEvidence(bundle);   /* 给 AI 核对用的原始资料 */
      r.ok = true;
      r.studentId = s.id;
      r.name = s.name;
      return r;
    },

    /* 整班扫一遍。只返回「有东西可补」的学生，没得补的不占位置。 */
    async scanAutoFillMany(classId) {
      ensure();
      var rows = [];
      var total = 0, direct = 0, scanned = 0;
      db.students.forEach(function (s) {
        if (classId && classId !== 'all' && s.class_id !== classId) return;
        scanned += 1;
        var r = afScanStudent(autoFillBundle(s));
        if (!r.items.length) return;
        var cls = db.classes.filter(function (c) { return c.id === s.class_id; })[0];
        rows.push({
          studentId: s.id,
          name: s.name,
          className: cls ? cls.name : '',
          items: r.items,
          direct: r.direct
        });
        total += r.total;
        direct += r.direct;
      });
      rows.sort(function (a, b) {
        if (a.className !== b.className) return a.className < b.className ? -1 : 1;
        return a.name < b.name ? -1 : 1;
      });
      return { ok: true, rows: rows, students: rows.length, total: total, direct: direct, scanned: scanned };
    },

    async applyAutoFill(studentId, items) {
      return this.applyAutoFillBatch([{ studentId: studentId, items: items }]);
    },

    /* 批量落库：一次 save，避免 30 个学生写 30 次 localStorage / 触发 30 次云同步。
     * 每个字段写之前再查一遍当前值 —— 扫描之后老师可能刚好手动填过了，不能盖掉。 */
    async applyAutoFillBatch(rows) {
      ensure();
      var byId = {};
      db.students.forEach(function (s) { byId[s.id] = s; });
      var written = [], skipped = [], touched = {};
      db.profiles = db.profiles || {};

      (rows || []).forEach(function (row) {
        var s = byId[row.studentId];
        if (!s) return;
        var pf = db.profiles[s.id] = db.profiles[s.id] || {};
        (row.items || []).forEach(function (it) {
          var f = PROFILE_FIELDS.filter(function (x) { return x.key === it.key; })[0];
          if (!f || f.group === 'sensitive') {
            skipped.push({ studentId: row.studentId, key: it.key, why: '字段不可自动补' });
            return;
          }
          var cur = f.key === 'name_cn' ? s.name
                  : f.key === 'name_en' ? s.en_name
                  : pf[f.key];
          if (cur !== undefined && cur !== null && String(cur).trim() !== '') {
            skipped.push({ studentId: row.studentId, key: f.key, label: f.label, why: '已有值' });
            return;
          }
          var v = afCleanValue(it.value, f.kind === 'long');
          if (!v) {
            skipped.push({ studentId: row.studentId, key: f.key, label: f.label, why: '值为空' });
            return;
          }
          if (f.key === 'name_cn') {
            s.name = v;
          } else if (f.key === 'name_en') {
            s.en_name = v;
            pf.name_en = v;
          } else if (f.key === 'self_drive') {
            var n = parseInt(v, 10);
            pf[f.key] = isNaN(n) ? '' : Math.max(1, Math.min(10, n));
          } else {
            pf[f.key] = v;
          }
          written.push({
            studentId: s.id, name: s.name, key: f.key, label: f.label,
            value: v, source: String(it.source || '')
          });
          touched[s.id] = true;
        });
      });

      if (written.length) {
        db.profileTouchedAt = db.profileTouchedAt || {};
        Object.keys(touched).forEach(function (sid) { db.profileTouchedAt[sid] = todayStr(); });
        /* 留痕：谁在什么时候补了什么、从哪张表来的。老师事后能查，不靠记忆。 */
        db.autofills = db.autofills || [];
        db.autofills.push({ id: 'af' + Date.now(), at: todayStr(), items: written });
        save();
      }
      return {
        ok: true,
        written: written,
        skipped: skipped,
        count: written.length,
        students: Object.keys(touched).length
      };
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
      queueStudentAutoFill(studentId);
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
            date: r.date, title: r.title, body: r.body, stageScore: r.stage_score,
            photos: Array.isArray(r.photos) ? r.photos : []
          };
        });
    },

    /* 跟进记录累积不覆盖（FR-S-4）
     * 2026-12-07：允许只传照片不写文字（照片也算内容）。photos 只存路径，不存字节。 */
    async addRecord(studentId, data) {
      ensure();
      var photos = Array.isArray(data && data.photos) ? data.photos : [];
      if (!data || (!String(data.title || '').trim() && !String(data.body || '').trim() && !photos.length)) {
        return { ok: false, error: '标题、正文、照片至少填一项' };
      }
      var rec = {
        id: 'r' + Date.now() + Math.floor(Math.random() * 1000),
        student_id: studentId,
        type: RECORD_TYPES.some(function (t) { return t.key === data.type; }) ? data.type : 'other',
        date: data.date || todayStr(),
        title: String(data.title).trim(),
        body: String(data.body || ''),
        photos: photos,
        stage_score: '',
        created_at: todayStr()
      };
      db.records.push(rec);
      save();
      queueStudentAutoFill(studentId);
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
      if ('photos' in patch) r.photos = Array.isArray(patch.photos) ? patch.photos : [];
      save();
      queueStudentAutoFill(r.student_id);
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

    /* ---------- 周自评 ---------- */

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
      queueStudentAutoFill(studentId);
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
      queueStudentAutoFill(w.student_id);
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
      queueStudentAutoFill(studentId);
      return { ok: true, written: written, skipped: skipped };
    },

    async listPastes(studentId) {
      ensure();
      return (db.pastes || [])
        .filter(function (x) { return x.student_id === studentId; })
        .sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; })
        .map(function (x) { return { id: x.id, kind: x.kind, at: x.created_at, raw: x.raw_text }; });
    },

    /* 改阶段：单击即生效，只追加日志，不做二次确认。
     * 只接受 8 个阶段 id；老的 1/5/7/10 属于历史值，不能再写进去。
     * 返回 { ok, fromId, toId, fromName, toName } 供界面做撤销入口。 */
    async setStatus(studentId, statusId, reason, promotedAt, promotedTerm) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return { ok: false, error: '学生不存在' };
      statusId = +statusId;
      if (!isStageId(statusId)) return { ok: false, error: '状态不存在' };
      var previousConsult3 = consult3Of(s);
      if (classStarOf(s) === 1 && typeof s.star3_prepaid !== 'boolean') s.star3_prepaid = star3Prepaid(s, { level: 'star2' });
      var from = stageIdOf(s.current_status);
      if (from === statusId) return { ok: false, error: '状态未变化' };
      /* 升学时间：切到单报(3)/连报(2)时，必须有 promoted_at 或 promoted_term，
       * 否则学期升学率无法归期。允许只给学期标签（快捷归期），具体日期选填。 */
      var isEnroll = (statusId === 3 || statusId === 2);
      if (isEnroll) {
        var at = (promotedAt && /^\d{4}-\d{2}-\d{2}$/.test(String(promotedAt))) ? String(promotedAt) : '';
        var tm = String(promotedTerm || '').trim();
        if (!at && !tm) return { ok: false, error: '请先填升学时间（本学期/下学期，或具体日期）', needPromotedAt: true };
        /* 给了日期就按日期归期；只给标签就用标签。两者都给了以日期为准。 */
        if (!tm && at) tm = termOf(at);
        if (!at && tm && !/^\d{4}(春|秋)$/.test(tm)) return { ok: false, error: '学期标签格式不对' };
        s.promoted_at = at;
        s.promoted_term = tm;
        /* 2026-12-10：单报/连报反过来也要把「已报级别」补齐，
         * 不然面板上勾选和状态会打架（手机 App / 星使走的是这条老路径）。 */
        var lvSync = levelsFromStatus(statusId, classStarOf(s));
        s.enroll_levels = lvSync;
        s.enroll_level = enrollLevelsLabel(lvSync);
      } else {
        /* 退回其他阶段：清空升学时间（按决策「退回就清空」）。 */
        if (s.promoted_at || s.promoted_term) {
          s.promoted_at = '';
          s.promoted_term = '';
        }
      }
      s.current_status = statusId;
      /* 老接口仍可改阶段；离开三咨时取消三咨勾选。 */
      delete s.consult3_statuses;
      s.consult3_statuses = consult3Of(s);
      s.status_updated_at = todayStr();
      db.status_logs.push({
        id: studentId + '-l' + db.status_logs.length,
        student_id: studentId,
        dim: 'stage',
        from_status: from,
        to_status: statusId,
        from_consult3: previousConsult3, to_consult3: s.consult3_statuses.slice(),
        changed_at: todayStr(),
        changed_by: 'cici',
        reason: reason || ''
      });
      recalcClass(s.class_id);
      save();
      return {
        ok: true,
        fromId: from, toId: statusId,
        fromName: STATUS_BY_ID[from].name,
        toName: STATUS_BY_ID[statusId].name
      };
    },

    /* 三咨三个选项独立勾选；同一个学生只计一次已升学。 */
    async setConsult3(studentId, selections, opts) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return { ok: false, error: '学生不存在' };
      if (!Array.isArray(selections) || selections.some(function (x) { return CONSULT3_OPTIONS.indexOf(x) < 0; })) {
        return { ok: false, error: '请选择已报星二、已报星三或连报' };
      }
      var o = opts || {};
      var selected = normalizeConsult3(selections);
      var previous = consult3Of(s);
      var cls = db.classes.filter(function (c) { return c.id === s.class_id; })[0];
      var beforeOutcome = promotionOutcome(s, cls);
      var prepaid = promotionLevel(cls) === 1 && (star3Prepaid(s, cls) || selected.indexOf('连报') >= 0);
      var afterOutcome = promotionOutcome(Object.assign({}, s, { current_status: 3, consult3_statuses: selected, star3_prepaid: prepaid }), cls);
      var from = stageIdOf(s.current_status);
      var to = consult3Stage(selected, promotionLevel(cls)) || ((from === 2 || from === 3) ? 4 : from);
      var changed = JSON.stringify(previous) !== JSON.stringify(selected);
      if (!changed && from === to) return { ok: true, changed: false, selections: selected, statusId: to };
      /* 切换三咨选项保留已有升学归期，避免改标签把历史业绩搬到本学期。 */
      if (afterOutcome.enrolled) {
        var newlyPromoted = !beforeOutcome.enrolled;
        var at = o.promotedAt || (!newlyPromoted ? s.promoted_at : '') || '';
        var tm = (o.promotedAt ? termOf(o.promotedAt) : o.promotedTerm) || (!newlyPromoted ? s.promoted_term : '') || (at ? termOf(at) : currentTerm());
        if ((at && !/^\d{4}-\d{2}-\d{2}$/.test(at)) || !/^\d{4}(春|秋)$/.test(tm)) {
          return { ok: false, error: '升学时间格式不对' };
        }
        s.promoted_at = at;
        s.promoted_term = tm;
      } else {
        s.promoted_at = '';
        s.promoted_term = '';
      }
      if (promotionLevel(cls) === 1) s.star3_prepaid = prepaid;
      s.consult3_statuses = selected;
      s.current_status = to;
      s.status_updated_at = todayStr();
      db.status_logs.push({
        id: studentId + '-l' + db.status_logs.length, student_id: studentId,
        dim: 'stage', from_status: from, to_status: to,
        from_consult3: previous, to_consult3: selected.slice(),
        changed_at: todayStr(), changed_by: 'cici',
        reason: o.reason || ('三咨改为：' + (selected.join('、') || '未选择，返回二咨·父母支持'))
      });
      recalcClass(s.class_id);
      save();
      return { ok: true, changed: true, selections: selected, statusId: to };
    },

    async setStar3Prepaid(studentId, value) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s || classStarOf(s) !== 1) return { ok: false, error: '仅星二班可修正提前报名归属' };
      var cls = { level: 'star2' }, from = star3Prepaid(s, cls);
      s.star3_prepaid = !!value;
      if (!value && consult3Of(s).indexOf('连报') >= 0) {
        await this.setConsult3(studentId, ['已报星二', '已报星三'], { reason: '修正为星二阶段报名' });
      }
      if (value) { s.promoted_term = ''; s.promoted_at = ''; }
      else if (promotionOutcome(s, cls).enrolled && !s.promoted_term) s.promoted_term = currentTerm();
      db.status_logs.push({ id: studentId + '-l' + db.status_logs.length, student_id: studentId,
        dim: 'star3_prepaid', from_status: from ? 1 : 0, to_status: value ? 1 : 0,
        changed_at: todayStr(), changed_by: 'cici', reason: '修正星三是否在星一阶段提前报名' });
      save();
      return { ok: true };
    },

    /* 兼容旧的级别批量接口。
     * 勾选一变，单报/连报跟着重算 —— 老师不用再自己判断该点哪个。
     *   levels: ['星一','星二',...]（顺序无所谓，内部会归一到 星一→星三）
     *   opts: { promotedAt, promotedTerm, reason }
     * 归期缺省用本学期：升学率按学期归口，缺了归期这个学生会从报表里消失。 */
    async setEnrollLevels(studentId, levels, opts) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return { ok: false, error: '学生不存在' };
      var o = opts || {};
      var cls = db.classes.filter(function (x) { return x.id === s.class_id; })[0];
      var star = cls ? (classStarIndex(cls.level) >= 0 ? classStarIndex(cls.level) : classStarIndex(cls.name)) : -1;
      var lv = normalizeEnrollLevels(levels);
      var kind = enrollKindOf(lv, star);
      var from = stageIdOf(s.current_status);
      var to = kind.statusId;
      var wasEnroll = (from === 3 || from === 2);
      var changed = false;

      s.enroll_levels = lv;
      s.enroll_level = enrollLevelsLabel(lv);

      if (to && to !== from) {
        var at = (o.promotedAt && /^\d{4}-\d{2}-\d{2}$/.test(String(o.promotedAt))) ? String(o.promotedAt) : '';
        var tm = String(o.promotedTerm || '').trim();
        if (!tm && at) tm = termOf(at);
        if (!tm) tm = currentTerm();
        if (!/^\d{4}(春|秋)$/.test(tm)) tm = currentTerm();
        s.promoted_at = at;
        s.promoted_term = tm;
        s.current_status = to;
        s.status_updated_at = todayStr();
        db.status_logs.push({
          id: studentId + '-l' + db.status_logs.length,
          student_id: studentId,
          dim: 'stage',
          from_status: from,
          to_status: to,
          changed_at: todayStr(),
          changed_by: 'cici',
          reason: o.reason || ('已报级别改为 ' + (enrollLevelsLabel(lv) || '未报名') + '，自动判定为' + (to === 2 ? '连报' : '单报'))
        });
        changed = true;
      } else if (!to && wasEnroll) {
        /* 级别全取消 → 退出单报/连报，退回二咨·父母支持（原来一定是二咨之后的人） */
        s.promoted_at = '';
        s.promoted_term = '';
        s.current_status = 4;
        s.status_updated_at = todayStr();
        db.status_logs.push({
          id: studentId + '-l' + db.status_logs.length,
          student_id: studentId,
          dim: 'stage',
          from_status: from,
          to_status: 4,
          changed_at: todayStr(),
          changed_by: 'cici',
          reason: o.reason || '已报级别清空，退回二咨·父母支持'
        });
        changed = true;
      } else if (to && to === from) {
        /* 状态没变，但老师可能在改归期 */
        if (o.promotedTerm || o.promotedAt) {
          var at2 = (o.promotedAt && /^\d{4}-\d{2}-\d{2}$/.test(String(o.promotedAt))) ? String(o.promotedAt) : '';
          var tm2 = String(o.promotedTerm || '').trim();
          if (!tm2 && at2) tm2 = termOf(at2);
          if (tm2 && /^\d{4}(春|秋)$/.test(tm2)) { s.promoted_at = at2; s.promoted_term = tm2; changed = true; }
          else if (at2) { s.promoted_at = at2; changed = true; }
        }
      }

      delete s.consult3_statuses;
      s.consult3_statuses = consult3Of(s);
      recalcClass(s.class_id);
      save();
      return {
        ok: true, changed: changed,
        levels: lv, statusId: stageIdOf(s.current_status),
        kind: kind.statusId, beyond: kind.beyond,
        promotedTerm: s.promoted_term || '', promotedAt: s.promoted_at || ''
      };
    },

    /* 只改升学归期（学期标签 / 具体日期），不动阶段本身。
     * 面板里「升学时间」那一行改学期时走这里，否则选了学期等于白选。 */
    async setPromotedTerm(studentId, term, at) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return { ok: false, error: '学生不存在' };
      var t = String(term || '').trim();
      var d2 = (at && /^\d{4}-\d{2}-\d{2}$/.test(String(at))) ? String(at) : '';
      if (t && !/^\d{4}(春|秋)$/.test(t)) return { ok: false, error: '学期标签格式不对' };
      if (!t && d2) t = termOf(d2);
      if (!t && !d2) return { ok: false, error: '先选一个学期或日期' };
      s.promoted_term = t;
      s.promoted_at = d2;
      save();
      return { ok: true, promotedTerm: t, promotedAt: d2 };
    },

    /* 改标记（市场连报 / 创客）。value 传 true / false，同样的值不重复写日志。 */
    async setFlag(studentId, key, value, reason) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return { ok: false, error: '学生不存在' };
      var def = null;
      FLAGS.forEach(function (f) { if (f.key === key) def = f; });
      if (!def) return { ok: false, error: '没有这个标记' };
      var from = !!s[key];
      var to = !!value;
      if (from === to) return { ok: false, error: '没有变化' };
      s[key] = to;
      s.status_updated_at = s.status_updated_at || todayStr();
      db.status_logs.push({
        id: studentId + '-l' + db.status_logs.length,
        student_id: studentId,
        dim: key,
        from_status: from ? 1 : 0,
        to_status: to ? 1 : 0,
        changed_at: todayStr(),
        changed_by: 'cici',
        reason: reason || ''
      });
      recalcClass(s.class_id);   /* 市场连报会改有效人数 */
      save();
      return { ok: true, key: key, from: from, to: to, name: def.name };
    },

    /* 改结课去向（2026-11-28）：星一结课后去了星二/星三的哪个老师班上。
     * 只在已结课的班里用。跟 setStatus / setFlag 的三个关键区别：
     *   1) 绝对不碰 status_updated_at —— 去向不是漏斗阶段，写它会清零「同阶段停留天数」，
     *      名单排序（按 days）和首页待办口径会一起歪。
     *   2) 不调 recalcClass —— 有效人数 / 升学率一个数都不变。
     *   3) 值没变化返回 {ok:true, skipped:true}，既不写库也不写日志（幂等）。 */
    async setNew2(studentId, status, star, teacher, reason) {
      ensure();
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!s) return { ok: false, error: '学生不存在' };

      var to = (status === 'started') ? 'started' : 'none';
      var st = (to === 'started' && (star === '星二' || star === '星三')) ? star : '';
      var tc = String(teacher || '').trim().slice(0, 12);
      var cur = new2Of(s);
      if (cur.status === to && cur.star === st && cur.teacher === tc) {
        return { ok: true, skipped: true };
      }

      s.new2_status = to;
      s.new2_star = st;
      s.new2_teacher = tc;
      s.new2_updated_at = todayStr();   /* 只留痕，不参与任何日期计算 */

      db.status_logs.push({
        id: studentId + '-l' + db.status_logs.length,
        student_id: studentId,
        dim: 'new2',
        from_status: cur.status === 'started' ? 1 : 0,
        to_status: to === 'started' ? 1 : 0,
        from_text: new2Label(cur.status, cur.star, cur.teacher),
        to_text: new2Label(to, st, tc),
        changed_at: todayStr(),
        changed_by: 'cici',
        reason: reason || ''
      });
      save();
      return { ok: true, from: new2Label(cur.status, cur.star, cur.teacher), to: new2Label(to, st, tc) };
    },

    /* 首页待办 = 卡在转化漏斗中段、需要老师主动推的两类。
     * 口径与班级详情页的红色标记完全一致（一咨·父母不知道 / 二咨·父母不支持），
     * 市场连报的人不算在内 —— 他们不在本班的转化漏斗里。 */
    async getTodos() {
      ensure();
      var logsByStudent = groupLogs();
      var c = todayStr();
      var unaware = 0, oppose = 0;
      db.students.forEach(function (s) {
        var st = statusAt(s, logsByStudent, c);
        if (flagsOf(s).market_joint) return;
        if (st === 9) unaware += 1;
        if (st === 6) oppose += 1;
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
          return st.class_id === cls.id && !st.market_joint;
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
        unaware: unaware,
        oppose: oppose,
        total: unaware + oppose,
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
      if (!termOf(openDate)) return { ok: false, error: '开班日期格式不对' };

      var name = String(d.name || '').trim();
      if (!name) return { ok: false, error: '请填班级名称' };
      if (name.length > 24) return { ok: false, error: '班级名称太长' };
      if (db.classes.some(function (c) { return c.name === name; })) {
        return { ok: false, error: '已经有一个叫「' + name + '」的班了' };
      }

      /* 级别必选：空着就不知道该套哪份待办清单，宁可建不了也不能猜。
       * （班名里能认出「星二」「星3」时由表单自动预选，这里是最后一道拦） */
      var lvl = String(d.level || '').trim();
      if (!todoLevelOk(lvl)) return { ok: false, error: '请选择班级级别（星1 / 星2 / 星3）' };

      var c = {
        id: 'c' + Date.now() + Math.floor(Math.random() * 100),
        name: name,
        /* 所属学期（2026-12-09 重构）：存学期标签 '2026秋'/'2026春'。
         * 老师可手动选；不选就按开班日期自动归学期。可随时改（见 updateClass）。 */
        term_id: (function () {
          var t = String(d.termId || '').trim();
          if (t === 'none') return 'none';
          if (/^\d{4}(春|秋)$/.test(t)) return t;
          if (d.inTerm === false) return 'none';
          return termOf(openDate);
        })(),
        in_term: d.inTerm !== false,
        start_date: openDate,
        open_date: openDate,
        /* 班级级别 + 当前课次（2026-11-28 升学待办）
         * level 决定加载哪套待办模板；lesson_no 决定哪些任务该做了。
         * 两个都必填，不填就不知道该给这个班看什么清单。 */
        level: todoLevelOr(lvl),
        lesson_no: 1,
        /* 课次自动推进基准（2026-12-07）：从建班这周起，每周一 +2 课。
         * 老师改课次时会重置这两个字段，详见 updateClass 的 lessonNo 分支。 */
        lesson_anchor_week: weekStart(todayStr()),
        lesson_base_no: 1,
        /* 考核起点：这个班从第几课开始纳入升学待办。
         * 中途开始用的班设成当前课次，之前的不会被判逾期 ——
         * 否则一打开满屏红，老师直接不看这个页面了。 */
        todo_from: 1,
        total_students: 0,
        market_joint_count: 0,
        effective_count: 0,
        closed: d.closed === true,
        plan: normalizePlanItems(d.plan),
        note: String(d.note || '')
      };
      c.in_term = c.term_id !== 'none';
      db.classes.push(c);
      save();
      hoSyncSoon();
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
      if ('inTerm' in patch && !('termId' in patch)) {
        c.in_term = !!patch.inTerm;
        c.term_id = patch.inTerm ? currentTerm() : 'none';
      }
      /* 所属学期（2026-12-09）：老师可随时改班级归哪个学期。
       * termId 传学期标签（'2026秋'）算入该学期；传 'none' 表示不算任何学期；
       * 传空/非法值则回退按开班日期自动归。 */
      if ('termId' in patch) {
        var tt = String(patch.termId || '').trim();
        if (tt === 'none') c.term_id = 'none';
        else if (/^\d{4}(春|秋)$/.test(tt)) c.term_id = tt;
        else c.term_id = termOf(patch.openDate) || termOf(c.open_date) || termOf(c.start_date) || '';
        c.in_term = c.term_id !== 'none';
      }
      var closedChanged = false, closedNew = false;
      if ('closed' in patch) {
        closedChanged = (!!patch.closed !== !!c.closed);
        closedNew = !!patch.closed;
        c.closed = !!patch.closed;
      }
      if ('openDate' in patch && /^\d{4}-\d{2}-\d{2}$/.test(patch.openDate)) {
        c.open_date = patch.openDate;
        c.start_date = patch.openDate;
      }
      if ('plan' in patch) c.plan = normalizePlanItems(patch.plan);
      /* 班级级别 / 当前课次（2026-11-28）
       * 级别只在没人填过待办时才允许改 —— 已经填过再改级别，那批留痕就
       * 挂在了另一套清单的 taskId 上，等于凭空消失。 */
      if ('level' in patch) {
        var lv = String(patch.level || '').trim();
        if (!todoLevelOk(lv)) return { ok: false, error: '班级级别只能是星1 / 星2 / 星3' };
        if (lv !== c.level) {
          var used = (db.todoLog || []).some(function (x) {
            return x.class_id === classId && !x.revoked;
          });
          if (used) return { ok: false, error: '这个班已经有待办留痕了，改级别会让记录对不上清单。确实要改，先把留痕清空' };
          c.level = lv;
        }
      }
      if ('lessonNo' in patch) {
        var ln = parseInt(patch.lessonNo, 10);
        if (isNaN(ln) || ln < 1) return { ok: false, error: '课次要从 1 开始' };
        if (ln > 200) return { ok: false, error: '课次超过 200 了，检查一下是不是填错' };
        c.lesson_no = ln;
        /* 手改课次 = 重设自动推进的基准：从本周一算起，往后每周 +2。
         * 不重置的话，老师今天改完下周又会被旧基准顶上去。 */
        c.lesson_anchor_week = weekStart(todayStr());
        c.lesson_base_no = ln;
      }
      if ('todoFrom' in patch) {
        var tf = parseInt(patch.todoFrom, 10);
        if (isNaN(tf) || tf < 1) return { ok: false, error: '考核起点要从 1 开始' };
        if (tf > 200) return { ok: false, error: '考核起点太大了' };
        c.todo_from = tf;
      }
      save();
      hoSyncSoon();
      /* 结课 / 恢复开课：顺手把跟进待办同步掉，否则结课班的「跟进 某某」
       * 会一直躺在待办里天天提醒老师去做一件不用做的事。 */
      var synced = 0;
      if (closedChanged) {
        try { synced = (await this.syncClosedFollowTasks(classId, closedNew) || {}).count || 0; } catch (e) {}
      }
      return { ok: true, followTasksSynced: synced };
    },

    /* 班级结课 / 恢复开课 → 同步该班学生的「跟进」待办。
     * 结课：未完成的跟进待办标成「已跳过」，打 closed_skip 标记（不删除，可逆）。
     * 恢复：只把被结课自动跳过的恢复回来；老师手动改过状态的不碰。
     * 认 ref 前缀 'fu:'（跟进抽屉保存时生成的就是这个形状）。 */
    async syncClosedFollowTasks(classId, closed) {
      ensure();
      var ids = {};
      db.students.forEach(function (s) { if (s.class_id === classId) ids[s.id] = 1; });
      var n = 0;
      (db.tasks || []).forEach(function (t) {
        var ref = String(t.ref || '');
        if (ref.indexOf('fu:') !== 0) return;
        var sid = ref.split(':')[1] || '';
        if (!ids[sid]) return;
        if (closed) {
          if (t.done || t.status === 'completed' || t.status === 'skipped') return;
          t.status = 'skipped';
          t.done = false;
          t.closed_skip = true;
          n++;
        } else if (t.closed_skip) {
          if (t.status !== 'skipped') { t.closed_skip = false; return; }   /* 老师手动动过，尊重 */
          t.status = 'pending_followup';
          t.done = false;
          t.closed_skip = false;
          n++;
        }
      });
      if (n) save();
      return { ok: true, count: n };
    },

    /* ---------- 班级规划事项（2026-11-27） ----------
     * 事项挂在班级上，形状开放。增删改都只动这一个班，不碰别的数组。 */
    async addPlanItem(classId, item) {
      ensure();
      var c = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!c) return { ok: false, error: '班级不存在' };
      var one = normalizePlanItems([item || {}])[0];
      c.plan = c.plan || [];
      c.plan.push(one);
      save();
      return { ok: true, item: one, plan: c.plan };
    },

    async updatePlanItem(classId, itemId, patch) {
      ensure();
      var c = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!c) return { ok: false, error: '班级不存在' };
      c.plan = c.plan || [];
      var idx = -1;
      c.plan.forEach(function (it, i) { if (it.id === itemId) idx = i; });
      if (idx < 0) return { ok: false, error: '事项不存在' };
      var merged = Object.assign({}, c.plan[idx], patch || {});
      c.plan[idx] = normalizePlanItems([merged])[0];
      c.plan[idx].id = itemId;   /* id 不可被 patch 改掉 */
      save();
      return { ok: true, item: c.plan[idx], plan: c.plan };
    },

    async removePlanItem(classId, itemId) {
      ensure();
      var c = db.classes.filter(function (x) { return x.id === classId; })[0];
      if (!c) return { ok: false, error: '班级不存在' };
      c.plan = (c.plan || []).filter(function (it) { return it.id !== itemId; });
      save();
      return { ok: true, plan: c.plan };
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
      hoSyncSoon();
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

      /* 默认：一咨·父母不知道 + 市场连报否 + 创客否。
       * 传 statusId=1（老接口）视为「市场连报」，阶段仍落默认。 */
      var statusId = +d.statusId;
      var legacyMJ = statusId === 1;
      if (!isStageId(statusId)) statusId = 9;
      var mj = (typeof d.marketJoint === 'boolean') ? d.marketJoint : legacyMJ;
      var mk = (typeof d.maker === 'boolean') ? d.maker : false;

      /* 建档级别独立于咨询进度：默认星一，选星二/星三不自动改变阶段。 */
      var levels = Array.isArray(d.enrollLevels)
        ? normalizeEnrollLevels(d.enrollLevels)
        : [d.enrollLevel == null ? '星一' : String(d.enrollLevel).trim()];
      if (levels.length !== 1 || STAR_LEVELS.indexOf(levels[0]) < 0) {
        return { ok: false, error: '已报级别请选择星一、星二或星三' };
      }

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
        revenue_teacher_id: String((db.settings && db.settings.teacherName) || ''),
        enroll_levels: levels,
        enroll_level: enrollLevelsLabel(levels),
        initial_status: statusId,
        current_status: statusId,
        /* 建档时就已是单报/连报：归期默认本学期，不然升学率虚报不到这一期 */
        promoted_at: '',
        promoted_term: (statusId === 2 || statusId === 3) ? currentTerm() : '',
        market_joint: mj,
        maker: mk,
        growth_confirmed: false,
        status_updated_at: String(d.joinDate || cls.open_date),
        note: '',
        /* 结课去向：建档时一律「未开班」（= 库存），等结课后老师在名单里改。
         * 在课中的班不显示这个字段，填了也不影响任何统计。 */
        new2_status: 'none',
        new2_star: '',
        new2_teacher: '',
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

    /* 批量加人：一次传 [{name, enName, statusId, enrollLevel(enrollLevels)}] */
    async createStudents(list, classId) {
      ensure();
      var ok = 0, fail = [];
      for (var i = 0; i < list.length; i++) {
        var r = await this.createStudent({
          classId: classId,
          name: list[i].name,
          enName: list[i].enName,
          statusId: list[i].statusId,
          enrollLevel: list[i].enrollLevel,
          enrollLevels: list[i].enrollLevels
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
          if (stageIdOf(st.current_status) !== 11) { await this.setStatus(st.id, 11, '整班升学：标记退款'); refunded += 1; }
          continue;
        }
        if (mv.action === 'postpone') {
          if (stageIdOf(st.current_status) !== 12) { await this.setStatus(st.id, 12, '整班升学：标记延期'); postponed += 1; }
          continue;
        }
        if (mv.action !== 'move') continue;

        var cur = stageIdOf(st.current_status === undefined || st.current_status === null ? st.initial_status : st.current_status);
        from.transfers_out.push(Object.assign(promotionSnapshot(st, from), { toClassId: toId }));
        enterPromotionClass(st, from, to);
        st.class_id = toId;
        st.revenue_class_id = toId;
        st.status_updated_at = todayStr();
        db.status_logs.push({
          id: st.id + '-l' + db.status_logs.length,
          student_id: st.id,
          dim: 'stage',
          from_status: cur, to_status: cur,
          changed_at: todayStr(),
          changed_by: 'cici',
          reason: '整班升学：' + from.name + ' → ' + to.name
        });
        moved += 1;
      }

      /* 新班还没排课就沿用原班的课表，省得老师重设一遍 */
      if (!to.schedule && from.schedule) to.schedule = JSON.parse(JSON.stringify(normSchedule(from.schedule)));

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
     * 数据主存在云端（已登录时）；本地浏览器只是缓存。
     * 但导出备份仍有价值：万一云端出问题，本机还有一份可恢复。
     * 所以记一个"上次导出时间"，到点就在首页提醒她存一份。 */

    async backupStatus() {
      ensure();
      var hasData = (db.classes && db.classes.length) || (db.students && db.students.length);
      /* 2026-12-07：从 7 天改成 30 天。数据主存在云端，导出只是异地副本，
       * 每天催老师点一次备份没有意义 —— 那是服务器的活，不是老师的活。 */
      var remindDays = (db.meta && db.meta.remindDays) || 30;
      var lastAt = db.meta ? (db.meta.lastBackupAt || null) : null;
      var days = null;
      if (lastAt) days = Math.floor((Date.now() - lastAt) / 86400000);
      /* 从没备份过：用「第一次见到这份数据」的时间当基准，
       * 而不是一上来就 need=true —— 否则老师每天开首页都会看到同一条提醒。 */
      var need = false;
      if (hasData) {
        if (!lastAt) {
          var firstSeen = (db.meta && db.meta.firstSeenAt) || null;
          if (firstSeen) need = Math.floor((Date.now() - firstSeen) / 86400000) >= remindDays;
        } else {
          need = days >= remindDays;
        }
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
      var sent = await withAuthRetry(function () { return cloud.auth.sendOtp({ phone: p }); }, 3);
      if (sent.error) {
        var em = sent.error.message || '';
        return { ok: false, error: authTransient(em)
          ? '云端认证这会儿有点挤，再点一次「获取验证码」通常就好了'
          : (em || '验证码没发出去，稍后再试') };
      }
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
      var done = await withAuthRetry(function () { return cloud.auth.verifyOtp(payload); }, 2);
      if (done.error) {
        /* 可能上一次其实已经验过了、只是回包丢在坏网关上：先看会话在不在 */
        var sess = await cloudSession();
        if (sess) { pendingOtp = null; await refreshCloudState(); return { ok: true, recovered: true }; }
        return { ok: false, error: done.error.message || '验证码不对或已过期' };
      }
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
      if (r.error) {
        var em = r.error.message || '手机号或密码不对';
        /* 「账号不存在 / 密码错」是确定性结果，不是网络抖动 —— 标 fatal 让上层别再重试 */
        var fatal = /invalid_username_or_password|username or password incorrect|账号不存在/i.test(em);
        return {
          ok: false,
          fatal: fatal,
          error: fatal
            ? '这个手机号还没在这个站注册过（或者密码不对）。第一次用请点下面「验证码登录」，验证后设个密码，以后就能用密码进。'
            : em
        };
      }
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

    /* 某班某天要交作业的人（2026-12-07 按老师口径重写）。
     * 以前排除市场连报，是以为他们不在这个班上课；老师纠正：只要人在班里有课，
     * 作业就要记，市场连报也一样。现在只排除退款(11) / 延期(12) 两种 —— 这两种
     * 已经不学了，催作业没意义。其余阶段（含市场连报标记、各咨询阶段）全部计入。
     * 状态按「截至当天」回放：某天还没退款的学生照常计入那天的名单。 */
    async homeworkRoster(classId, date) {
      ensure();
      var logsByStudent = groupLogs();
      var cut = date || todayStr();
      return db.students
        .filter(function (s) {
          if (s.class_id !== classId) return false;
          var st = statusAt(s, logsByStudent, cut);
          if (st === 11 || st === 12) return false;   /* 退款 / 延期，不再催作业 */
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
        var aliasId = wkAliases[w.senderName] || wkAliases[w.conversationName];
        if (aliasId) {
          var st = students.filter(function (x) { return x.id === aliasId; })[0];
          if (st) hit = { student: st, ambiguous: false };
          fromAlias = !!st;
        }
        if (!hit) hit = matchWechatSubmissionToStudent(w, students);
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
        if (r.conversationName) db.wkAliases[r.conversationName] = r.studentId;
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
     * items=[{id,senderName,raw}]（从预览行里挑出来的），fields 用哪个 kind 就传哪套。
     * template=老师自存模板的解读文本，有则优先按模板对应，空则退回默认字段表。 */
    async wechatRefine(kind, fields, items, students, template) {
      ensure();
      var r = await wxPost({ action: 'refine', kind: kind, fields: fields, items: items, students: students, template: template || '' });
      return r;
    },

    /* 接龙 AI 复核：整张表原文交给模型独立重抠一遍，和本地解析对比报差异。
     * localRows=[{name,marks}]，students=本班花名册，template=老师自存接龙模板解读。 */
    async wechatJielongVerify(raw, localRows, students, template) {
      ensure();
      return wxPost({
        action: 'refine', kind: 'jielong',
        raw: String(raw || ''),
        local: (localRows || []).map(function (r) { return { name: r.name, marks: r.marks }; }),
        students: students || [],
        template: template || ''
      });
    },

    /* 老师自存模板：AI 解读（把贴的模板原文解读成结构化描述）。调 /api/template/parse。 */
    async parseTemplate(kind, raw) {
      ensure();
      var url = TMPL_ENDPOINT;
      try {
        var res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-asr-token': WX_TOKEN },
          body: JSON.stringify({ kind: kind, raw: String(raw || '') })
        });
        var j = null;
        try { j = await res.json(); } catch (e) { j = null; }
        if (!j) return { ok: false, message: '模板解读服务没返回内容（' + res.status + '）' };
        return j;
      } catch (e) {
        return { ok: false, code: 'Network', message: '连不上本地服务（' + String(e && e.message || e) + '）。请确认已启动工作台本地版' };
      }
    },

    /* 保存/删除老师自存模板到 db.myTemplates 并同步云端。 */
    getMyTemplates() {
      ensure();
      if (!db.myTemplates) db.myTemplates = { weekly: {}, profile: {}, homework: {} };
      return db.myTemplates;
    },
    /* 老师自存模板（周自评 / 信息表 / 接龙表的原文 + AI 解读结果）。
     * 2026-11-28 改名：原来叫 saveTemplate/deleteTemplate，和上面的
     * 「固定规则模板」同名，后定义者覆盖了前者，导致待办里的固定规则
     * 存不进 db.templates（测试 14 项失败的根因）。两个功能必须不同名。 */
    saveMyTemplate(kind, raw, parsed) {
      ensure();
      if (!db.myTemplates) db.myTemplates = { weekly: {}, profile: {}, homework: {} };
      if (!db.myTemplates[kind]) db.myTemplates[kind] = {};
      db.myTemplates[kind].raw = String(raw || '');
      db.myTemplates[kind].parsed = parsed || db.myTemplates[kind].parsed || null;
      db.myTemplates[kind].savedAt = Date.now();
      save();
      return { ok: true };
    },
    deleteMyTemplate(kind) {
      ensure();
      if (db.myTemplates && db.myTemplates[kind]) {
        db.myTemplates[kind] = { raw: '', parsed: null, savedAt: 0 };
        save();
      }
      return { ok: true };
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
        var aliasId = wkAliases[r.senderName] || wkAliases[r.conversationName];
        if (aliasId) {
          var st = students.filter(function (x) { return x.id === aliasId; })[0];
          if (st) hit = { student: st, ambiguous: false };
          fromAlias = !!st;
        }
        if (!hit) hit = matchWechatSubmissionToStudent(r, students);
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
        var aliasId = wkAliases[w.senderName] || wkAliases[w.conversationName];
        if (aliasId) {
          var st = students.filter(function (x) { return x.id === aliasId; })[0];
          if (st) hit = { student: st, ambiguous: false };
          fromAlias = !!st;
        }
        if (!hit) hit = matchWechatSubmissionToStudent(w, students);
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
        db.wkAliases = db.wkAliases || {};
        if (r.senderName) db.wkAliases[r.senderName] = r.studentId;
        if (r.conversationName) db.wkAliases[r.conversationName] = r.studentId;
        var hasAny = Object.keys(r.fields || {}).some(function (k) { return String(r.fields[k] || '').trim(); });
        if (!hasAny) { skippedEmpty += 1; continue; }
        var res = await this.applyRecognition(r.studentId, r.fields, { rawText: String(r.raw || '') });
        if (res.ok) applied.push({ studentId: r.studentId, written: res.written.length, skipped: res.skipped.length });
        else skippedEmpty += 1;
      }
      return { ok: true, applied: applied, appliedCount: applied.length,
        skippedNoMatch: skippedNoMatch, skippedEmpty: skippedEmpty, skippedOff: skippedOff };
    },

    /* ================= 晨讲表导入 =================
     * 教务发的晨讲表（列：序号/姓名/学校/专业/晨讲讲师名），按「姓名 + 学校/专业」双重校验
     * 对应到系统里的学生，把「晨讲」字段写进档案。对不上的返回 unmatched 让老师手动指认。
     *
     * parseChengjiang(text)：把粘贴/OCR 出来的表格文字解析成 [{name, school, major, chenjiang}]。
     *   兼容三种形态：① 制表符/Tab 分隔（从 Excel 复制出来最常见）；② 空格/全角空格分隔；
     *   ③ 竖线分隔（AI 读图输出用「姓名｜学校｜专业｜讲师」）。表头行自动跳过。
     * previewChengjiang(text)：解析 + 按姓名/学校/专业匹配学生，返回待确认行，不落库。
     * applyChengjiang(rows)：把确认过的行批量写 chenjiang 字段（覆盖模式，老师已确认）。 */
    parseChengjiang(text) {
      var raw = String(text || '').replace(/\r/g, '');
      var lines = raw.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
      var rows = [];
      lines.forEach(function (ln) {
        /* 三种分隔符：Tab、全角空格、竖线（全角｜和半角|）。多空格算一个分隔。 */
        var cells = ln.split(/\t|\u3000|｜|\|| {2,}|\s{2,}/).map(function (c) { return c.trim(); }).filter(function (c) { return c !== ''; });
        if (cells.length < 2) return;   /* 不够两列，不是数据行 */
        /* 第一个单元格若是纯数字（序号），剥掉 */
        if (/^\d{1,3}$/.test(cells[0])) cells.shift();
        if (!cells.length) return;
        /* 表头再判一次：cells 里只剩关键词 */
        var name = cells[0];
        if (!/[\u4e00-\u9fa5·]/.test(name)) return;   /* 姓名必须是中文 */
        if (/^(姓名|序号|学校|专业|晨讲|讲师|备注|学生|名字)$/.test(name)) return;   /* 表头 */
        rows.push({
          name: name,
          school: cells[1] || '',
          major: cells[2] || '',
          chenjiang: cells[3] || ''
        });
      });
      return rows;
    },

    /* 双重校验匹配：先姓名精确匹配，再看学校/专业是否对得上。
     * 匹配度分三档：exact(姓名+学校都对) > name(仅姓名对) > none(对不上)。 */
    _matchChengjiang(rows) {
      var students = db.students.filter(function (s) { return String(s.name || '').trim(); });
      var byName = {};
      students.forEach(function (s) {
        (byName[s.name] = byName[s.name] || []).push(s);
      });
      var out = [];
      (rows || []).forEach(function (r) {
        var cand = byName[r.name] || [];
        var studentId = null, confidence = 'none', note = '';
        if (cand.length === 1) {
          /* 唯一同名：再比学校/专业，提升置信度 */
          var pf = db.profiles[cand[0].id] || {};
          var schoolHit = r.school && pf.school && String(pf.school).replace(/\s/g, '').indexOf(String(r.school).replace(/\s/g, '')) >= 0;
          var majorHit = r.major && pf.major && String(pf.major).replace(/\s/g, '').indexOf(String(r.major).replace(/\s/g, '')) >= 0;
          studentId = cand[0].id;
          confidence = (schoolHit || majorHit) ? 'exact' : 'name';
          note = schoolHit || majorHit ? '' : '姓名对上了，但学校/专业和档案里不一致，请核对';
        } else if (cand.length > 1) {
          /* 同名多人：靠学校/专业区分 */
          var hit = cand.filter(function (s) {
            var pf = db.profiles[s.id] || {};
            var sh = r.school && pf.school && String(pf.school).replace(/\s/g, '').indexOf(String(r.school).replace(/\s/g, '')) >= 0;
            var mh = r.major && pf.major && String(pf.major).replace(/\s/g, '').indexOf(String(r.major).replace(/\s/g, '')) >= 0;
            return sh || mh;
          });
          if (hit.length === 1) { studentId = hit[0].id; confidence = 'exact'; }
          else { confidence = 'none'; note = '系统里有 ' + cand.length + ' 个「' + r.name + '」，学校/专业也区分不开，请手动指认'; }
        } else {
          confidence = 'none';
          note = '系统里没有叫「' + r.name + '」的学生';
        }
        out.push({ name: r.name, school: r.school, major: r.major, chenjiang: r.chenjiang, studentId: studentId, confidence: confidence, note: note, taken: !!studentId });
      });
      return out;
    },

    async previewChengjiang(text) {
      ensure();
      var rows = this.parseChengjiang(text);
      var matched = this._matchChengjiang(rows);
      return { rows: matched, total: matched.length,
        matchedCount: matched.filter(function (r) { return r.confidence !== 'none'; }).length,
        unmatched: matched.filter(function (r) { return r.confidence === 'none'; }) };
    },

    async applyChengjiang(rows) {
      ensure();
      var applied = 0, skipped = 0;
      for (var i = 0; i < (rows || []).length; i++) {
        var r = rows[i];
        if (!r.taken || !r.studentId) { skipped += 1; continue; }
        var val = String(r.chenjiang || '').trim();
        if (!val) { skipped += 1; continue; }
        /* 晨讲字段覆盖写：老师已经在预览里确认过要填谁了，不需要再走「只填空」的保守逻辑 */
        db.profiles[r.studentId] = db.profiles[r.studentId] || {};
        db.profiles[r.studentId].chenjiang = val;
        applied += 1;
      }
      save();
      return { ok: true, applied: applied, skipped: skipped };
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
        var n2 = new2Of(s);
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
          classClosed: !!(cls && cls.closed),
          revenueClassName: rev ? rev.name : '',
          crossClass: s.class_id !== s.revenue_class_id,
          enrollLevel: s.enroll_level,
          enrollLevels: levelsOfStudent(s, cls),
          classStar: (function () {
            if (!cls) return -1;
            var k = classStarIndex(cls.level);
            return k >= 0 ? k : classStarIndex(cls.name);
          })(),
          statusId: st, statusName: studentStatusName(s, st), statusKey: info.key,
          consult3: consult3Of(s),
            promotion: promotionOutcome(s, db.classes.filter(function (c) { return c.id === s.class_id; })[0]),
          statusOrder: info.order,
          flags: flagsOf(s),
          new2Status: n2.status,
          new2Star: n2.star,
          new2Teacher: n2.teacher,
          new2Text: new2Label(n2.status, n2.star, n2.teacher),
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
        if (a.statusOrder !== b.statusOrder) return a.statusOrder - b.statusOrder;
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
          var sta = stageOf(s.current_status);
          stuRes.push({
            id: s.id, name: s.name, enName: s.en_name,
            className: cls ? cls.name : '',
            statusId: sta.id,
            statusName: studentStatusName(s, sta.id),
            consult3: consult3Of(s),
            promotion: promotionOutcome(s, db.classes.filter(function (c) { return c.id === s.class_id; })[0]),
            flags: flagsOf(s),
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

    /* ================= 问卷收集 ================= */

    /* 列表：每份带已收人数（按学生去重）和应填人数 */
    async listForms() {
      ensure();
      return db.forms.map(function (f) {
        var entries = db.formEntries[f.id] || [];
        var got = {};
        entries.forEach(function (e) { if (e.studentId) got[e.studentId] = 1; });
        return {
          id: f.id, title: f.title, note: f.note || '',
          status: f.status || 'draft',
          classes: (f.classes || []).slice(),
          classNames: (f.classes || []).map(function (cid) {
            var c = db.classes.filter(function (x) { return x.id === cid; })[0];
            return c ? c.name : cid;
          }),
          audience: f.audience || 'all',
          got: Object.keys(got).length,
          expect: formExpectStudents(f).length,
          raw: entries.length,
          updatedAt: f.updated_at || f.created_at || ''
        };
      }).sort(function (a, b) { return a.updatedAt < b.updatedAt ? 1 : -1; });
    },

    /* 详情：定义 + 提交记录 + 未填名单 */
    async getForm(formId) {
      ensure();
      var f = db.forms.filter(function (x) { return x.id === formId; })[0];
      if (!f) return null;
      var entries = (db.formEntries[formId] || []).slice()
        .sort(function (a, b) { return String(a.at) < String(b.at) ? -1 : 1; });
      var got = {};
      entries.forEach(function (e) { if (e.studentId) got[e.studentId] = 1; });
      var expect = formExpectStudents(f);
      var missing = expect.filter(function (s) { return !got[s.id]; }).map(function (s) {
        return { id: s.id, name: s.name, enName: s.en_name || '', classId: s.class_id };
      });
      return {
        form: formOut(f),
        entries: entries,
        expect: expect.length,
        got: Object.keys(got).length,
        missing: missing,
        orphans: entries.filter(function (e) { return e.status === 'orphan'; }),
        formAI: db.formAI || {}
      };
    },

    /* 文字题 AI 归类结果缓存。cats: [{label, names:[学生名]}]，AI 重新归才覆盖 */
    async saveFormAI(formId, fieldId, cats) {
      ensure();
      if (!db.formAI) db.formAI = {};
      db.formAI[formId + '|' + fieldId] = {
        cats: (Array.isArray(cats) ? cats : []).slice(0, 8).map(function (c) {
          return { label: String(c && c.label || '').slice(0, 20), names: (c && c.names || []).slice(0, 80) };
        }),
        at: new Date().toISOString()
      };
      save();
      return { ok: true };
    },

    /* 新建问卷。template='promo' 生成升学时间统计模板（参考截图的表式） */
    async createForm(data) {
      ensure();
      var d = data || {};
      var f = {
        id: 'fm' + Date.now() + Math.floor(Math.random() * 1000),
        title: String(d.title || '未命名问卷').slice(0, 40),
        note: '',
        classes: [],
        audience: 'all',
        status: 'draft',
        token: formToken(),
        fields: [],
        created_at: todayStr(),
        updated_at: todayStr()
      };
      if (d.template === 'promo') {
        f.title = '升学时间统计';
        f.note = '选择你下阶段方便上课的时间，老师按这个安排分班。';
        f.audience = 'enrolled';
        f.fields = [
          {
            id: 'f' + Date.now() + '1', type: 'checkbox',
            label: '新阶段可以上课的时间（可多选）', required: true, hint: '',
            options: ['周六 09:00-11:00', '周六 14:00-16:00', '周日 09:00-11:00', '周三晚 18:30-20:30']
          },
          {
            id: 'f' + Date.now() + '2', type: 'textarea',
            label: '特殊情况说明（实习、课程冲突等，可不填）', required: false, hint: '',
            options: []
          }
        ];
      }
      db.forms.push(f);
      save();
      return { ok: true, id: f.id };
    },

    /* 改问卷。patch: {title, note, classes, audience, fields, status}
     * status='open' 时自动推送到发布表（学生端才能读到题目）。 */
    async updateForm(formId, patch) {
      ensure();
      var f = db.forms.filter(function (x) { return x.id === formId; })[0];
      if (!f) return { ok: false, error: '问卷不存在' };
      var p = patch || {};
      if ('title' in p) f.title = String(p.title || '').trim().slice(0, 40) || f.title;
      if ('note' in p) f.note = String(p.note || '').slice(0, 300);
      if ('classes' in p) f.classes = (Array.isArray(p.classes) ? p.classes : []).slice(0, 20);
      if ('audience' in p) f.audience = p.audience === 'enrolled' ? 'enrolled' : 'all';
      if ('fields' in p) {
        var bad = '';
        var fields = (Array.isArray(p.fields) ? p.fields : []).slice(0, 30).map(function (x, i) {
          var type = ['text', 'textarea', 'radio', 'checkbox'].indexOf(x && x.type) >= 0 ? x.type : 'text';
          var label = String(x && x.label || '').trim().slice(0, 80);
          if (!label && !bad) bad = '第 ' + (i + 1) + ' 题题干不能为空';
          var options = (x && x.options || []).map(function (o) { return String(o || '').trim().slice(0, 60); })
            .filter(Boolean);
          if ((type === 'radio' || type === 'checkbox') && options.length < 2 && !bad) {
            bad = '「' + (label || '第 ' + (i + 1) + ' 题') + '」至少要两个选项';
          }
          return {
            id: String(x && x.id || ('f' + Date.now() + i)).slice(0, 60),
            type: type, label: label,
            required: !!(x && x.required),
            hint: String(x && x.hint || '').slice(0, 120),
            options: options
          };
        });
        if (bad) return { ok: false, error: bad };
        f.fields = fields;
      }
      if ('status' in p) {
        if (['draft', 'open', 'closed'].indexOf(p.status) >= 0) f.status = p.status;
        else return { ok: false, error: '状态不对' };
      }
      if (f.status === 'open' && (!(f.fields || []).length)) {
        return { ok: false, error: '发布前至少要有一道题' };
      }
      f.updated_at = todayStr();
      save();
      var pub = null;
      if (f.status === 'open') pub = await this.publishForm(formId);
      return { ok: true, publish: pub };
    },

    /* 把问卷定义推到发布表。收集中(open)才推；截止推 status=closed（学生端按 RLS 读不到）。 */
    async publishForm(formId) {
      ensure();
      if (!initCloud()) return { ok: false, error: '云服务没连上' };
      var f = db.forms.filter(function (x) { return x.id === formId; })[0];
      if (!f) return { ok: false, error: '问卷不存在' };
      var uid = await this.myUid();
      if (!uid) return { ok: false, error: '还没登录，等几秒再试' };
      var classes = (f.classes || []).map(function (cid) {
        var c = db.classes.filter(function (x) { return x.id === cid; })[0];
        return c ? { id: c.id, name: c.name } : null;
      }).filter(Boolean);
      var row = {
        id: formId,
        teacher_id: uid,
        token: f.token,
        title: f.title || '',
        note: f.note || '',
        status: f.status === 'open' ? 'open' : 'closed',
        audience: f.audience || 'all',
        classes: classes,
        fields: formOut(f).fields,
        updated_at: new Date().toISOString()
      };
      var res = await cloud.database.from(FORM_PUBLIC_TABLE).upsert(row);
      if (res.error) return { ok: false, error: (res.error.message || String(res.error)) };
      return { ok: true };
    },

    async deleteForm(formId) {
      ensure();
      var f = db.forms.filter(function (x) { return x.id === formId; })[0];
      if (!f) return { ok: false, error: '问卷不存在' };
      db.forms = db.forms.filter(function (x) { return x.id !== formId; });
      delete db.formEntries[formId];
      save();
      /* 云端两份收尾尽力而为：失败不影响本地删除，下次删问卷残留也无害 */
      var cloudErr = '';
      if (initCloud()) {
        try {
          await cloud.database.from(FORM_PUBLIC_TABLE).delete().eq('id', formId);
        } catch (e1) { cloudErr = '发布记录没删掉'; }
        try {
          await cloud.database.from(FORM_INBOX_TABLE).delete().eq('form_id', formId);
        } catch (e2) { if (!cloudErr) cloudErr = '提交记录没删掉'; }
      }
      return { ok: true, cloudErr: cloudErr };
    },

    /* 换口令：旧二维码立即作废。开着的话同步重推发布表 */
    async resetFormToken(formId) {
      ensure();
      var f = db.forms.filter(function (x) { return x.id === formId; })[0];
      if (!f) return { ok: false, error: '问卷不存在' };
      f.token = formToken();
      f.updated_at = todayStr();
      save();
      if (f.status === 'open') await this.publishForm(formId);
      return { ok: true, token: f.token };
    },

    /* 拉收件箱：云表里 status=new 的提交 → 匹配学生 → 落本地缓存 → 云表标记 pulled。
     * 同班同名只保留最新一条（学生填错了可以再提交一次覆盖）。 */
    async pullFormEntries(formId) {
      ensure();
      if (!initCloud()) return { ok: false, error: '云服务没连上' };
      var res = await cloud.database.from(FORM_INBOX_TABLE)
        .select('*').eq('form_id', formId).eq('status', 'new');
      if (res.error) return { ok: false, error: (res.error.message || String(res.error)) };
      var rows = (res.data || []).slice().sort(function (a, b) {
        return String(a.created_at) < String(b.created_at) ? -1 : 1;
      });
      var store = db.formEntries[formId] || (db.formEntries[formId] = []);
      var added = 0, matched = 0, cloudErr = 0;

      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        var key = entryKeyOf(row.class_id, row.student_name);
        var hits = db.students.filter(function (s) {
          return s.class_id === row.class_id && String(s.name).trim() === String(row.student_name).trim();
        });
        var entry = {
          id: row.id,
          key: key,
          classId: row.class_id || '',
          className: row.class_name || '',
          name: row.student_name || '',
          answers: formAnswersIn(row.answers),
          at: row.created_at || '',
          source: 'qr',
          studentId: hits.length === 1 ? hits[0].id : '',
          status: hits.length === 1 ? 'matched' : 'orphan'
        };
        var exist = null;
        for (var j = 0; j < store.length; j++) {
          if (store[j].key === key) { exist = store[j]; break; }
        }
        if (exist) {
          Object.keys(entry).forEach(function (k) { exist[k] = entry[k]; });
        } else {
          store.push(entry);
          added += 1;
        }
        if (entry.status === 'matched') matched += 1;
        var up = await cloud.database.from(FORM_INBOX_TABLE)
          .update({ status: 'pulled' }).eq('id', row.id);
        if (up.error) cloudErr += 1;
      }
      save();
      return { ok: true, added: added, matched: matched, pulled: rows.length, cloudErr: cloudErr };
    },

    /* 待认领：老师手动把一份提交指到某个学生 */
    async claimFormEntry(formId, entryId, studentId) {
      ensure();
      var store = db.formEntries[formId] || [];
      var e = store.filter(function (x) { return x.id === entryId; })[0];
      var s = db.students.filter(function (x) { return x.id === studentId; })[0];
      if (!e || !s) return { ok: false, error: '记录或学生不存在' };
      var cls = db.classes.filter(function (x) { return x.id === s.class_id; })[0];
      e.studentId = s.id;
      e.classId = s.class_id;
      e.className = cls ? cls.name : '';
      e.status = 'matched';
      e.claimed = true;
      save();
      return { ok: true };
    },

    /* 剔掉一份提交（乱填的） */
    async removeFormEntry(formId, entryId) {
      ensure();
      var store = db.formEntries[formId] || [];
      db.formEntries[formId] = store.filter(function (x) { return x.id !== entryId; });
      save();
      return { ok: true };
    },

    /* 学生端免登录提交：不碰本地库（学生手机上没有也不需要老师数据） */
    async submitFormEntry(data) {
      if (!initCloud()) return { ok: false, error: '网络不通，稍后再试' };
      var d = data || {};
      var name = String(d.studentName || '').trim().slice(0, 30);
      var token = String(d.token || '');
      var formId = String(d.formId || '');
      var teacherId = String(d.teacherId || '');
      if (!name) return { ok: false, error: '请填写姓名' };
      if (!formId || token.length < 8 || teacherId.length < 10) return { ok: false, error: '链接不完整，请联系老师重新发' };
      var payload = {
        teacher_id: teacherId,
        form_id: formId,
        token: token,
        class_id: String(d.classId || ''),
        class_name: String(d.className || ''),
        student_name: name,
        answers: formAnswersIn(d.answers),
        status: 'new'
      };
      var res = await cloud.database.from(FORM_INBOX_TABLE).insert(payload);
      if (res.error) {
        var msg = (res.error.message || String(res.error));
        return { ok: false, error: /row-level|42501|permission/i.test(msg) ? '提交被拒绝，链接可能已失效' : ('提交没成功：' + msg) };
      }
      return { ok: true };
    },

    /* 学生端读发布中的问卷定义（匿名） */
    async readPublishedForm(formId) {
      if (!initCloud()) return { ok: false, error: '网络不通，稍后再试' };
      var res = await cloud.database.from(FORM_PUBLIC_TABLE)
        .select('*').eq('id', String(formId || '')).maybeSingle();
      if (res.error) return { ok: false, error: '网络不通，稍后再试' };
      if (!res.data || res.data.status !== 'open') return { ok: false, error: '问卷不存在或已截止，请联系老师' };
      return { ok: true, form: res.data };
    },

    /* 当前老师 uid：拼二维码 URL 用（学生提交时带回，RLS 据此隔离） */
    async myUid() {
      if (!initCloud()) return '';
      var s = await cloudSession();
      return (s && s.user && s.user.id) ? String(s.user.id) : '';
    },

    /* 学生端基址 = 云服务域名（站点和数据面同域发布），二维码用它拼 URL */
    formPublicOrigin() {
      return String(PUBLIC_CONFIG.endpoint || '').replace(/\/+$/, '');
    },

    /* ==================== 升学待办（2026-11-28） ====================
     * 下面这些方法只是把 16/17/18 三个文件里的逻辑挂到 DB 上，
     * 界面层只认 DB，别直接调内部函数。
     * 老师端只能读模板（云端 RLS 卡死），管理员判据见 TODO_ADMIN_UID。 */

    /* 是不是管理员。前端标记只用来决定 tab 出不出现。
     * 新部署（天关登录）以后端 role 为准：loadIdentity 把 is_admin 写进 window.__TG_USER。
     * 旧平台写死的 Cici UID 只在拿不到身份时兜底。 */
    async todoIsAdmin() {
      var uid = (window.__TG_USER && window.__TG_USER.sub) || await this.myUid();
      if (window.__TG_USER && typeof window.__TG_USER.is_admin === 'boolean') {
        return { ok: true, admin: !!window.__TG_USER.is_admin, uid: String(uid || '') };
      }
      return { ok: true, admin: String(uid) === TODO_ADMIN_UID, uid: String(uid || '') };
    },

    /* 把云端已发布的模板拉到本地缓存。
     * 只拉自己带的班级用到的级别 —— 老师一般只有 1 个级别，省流量。 */
    async todoSyncTemplates(force) {
      ensure();
      var levels = {};
      (db.classes || []).forEach(function (c) { if (c.level) levels[c.level] = 1; });
      if (force && force.length) force.forEach(function (lv) { levels[lv] = 1; });
      var list = Object.keys(levels);
      if (!list.length) return { ok: true, pulled: 0 };
      var pulled = 0, changed = false;
      for (var i = 0; i < list.length; i++) {
        var lv = list[i];
        var st = await todoTplState(lv);
        if (!st.ok) return st;
        if (!st.published) continue;
        var cur = (db.todoTpl || {})[lv];
        if (cur && cur.version === st.published.version) continue;
        if (!db.todoTpl) db.todoTpl = {};
        db.todoTpl[lv] = {
          version: st.published.version,
          payload: st.published.payload,
          at: Date.now()
        };
        pulled += 1; changed = true;
      }
      if (changed) save();
      return { ok: true, pulled: pulled };
    },

    /* 模板状态：编辑器用。没草稿时给一份 seed（星1 是我的草稿，星2/3 是空的）。 */
    async todoTemplate(level) {
      ensure();
      var lv = todoLevelOr(level);
      var st = await todoTplState(lv);
      if (!st.ok) return st;
      var draft = st.draft ? st.draft.payload : null;
      var published = st.published ? st.published.payload : null;
      return {
        ok: true, level: lv, levelName: todoLevelName(lv),
        version: st.published ? st.published.version : 0,
        draftVersion: st.draft ? st.draft.version : 0,
        published: published,
        working: draft || published || todoTplSeed(lv),
        hasDraft: !!st.draft,
        isSeed: !draft && !published,
        stats: todoTplStats(draft || published || todoTplSeed(lv))
      };
    },

    async todoSaveDraft(level, payload) {
      return await todoTplSaveDraft(level, payload);
    },

    async todoPublish(level) {
      var me = await this.myUid();
      var r = await todoTplPublish(level, me);
      if (r.ok) {
        /* 发布完顺手把本地缓存刷成新版本，免得老师刷新前看到旧的 */
        try { await this.todoSyncTemplates([todoLevelOr(level)]); } catch (e) {}
      }
      return r;
    },

    async todoDiscardDraft(level) {
      return await todoTplDiscardDraft(level);
    },

    /* 版本历史 / 回滚（2026-11-28） */
    async todoTplHistory(level) {
      return await todoTplHistory(level);
    },

    async todoTplRollback(level, version) {
      return await todoTplRollback(level, version);
    },

    /* 一个班的整张矩阵。页面只调这一个。 */
    async todoBoard(classId) {
      ensure();
      return todoBoard(classId);
    },

    async todoMyList() {
      ensure();
      return todoMyList();
    },

    /* 勾完成 + 写说明。没记录就建，有就更新（追加表，不覆盖历史说法）。 */
    async todoSaveRecord(classId, studentId, taskId, patch) {
      var by = '';
      try { var s = await cloudSession(); by = (s && s.user && (s.user.name || s.user.id)) || ''; } catch (e) {}
      var rec = todoSetRecord(classId, studentId, taskId, Object.assign({}, patch || {}, { by: by }));
      return { ok: true, rec: rec };
    },

    async todoRevokeRecord(id) {
      var by = '';
      try { var s = await cloudSession(); by = (s && s.user && (s.user.name || s.user.id)) || ''; } catch (e) {}
      return todoRevokeRecord(id, by);
    },

    /* 阶段级凭证（考核截图）：一个班一个阶段一份 */
    async todoSaveProof(classId, periodId, patch) {
      var rec = todoSetProof(classId, periodId, patch || {});
      return { ok: true, rec: rec };
    },

    /* 加一张照片：先压缩直传，传不上去进队列并如实告知 */
    async todoAddPhoto(classId, studentId, taskId, file) {
      var uid = await this.myUid();
      if (!uid) return { ok: false, error: '登录状态失效，刷新页面再试' };
      var up = await todoUploadPhoto(file, { uid: uid, classId: classId, studentId: studentId });
      var rec = todoRecOf(classId, studentId, taskId) || todoSetRecord(classId, studentId, taskId, {});

      if (up.ok) {
        rec.photos = (rec.photos || []).concat([up.photo]);
        rec.updated_at = Date.now();
        if (!rec.done_at) rec.done_at = todoToday();
        save();
        return { ok: true, photo: up.photo, queued: false };
      }

      /* 传不上去：记录里挂一个 pending 占位（不带字节），
       * 页面据此显示「待上传」，判定时不算证据 —— 不能假装成功。 */
      var qkey = 'q' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      rec.photos = (rec.photos || []).concat([{
        pending: true, qkey: qkey, w: up.zip ? up.zip.w : 0, h: up.zip ? up.zip.h : 0,
        sha: up.zip ? up.zip.sha : '', at: Date.now()
      }]);
      rec.updated_at = Date.now();
      save();
      await todoQueuePut({
        key: qkey, recordId: rec.id,
        classId: classId, studentId: studentId, taskId: taskId,
        scope: 'todo',
        blob: up.zip ? up.zip.blob : null, thumb: up.thumb || null,
        at: Date.now()
      });
      return { ok: false, queued: true, error: up.error || '没传上去，已排队等重试' };
    },

    /* 阶段级凭证照片：一个班一个阶段一份，挂在 todoProof 上 */
    async todoAddProofPhoto(classId, periodId, file) {
      var uid = await this.myUid();
      if (!uid) return { ok: false, error: '登录状态失效，刷新页面再试' };
      var up = await todoUploadPhoto(file, { uid: uid, scope: 'proof', classId: classId, studentId: 'p_' + periodId });
      var rec = todoProofOf(classId, periodId) || todoSetProof(classId, periodId, {});
      if (up.ok) {
        rec.photos = (rec.photos || []).concat([up.photo]);
        rec.updated_at = Date.now();
        save();
        return { ok: true, queued: false };
      }
      var qkey2 = 'q' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      rec.photos = (rec.photos || []).concat([{
        pending: true, qkey: qkey2, at: Date.now()
      }]);
      rec.updated_at = Date.now();
      save();
      await todoQueuePut({
        key: qkey2, recordId: rec.id,
        classId: classId, studentId: 'p_' + periodId, taskId: '__proof__',
        scope: 'proof',
        blob: up.zip ? up.zip.blob : null, thumb: up.thumb || null, at: Date.now()
      });
      return { ok: false, queued: true, error: up.error || '没传上去，已排队' };
    },

    /* 删照片：只从记录里摘掉，云端文件留着（有版本、可追溯，删文件反而查不回来） */
    async todoDropPhoto(classId, studentId, taskId, idx) {
      var rec = todoRecOf(classId, studentId, taskId);
      if (!rec || !Array.isArray(rec.photos)) return { ok: false, error: '没有照片' };
      var i = parseInt(idx, 10);
      if (isNaN(i) || i < 0 || i >= rec.photos.length) return { ok: false, error: '照片不存在' };
      rec.photos.splice(i, 1);
      rec.updated_at = Date.now();
      save();
      return { ok: true };
    },

    async todoDropProofPhoto(classId, periodId, idx) {
      var rec = todoProofOf(classId, periodId);
      if (!rec || !Array.isArray(rec.photos)) return { ok: false, error: '没有照片' };
      var i = parseInt(idx, 10);
      if (isNaN(i) || i < 0 || i >= rec.photos.length) return { ok: false, error: '照片不存在' };
      rec.photos.splice(i, 1);
      rec.updated_at = Date.now();
      save();
      return { ok: true };
    },

    async todoQueueInfo() {
      return { ok: true, count: await todoQueueCount() };
    },    async todoFlushQueue() {
      return await todoFlushQueue();
    },

    /* 导出：返回带 BOM 的 CSV，界面负责下载 */
    async todoExport(classId) {
      ensure();
      return todoExportCsv(classId);
    },

    /* 改班级级别 / 当前课次（矩阵页顶部直接改课次） */
    async todoSetClassLevel(classId, level) {
      return await this.updateClass(classId, { level: level });
    },

    async todoSetLessonNo(classId, n) {
      return await this.updateClass(classId, { lessonNo: n });
    },

    /* 考核起点：第几课之前的不纳入、不催 */
    async todoSetTodoFrom(classId, n) {
      return await this.updateClass(classId, { todoFrom: n });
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

  /* ---------- 升学待办的内部函数挂到 DB 上 ----------
   * 11c / 11d / 11e 在同一个 IIFE 里，界面层是另一个作用域拿不到，
   * 只能从 DB 上取。挂在这里是因为此刻 DB 才存在（那是 var 声明在下面）。 */
  DB.TODO_LEVELS = TODO_LEVELS;
  DB.TODO_ADMIN_UID = TODO_ADMIN_UID;
  DB.todoLevelName = todoLevelName;
  DB.todoLevelFull = todoLevelFull;
  DB.todoLevelFromName = todoLevelFromName;
  DB.todoLevelOk = todoLevelOk;
  DB.todoTplFlat = todoTplFlat;
  DB.todoTplSeed = todoTplSeed;
  DB.todoPhotoUrl = todoPhotoUrl;
  DB.todoPhotoUrls = todoPhotoUrls;
  DB.apiPhotoUrl = apiPhotoUrl;
  DB.todoUploadPhoto = todoUploadPhoto;
  DB.todoQueueCount = todoQueueCount;
  DB.todoCompress = todoCompress;
  DB.normSchedule = normSchedule;
  DB.ruleFingerprint = ruleFingerprint;

  /* ---------- 学期函数挂到 DB（界面层要调） ---------- */
  DB.termOf = termOf;
  DB.termRange = termRange;
  DB.currentTerm = currentTerm;
  DB.nextTerm = nextTerm;

  global.CiciDB = DB;

})(window);
