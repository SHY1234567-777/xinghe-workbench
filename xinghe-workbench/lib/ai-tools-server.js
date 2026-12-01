/* 服务端 AI 工具执行器（微信通道专用）
 *
 * 和网页里的 AI 助手不同：网页那一套工具跑在浏览器内存里的 DB 对象上，
 * 微信消息进来时没有浏览器，所以这里直接操作网关存的那一份 payload。
 *
 * 三条约定：
 *   1) 只做微信场景真正需要的工具：查班级/学生/作业/待办、改升学状态、加待办。
 *   2) 读工具纯函数式，不改 payload；写工具只改传进来的 payload 副本，落盘由上层负责。
 *   3) 写工具不在这里直接执行——先由对话层生成提案，老师回「确认」后才调 runWrite。
 */
'use strict';

/* 12 态枚举，和 cici-data-20261024.js 完全一致。顺序就是跟进优先级，别改。 */
const STATUSES = [
  { id: 1, key: 'market_joint', name: '市场连报' },
  { id: 2, key: 'joint', name: '连报' },
  { id: 3, key: 'single', name: '单报' },
  { id: 4, key: 'agreed', name: '同意' },
  { id: 5, key: 'followup', name: '后续沟通' },
  { id: 6, key: 'disagree', name: '不同意' },
  { id: 7, key: 'first_contact', name: '首次沟通' },
  { id: 8, key: 'parents_aware', name: '父母知情' },
  { id: 9, key: 'parents_unaware', name: '父母不知情' },
  { id: 10, key: 'no_intent', name: '无意愿' },
  { id: 11, key: 'refund', name: '退款' },
  { id: 12, key: 'postpone', name: '延期' }
];

const BY_ID = {};
const BY_NAME = {};
STATUSES.forEach(function (s) { BY_ID[s.id] = s; BY_NAME[s.name] = s; });

function pad(n) { return n < 10 ? '0' + n : '' + n; }

function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function parseYMD(s) {
  const p = String(s || '').split('-');
  if (p.length !== 3) return NaN;
  return Date.UTC(+p[0], +p[1] - 1, +p[2]);
}

function addDays(s, n) {
  const d = new Date(parseYMD(s) + n * 86400000);
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
}

function weekStartOf(s) {
  const w = new Date(parseYMD(s)).getUTCDay();
  return addDays(s, -(w === 0 ? 6 : w - 1));
}

function statusName(id) {
  return (BY_ID[Number(id)] || {}).name || ('状态' + id);
}

function statusId(v) {
  if (typeof v === 'number' && BY_ID[v]) return v;
  const s = String(v == null ? '' : v).trim();
  if (/^\d+$/.test(s) && BY_ID[Number(s)]) return Number(s);
  if (BY_NAME[s]) return BY_NAME[s].id;
  const hit = STATUSES.filter(function (x) { return x.key === s; })[0];
  return hit ? hit.id : 0;
}

/* ---------- 基础查询 ---------- */

function listClasses(payload) {
  return {
    classes: (payload.classes || []).map(function (c) {
      const n = (payload.students || []).filter(function (s) { return s.class_id === c.id; }).length;
      return {
        id: c.id,
        name: c.name,
        effectiveCount: Number(c.effective_count) || 0,
        totalStudents: Number(c.total_students) || n,
        closed: !!c.closed
      };
    })
  };
}

function findClass(payload, args) {
  const all = payload.classes || [];
  if (args.classId) {
    const hit = all.filter(function (c) { return c.id === args.classId; })[0];
    if (hit) return hit;
  }
  const kw = String(args.className || args.classId || '').trim();
  if (!kw) return null;
  return all.filter(function (c) { return String(c.name || '').indexOf(kw) >= 0; })[0] || null;
}

function classStudents(payload, classId) {
  return (payload.students || []).filter(function (s) {
    return s.class_id === classId && String(s.name || '').trim();
  });
}

function findStudent(payload, args) {
  if (args.studentId) {
    const hit = (payload.students || []).filter(function (s) { return s.id === args.studentId; })[0];
    if (hit) return hit;
  }
  let pool = payload.students || [];
  const cls = findClass(payload, args);
  if (cls) pool = pool.filter(function (s) { return s.class_id === cls.id; });
  const kw = String(args.studentName || args.name || '').trim();
  if (!kw) return null;
  const exact = pool.filter(function (s) { return s.name === kw; });
  if (exact.length === 1) return exact[0];
  const part = pool.filter(function (s) { return String(s.name || '').indexOf(kw) >= 0; });
  return part.length === 1 ? part[0] : (part[0] || null);
}

function classNameOf(payload, classId) {
  const c = (payload.classes || []).filter(function (x) { return x.id === classId; })[0];
  return c ? c.name : '';
}

function hwRecords(payload, classId) {
  return (payload.homework || []).filter(function (h) {
    return h && h.class_id === classId && h.none !== true && Array.isArray(h.absent);
  }).sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); });
}

/* ---------- 读工具 ---------- */

function searchStudents(payload, args) {
  const q = String(args.query || '').trim().toLowerCase();
  const hit = (payload.students || []).filter(function (s) {
    if (!String(s.name || '').trim()) return false;
    if (!q) return true;
    return String(s.name || '').toLowerCase().indexOf(q) >= 0 ||
      String(s.en_name || '').toLowerCase().indexOf(q) >= 0 ||
      classNameOf(payload, s.class_id).toLowerCase().indexOf(q) >= 0;
  }).slice(0, 8);
  return {
    students: hit.map(function (s) {
      return {
        id: s.id, name: s.name, enName: s.en_name || '',
        className: classNameOf(payload, s.class_id),
        statusName: statusName(s.current_status)
      };
    })
  };
}

function getStudentOverview(payload, args) {
  const s = findStudent(payload, args);
  if (!s) return { error: '没找到这个学生，先用 searchStudents 确认名字' };
  const logs = (payload.status_logs || []).filter(function (l) { return l.student_id === s.id; })
    .sort(function (a, b) { return String(a.changed_at).localeCompare(String(b.changed_at)); });
  const recs = hwRecords(payload, s.class_id);
  const last4 = recs.slice(-4);
  const done = last4.filter(function (h) { return h.absent.indexOf(s.id) < 0; }).length;
  const shows = (payload.showRecords || []).filter(function (r) {
    return r && r.scores && r.scores[s.id];
  }).sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); }).slice(-6);
  const prof = (payload.profiles || {})[s.id] || {};
  const safeProf = {};
  Object.keys(prof).forEach(function (k) {
    if (k !== 'mental_health' && prof[k]) safeProf[k] = prof[k];
  });
  const fu = (payload.followups || []).filter(function (f) {
    return f && (f.student_id === s.id || f.studentId === s.id);
  })[0] || {};
  return {
    student: {
      id: s.id, name: s.name, enName: s.en_name || '',
      className: classNameOf(payload, s.class_id),
      enrollLevel: s.enroll_level || '',
      statusName: statusName(s.current_status),
      statusUpdatedAt: s.status_updated_at || '',
      revenueClassId: s.revenue_class_id || ''
    },
    profile: safeProf,
    statusTimeline: logs.slice(-6).map(function (l) {
      return (l.changed_at || '') + ' ' + statusName(l.from_status) + '→' + statusName(l.to_status) +
        (l.reason ? '（' + l.reason + '）' : '');
    }),
    homework: { rate: last4.length ? done / last4.length : null, recordedDays: last4.length },
    shows: shows.map(function (r) {
      const sc = r.scores[s.id] || {};
      return { date: r.date, overall: sc.overall || '' };
    }),
    followup: { nextAction: fu.next_action || fu.nextAction || '', nextDate: fu.next_date || fu.nextDate || '' }
  };
}

function getClassSummary(payload, args) {
  const c = findClass(payload, args);
  if (!c) return { error: '没找到这个班级，先用 listClasses 确认' };
  const ss = classStudents(payload, c.id);
  return {
    class: {
      id: c.id, name: c.name,
      effectiveCount: Number(c.effective_count) || 0,
      totalStudents: Number(c.total_students) || ss.length,
      openDate: c.open_date || c.openDate || '',
      closed: !!c.closed
    },
    students: ss.slice(0, 40).map(function (x) {
      return { id: x.id, name: x.name, enName: x.en_name || '', statusName: statusName(x.current_status) };
    })
  };
}

function getHomeworkSummary(payload, args) {
  const c = findClass(payload, args);
  if (!c) return { error: '没找到这个班级，先用 listClasses 确认' };
  const ws = /^\d{4}-\d{2}-\d{2}$/.test(String(args.weekStart || ''))
    ? weekStartOf(args.weekStart) : weekStartOf(todayStr());
  const we = addDays(ws, 6);
  const recs = hwRecords(payload, c.id).filter(function (h) {
    return h.date >= ws && h.date <= we;
  });
  const roster = classStudents(payload, c.id);
  const per = roster.map(function (s) {
    const absent = recs.filter(function (h) { return h.absent.indexOf(s.id) >= 0; }).length;
    const d = recs.length - absent;
    return { name: s.name, done: d, expected: recs.length, rate: recs.length ? d / recs.length : null };
  }).filter(function (x) { return x.expected > 0; });
  const totalDone = per.reduce(function (a, x) { return a + x.done; }, 0);
  const totalExp = per.reduce(function (a, x) { return a + x.expected; }, 0);
  return {
    className: c.name, weekStart: ws, weekEnd: we,
    recordedDays: recs.length,
    rate: totalExp ? totalDone / totalExp : null,
    perStudent: per.sort(function (a, b) { return a.rate - b.rate; }).slice(0, 30)
  };
}

function listTasks(payload, args) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(args.date || '')) ? args.date : todayStr();
  const all = (payload.tasks || []).filter(function (t) { return t && t.text; });
  const day = all.filter(function (t) { return t.date === d && !t.done; });
  const overdue = all.filter(function (t) { return !t.done && t.date && t.date < d; });
  const doneCount = all.filter(function (t) { return t.date === d && t.done; }).length;
  const fmt = function (t) {
    return { text: t.text, time: t.time || '', tag: t.tag || '', date: t.date || '' };
  };
  return {
    date: d,
    undone: day.slice(0, 20).map(fmt),
    overdue: overdue.slice(-10).map(fmt),
    doneCount: doneCount
  };
}

function getTerm(payload) {
  const term = payload.term || {};
  const settings = payload.settings || {};
  const enrolled = (payload.students || []).filter(function (s) {
    return s.current_status === 2 || s.current_status === 3;
  }).length;
  return {
    name: term.name || '', start: term.start_date || '', end: term.end_date || '',
    targetRate: settings.targetRate != null ? settings.targetRate : null,
    enrolled: enrolled,
    totalStudents: (payload.students || []).length
  };
}

/* ---------- 写工具（只改传入的 payload 副本） ---------- */

/* 班级人数重算，规则和网页版 recalcClass 完全一致：
 * 有效人数 = 总人数 − 市场连报（含已转出但挂在原班账上的人）。 */
function recalcClass(payload, classId) {
  const cls = (payload.classes || []).filter(function (c) { return c.id === classId; })[0];
  if (!cls) return;
  const mine = (payload.students || []).filter(function (s) { return s.class_id === classId; });
  const out = Array.isArray(cls.transfers_out) ? cls.transfers_out : [];
  let mj = 0;
  mine.forEach(function (s) { if (s.market_joint) mj += 1; });
  out.forEach(function (t) { if (t.market_joint || Number(t.status) === 1) mj += 1; });
  cls.total_students = mine.length + out.length;
  cls.market_joint_count = mj;
  cls.effective_count = Math.max(0, cls.total_students - mj);
}

function createStudent(payload, args) {
  const cls = findClass(payload, args);
  if (!cls) return { ok: false, error: '没找到这个班级，先用 listClasses 确认' };
  const name = String(args.name || args.studentName || '').trim();
  if (!name) return { ok: false, error: '学生姓名不能为空' };
  if (name.length > 20) return { ok: false, error: '姓名太长（20 字以内）' };

  const enName = String(args.enName || '').trim();
  const sid0 = statusId(args.status) || 9;   /* 默认「父母不知情」，和网页版一致 */
  const mj = typeof args.marketJoint === 'boolean' ? args.marketJoint : false;

  /* 同名同班允许（真有同名），但结果里标记出来，让老师自己判断 */
  const dup = (payload.students || []).some(function (s) {
    return s.class_id === cls.id && s.name === name;
  });

  let n = 1, sid;
  do { sid = cls.id + '-s' + ('0' + n).slice(-2); n += 1; }
  while ((payload.students || []).some(function (x) { return x.id === sid; }));

  const at = todayStr();
  const stu = {
    id: sid,
    name: name,
    en_name: enName,
    class_id: cls.id,
    revenue_class_id: cls.id,
    revenue_teacher_id: String((payload.settings && payload.settings.teacherName) || ''),
    enroll_level: String(args.enrollLevel || (mj ? '双连报' : '星一')),
    initial_status: sid0,
    current_status: sid0,
    market_joint: mj,
    maker: false,
    growth_confirmed: false,
    status_updated_at: at,
    note: '',
    new2_status: 'none',
    new2_star: '',
    new2_teacher: '',
    created_at: at
  };
  payload.students = payload.students || [];
  payload.students.push(stu);
  payload.profiles = payload.profiles || {};
  payload.profiles[sid] = payload.profiles[sid] || {};
  if (enName) payload.profiles[sid].name_en = enName;
  recalcClass(payload, cls.id);

  return {
    ok: true,
    id: sid,
    student: name,
    className: cls.name,
    statusName: statusName(sid0),
    duplicate: dup
  };
}

function updateStudentStatus(payload, args) {
  const s = findStudent(payload, args);
  if (!s) return { ok: false, error: '没找到这个学生，先用 searchStudents 确认名字' };
  const to = statusId(args.status);
  if (!to) return { ok: false, error: '状态名不认识。可用：' + STATUSES.map(function (x) { return x.name; }).join('、') };
  const from = Number(s.current_status) || 0;
  if (from === to) return { ok: false, error: '「' + s.name + '」现在就是「' + statusName(to) + '」，不用改' };
  const at = todayStr();
  payload.status_logs = payload.status_logs || [];
  payload.status_logs.push({
    id: 'wx' + s.id + '-' + Date.now(),
    student_id: s.id,
    from_status: from,
    to_status: to,
    changed_at: at,
    changed_by: 'wechat',
    reason: String(args.reason || '').slice(0, 100)
  });
  s.current_status = to;
  s.status_updated_at = at;
  return {
    ok: true,
    student: s.name,
    from: statusName(from),
    to: statusName(to),
    at: at
  };
}

/* 姓名列表 → 学生 id。用于「谁没交作业 / 谁缺勤」这类按名字下指令的场景。 */
function namesToIds(payload, classId, names) {
  const list = Array.isArray(names)
    ? names
    : String(names || '').split(/[、,，\s]+/).filter(Boolean);
  const roster = classStudents(payload, classId);
  const byName = {};
  roster.forEach(function (s) { byName[s.name] = s.id; });
  const ids = [];
  const unmatched = [];
  list.forEach(function (n) {
    const name = String(n || '').trim();
    if (!name) return;
    const id = byName[name];
    if (id) { if (ids.indexOf(id) < 0) ids.push(id); }
    else unmatched.push(name);
  });
  return { ids: ids, unmatched: unmatched };
}

function markHomework(payload, args) {
  const cls = findClass(payload, args);
  if (!cls) return { ok: false, error: '没找到这个班级，先用 listClasses 确认' };
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(args.date || '')) ? args.date : todayStr();
  const got = namesToIds(payload, cls.id, args.absent || args.absentNames || []);
  if (got.unmatched.length) {
    return { ok: false, error: '这些名字不在「' + cls.name + '」班里：' + got.unmatched.join('、') + '。确认一下再发' };
  }
  payload.homework = payload.homework || [];
  let rec = payload.homework.filter(function (h) { return h.class_id === cls.id && h.date === date; })[0];
  if (rec) {
    rec.absent = got.ids;
    rec.none = false;
    rec.created_at = date;
  } else {
    rec = { id: 'h' + Date.now(), class_id: cls.id, date: date, absent: got.ids, none: false, created_at: date, source: 'wechat' };
    payload.homework.push(rec);
  }
  return {
    ok: true, className: cls.name, date: date,
    absentCount: got.ids.length,
    absentNames: (args.absent || args.absentNames || [])
  };
}

function saveLesson(payload, args) {
  const cls = findClass(payload, args);
  if (!cls) return { ok: false, error: '没找到这个班级，先用 listClasses 确认' };
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(args.date || '')) ? args.date : todayStr();
  const got = namesToIds(payload, cls.id, args.absent || args.absentNames || []);
  if (got.unmatched.length) {
    return { ok: false, error: '这些名字不在「' + cls.name + '」班里：' + got.unmatched.join('、') + '。确认一下再发' };
  }
  const time = String(args.time || (cls.schedule && cls.schedule.time) || '').trim();
  const note = String(args.note || '').trim().slice(0, 300);
  payload.lessons = payload.lessons || [];
  let one = payload.lessons.filter(function (x) { return x.class_id === cls.id && x.date === date; })[0];
  const wasExisting = !!one;
  let advanced = false;
  if (one) {
    one.absent = got.ids; one.note = note; one.time = time;
  } else {
    let latest = '';
    payload.lessons.forEach(function (x) {
      if (x.class_id === cls.id && String(x.date) > latest) latest = String(x.date);
    });
    advanced = (!latest || date >= latest);
    one = {
      id: 'ls' + Date.now() + Math.floor(Math.random() * 1000),
      class_id: cls.id, date: date, time: time,
      lesson_no: advanced ? (parseInt(cls.lesson_no, 10) || 1) : null,
      absent: got.ids, note: note, created_at: todayStr()
    };
    payload.lessons.push(one);
    if (advanced && one.lesson_no < 200) cls.lesson_no = one.lesson_no + 1;
  }
  return {
    ok: true, className: cls.name, date: date, updated: wasExisting,
    absentCount: got.ids.length, advanced: advanced, lessonNo: cls.lesson_no
  };
}

function completeTask(payload, args) {
  const want = args.done === false ? false : true;
  const all = (payload.tasks || []).filter(function (t) { return t && t.text; });
  let hit = null;
  const id = String(args.taskId || '').trim();
  if (id) hit = all.filter(function (t) { return t.id === id; })[0] || null;
  if (!hit) {
    const kw = String(args.text || '').trim();
    if (!kw) return { ok: false, error: '说下是哪条待办' };
    const pool = all.filter(function (t) { return t.done !== true; });
    const exact = pool.filter(function (t) { return t.text === kw; });
    const part = pool.filter(function (t) { return String(t.text).indexOf(kw) >= 0; });
    const cand = exact.length ? exact : part;
    if (!cand.length) return { ok: false, error: '没找到这条待办，说下完整一点的名字' };
    if (cand.length > 1) {
      return { ok: false, error: '有好几条都对得上：' + cand.slice(0, 3).map(function (t) { return t.text; }).join(' / ') + '。说全一点' };
    }
    hit = cand[0];
  }
  hit.done = want;
  hit.status = want ? 'completed' : 'pending';
  hit.done_at = want ? todayStr() : '';
  return { ok: true, text: hit.text, date: hit.date || '', done: want };
}

function saveFollowUp(payload, args) {
  const s = findStudent(payload, args);
  if (!s) return { ok: false, error: '没找到这个学生，先用 searchStudents 确认名字' };
  const content = String(args.content || args.log || '').trim();
  const nextAction = args.nextAction === undefined ? undefined : String(args.nextAction || '').trim().slice(0, 200);
  let nextDate = args.nextDate === undefined ? undefined : String(args.nextDate || '').trim();
  if (nextDate && !/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) nextDate = '';
  if (!content && nextAction === undefined && nextDate === undefined) {
    return { ok: false, error: '要么写一条沟通记录，要么设下次跟进，二选一' };
  }
  payload.followups = payload.followups || [];
  let f = payload.followups.filter(function (x) { return x.student_id === s.id; })[0];
  if (!f) {
    f = { id: 'fu' + Date.now() + Math.floor(Math.random() * 1000), student_id: s.id, logs: [], created_at: todayStr() };
    payload.followups.push(f);
  }
  if (nextAction !== undefined) f.next_action = nextAction;
  if (nextDate !== undefined) f.next_date = nextDate;
  let logged = false;
  if (content) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(args.date || '')) ? args.date : todayStr();
    f.logs = f.logs || [];
    f.logs.push({ date: d, channel: String(args.channel || '微信').slice(0, 20), content: content.slice(0, 500) });
    logged = true;
  }
  f.updated_at = todayStr();
  return { ok: true, student: s.name, logged: logged, nextAction: f.next_action || '', nextDate: f.next_date || '' };
}

function createTask(payload, args) {
  const text = String(args.text || '').trim();
  if (!text) return { ok: false, error: '待办内容不能为空' };
  /* 模型偶尔写成 2026-2-1，补零后再比较和存储 */
  let rawDate = String(args.date || '').trim();
  const md = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(rawDate);
  if (md) rawDate = md[1] + '-' + pad(+md[2]) + '-' + pad(+md[3]);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayStr();
  if (d < todayStr()) return { ok: false, error: '日期是过去的（今天是 ' + todayStr() + '），确认一下要哪天' };
  const time = /^\d{1,2}:\d{2}$/.test(String(args.time || '')) ? args.time : '';
  const id = 'tk' + Date.now() + Math.floor(Math.random() * 900 + 100);
  payload.tasks = payload.tasks || [];
  payload.tasks.push({
    id: id,
    text: text.slice(0, 120),
    date: d,
    time: time,
    done: false,
    tag: '',
    note: '微信添加',
    source: 'manual',
    status: 'pending',
    target: '',
    created_at: todayStr(),
    genKey: ''
  });
  return { ok: true, id: id, text: text.slice(0, 120), date: d, time: time };
}

/* ---------- 对外 ---------- */

const READERS = {
  listClasses: listClasses,
  searchStudents: searchStudents,
  getStudentOverview: getStudentOverview,
  getClassSummary: getClassSummary,
  getHomeworkSummary: getHomeworkSummary,
  listTasks: listTasks,
  getTerm: getTerm
};

const WRITERS = {
  createStudent: createStudent,
  updateStudentStatus: updateStudentStatus,
  createTask: createTask,
  completeTask: completeTask,
  markHomework: markHomework,
  saveLesson: saveLesson,
  saveFollowUp: saveFollowUp
};

const WRITE_NAMES = Object.keys(WRITERS);

function runRead(name, args, payload) {
  const fn = READERS[name];
  if (!fn) return { error: '不支持的工具：' + name };
  try {
    return fn(payload, args || {});
  } catch (e) {
    return { error: '读取失败：' + String((e && e.message) || e) };
  }
}

function runWrite(name, args, payload) {
  const fn = WRITERS[name];
  if (!fn) return { ok: false, error: '不支持的工具：' + name };
  try {
    return fn(payload, args || {});
  } catch (e) {
    return { ok: false, error: '写入失败：' + String((e && e.message) || e) };
  }
}

/* 给老师看的提案文字。不能是「已修改」，只能是「准备改成」 */
function preview(name, args, payload) {
  const a = args || {};
  if (name === 'createStudent') {
    const cls = findClass(payload, a);
    const st = statusId(a.status) || 9;
    return '在「' + (cls ? cls.name : (a.className || '该班级')) + '」里新建学生「' +
      String(a.name || a.studentName || '').slice(0, 20) + '」，初始状态「' + statusName(st) + '」';
  }
  if (name === 'updateStudentStatus') {
    const s = findStudent(payload, a);
    const to = statusId(a.status);
    const from = s ? statusName(s.current_status) : '';
    return '把「' + (s ? s.name : (a.studentName || a.studentId || '该学生')) + '」的升学状态' +
      (from ? '从「' + from + '」' : '') + '改为「' + (to ? statusName(to) : (a.status || '?')) + '」';
  }
  if (name === 'createTask') {
    const when = [a.date || todayStr(), a.time || ''].filter(Boolean).join(' ');
    return '新建待办「' + String(a.text || '').slice(0, 60) + '」，时间 ' + when;
  }
  if (name === 'completeTask') {
    const done = a.done === false ? '恢复成未完成' : '标记为已完成';
    return '把待办「' + String(a.text || a.taskId || '').slice(0, 40) + '」' + done;
  }
  if (name === 'markHomework') {
    const cls = findClass(payload, a);
    const list = a.absent || a.absentNames || [];
    const who = Array.isArray(list) ? list.join('、') : String(list || '');
    return '记录「' + (cls ? cls.name : (a.className || '该班级')) + '」' + (a.date || todayStr()) +
      ' 的作业：' + (who ? who + ' 没交' : '全班都交了');
  }
  if (name === 'saveLesson') {
    const cls = findClass(payload, a);
    const list = a.absent || a.absentNames || [];
    const who = Array.isArray(list) ? list.join('、') : String(list || '');
    return '记录「' + (cls ? cls.name : (a.className || '该班级')) + '」' + (a.date || todayStr()) +
      ' 上了一节课' + (who ? '，缺勤：' + who : '，全勤') + (a.note ? '，备注：' + String(a.note).slice(0, 30) : '');
  }
  if (name === 'saveFollowUp') {
    const s = findStudent(payload, a);
    const bits = [];
    if (a.content) bits.push('加一条沟通记录');
    if (a.nextAction !== undefined) bits.push('下次动作「' + String(a.nextAction || '清空').slice(0, 30) + '」');
    if (a.nextDate !== undefined) bits.push('下次跟进 ' + (a.nextDate || '清空'));
    return '给「' + (s ? s.name : (a.studentName || '该学生')) + '」' + bits.join('，');
  }
  return '执行 ' + name;
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'listClasses',
      description: '列出所有班级（编号、名称、有效人数）。不知道班级编号时先调它。',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'searchStudents',
      description: '按姓名/英文名/班级名搜索学生，最多返回 8 个。不确定学生是谁时先调它。',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: '关键词' } },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'getStudentOverview',
      description: '读取一个学生的概况：班级、升学状态、状态变动记录、近 4 次作业完成情况、最近展示档位、跟进。',
      parameters: {
        type: 'object',
        properties: {
          studentId: { type: 'string' },
          studentName: { type: 'string' },
          className: { type: 'string' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'getClassSummary',
      description: '读取一个班的班级信息和学生名单（最多 40 人）。',
      parameters: {
        type: 'object',
        properties: { classId: { type: 'string' }, className: { type: 'string' } }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'getHomeworkSummary',
      description: '读取某班某一周的作业完成情况。weekStart 是周一日期 YYYY-MM-DD，可省略表示本周。',
      parameters: {
        type: 'object',
        properties: {
          classId: { type: 'string' },
          className: { type: 'string' },
          weekStart: { type: 'string' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'listTasks',
      description: '读取待办：指定日期（默认今天）的未完成项、逾期项、已完成数量。',
      parameters: {
        type: 'object',
        properties: { date: { type: 'string', description: 'YYYY-MM-DD，默认今天' } }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'getTerm',
      description: '读取学期信息和升学目标：学期名、起止、目标升学率、当前在册人数。',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'createStudent',
      description: '【写】在指定班级里新建一个学生。不知道班级编号时先 listClasses。状态默认「父母不知情」，' +
        '可用状态：' + STATUSES.map(function (x) { return x.name; }).join('、') +
        '。调用后不会立即生效，要老师回「确认」。',
      parameters: {
        type: 'object',
        properties: {
          className: { type: 'string', description: '班级名，如「1011」' },
          classId: { type: 'string' },
          name: { type: 'string', description: '学生姓名' },
          enName: { type: 'string', description: '英文名，可省略' },
          status: { type: 'string', description: '初始升学状态名，默认「父母不知情」' },
          enrollLevel: { type: 'string', description: '报名档位，如「星一」，可省略' },
          marketJoint: { type: 'boolean', description: '是否市场连报，默认否' }
        },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'updateStudentStatus',
      description: '【写】修改一个学生的升学状态。必须先用 searchStudents 确认是谁。状态只能是这 12 个之一：' +
        STATUSES.map(function (x) { return x.name; }).join('、') + '。调用后不会立即生效，要老师回「确认」。',
      parameters: {
        type: 'object',
        properties: {
          studentId: { type: 'string' },
          studentName: { type: 'string' },
          className: { type: 'string' },
          status: { type: 'string', description: '目标状态名，如「同意」' },
          reason: { type: 'string', description: '改动原因，可省略' }
        },
        required: ['status']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'createTask',
      description: '【写】新建一条待办。date=YYYY-MM-DD，time=HH:MM 可省略。调用后不会立即生效，要老师回「确认」。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          date: { type: 'string' },
          time: { type: 'string' }
        },
        required: ['text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'completeTask',
      description: '【写】把一条待办标记为已完成（done=false 可恢复成未完成）。按文字模糊匹配，必须能从现有待办里唯一确定一条。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '待办文字，能唯一对上就行' },
          taskId: { type: 'string' },
          done: { type: 'boolean', description: '默认 true；传 false 表示取消完成' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'markHomework',
      description: '【写】记录某班某天的作业完成情况：只要说谁没交，其余人算已交。' +
        'absent 传没交的学生姓名数组；全班都交就传空数组。日期省略=今天。',
      parameters: {
        type: 'object',
        properties: {
          classId: { type: 'string' },
          className: { type: 'string' },
          date: { type: 'string', description: 'YYYY-MM-DD，默认今天' },
          absent: { type: 'array', items: { type: 'string' }, description: '没交作业的学生姓名' }
        },
        required: ['absent']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'saveLesson',
      description: '【写】记录某班某天上了课：缺勤名单 + 备注。会自动推进课次进度（补录以前的课不推进）。' +
        '缺勤姓名数组，全勤传空数组。日期省略=今天。',
      parameters: {
        type: 'object',
        properties: {
          classId: { type: 'string' },
          className: { type: 'string' },
          date: { type: 'string', description: 'YYYY-MM-DD，默认今天' },
          absent: { type: 'array', items: { type: 'string' }, description: '缺勤学生姓名' },
          note: { type: 'string', description: '课堂备注，可省略' },
          time: { type: 'string', description: 'HH:MM，可省略' }
        },
        required: ['absent']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'saveFollowUp',
      description: '【写】给一个学生加沟通记录、或设下次跟进。content=沟通内容；nextAction=下次要做什么；' +
        'nextDate=下次跟进日期。三者至少给一个。',
      parameters: {
        type: 'object',
        properties: {
          studentId: { type: 'string' },
          studentName: { type: 'string' },
          className: { type: 'string' },
          content: { type: 'string', description: '这次沟通的内容' },
          nextAction: { type: 'string', description: '下次要做什么' },
          nextDate: { type: 'string', description: 'YYYY-MM-DD' },
          channel: { type: 'string', description: '沟通渠道，默认「微信」' }
        }
      }
    }
  }
];

function isWrite(name) {
  return WRITE_NAMES.indexOf(name) >= 0;
}

module.exports = {
  STATUSES: STATUSES,
  statusName: statusName,
  statusId: statusId,
  todayStr: todayStr,
  TOOLS: TOOLS,
  isWrite: isWrite,
  runRead: runRead,
  runWrite: runWrite,
  preview: preview,
  findStudent: findStudent,
  findClass: findClass,
  namesToIds: namesToIds
};
