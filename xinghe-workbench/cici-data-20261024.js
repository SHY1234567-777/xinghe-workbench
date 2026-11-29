/* ============================================================
 * Cici 老师工作台 · 数据层
 * V0.1 / 2026-10-24
 *
 * 三条硬规则（需求文档第 4 章，算错整个产品就废）：
 *   1. effective_count 开班时锁定，之后只读。
 *      退款 / 延期 / 无意愿 / 转班 都不减分母；只有市场连报在开班时一次性剔除。
 *   2. 已升学人数按 revenue_class_id（业绩归属班）统计，不是按 class_id。
 *      延期学生在下一个班升学，业绩仍算原班。
 *   3. status_logs 是追加表，不更新、不删除。
 *
 * 所有对外方法都返回 Promise —— 现在是本地 localStorage 实现，
 * 将来接云端只替换这一层的实现，界面代码里的 await 一行都不用动。
 * ============================================================ */

(function (global) {
  'use strict';

  var STORAGE_KEY = 'cici_workbench_v0';
  var SCHEMA_VERSION = 1;

  /* ================= 12 态枚举（数组顺序 = 跟进优先级） ================= */
  var STATUSES = [
    { id: 1,  key: 'market_joint',    name: '市场连报',   inDen: false, enrolled: false, card: true  },
    { id: 2,  key: 'joint',           name: '连报',       inDen: true,  enrolled: true,  card: true  },
    { id: 3,  key: 'single',          name: '单报',       inDen: true,  enrolled: true,  card: true  },
    { id: 4,  key: 'agreed',          name: '同意',       inDen: true,  enrolled: false, card: false },
    { id: 5,  key: 'followup',        name: '后续沟通',   inDen: true,  enrolled: false, card: false },
    { id: 6,  key: 'disagree',        name: '不同意',     inDen: true,  enrolled: false, card: false },
    { id: 7,  key: 'first_contact',   name: '首次沟通',   inDen: true,  enrolled: false, card: false },
    { id: 8,  key: 'parents_aware',   name: '父母知情',   inDen: true,  enrolled: false, card: false },
    { id: 9,  key: 'parents_unaware', name: '父母不知情', inDen: true,  enrolled: false, card: false },
    { id: 10, key: 'no_intent',       name: '无意愿',     inDen: true,  enrolled: false, card: false },
    { id: 11, key: 'refund',          name: '退款',       inDen: true,  enrolled: false, card: true  },
    { id: 12, key: 'postpone',        name: '延期',       inDen: true,  enrolled: false, card: true  }
  ];

  var STATUS_BY_ID = {};
  STATUSES.forEach(function (s) { STATUS_BY_ID[s.id] = s; });

  /* 老师每周改几十次状态，这 6 个置顶；其余展开选 */
  var FREQUENT_IDS = [2, 3, 4, 5, 6, 7];

  /* ================= 日期工具 ================= */
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function parseYMD(s) {
    var p = s.split('-');
    return Date.UTC(+p[0], +p[1] - 1, +p[2]);
  }
  function addDays(s, n) {
    var d = new Date(parseYMD(s) + n * 86400000);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function diffDays(from, to) {
    if (!from) return 0;
    return Math.max(0, Math.round((parseYMD(to) - parseYMD(from)) / 86400000));
  }
  /* 0=周日 … 6=周六 */
  function weekday(s) { return new Date(parseYMD(s)).getUTCDay(); }

  /* 该日期所在自然周的周一 */
  function weekStart(s) {
    var w = weekday(s);
    return addDays(s, -(w === 0 ? 6 : w - 1));
  }

  /* 从班名猜开班日期：「1011」「1011 班」「10.11」「10月11」都算 10 月 11 日。
   * 「星二班」「周二晚班」这种没有可解析数字的返回 null，让老师自己选。
   * 推出来的日期如果还没到（比如今年 12 月的班），退到去年 ——
   * 开班日期是已经发生的事实，不是计划。 */
  function guessOpenDate(name, today) {
    var s = String(name || '').replace(/[\s\u3000]/g, '');
    s = s.replace(/(班|期)$/, '');
    if (!s) return null;

    var mo = 0, da = 0, m;
    m = s.match(/^(\d{1,2})[.\-/月](\d{1,2})日?$/);
    if (m) { mo = +m[1]; da = +m[2]; }
    else if ((m = s.match(/^(\d{4})$/))) { mo = +m[1].slice(0, 2); da = +m[1].slice(2); }
    else if ((m = s.match(/^(\d{3})$/))) { mo = +m[1].slice(0, 1); da = +m[1].slice(1); }
    else return null;

    if (!(mo >= 1 && mo <= 12) || !(da >= 1 && da <= 31)) return null;
    var t = today || todayStr();
    var y = +t.slice(0, 4);
    var dYmd = function (yy) { return yy + '-' + pad(mo) + '-' + pad(da); };
    var cand = dYmd(y);
    /* 2 月 30 这种不存在的日期直接否掉 */
    if (cand.slice(5) !== pad(mo) + '-' + pad(da)) return null;
    var probe = new Date(parseYMD(cand));
    if (probe.getUTCMonth() + 1 !== mo) return null;
    if (cand > t) cand = dYmd(y - 1);
    return cand;
  }

  /* 这个班每天都要打卡（接龙表连周六都有），所以不再区分工作日。 */
  function isWeekend(s) {
    var w = weekday(s);
    return w === 0 || w === 6;
  }

  /* 兼容旧调用：现在每天都算作业日 */
  function isWorkday(s) {
    return true;
  }

  /* 往前找最近一个作业日（含当天） */
  function lastWorkday(s) {
    var d = s;
    for (var i = 0; i < 7; i++) {
      if (isWorkday(d)) return d;
      d = addDays(d, -1);
    }
    return s;
  }

  function monthEnd(ym) {
    var p = ym.split('-');
    var y = +p[0], m = +p[1];
    var last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return y + '-' + pad(m) + '-' + pad(last);
  }
  function mmdd(s) { return s ? s.slice(5).replace('-', '/') : ''; }

  /* ================= 种子数据 ================= */
  var CN_NAMES = [
    '王梓萱','李子航','张欣怡','刘嘉豪','陈思远','杨雨桐','赵一鸣','黄若昕','周子墨','吴诗涵',
    '徐嘉宁','孙浩宇','马晨曦','朱可欣','胡文博','郭雨欣','何俊熙','示例同学','林晓彤','罗天佑',
    '郑安然','梁思琪','谢子睿','宋佳怡','唐雨泽','许欣恬','邓晨阳','冯若溪','王梓涵','李昊天',
    '张雨萌','刘思言','陈嘉慧','杨子轩','赵欣悦','黄浩宇','周诗雨','吴梓晴','徐嘉伟','孙雨欣',
    '马思远','朱欣妍','胡佳琪','郭子豪','何雨薇','高子墨','林嘉欣','罗子涵','郑雨萱','梁浩轩',
    '谢欣怡','宋子琪','唐嘉宁','许子豪','邓雨欣','冯子航','王浩宇','李欣妍','张子萱','刘嘉琪',
    '陈雨萱','杨欣妍','赵子豪','黄嘉欣','周子航','吴欣怡','徐子琪','孙嘉豪','马雨萱','朱子墨',
    '胡欣妍','郭子航','何嘉琪','高子萱','林浩宇','罗欣怡','郑子琪','梁嘉宁','谢子豪','宋雨欣'
  ];

  var EN_NAMES = [
    'Ivy','Jimmy','Echo','Jason','Yuki','Kevin','Sherry','Tony','Lily','Eric',
    'Cathy','Leo','Nina','Sam','Fiona','Hank','Iris','Judy','Kurt','Lucy',
    'Mike','Nancy','Oscar','Penny','Ryan','Sunny','Tina','Victor','Wendy','Zack',
    'Amber','Bruce','Cindy','Derek','Eva','Frank','Grace','Helen','Ivan','Jack',
    'Kelly','Linda','Mark','Owen','Peter','Queenie','Robin','Stella','Tommy','Uma',
    'Vicky','Wilson','Xenia','Yolanda','Zora','Allen','Bella','Chris','Daisy','Ethan',
    'Flora','Gavin','Holly','Isaac','Jenny','Ken','Laura','Mason','Nathan','Olivia',
    'Paul','Rachel','Simon','Tracy','Vincent','William','Yvonne','Zoe','Aaron','Betty'
  ];

  /* ================= 学生档案 · 20 字段（需求文档 6.2） =================
   * 分 5 组；name_cn / name_en 实际读写 students 主表，其余存 profiles[studentId]。
   * sensitive 组（心理疾病）默认折叠、不进列表、不进搜索。 */
  var PROFILE_GROUPS = [
    { key: 'basic',     name: '基本信息' },
    { key: 'english',   name: '英语底子' },
    { key: 'motive',    name: '动机与规划' },
    { key: 'self',      name: '自我认知' },
    { key: 'sensitive', name: '敏感信息', hidden: true }
  ];

  var PROFILE_FIELDS = [
    { key: 'name_cn',        label: '中文名',           group: 'basic',   kind: 'text', main: 'name' , aliases: ['姓名','中文姓名','名字'] },
    { key: 'name_en',        label: '英文名',           group: 'basic',   kind: 'text', main: 'en_name' , aliases: ['英文姓名','english name'] },
    { key: 'school',         label: '学校',             group: 'basic',   kind: 'text' , aliases: ['院校','就读学校','所在学校'] },
    { key: 'major',          label: '专业',             group: 'basic',   kind: 'text' , aliases: ['专业方向'] },
    { key: 'grade',          label: '年级',             group: 'basic',   kind: 'text' , aliases: ['大几','哪一届'] },
    { key: 'hometown',       label: '家乡',             group: 'basic',   kind: 'text' , aliases: ['籍贯','老家','家乡在哪'] },
    { key: 'birthday',       label: '真实生日',         group: 'basic',   kind: 'text' , aliases: ['生日','出生日期','出生年月'] },
    { key: 'gaokao_english', label: '高考英语分数',     group: 'english', kind: 'text' , aliases: ['高考英语','英语分数','高考分数','高考英语成绩'] },
    { key: 'self_drive',     label: '自学主动性',       group: 'english', kind: 'num',  hint: '1–10' , aliases: ['学习自主性','主动性','自主学习','自学能力','自主性'] },
    { key: 'english_history',label: '过往英语学习经历', group: 'english', kind: 'long' , aliases: ['英语学习经历','学习经历','过往经历','英文学习经历'] },
    { key: 'why_oral',       label: '想学好口语的原因', group: 'motive',  kind: 'long' , aliases: ['为什么想学好口语','学口语的原因','口语原因','想学好英语的原因'] },
    { key: 'college_plan',   label: '大学规划',         group: 'motive',  kind: 'long' , aliases: ['大学计划','未来规划','规划'] },
    { key: 'stage2_expect',  label: '中级班成长期待',   group: 'motive',  kind: 'long' , aliases: ['中级班期待','成长期待','期待'] },
    { key: 'self_problem',   label: '自认为存在的问题', group: 'self',    kind: 'long' , aliases: ['存在的问题','自己的问题','问题'] },
    { key: 'breakthrough',   label: '最想突破的三个点', group: 'self',    kind: 'long' , aliases: ['三个突破点','突破点','最想突破的点'] },
    { key: 'strengths',      label: '三个优点',         group: 'self',    kind: 'long' , aliases: ['优点','3个优点','自己的优点'] },
    { key: 'proudest',       label: '最骄傲的事',       group: 'self',    kind: 'long' , aliases: ['骄傲的事','最自豪的事'] },
    { key: 'dream',          label: '梦想',             group: 'self',    kind: 'long' , aliases: ['我的梦想','理想'] },
    { key: 'idol',           label: '偶像及喜欢原因',   group: 'self',    kind: 'long' , aliases: ['偶像','喜欢的偶像','偶像是谁'] },
    { key: 'mental_health',  label: '是否有或曾有心理疾病', group: 'sensitive', kind: 'long' , aliases: ['心理疾病','是否有心理疾病','精神状况','心理状态'] }
  ];

  /* ================= 学生对接表（星一 → 星二 / 星二星三连报 交接） =================
   * 13 个字段。「重合字段」不让人再抄一遍：
   *   学校 / 年级 / 专业 / 英文成绩 / 英文需求 ← 学生信息表
   *   单报还是连报 ← 当前状态
   *   星一班老师 ← 老师名称设置
   *   性格心态 ← 最近一次周自评
   *   练习方法及时长 ← 录音信息表（方法名带出来，时长老师补）
   * 自动值只是"默认显示"，老师手填的值永远优先，清空手填值就回到自动值。 */
  var HANDOFF_GROUPS = [
    { key: 'base',   name: '基本信息' },
    { key: 'course', name: '课程背景' },
    { key: 'notes',  name: '交接备注' }
  ];

  var HANDOFF_FIELDS = [
    { key: 'school',        label: '学校',               group: 'base',   kind: 'text' },
    { key: 'grade',         label: '年级',               group: 'base',   kind: 'text' },
    { key: 'major',         label: '专业',               group: 'base',   kind: 'text' },
    { key: 'pronunciation', label: '是否参加过发音课',   group: 'course', kind: 'select',
      options: ['是', '否', '不确定'] },
    { key: 'english_score', label: '英文成绩',           group: 'course', kind: 'text' },
    { key: 'enroll_type',   label: '单报 / 连报',        group: 'course', kind: 'select',
      options: ['单报', '连报', '星二连报', '星二星三连报'] },
    { key: 'ta_training',   label: '是否参加过助教拉练', group: 'course', kind: 'select',
      options: ['是', '否', '不确定'] },
    { key: 'stage1_teacher',label: '星一班老师姓名',     group: 'course', kind: 'text' },
    { key: 'english_need',  label: '英文需求',           group: 'notes',  kind: 'long' },
    { key: 'personality',   label: '性格心态',           group: 'notes',  kind: 'long' },
    { key: 'family',        label: '父母工作思想（家庭情况）', group: 'notes', kind: 'long' },
    { key: 'special',       label: '学员特殊情况',       group: 'notes',  kind: 'long' }
  ];

  /* 练习方法：老师自己判断，只有「对 / 错」两个选项，不参考任何别的表 */
  HANDOFF_FIELDS.push({ key: 'practice_result', label: '练习方法', group: 'notes', kind: 'ok' });

  /* 从其它表推出来的默认值。sources 记来源，界面上标「自动·xx」 */
  function deriveHandoff(studentId) {
    var out = { values: {}, sources: {}, practice: [] };
    var s = db.students.filter(function (x) { return x.id === studentId; })[0];
    if (!s) return out;
    var pf = db.profiles[studentId] || {};
    var put = function (k, v, src) {
      if (v === undefined || v === null) return;
      var t = String(v).trim();
      if (!t) return;
      out.values[k] = t;
      out.sources[k] = src;
    };

    put('school', pf.school, '学生信息表');
    put('grade', pf.grade, '学生信息表');
    put('major', pf.major, '学生信息表');
    put('english_score', pf.gaokao_english, '学生信息表');
    put('english_need', pf.why_oral, '学生信息表');
    if (!out.values.english_need) put('english_need', pf.breakthrough, '学生信息表');

    /* 单报 / 连报：按当前状态判断 */
    var st = statusAt(s, groupLogs(), todayStr());
    if (st === 2) put('enroll_type', '连报', '当前状态');
    else if (st === 3) put('enroll_type', '单报', '当前状态');

    /* 星一班老师就是现在这个老师；没设名字就留空，别塞个假名字 */
    var tn = (db.settings && db.settings.teacherName) || '';
    put('stage1_teacher', tn, '老师名称');

    /* 性格心态：最近一次周自评里的「心里话 / 座右铭」 */
    var ws = (db.weeklies || []).filter(function (w) { return w.student_id === studentId; })
      .sort(function (a, b) { return (b.week_no || 0) - (a.week_no || 0); });
    if (ws.length) {
      var f = ws[0].fields || {};
      var pcs = [];
      if (f.heart) pcs.push(f.heart);
      if (f.motto) pcs.push(f.motto);
      put('personality', pcs.join('；'), '第 ' + (ws[0].week_no || 1) + ' 周自评');
    }

    /* 特殊情况：敏感信息 + 退款 / 延期 */
    var sp = [];
    if (pf.mental_health) sp.push('心理/身体：' + pf.mental_health);
    if (st === 11) sp.push('已退款');
    if (st === 12) sp.push('已延期');
    put('special', sp.join('；'), '档案 / 状态');

    return out;
  }

  /* 合并：手填 > 自动 */
  function buildHandoff(studentId) {
    var d = deriveHandoff(studentId);
    var own = (db.handoffs && db.handoffs[studentId]) || {};
    var values = {}, sources = {};
    HANDOFF_FIELDS.forEach(function (f) {
      var mine = own[f.key];
      if (mine !== undefined && mine !== null && String(mine).trim() !== '') {
        values[f.key] = String(mine);
        sources[f.key] = '手填';
      } else if (d.values[f.key] !== undefined) {
        values[f.key] = d.values[f.key];
        sources[f.key] = d.sources[f.key] || '自动';
      } else {
        values[f.key] = '';
        sources[f.key] = '';
      }
    });
    return {
      values: values,
      sources: sources,
      autoCount: Object.keys(d.values).length,
      manualCount: Object.keys(own).filter(function (k) { return k !== 'practice'; }).length
    };
  }


  /* ================= 粘贴识别引擎（需求说明第 8 章） =================
   * 思路：标签归一 → 语义比对 → 分级置信。不逐字对照。
   * 三条安全规则：失败不丢内容 / 打分不裁剪 / 误识别可回退（三色预览后才落库）。 */

  var CN_DIGIT = '零一二三四五六七八九';

  /* 只剥行首的序号和表情，不碰后面的值 */
  function stripLineHead(line) {
    return String(line || '')
      .replace(/^[\s\u3000]*[（(]?\d{1,2}\s*[)）.．、,，:：]\s*/, '')
      .replace(/^[\s\u3000]*[①-⑳]\s*/, '')
      .replace(/^[\s\u3000]*[一二三四五六七八九十]{1,3}\s*[、.．]\s*/, '')
      .replace(/^[\s\u3000]*[\u2705\u2714\u2716\u25AB\u25AA\uD83D\uDCCC\uD83D\uDD39\uD83D\uDD38\u2B50\u2728\u2764\uFE0F]+[\s\u3000]*/g, '');
  }

  /* 标签归一：序号、括号注释、符号、虚词、人称、同义词全部抹平 */
  function normalizeLabel(s) {
    var t = String(s || '');
    t = stripLineHead(t);
    t = t.replace(/[（(][^）)]{0,40}[）)]/g, '');        /* 括号注释整体剥除 */
    t = t.replace(/[[【][^】\]]{0,40}[】\]]/g, '');
    t = t.replace(/[•·—–\-_*#~`|>]/g, '');
    t = t.replace(/[➕＋+&＆]/g, '');
    t = t.replace(/[：:\s\u3000"“”'‘’]/g, '');
    t = t.replace(/为什么|为何/g, '');
    t = t.replace(/你的|自己的|我的|本人/g, '');
    t = t.replace(/以及|及|和|与/g, '');
    t = t.replace(/的|了|呢|吗|吧/g, '');
    t = t.replace(/他|她|它/g, '');
    t = t.replace(/口语/g, '英语');    /* 口语 = 英语 */
    t = t.replace(/英文/g, '英语');    /* 英文 = 英语 */
    t = t.replace(/自主/g, '主动');    /* 自主 = 主动 */
    t = t.replace(/学习/g, '自学');
    t = t.replace(/[0-9]/g, function (d) { return CN_DIGIT.charAt(+d); });  /* 3 个 = 三个 */
    return t.trim();
  }

  /* 从左往右找第一个「不在括号里」的冒号，括号内的冒号不算分隔 */
  function splitColon(s) {
    var depth = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (c === '（' || c === '(' || c === '【' || c === '[') depth++;
      else if (c === '）' || c === ')' || c === '】' || c === ']') { if (depth > 0) depth--; }
      else if ((c === '：' || c === ':') && depth === 0) {
        return [s.slice(0, i), s.slice(i + 1)];
      }
    }
    return null;
  }

  /* 字符集合 Jaccard；包含关系给 0.72 + 0.2×长度比，避免短标签乱命中最长字段 */
  function similarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length >= 2 && b.length >= 2 && (a.indexOf(b) >= 0 || b.indexOf(a) >= 0)) {
      var shorter = Math.min(a.length, b.length);
      var longer = Math.max(a.length, b.length);
      /* 短标签（<4 字）太泛，命中了也只给"请确认"级别，避免"问题"吃掉"心理问题" */
      var base = shorter >= 4 ? 0.82 : 0.68;
      return base + 0.15 * (shorter / longer);
    }
    var sa = {}, sb = {}, inter = 0, i;
    for (i = 0; i < a.length; i++) sa[a.charAt(i)] = 1;
    for (i = 0; i < b.length; i++) sb[b.charAt(i)] = 1;
    var ka = Object.keys(sa), kb = Object.keys(sb);
    ka.forEach(function (c) { if (sb[c]) inter += 1; });
    var union = ka.length + kb.length - inter;
    return union ? inter / union : 0;
  }

  function matchField(normLabel, fields) {
    if (!normLabel || normLabel.length < 2) return null;
    var best = null;
    fields.forEach(function (f) {
      var cands = [f.label].concat(f.aliases || []);
      cands.forEach(function (c) {
        var sc = similarity(normLabel, normalizeLabel(c));
        if (!best || sc > best.score) best = { field: f, score: sc };
      });
    });
    return best;
  }

  /* 识别主函数（信息表、周自评共用一套规则）。
   * fields 传入要识别的字段表，返回 { items, unmatched, raw, stats }。 */
  function recognizeWith(text, fields) {
    var raw = String(text || '');
    var lines = raw.split(/\r?\n/);
    var parsed = [];
    lines.forEach(function (ln) {
      if (!String(ln).trim()) return;
      var body = stripLineHead(ln).trim();
      if (!body) return;
      var parts = splitColon(body);
      var label, value, sep;
      if (parts) {
        label = parts[0]; value = parts[1].trim(); sep = 'colon';
      } else {
        var m = body.match(/^([^\s\u3000]{1,26})[\s\u3000]+([\s\S]+)$/);
        if (m) { label = m[1]; value = m[2].trim(); sep = 'space'; }
        else { label = body; value = ''; sep = 'none'; }
      }
      var norm = normalizeLabel(label);

      /* 附录 A 第 1 条：「中英文名」合一写法，值里中英文各取一段拆成两个字段。
       * 只在信息表（含 name_cn 字段）里启用。 */
      if (/中英语|中英文/.test(norm) && value && fields.some(function (f) { return f.key === 'name_cn'; })) {
        var cnN = (value.match(/[\u4e00-\u9fa5·]{2,8}/) || [''])[0];
        var enN = ((value.match(/[A-Za-z][A-Za-z .'-]{0,24}/) || [''])[0] || '').trim();
        var fCn = fields.filter(function (f) { return f.key === 'name_cn'; })[0];
        var fEn = fields.filter(function (f) { return f.key === 'name_en'; })[0];
        if (cnN) parsed.push({ raw: String(ln).trim(), label: '中文名', value: cnN, sep: 'colon', norm: '中文明', match: { field: fCn, score: 1 }, taken: false });
        if (enN) parsed.push({ raw: String(ln).trim(), label: '英文名', value: enN, sep: 'colon', norm: '英语名', match: { field: fEn, score: 1 }, taken: false });
        if (cnN || enN) return;
      }

      var mt = matchField(norm, fields);
      parsed.push({
        raw: String(ln).trim(), label: label, value: value, sep: sep,
        norm: norm, match: mt, taken: false
      });
    });

    /* 标签独占一行、值在下一行的情况：把下一行接上来 */
    for (var i = 0; i < parsed.length; i++) {
      var p = parsed[i];
      if (p.match && p.match.score >= 0.62 && !p.value && i + 1 < parsed.length) {
        var nxt = parsed[i + 1];
        if (!nxt.match || nxt.match.score < 0.62) {
          p.value = nxt.value || nxt.raw;
          p.sep = 'nextline';
          nxt.taken = true;
        }
      }
    }

    var items = [], unmatched = [], seen = {};
    parsed.forEach(function (p) {
      if (p.taken) return;
      if (!p.match || p.match.score < 0.45 || !p.value) {
        unmatched.push(p.raw);
        return;
      }
      if (seen[p.match.field.key]) { unmatched.push(p.raw); return; }
      seen[p.match.field.key] = true;

      var conf;
      if (p.sep === 'colon' && p.match.score >= 0.9) conf = 'high';
      else if (p.match.score >= 0.9 && p.sep === 'space') conf = 'medium';
      else if (p.match.score >= 0.62) conf = 'medium';
      else conf = 'low';

      items.push({
        key: p.match.field.key,
        label: p.match.field.label,
        displayLabel: p.match.field.label,
        group: p.match.field.group,
        value: p.value,
        confidence: conf,
        score: Math.round(p.match.score * 100) / 100,
        source: p.raw
      });
    });

    var st = { high: 0, medium: 0, low: 0 };
    items.forEach(function (it) { st[it.confidence] += 1; });

    return {
      items: items,
      unmatched: unmatched,
      raw: raw,
      stats: {
        total: fields.length,
        hit: items.length,
        high: st.high, medium: st.medium, low: st.low,
        unmatched: unmatched.length
      }
    };
  }

  /* ================= 学生周次评 · 9 项（按周一条） =================
   * 打分字段是自由长文本，不裁剪成数字（文档 8.3 第 2 条，源于一次真实事故）。
   * 列表徽标与均值只取正文里第一个分数用于展示，不改原文。 */
  var WEEKLY_FIELDS = [
    { key: 'harvest',  label: '本周课堂收获',                 group: 'weekly', kind: 'long',
      aliases: ['课堂收获', '本周收获', '收获', '学到的'] },
    { key: 'progress', label: '本周能明显感受到的进步',       group: 'weekly', kind: 'long',
      aliases: ['明显感受到的进步', '进步', '本周进步', '提升'] },
    { key: 'hardest',  label: '本周练口语最吃力的地方',       group: 'weekly', kind: 'long',
      aliases: ['最吃力的地方', '吃力的地方', '本周最吃力', '困难的地方'] },
    { key: 'useless',  label: '本周有没有一瞬间觉得练口语没用，原因是', group: 'weekly', kind: 'long',
      aliases: ['觉得练口语没用', '觉得没用', '有没有觉得没用', '觉得口语没用', '一瞬间觉得没用', '觉得练口语有用'] },
    { key: 'story',    label: '本周发生的小故事或烦心事',     group: 'weekly', kind: 'long',
      aliases: ['小故事', '烦心事', '本周的小故事', '故事或烦心事'] },
    { key: 'score',    label: '本周口语努力打分',             group: 'weekly', kind: 'long',
      aliases: ['口语努力打分', '努力打分', '打分', '评分', '本周打分'] },
    { key: 'next',     label: '下周想改变和突破的点',         group: 'weekly', kind: 'long',
      aliases: ['下周想改变', '想突破的点', '下周目标', '下周计划', '想改变和突破'] },
    { key: 'motto',    label: '说一句激励自己的话',           group: 'weekly', kind: 'long',
      aliases: ['激励自己的话', '激励自己', '鼓励自己的话', '一句激励'] },
    { key: 'heart',    label: '任何想对老师说的心里话',       group: 'weekly', kind: 'long',
      aliases: ['想对老师说的心里话', '心里话', '对老师说的话', '想对老师说的'] }
  ];

  /* 从一段自由文本里抠出第一个分数，只用于展示，绝不改原文 */
  function firstScore(text) {
    var m = String(text || '').match(/(\d{1,2})\s*(?:分|점)?/);
    if (!m) return null;
    var n = parseInt(m[1], 10);
    return (n >= 0 && n <= 10) ? n : null;
  }

  /* 重排某个学生的周次：1、2、3… 连续。
   * 排序依据 = 周日期（补录上周的会排到前面），同一天的多条按添加先后。
   * 一天录多条时「首次添加的就是第 1 周」这条规则就靠这个保证。 */
  function renumberWeeklies(studentId) {
    var mine = db.weeklies.filter(function (w) { return w.student_id === studentId; });
    mine.forEach(function (w, i) { w.__ord = i; });
    mine.sort(function (a, b) {
      var ad = a.date || '', bd = b.date || '';
      if (ad !== bd) return ad < bd ? -1 : 1;
      return a.__ord - b.__ord;
    });
    mine.forEach(function (w, k) { w.week_no = k + 1; delete w.__ord; });
    /* db.weeklies 本身也按这个顺序理一遍，备份导出来看着顺 */
    var others = db.weeklies.filter(function (w) { return w.student_id !== studentId; });
    db.weeklies = others.concat(mine);
  }

  /* 周自评种子：给部分学生造 1–3 周，内容按索引错开，保证每周不重样 */
  var W_POOL = {
    harvest: ['这周学了连读，以前完全不知道有这个规则', '课堂上学了几个表达，感觉挺实用', '跟着老师把一段对话拆开练，明白句子怎么连起来', '学了语调的升降，读句子终于不像机器人'],
    progress: ['敢在课上主动说了一句', '发音比上周清楚一点', '能连着说四五句不卡', '听写正确率上来了'],
    hardest: ['th 的音还是咬不准', '一着急就回到中文语序', '听到长句子就抓不住重点', '连读的时候吞音'],
    useless: ['有，背了一周单词还是说不出来，有点泄气', '没有，反而觉得敢说了', '有一次觉得没用，因为练了跟没练一样', '没有，每次纠音都能听出自己的问题'],
    story: ['部门开会要用英语自我介绍，紧张到手心出汗', '室友说我最近说话怪怪的', '这周考试周，作业都是挤时间做的', '跟家里人说了想继续报班，他们没反对'],
    score: ['7 分，因为这周每天都练了半小时', '6 分，前两天认真，后三天松懈了', '8 分，第一次主动找外教聊天', '5 分，事情太多没顾上'],
    next: ['想把 th 和 v 的音练准', '下周争取每天多说五分钟', '想试着不看稿讲一段', '把上周的内容再复习一遍'],
    motto: ['慢慢来，比昨天好一点就行', '说错了也没人扣分', '坚持比聪明重要', '先完成，再完美'],
    heart: ['谢谢老师上周单独给我纠音', '有点怕自己跟不上进度', '想问问老师我这样练对不对', '这周状态不太好，但我没放弃']
  };

  function buildWeeklies(students, classes) {
    var out = [];
    var openOf = {};
    classes.forEach(function (c) { openOf[c.id] = c.open_date; });
    var seq = 0;
    students.forEach(function (s, i) {
      var n = [2, 3, 1, 2, 3, 1, 2, 1][i % 8];   /* 每人至少 1 条，最多 3 条 */
      if (!n) return;
      var base = openOf[s.class_id] || '2026-07-25';
      for (var k = 0; k < n; k++) {
        var day = 7 + k * 7 + (i % 3);
        var dt = addDays(base, day);
        if (dt > todayStr()) break;
        seq += 1;
        out.push({
          id: 'w' + seq,
          student_id: s.id,
          date: dt,
          week_no: k + 1,
          fields: {
            harvest: W_POOL.harvest[(i + k) % 4],
            progress: W_POOL.progress[(i + k * 2) % 4],
            hardest: W_POOL.hardest[(i + k * 3) % 4],
            useless: W_POOL.useless[(i + k) % 4],
            story: W_POOL.story[(i * 2 + k) % 4],
            score: W_POOL.score[(i + k * 3) % 4],
            next: W_POOL.next[(i + k * 2) % 4],
            motto: W_POOL.motto[(i + k) % 4],
            heart: W_POOL.heart[(i + k * 3) % 4]
          },
          raw_text: '',
          created_at: dt
        });
      }
    });
    return out;
  }

  /* ================= 作业记录 =================
   * 一班一天一条，只存「未交名单」（2~3 人），比存全班 26 个 id 小得多。
   * 关键：**没有记录 = 那天没录入**，不能当成"全员已交"。
   * 周完成率的「应完成人次」只乘真正录过的天数，否则漏录的日子会显示 100%。 */

  function buildHomework(students, classes) {
    var out = [];
    var seq = 0;
    var today = todayStr();
    var thisMonday = weekStart(today);

    classes.forEach(function (c) {
      /* 市场连报的学生不在这个班上课，不计作业 */
      var mine = students.filter(function (s) {
        return s.class_id === c.id && s.current_status !== 1;
      });
      if (!mine.length) return;

      /* 每个班固定 3 个「惯犯」：一周缺好几天，才看得出谁在掉队。
       * 其余人偶尔缺一次，班级整体完成率落在 88% 上下。 */
      var slack = {};
      mine.forEach(function (s, i) { if (i % 8 === 3) slack[s.id] = 1; });

      for (var w = 3; w >= 0; w--) {
        var monday = addDays(thisMonday, -7 * w);
        for (var d = 0; d < 7; d++) {
          var date = addDays(monday, d);
          if (date < c.open_date) continue;      /* 开班前没有作业 */
          if (date >= today) continue;           /* 今天留给老师自己录，不造数据 */
          seq += 1;
          /* 确定性伪随机：同一个班同一天，重置后造出来的还是同一份 */
          var seed = seq * 7919 + c.id.length * 104729;
          function rnd(k) { return ((seed * (k + 3) + k * 137) % 997) / 997; }

          var absent = [];
          mine.forEach(function (s, i) {
            var p = rnd(i + 7);
            if (slack[s.id] ? p < 0.55 : p < 0.06) absent.push(s.id);
          });
          out.push({
            id: 'h' + seq,
            class_id: c.id,
            date: date,
            absent: absent,
            created_at: date
          });
        }
      }
    });
    return out;
  }

  /* ================= 批量加学生：名单解析 =================
   * 老师粘的东西有两种：
   *   ① 纯名单，一行可能两三个人名（从接龙表里挑出来的）
   *        曲措 心茹
   *        建豪  唐博
   *   ② 姓名 + 英文名
   *        张欣怡 Echo
   *   不能一律按「第 1 个是姓名、第 2 个是英文名」切——那样 ① 会把心茹当曲措的英文名。
   * 规则：**纯中文相邻算两个人；只有拉丁字母才当成前面那个中文名的英文名。 */
  function isPureCn(tk) { return /^[\u4e00-\u9fa5·]+$/.test(tk); }
  function isPureLatin(tk) { return /^[A-Za-z][A-Za-z .'\-]*$/.test(tk); }

  function parseStudentLine(line) {
    var tokens = String(line || '').split(/[\s\u3000,，、/|]+/).filter(Boolean);
    if (!tokens.length) return [];
    var out = [], pending = null;

    function flush() { if (pending) { out.push({ name: pending, enName: '' }); pending = null; } }

    tokens.forEach(function (tk) {
      /* 中英连写：张欣怡Echo */
      var mixed = tk.match(/^([\u4e00-\u9fa5·]{2,6})([A-Za-z][A-Za-z .'\-]*)$/);
      if (mixed) { flush(); out.push({ name: mixed[1], enName: mixed[2].trim() }); return; }

      if (isPureCn(tk)) { flush(); pending = tk; return; }

      if (isPureLatin(tk)) {
        if (pending) { out.push({ name: pending, enName: tk }); pending = null; }
        /* 没有待配的中文名：单独一个英文名，先丢着当人名用 */
        else { out.push({ name: tk, enName: '' }); }
        return;
      }

      /* 其它（带数字、符号）：当人名收下 */
      flush(); out.push({ name: tk, enName: '' });
    });
    flush();
    return out;
  }

  /* 整段解析：能认出是接龙表就先走接龙表那套（去掉表情、任务行） */
  function parseStudentBatch(text) {
    var raw = String(text || '');
    if (/收到回复/.test(raw) || /\[[^\]\n]{1,10}\]/.test(raw)) {
      var parsed = parseHomeworkText(raw);
      if (parsed.entries.length >= 2) {
        var seen2 = {}, uniq2 = [], dups2 = {};
        parsed.entries.forEach(function (e) {
          if (seen2[e.name]) { dups2[e.name] = (dups2[e.name] || 1) + 1; return; }
          seen2[e.name] = 1;
          uniq2.push({ name: e.name, enName: '' });
        });
        return {
          rows: uniq2,
          fromTable: true,
          dups: dups2,
          rawCount: parsed.entries.length
        };
      }
    }
    var rows = [];
    raw.split(/\r?\n/).forEach(function (ln) {
      rows = rows.concat(parseStudentLine(ln));
    });
    /* 同名去重：同一份表里重复粘贴的只留一个，但要把重复的名字报出来，
     * 否则老师会以为漏了一个人（接龙表里真有两个同名学生的除外，那种只能自己拆） */
    var seen = {}, uniq = [], dups = {};
    rows.forEach(function (r) {
      var k = r.name;
      if (seen[k]) { dups[k] = (dups[k] || 1) + 1; return; }
      seen[k] = 1;
      uniq.push(r);
    });
    return { rows: uniq, fromTable: false, dups: dups, rawCount: rows.length };
  }

  /* ================= 微信接龙表解析 =================
   * 真实格式（Cici 每天复制的那种）：
   *   🚩语言9个月掌握计划之🚩
   *   🚢好习惯养成-第 14 天
   *   10.24
   *   [太阳]泛听两段音频…打 1 个表情
   *   曲措 心茹[偷笑]
   *   建豪  唐博
   *   …
   *   收到回复：
   *   及时复习 事半功倍！
   *
   * 判定规则（用户 2026-10-25 修订）：
   *   1) 先从消息里数出「本次一共几项作业」→ taskCount（每项作业对应一个确认表情）。
   *   2) 再数每个学生名字后面跟了几个表情 → marks（已提交数）。
   *   3) 完成 = marks >= taskCount；marks < taskCount 一律未完成（哪怕交了 1 个）。
   *      多出来的表情（marks > taskCount）按无效处理，不额外加分，只在界面上标「多交 n 个」提醒核对。
   *   4) taskCount 没认出来时为 0，此时退回老规则：有表情就算完成。
   * 名字是微信昵称，可能是简称，所以要跟系统全名做映射（hwAliases）。 */

  /* 表情 / 确认标记。范围要够宽，不然学生交了的符号会被当成空气：
   *   U+1F000-1FAFF 绝大部分 emoji
   *   U+2600-27BF   ✅✔☑❌ 等符号
   *   U+2B00-2BFF   ⭐(2B50) ⭕(2B55) ⬆ 这些打卡里最常见的，之前一直漏
   *   U+2190-21FF   ↗ 等箭头
   *   U+3030/303D/3297/3299/203C/2049/2122/2139  〰 ㊗ ㊙ ‼ ⁉ ™ ℹ
   * 方括号同时认半角 [收到] 和全角 【完成】。 */
  var HW_EMOJI_SRC = '\\[[^\\]\\n]{1,10}\\]|【[^】\\n]{1,10}】|' +
    '[\\u{1F000}-\\u{1FAFF}\\u{2600}-\\u{27BF}\\u{2B00}-\\u{2BFF}\\u{2190}-\\u{21FF}' +
    '\\u{2900}-\\u{297F}\\u{3030}\\u{303D}\\u{3297}\\u{3299}\\u{203C}\\u{2049}\\u{2122}\\u{2139}]';
  var RE_HW_EMOJI_ALL = new RegExp(HW_EMOJI_SRC, 'gu');
  var RE_HW_LEAD_EMOJI = new RegExp('^(?:' + HW_EMOJI_SRC + ')', 'u');
  var RE_HW_DATE = /(?:20\d{2}\s*[.\-/年]\s*)?(\d{1,2})\s*[.\-/月]\s*(\d{1,2})/;
  var HW_SKIP_WORDS = /收到回复|接龙|表情|发群|私发|打卡|任务|音频|纠音|复习|事半功倍|完成错误/;

  /* 名字：2~5 个汉字（含少数民族姓名的 ·） */
  var RE_HW_NAME = /[\u4e00-\u9fa5·]{2,5}/g;
  /* 这些两字词经常跟在名字后面，不是学生，别当成人名切段 */
  var HW_NAME_STOP = /^(已交|已提交|未交|完成|收到|打卡|请假|迟到|补交|今日|明天|昨天|前天|家长|妈妈|爸爸|爷爷|奶奶|外婆|外公|本人|全部|都交|没交|交齐|全员|备注|说明|合计|以上)$/;
  /* 名字后面的括号注释，如「张欣怡（妈妈）」——算注释，不算表情、也不算另一个学生 */
  var RE_HW_ANNO = /[（(][^）)\n]{0,12}[）)]/g;

  /* 作业项识别：抬头 / 口号 / 日期 / 天数 / 说明不算作业项，
   * 行首带表情或 [xx] 标记、或带序号（1. / ①）的行才算。 */
  var HW_TITLE_WORDS = /计划|之$|习惯养成|接龙表|打卡表|统计|名单|说明|注意|收到回复|打\s*1\s*个|及时复习|事半功倍|第\s*\d+\s*天/;
  var HW_TASK_VERBS = /泛听|精听|听写|朗读|跟读|纠音|背诵|背|复习|预习|练习|书写|默写|造句|打卡|完成|提交|录制|录音|发语音|读|写|看|做|练|圈|抄|改|整理|音频|跟读|口语|单词|课文|作业/;
  /* 一行里写了好几项：①…②… / 1. … 2. … */
  var RE_HW_SUBNO = /[①-⑳]|[（(]?\s*[0-9]{1,2}\s*[.、)）]/g;

  /* 这一行算不算一项作业 */
  function isTaskLine(rest) {
    if (!rest || rest.length < 4) return false;
    var titleWord = HW_TITLE_WORDS.test(rest);
    var hasVerb = HW_TASK_VERBS.test(rest);
    /* 「9 个月掌握计划之🚩」这种抬头没有任务动词 → 不算作业项 */
    if (titleWord && !hasVerb) return false;
    return true;
  }

  /* 一行里可能写了好几项，数出条数 */
  function countTasksInLine(rest) {
    if (!rest) return 0;
    var subs = rest.match(RE_HW_SUBNO);
    if (subs && subs.length >= 2) return subs.length;
    return 1;
  }

  /* 把一行拆成「学生 + 他交了几个表情」。
   * 做法：先把表情和括号注释替换成占位符（长度不变），再按位置切段 ——
   * 一个名字到下一个名字之间的表情，全算这个人的。
   * 这样「忠元  [吃瓜][吃瓜][吃瓜]煜欣[…]」里的三个表情不会再丢；
   * 旧写法要求表情紧贴名字，名字后面一打空格就变成 0 个表情。 */
  var PH_MARK = '\u0001';   /* 表情占位（算提交，一个 token 一个） */
  var PH_ANNO = '\u0002';   /* 括号注释占位（不算提交，也不算另一个学生） */
  var PH_FILL = '\u0003';   /* 占位符的填充字符，只为保持字符串长度 */

  function scanRosterLine(line) {
    var m;
    /* ① 表情 → 占位符（一个 token 只留一个 PH_MARK，其余用 PH_FILL 补长度，
     *    否则 emoji 是代理对、[旺柴] 是 4 个字符，会被重复计数） */
    var arr = line.split('');
    var re = new RegExp(HW_EMOJI_SRC, 'gu');
    while ((m = re.exec(line)) !== null) {
      var st = m.index, en = m.index + m[0].length;
      if (en <= st) { re.lastIndex += 1; continue; }
      arr[st] = PH_MARK;
      for (var i = st + 1; i < en; i++) arr[i] = PH_FILL;
    }
    var masked = arr.join('');

    /* ② 括号注释 → 另一个占位符 */
    var arr2 = masked.split('');
    re = new RegExp(RE_HW_ANNO.source, 'g');
    while ((m = re.exec(masked)) !== null) {
      var s2 = m.index, e2 = m.index + m[0].length;
      if (e2 <= s2) { re.lastIndex += 1; continue; }
      for (var j = s2; j < e2; j++) arr2[j] = PH_ANNO;
    }
    masked = arr2.join('');

    /* ③ 找名字（此时汉字只剩人名，[太阳] 这类已变占位符） */
    var names = [];
    re = new RegExp(RE_HW_NAME.source, 'g');
    while ((m = re.exec(masked)) !== null) {
      if (HW_NAME_STOP.test(m[0])) continue;
      names.push({ name: m[0], start: m.index, end: m.index + m[0].length });
    }
    if (!names.length) return { entries: [], pure: false };

    /* ④ 每个名字后面到下一个名字之前，数表情 */
    var entries = names.map(function (n, idx) {
      var segEnd = idx + 1 < names.length ? names[idx + 1].start : masked.length;
      var seg = masked.slice(n.end, segEnd);
      var cnt = (seg.match(/\u0001/g) || []).length;
      return { name: n.name, marks: cnt, done: cnt > 0 };
    });

    /* ⑤ 纯度：名字和占位符都抹掉后只剩空白/标点，才算一条干净的名单行 */
    var rest = masked;
    for (var k = names.length - 1; k >= 0; k--) {
      rest = rest.slice(0, names[k].start) + rest.slice(names[k].end);
    }
    rest = rest.replace(/[\u0001\u0002\u0003\s\u3000]/g, '')
               .replace(/[·,，、.。;；:：!！?？\-—_~～|｜/\\'"“”‘’]/g, '');
    return { entries: entries, pure: rest.length === 0 };
  }

  function parseHomeworkText(text) {
    var lines = String(text || '').split(/\r?\n/);
    var out = {
      date: null, dayNo: null, tasks: [], taskCount: 0,
      entries: [], ignored: [], unparsed: [], raw: String(text || '')
    };
    var inList = false, stopped = false;

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;

      if (/收到回复/.test(line)) { stopped = true; out.ignored.push(line); continue; }
      if (stopped) { out.ignored.push(line); continue; }

      var dmDay = line.match(/第\s*(\d{1,3})\s*天/);
      if (dmDay) { out.dayNo = +dmDay[1]; out.ignored.push(line); continue; }

      if (!out.date) {
        var dm = line.match(RE_HW_DATE);
        if (dm && line.length <= 16) {
          var mo = +dm[1], da = +dm[2];
          if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
            var ym = dm[0].match(/20\d{2}/);
            out.date = (ym ? ym[0] : String(new Date().getFullYear())) + '-' + pad(mo) + '-' + pad(da);
            out.ignored.push(line);
            continue;
          }
        }
      }

      /* 行首表情：可能是作业项，也可能是抬头 / 口号 */
      RE_HW_LEAD_EMOJI.lastIndex = 0;
      var lead = line.match(RE_HW_LEAD_EMOJI);
      if (lead) {
        var rest = line.slice(lead[0].length).trim();
        if (isTaskLine(rest)) {
          var n = countTasksInLine(rest);
          for (var k = 0; k < n; k++) out.tasks.push(rest);
        } else {
          out.ignored.push(line);   /* 抬头、口号、口号式标题 */
        }
        continue;
      }

      /* 不带表情、但一行里明写了好几项：1. 泛听… 2. 纠音… */
      var subs0 = line.match(RE_HW_SUBNO);
      if (subs0 && subs0.length >= 2 && line.length > 8) {
        for (var k2 = 0; k2 < subs0.length; k2++) out.tasks.push(line);
        continue;
      }

      /* 说明、提醒类的话（发群里要带表情…）不当作业项 */
      if (HW_SKIP_WORDS.test(line) && line.length > 10) { out.ignored.push(line); continue; }

      /* 名单行：先按位置切段再数表情（见 scanRosterLine）。
       * 旧写法要求「名字 + 紧跟着的表情」，名字后面打了空格就数成 0 个，
       * 这是「学生明明交了却显示一项都没交」的根因。
       * 整行不"纯"（夹着「已交」之类的话）时，只要有人带着表情，也认为是名单行。 */
      var scanned = scanRosterLine(line);
      var hasMarks = scanned.entries.some(function (f) { return f.marks > 0; });
      if (scanned.entries.length && (scanned.pure || inList || hasMarks)) {
        inList = true;
        scanned.entries.forEach(function (f) { out.entries.push(f); });
        if (!scanned.pure) out.unparsed.push(line);
      } else {
        out.unparsed.push(line);
      }
    }

    /* 作业项数：任务行数与原文里的最高配额取大者。
     * 「打 1 个表情 / 打 2 个表情 / … / 打 4 个表情」是累积口径：
     * 交 N 个表情 = 完成 N 项，最后一项的数字就是总项数。 */
    var quota = 0;
    var qre = /打\s*([1-9])\s*个\s*表情/g, qm;
    while ((qm = qre.exec(out.raw)) !== null) {
      var qv = parseInt(qm[1], 10);
      if (qv > quota && qv <= 12) quota = qv;
    }
    out.quota = quota;
    out.taskCount = Math.max(out.tasks.length, quota);
    return out;
  }

  /* 名称匹配：别名 > 全名 > 英文名 > 包含关系。
   * 返回每一项带 studentId（可能为 null，等人工指定）。 */
  function matchHomeworkNames(parsed, classId, students, aliases, taskCountOverride) {
    var mine = students.filter(function (s) { return s.class_id === classId; });
    var used = {};
    /* 本次作业项数：外部可覆盖（界面上老师可以手改），没传就用解析出来的 */
    var need = 0;
    if (taskCountOverride !== undefined && taskCountOverride !== null) need = +taskCountOverride || 0;
    else if (parsed && parsed.taskCount) need = +parsed.taskCount || 0;
    var list = parsed.entries.map(function (e) {
      var hit = null;

      /* 1. 记住过的别名 */
      var aliasKey = classId + '||' + e.name;
      if (aliases && aliases[aliasKey]) {
        hit = mine.filter(function (s) { return s.id === aliases[aliasKey]; })[0] || null;
      }

      /* 2/3. 全名或英文名完全相同 */
      if (!hit) {
        hit = mine.filter(function (s) {
          return s.name === e.name || (s.en_name && s.en_name.toLowerCase() === e.name.toLowerCase());
        })[0] || null;
      }

      /* 4. 包含关系：接龙表用「欣怡」对应系统里的「张欣怡」
       *    只在唯一命中时才算，避免「宇轩」同时吃掉两个同名学生 */
      if (!hit && e.name.length >= 2) {
        var cands = mine.filter(function (s) {
          return s.name.indexOf(e.name) >= 0 || e.name.indexOf(s.name) >= 0;
        });
        if (cands.length === 1) hit = cands[0];
      }

      /* 同一个人被表里写了两次：标记出来，稍后统一按「表情最多的那次」算 */
      var dup = false;
      if (hit && used[hit.id]) { dup = true; }
      if (hit) used[hit.id] = true;

      var marks = +e.marks || 0;
      /* 判定：已提交数 >= 本次作业项数才算完成；少于项数一律未完成。
       * 多出来的表情算无效，不额外加分，只标出来提醒核对。 */
      var done = need > 0 ? (marks >= need) : (marks > 0);
      var extra = need > 0 ? Math.max(0, marks - need) : 0;
      var status = done ? 'done' : (marks > 0 ? 'partial' : 'none');

      return {
        name: e.name, done: done, marks: marks, need: need, extra: extra, status: status,
        studentId: hit ? hit.id : null,
        studentName: hit ? hit.name : '',
        dup: dup
      };
    });

    /* 同一个人出现多次（补交 / 重发）：按表情最多的那次算，其余行只展示不统计。
     * 例：「宇轩[流泪][流泪]」和后面的「宇轩[白眼][白眼][白眼]」→ 取 3。 */
    var best = {};
    list.forEach(function (x) {
      if (!x.studentId) return;
      if (!best[x.studentId] || x.marks > best[x.studentId].marks) best[x.studentId] = x;
    });
    list.forEach(function (x) {
      if (!x.studentId) return;
      var b = best[x.studentId];
      if (b === x) { x.dup = false; return; }   /* 取中的那行才算数，别让它也变 dup */
      x.dup = true;
      /* 两行显示同一个数字，避免老师看到同一人两个成绩 */
      x.marks = b.marks; x.need = b.need; x.extra = b.extra;
      x.done = b.done; x.status = b.status;
    });
    return list;
  }

  /* 跟进记录类型（文档 8 章 records.type） */
  var RECORD_TYPES = [
    { key: 'consult', name: '咨询' },
    { key: 'chat',    name: '聊天' },
    { key: 'voice',   name: '纠音' },
    { key: 'weekly',  name: '周自评' },
    { key: 'other',   name: '其他' }
  ];

  var POOL = {
    school: ['武汉理工大学','华中师范大学','中南财经政法大学','湖北大学','武汉科技大学','江汉大学','湖北经济学院','武汉工程大学','湖北工业大学','武汉纺织大学','华中农业大学','武汉轻工大学'],
    major: ['会计学','工商管理','计算机科学与技术','法学','英语','机械设计制造及其自动化','新闻学','国际经济与贸易','电子信息工程','市场营销','行政管理','环境设计'],
    hometown: ['湖北武汉','河南郑州','湖南长沙','江西南昌','安徽合肥','山东济南','山西太原','陕西西安','四川成都','广西南宁','福建福州','贵州贵阳','河北石家庄','浙江温州','江苏徐州','甘肃兰州'],
    history: ['初中在县城读的，英语课基本只做卷子，没练过听说','高中三年跟着网课学，刷题多，开口少','上大学之前没跟外国人说过话','背过新概念二，背完就忘了','高中参加过英语演讲比赛，初赛就被刷了','一直在用背单词软件，坚持了 400 多天'],
    why: ['想以后进外企，面试要用英语','考研复试要考口语，现在张嘴就卡','想出国交换，雅思口语一直过不去','单纯喜欢，看电影不看字幕那种喜欢','想做英语老师，自己先得说利索','家里人说要考证，口语是硬门槛','想交外国朋友，不想只会说 hello','专业课要读英文文献，读得懂但说不出'],
    plan: ['大一打基础，大二争取交换，大三准备考研','先把四六级考掉，再考虑雅思','想进外贸公司，正在学第二外语','打算考公，但英语不能拖后腿','没想太远，先把绩点稳住','想保研，科研和英语都要抓'],
    stage2: ['希望能完整讲一个话题两分钟不卡','想把语音语调改过来，现在太重了','想敢在课堂上主动发言','希望能跟外教正常聊十分钟','想让表达更地道，别老用课本句子','希望听力能跟上正常语速'],
    problem: ['发音不准，尤其是 th 和 v','脑子里先想中文再翻译，太慢','词汇量够但不敢开口','紧张，一说话就脸红','语调平的，听起来没感情','听力跟不上，听懂了也接不上话','语法一塌糊涂，句子说不完整'],
    brk: ['敢开口 / 发音准 / 能连着说三分钟','摆脱中式表达 / 听懂正常语速 / 敢当众讲','语音语调 / 开口的勇气 / 反应速度','词汇用起来 / 说话不打结 / 敢和外教对话'],
    strength: ['记性好 / 肯下功夫 / 不怕丢脸','自律 / 好奇心强 / 愿意问问题','语感不错 / 模仿能力强 / 有耐心','抗压强 / 会总结 / 对人真诚'],
    proud: ['高中自己从年级 400 名考到 80 名','一个人坐火车去云南待了半个月','第一次做家教，学生期末进步 20 分','坚持晨跑两年没断过','自己剪的短片在校赛拿了二等奖','把奶奶的老房子重新布置了一遍'],
    dream: ['进一家能出国的公司，走遍二十个国家','开一家自己的书店，带咖啡的那种','做同声传译，坐在玻璃屋里','当大学老师，讲台上一站就是四十年','把家乡的特产卖到国外去','拍一部自己的纪录片'],
    idol: ['董宇辉，因为他把读书讲得不像说教','谷爱凌，抗压能力太强了','我妈，一个人把我和我弟拉扯大','罗翔，讲法律能讲得让人想听','泰勒·斯威夫特，写词太狠了','我高三的英语老师，她让我第一次觉得英语不难']
  };

  function buildProfiles(students) {
    var out = {};
    students.forEach(function (s, i) {
      var y = 2005 + (i % 3);
      var m = 1 + (i % 12);
      var d = 1 + (i * 3) % 28;

      /* 真实场景里资料是陆续收的，不可能开班第一天就 19 项全齐。
       * 这里按索引留出一部分"没交全"的，学生信息页的「资料完整度」才有意义，
       * 也能验证「待补」筛选。newcomer = 只有名单没填资料，partial = 只交了基本信息。 */
      if (i % 9 === 7) { out[s.id] = {}; return; }

      var full = {
        school: POOL.school[i % POOL.school.length],
        major: POOL.major[(i * 5) % POOL.major.length],
        grade: '2025 级',
        hometown: POOL.hometown[(i * 3) % POOL.hometown.length],
        birthday: y + '-' + pad(m) + '-' + pad(d) + (i % 4 === 0 ? '（阴历）' : ''),
        gaokao_english: String(108 + (i * 7) % 33),
        self_drive: 4 + (i % 6),
        english_history: POOL.history[i % POOL.history.length],
        why_oral: POOL.why[i % POOL.why.length],
        college_plan: POOL.plan[(i * 3) % POOL.plan.length],
        stage2_expect: POOL.stage2[(i * 2) % POOL.stage2.length],
        self_problem: POOL.problem[i % POOL.problem.length],
        breakthrough: POOL.brk[i % POOL.brk.length],
        strengths: POOL.strength[i % POOL.strength.length],
        proudest: POOL.proud[i % POOL.proud.length],
        dream: POOL.dream[(i * 5) % POOL.dream.length],
        idol: POOL.idol[(i * 7) % POOL.idol.length],
        mental_health: (i % 11 === 3) ? '高中时期有过轻度焦虑，已停药两年' : '无'
      };

      if (i % 6 === 4) {
        /* 只交了基本信息 + 高考分，动机和自我认知那几栏还空着 */
        out[s.id] = {
          school: full.school, major: full.major, grade: full.grade,
          hometown: full.hometown, birthday: full.birthday,
          gaokao_english: full.gaokao_english,
          mental_health: full.mental_health
        };
        return;
      }
      out[s.id] = full;
    });
    return out;
  }

  /* 跟进记录种子：退款学生给完整 5 条，用来演示"可截图时间线" */
  function buildRecords(students, classes) {
    var out = [];
    var openOf = {};
    classes.forEach(function (c) { openOf[c.id] = c.open_date; });
    var T = {
      consult: ['电话沟通升学意向', '微信跟家长聊顾虑', '当面聊了下学期课程', '家长会单独沟通'],
      chat: ['课后聊了最近学习状态', '问她怎么两周没来上课', '聊了家里的情况', '鼓励她别怕说错'],
      voice: ['周三纠音：/θ/ 和 /s/ 分不清', '周五纠音：连读和失爆', '一对一纠音半小时'],
      other: ['发了段 TED 让她跟读', '帮她调了下作业节奏']
    };
    var BODY = {
      consult: ['家长主要担心价格，说等期末再说。','她本人挺想报，但要看爸妈意见。','明确说不考虑，理由是学校社团太忙。','问了课程时间和老师，说回去商量。'],
      chat: ['状态有点低，说专业课压力大。','最近在准备比赛，作业落了两天。','说跟不上，我让她先把纠音做起来。','聊完之后情绪好一些了。'],
      voice: ['th 咬舌还是不到位，让她对着镜子练。','这次比上次好，连读顺多了。','单独给她录了示范音频。'],
      other: ['她说这个演讲听着不难，愿意试试。','节奏调慢了一档，她接受。']
    };
    var seq = 0;
    students.forEach(function (s, i) {
      var base = openOf[s.class_id] || '2026-07-25';
      var isRefund = s.current_status === 11;
      var n = isRefund ? 5 : [0, 1, 2, 1, 0, 2][i % 6];
      for (var k = 0; k < n; k++) {
        var type = isRefund
          ? ['consult', 'chat', 'voice', 'chat', 'consult'][k]
          : ['consult', 'chat', 'voice'][(i + k) % 3];   /* 按学生索引错开，避免人人第一条都是咨询 */
        var day = isRefund ? [3, 12, 26, 38, 47][k] : (6 + k * 9 + (i % 5));
        seq += 1;
        out.push({
          id: 'r' + seq,
          student_id: s.id,
          type: type,
          date: addDays(base, day),
          title: T[type][(i + k) % T[type].length],
          body: BODY[type][(i + k * 2) % BODY[type].length],
          stage_score: '',
          created_at: addDays(base, day)
        });
      }
    });
    return out;
  }

  /* plan 里每一项是 [开班后第几天, 变成哪个状态]
   * 这些日期不是随机的，是按"7 月开班、9 月升学"的真实节奏排的，
   * 保证首页月份筛选能看出 8 月推进慢、9 月集中出单。 */
  var CLASS_SPECS = [
    {
      id: 'c0725', name: '0725 班', term_id: 't2026', in_term: true,
      open_date: '2026-07-25', start_date: '2026-07-25',
      marketJoint: 2,
      note: '7 月开班，9 月升学',
      roles: [
        /* 连报 7 人：2 人 8 月出，5 人 9 月出 */
        { s: 2, plan: [[6, 8], [12, 7], [18, 2]] },
        { s: 2, plan: [[7, 8], [14, 7], [30, 2]], note: '家长一开始只说考虑，第二次沟通当场定的' },
        { s: 2, plan: [[6, 8], [16, 7], [40, 2]] },
        { s: 2, plan: [[8, 8], [20, 7], [46, 2]] },
        { s: 2, plan: [[5, 8], [15, 7], [52, 2]] },
        { s: 2, plan: [[9, 8], [22, 7], [58, 2]] },
        { s: 2, plan: [[7, 8], [18, 7], [64, 2]] },
        /* 单报 6 人：2 人 8 月出，4 人 9 月出 */
        { s: 3, plan: [[6, 8], [17, 7], [22, 3]] },
        { s: 3, plan: [[8, 8], [21, 7], [34, 3]] },
        { s: 3, plan: [[5, 8], [19, 7], [44, 3]], note: '爸妈意见不一致，妈妈同意爸爸观望' },
        { s: 3, plan: [[9, 8], [24, 7], [50, 3]] },
        { s: 3, plan: [[7, 8], [20, 7], [57, 3]] },
        { s: 3, plan: [[6, 8], [23, 7], [65, 3]] },
        /* 同意（等缴费）2 人 */
        { s: 4, plan: [[8, 8], [20, 7], [38, 4]] },
        { s: 4, plan: [[10, 8], [26, 7], [43, 4]], note: '等发工资那天转，说了 10 月中旬' },
        /* 后续沟通 3 人，其中一个演示"不同意被谈回来"的回退 */
        { s: 5, plan: [[7, 8], [22, 7], [35, 6], [55, 5]], note: '8 月底拒过一次，9 月底又谈回来了' },
        { s: 5, plan: [[9, 8], [25, 7], [48, 5]] },
        { s: 5, plan: [[6, 8], [18, 7], [30, 6], [59, 5]] },
        /* 不同意 2 人 */
        { s: 6, plan: [[8, 8], [25, 7], [40, 6]], note: '家里觉得网上课不值这个价' },
        { s: 6, plan: [[11, 8], [28, 7], [47, 6]] },
        /* 首次沟通 1 人 */
        { s: 7, plan: [[12, 8], [28, 7]] },
        /* 父母知情 1 人 */
        { s: 8, plan: [[10, 8]] },
        /* 父母不知情 1 人 —— 开班至今没动过 */
        { s: 9, plan: [] },
        /* 无意愿 1 人 */
        { s: 10, plan: [[15, 8], [30, 7], [44, 10]] },
        /* 退款 1 人：先报了单报，后申请退费 */
        { s: 11, plan: [[8, 8], [24, 7], [42, 3], [50, 11]], note: '单报后 8 天申请退费，原因是学校社团冲突' },
        /* 延期 1 人 */
        { s: 12, plan: [[8, 8], [30, 7], [58, 12]], note: '出国交换一学期，已约好并入下期' }
      ]
    },
    {
      id: 'c0826', name: '0826 班', term_id: 't2026', in_term: true,
      open_date: '2026-08-26', start_date: '2026-08-26',
      marketJoint: 1,
      note: '8 月开班，正在升学期',
      roles: [
        /* 连报 4：9 月 2 人，10 月 2 人 */
        { s: 2, plan: [[4, 8], [8, 7], [12, 2]] },
        { s: 2, plan: [[5, 8], [12, 7], [20, 2]] },
        { s: 2, plan: [[6, 8], [18, 7], [38, 2]] },
        { s: 2, plan: [[4, 8], [22, 7], [50, 2]], note: '老爸是中学老师，认这个体系，一轮就过' },
        /* 单报 4：全部 10 月 */
        { s: 3, plan: [[5, 8], [15, 7], [42, 3]] },
        { s: 3, plan: [[6, 8], [20, 7], [46, 3]] },
        { s: 3, plan: [[7, 8], [24, 7], [54, 3]] },
        { s: 3, plan: [[5, 8], [18, 7], [58, 3]] },
        { s: 4, plan: [[6, 8], [16, 7], [40, 4]] },
        { s: 4, plan: [[8, 8], [24, 7], [44, 4]] },
        { s: 4, plan: [[5, 8], [20, 7], [52, 4]] },
        { s: 5, plan: [[7, 8], [22, 7], [36, 6], [50, 5]], note: '说等期末成绩出来再决定' },
        { s: 5, plan: [[6, 8], [18, 7], [35, 5]] },
        { s: 5, plan: [[9, 8], [26, 7], [48, 5]] },
        { s: 5, plan: [[8, 8], [28, 7], [55, 5]] },
        { s: 6, plan: [[7, 8], [25, 7], [38, 6]] },
        { s: 6, plan: [[9, 8], [22, 7], [46, 6]] },
        { s: 6, plan: [[6, 8], [20, 7], [52, 6]] },
        { s: 7, plan: [[10, 8], [26, 7]] },
        { s: 7, plan: [[12, 8], [30, 7]] },
        { s: 8, plan: [[8, 8]] },
        { s: 8, plan: [[11, 8]] },
        { s: 9, plan: [] },
        { s: 8, plan: [[13, 8]] },
        { s: 10, plan: [[12, 8], [30, 7], [45, 10]] }
      ]
    },
    {
      id: 'c0905', name: '0905 班', term_id: 't2026', in_term: true,
      open_date: '2026-09-05', start_date: '2026-09-05',
      marketJoint: 0,
      note: '9 月刚开班，推进期',
      roles: [
        /* 连报 1，单报 2 */
        { s: 2, plan: [[6, 8], [20, 7], [45, 2]], note: '试听第一天就决定连报' },
        { s: 3, plan: [[5, 8], [16, 7], [28, 3]] },
        { s: 3, plan: [[7, 8], [22, 7], [35, 3]] },
        { s: 4, plan: [[6, 8], [18, 7], [30, 4]] },
        { s: 4, plan: [[8, 8], [24, 7], [38, 4]] },
        { s: 5, plan: [[5, 8], [17, 7], [33, 5]] },
        { s: 5, plan: [[7, 8], [21, 7], [40, 5]] },
        { s: 5, plan: [[6, 8], [19, 7], [44, 5]] },
        { s: 5, plan: [[9, 8], [25, 7], [46, 5]] },
        { s: 6, plan: [[8, 8], [24, 7], [36, 6]] },
        { s: 6, plan: [[10, 8], [26, 7], [42, 6]] },
        { s: 7, plan: [[7, 8], [22, 7]] },
        { s: 7, plan: [[9, 8], [24, 7]] },
        { s: 7, plan: [[11, 8], [28, 7]] },
        { s: 8, plan: [[6, 8]] },
        { s: 8, plan: [[8, 8]] },
        { s: 8, plan: [[10, 8]] },
        { s: 8, plan: [[12, 8]] },
        { s: 9, plan: [] },
        { s: 9, plan: [] },
        { s: 9, plan: [] },
        { s: 8, plan: [[14, 8]] },
        { s: 8, plan: [[16, 8]] },
        { s: 10, plan: [[13, 8], [30, 7], [40, 10]] },
        { s: 11, plan: [[9, 8], [20, 7], [30, 3], [38, 11]], note: '开学一个月退费，说节奏跟不上' }
      ]
    }
  ];

  /* 班级的分母：总人数减去当前处于「市场连报」的人。
   * 市场连报可随时改状态，所以这里按 current_status 实时算，改完状态立即回写。 */
  function recalcClass(classId) {
    var cls = db.classes.filter(function (c) { return c.id === classId; })[0];
    if (!cls) return;
    var mine = db.students.filter(function (s) { return s.class_id === classId; });
    /* 已经整班升上去的人还留在本班的账上：
     * 不然人一走，分母缩水，升学率会凭空变高，历史数据就废了。 */
    var out = cls.transfers_out || [];
    var mj = 0;
    mine.forEach(function (s) {
      var cur = (s.current_status === undefined || s.current_status === null) ? s.initial_status : s.current_status;
      if (cur === 1) mj += 1;
    });
    out.forEach(function (t) { if (t.status === 1) mj += 1; });
    cls.total_students = mine.length + out.length;
    cls.market_joint_count = mj;
    cls.effective_count = Math.max(0, cls.total_students - mj);
  }

  /* ---------- 课堂展示的评分表 ----------
   * 不写死在页面里：老师以后换了正式的表，只改这份配置（或页面里改），
   * 页面渲染、展示墙、周报、阶段报告全从这儿读，代码不用动。
   * 维度用 key 做数据键，加维度 = 加一项，老记录缺的维度显示「—」。 */
  function defaultRubric() {
    return {
      id: 'rubric_default',
      name: '课堂展示评分表',
      dims: [
        { key: 'pron', name: '发音', max: 5 },
        { key: 'flu', name: '流利度', max: 5 },
        { key: 'voc', name: '词汇', max: 5 },
        { key: 'gra', name: '语法', max: 5 },
        { key: 'int', name: '互动', max: 5 }
      ],
      /* 等级映射：min~max 总分 → 等级名 */
      levelMap: [
        { min: 0, max: 9, level: 'Pre-A1' },
        { min: 10, max: 13, level: 'A1' },
        { min: 14, max: 17, level: 'A2' },
        { min: 18, max: 21, level: 'B1' },
        { min: 22, max: 25, level: 'B2' }
      ],
      /* 文字字段：优点 / 待改进 / 寄语 */
      textFields: [
        { key: 'good', name: '优点' },
        { key: 'improve', name: '待改进' },
        { key: 'comment', name: '寄语' }
      ]
    };
  }

  /* ---------- 提醒 / 周报的判定阈值 ----------
   * 都放设置里，老师能改，不埋在代码里。 */
  function defaultAttention() {
    return {
      hwRateMin: 60,        /* 本周作业完成率低于 60% 算欠交 */
      hwMinDays: 2,         /* 本周已录天数不足 2 天不判定（防止周一误判全员） */
      statusStaleDays: 30,  /* 升学状态超过 30 天没变 → 停滞 */
      profileStaleDays: 14, /* 非已报名学生信息超过 2 周没变化 → 提醒 */
      classSoonMin: 1440    /* 距上课 24 小时内提醒（提前 1 天） */
    };
  }

  /* 按扩展名猜文件类型，只用来挑图标；猜错不影响任何功能 */
  function fileKind(name) {
    var m = /\.([a-z0-9]+)\s*$/i.exec(String(name || ''));
    var ext = m ? m[1].toLowerCase() : '';
    if (/^(ppt|pptx|key|pps)$/.test(ext)) return 'ppt';
    if (ext === 'pdf') return 'pdf';
    if (/^(mp3|wav|m4a|aac|ogg|flac|wma)$/.test(ext)) return 'audio';
    if (/^(mp4|mov|webm|mkv|avi|m4v)$/.test(ext)) return 'video';
    if (/^(jpg|jpeg|png|gif|webp|svg|bmp)$/.test(ext)) return 'image';
    if (/^(doc|docx|txt|md|xls|xlsx|csv)$/.test(ext)) return 'doc';
    return 'other';
  }

  /* ============================================================
   * 星一课堂展示考核 · 等级版
   * 表格来源：老师的《星一课堂展示考核成绩反馈单（等级版）》+
   * 《星一展示考核等级评定标准》。四维 × 四档（A 优 / B 良 / C 合格 / F 不合格）。
   * 老师是两人一组、一口气点评全班，所以按「组」存一条记录，组里每人一份档位。
   * ============================================================ */
  function defaultShowRubric() {
    return {
      name: '星一课堂展示考核 · 等级版',
      dimensions: [
        { key: 'script', name: '剧本内容与逻辑性', short: '剧本内容' },
        { key: 'fluency', name: '台词熟练度与流利度', short: '熟练度' },
        { key: 'english', name: '英文表现（发音 / 语音现象 / 语调）', short: '英文表现' },
        { key: 'stage', name: '舞台表现力', short: '舞台表现力' }
      ],
      tiers: [
        { key: 'A', name: 'A 优' },
        { key: 'B', name: 'B 良' },
        { key: 'C', name: 'C 合格' },
        { key: 'F', name: 'F 不合格' }
      ],
      tierDesc: {
        A: '核心要素全部到位，且有让人记得住的亮点（自己的例子 / 出色的语音 / 台风）',
        B: '能完整完成，但没有 A 那么惊艳；卡壳较多，发音问题比较明显',
        C: '卡壳非常多，完成得比较困难，主要靠框架和背稿撑下来',
        F: '核心要素缺失，影响理解或未完成，需重新考核'
      },
      criteria: {
        script: {
          A: '观点明确，有自己的例子，结构完整（点题—理由—回扣）',
          B: '观点基本清楚、能讲完，但例子薄、衔接一般，不出彩',
          C: '基本照搬素材，个人观点少，结构勉强拼起来',
          F: '没有明确观点，念稿背稿，或跑题'
        },
        fluency: {
          A: '全脱稿流畅，几乎不卡顿，语速自然，意群成块',
          B: '能讲完整，但卡壳较多，偶有自我纠正',
          C: '卡壳非常多，多次长时间停顿，靠提示才能勉强讲完',
          F: '逐词往外蹦，频繁卡死，无法完成整段'
        },
        english: {
          A: '单音准，三类音变自然带出，语调有起伏、不中式',
          B: '发音问题比较明显（单音 / 音变有错），但不影响听懂，语调平',
          C: '单音错误较多，几乎无音变、逐词拼读，听着费劲',
          F: '单音错误明显（口型错 / 清浊不分），完全无音变'
        },
        stage: {
          A: '眼神扫全场，有情绪和重音设计，时长达标，接得住追问',
          B: '能完整完成，偶看稿，表现平淡，不出彩',
          C: '全程看稿，肢体僵硬，要靠提醒才勉强完成，超时明显',
          F: '低头躲闪、声音微弱，严重超时或没准备，答不上来'
        }
      },
      /* 反馈单第二节「细节问题」的六项 */
      details: [
        { key: 'pron', name: '发音' },
        { key: 'sound', name: '语音现象（连读 / 爆破 / 浊化）' },
        { key: 'intonation', name: '语调（偏平 / 中式语调）' },
        { key: 'grammar', name: '准确度（语法）' },
        { key: 'rhythm', name: '节奏问题（用时超时 / 无起伏）' },
        { key: 'stage', name: '舞台表现力（声音小 / 动作放开 / 情绪情感）' }
      ],
      /* 反馈单第三节「整体评价」—— 整组共用一份 */
      groupFields: [
        { key: 'highlight', name: '亮点（两人这次的独特之处）' },
        { key: 'issue', name: '主要问题（1–2 条最关键）' },
        { key: 'practice1', name: '下一步练习 1' },
        { key: 'practice2', name: '下一步练习 2' }
      ]
    };
  }

  /* 综合评定（按老师给的标准）：
   *   1) 任一维出现 F → 综合 F，需重新考核
   *   2) 否则取四个维度里"较低的多数据档"；并列时取较低那档
   *      A,B,B,C → B；A,A,B,C → A；A,B,C,C → C；A,A,B,B → B */
  function overallTier(vals) {
    var order = { A: 3, B: 2, C: 1, F: 0 };
    var list = (vals || []).filter(function (v) { return v in order; });
    if (!list.length) return '';
    for (var i = 0; i < list.length; i++) if (list[i] === 'F') return 'F';
    var cnt = {};
    list.forEach(function (v) { cnt[v] = (cnt[v] || 0) + 1; });
    var best = '', bestN = 0;
    Object.keys(cnt).forEach(function (k) {
      if (cnt[k] > bestN || (cnt[k] === bestN && order[k] < order[best])) {
        best = k; bestN = cnt[k];
      }
    });
    return best;
  }

  /* 分组 id 列表：有配置按配置，剩余按名单顺序两人一组。
   * 抽成同步函数，是为了 splitShowText 这种纯计算的地方也用同一份分组 ——
   * 否则「两个人都给 A」会按名单顺序错配到别组的人身上。 */
  function groupingIds(classId) {
    var list = db.students.filter(function (s) { return s.class_id === classId; });
    var byId = {};
    list.forEach(function (s) { byId[s.id] = s; });
    var cfg = (db.settings.showGrouping || {})[classId];
    var groups = [], used = {};
    if (Array.isArray(cfg) && cfg.length) {
      cfg.forEach(function (ids) {
        var ms = (ids || []).filter(function (id) { return byId[id]; });
        if (ms.length) {
          groups.push(ms);
          ms.forEach(function (id) { used[id] = 1; });
        }
      });
    }
    /* 没配置/没分到的学生不再自动凑组（以前是按名单顺序两人一组）。
     * 分组完全由老师决定：导入接龙一行一组（1~5 人）或手动下拉。
     * 没进组的人在页面上走「未分组」引导条，不会被丢掉。 */
    return groups;
  }

  /* 老师一口气点评全班：把一段话按姓名切成每人一段。
   * 只做切分，不改写；没点到名的学生留空，老师自己补。
   * 注意一个真实情况：老师常说「Lucy 和 Amy：剧本内容都给 A」——
   * 这种"只提了一下名字"的段很短，要把后面的共用描述一起带走。 */
  function splitByStudent(raw, students) {
    var t = String(raw || '').replace(/\r/g, '');
    var out = {};
    if (!t.trim() || !students || !students.length) return out;
    var first = {};
    students.forEach(function (s) {
      var names = [];
      if (s.name) names.push(s.name);
      if (s.enName) names.push(s.enName);
      names.forEach(function (nm) {
        var idx = t.indexOf(nm);
        if (idx < 0) return;
        if (first[s.id] == null || idx < first[s.id].at) {
          first[s.id] = { studentId: s.id, at: idx, len: nm.length };
        }
      });
    });
    var list = Object.keys(first).map(function (k) { return first[k]; })
      .sort(function (a, b) { return a.at - b.at; });
    for (var i = 0; i < list.length; i++) {
      var begin = list[i].at + list[i].len;
      var end = i + 1 < list.length ? list[i + 1].at : t.length;
      /* 只被提了一下（"Lucy 和 Amy："）→ 后面的描述是共用的，往后带走。
       * 一组可能有 3~5 人连着提（"Lucy、Amy、Tom："），所以要循环吞并，
       * 直到遇到真正有内容的段 —— 吞进来的名字本身不再单独成段。 */
      while (i + 1 < list.length &&
             t.slice(begin, end).replace(/[\s：:，,。、和与及]/g, '').length < 4) {
        i += 1;
        end = i + 1 < list.length ? list[i + 1].at : t.length;
      }
      /* strict：只属于这个人说的那截，用来抓「细节问题」；
       * wide：再往前带 40 字，用来抓档位 —— 老师常把两人的共用描述放在名字前面
       * （"舞台表现两个人都看稿，Lucy 给 B，Amy 给 C"）。 */
      var strict = t.slice(begin, end);
      var wide = t.slice(Math.max(0, list[i].at - 40), end);
      out[list[i].studentId] = {
        strict: strict.replace(/^[：:，,。、\s]+/, '').replace(/\s+/g, ' ').trim().slice(0, 700),
        wide: wide.replace(/^[：:，,。、\s]+/, '').replace(/\s+/g, ' ').trim().slice(0, 800)
      };
    }
    return out;
  }

  /* ============================================================
   * 按评定标准的措辞给每个维度判档
   * 老师点评时不会念 ABCD，说的是「卡壳比较多」「全程看稿」「发音问题比较明显」
   * —— 这些词和《等级评定标准》原文几乎一样，所以按特征短语命中数判档。
   * 显式的「给 B」仍然优先（assignTiers 先抓字母）。
   * ============================================================ */
  var TIER_HINTS = {
    script: {
      A: ['观点明确', '自己的例子', '结构完整', '点题', '回扣', '新颖', '逻辑清楚', '有想法'],
      B: ['观点基本清楚', '能讲完', '例子薄', '衔接一般', '不出彩', '有点散', '基本清楚'],
      C: ['照搬', '个人观点少', '勉强', '拼起来', '套模板', '没自己的'],
      F: ['没有明确观点', '念稿', '背稿', '跑题', '不知道在讲什么']
    },
    fluency: {
      A: ['脱稿', '很流畅', '几乎不卡', '语速自然', '意群', '很顺', '不卡'],
      B: ['卡了几次', '卡壳较多', '偶尔卡', '自我纠正', '能讲完整', '有点卡', '卡了两三'],
      C: ['卡壳非常多', '长时间停顿', '靠提示', '勉强讲完', '一直卡', '卡得比较多', '停顿多'],
      F: ['逐词', '频繁卡死', '完不成', '说不下去', '讲不完']
    },
    english: {
      A: ['单音准', '音变自然', '语调有起伏', '不中式', '发音很准', '发音好'],
      B: ['发音问题比较明显', '不影响听懂', '语调平', '发音还行', '有点口音', '发音一般'],
      C: ['单音错误较多', '几乎无音变', '逐词拼读', '听着费劲', '连读不行', '爆破不行', '语调偏平'],
      F: ['口型错', '清浊不分', '完全无音变', '发音问题明显', '听不懂', '发音很差']
    },
    stage: {
      A: ['眼神', '扫全场', '有情绪', '重音设计', '时长达标', '台风好', '很自然', '放得开'],
      B: ['偶看稿', '表现平淡', '能完整完成', '有点拘谨', '看稿'],
      C: ['全程看稿', '一直看稿', '全程低头看', '肢体僵硬', '靠提醒', '超时', '放不开', '动作少', '动作比较少'],
      F: ['低头', '躲闪', '声音微弱', '严重超时', '没准备', '答不上来', '声音小']
    }
  };

  /* 给一段话判一个维度的档位。返回 A/B/C/F 或 ''（判不出来就留空，不猜）。 */
  function scoreDimByHints(text, dimKey) {
    var base = String(text || '');
    var hints = TIER_HINTS[dimKey];
    if (!base.trim() || !hints) return '';
    var hit = {};
    Object.keys(hints).forEach(function (tier) {
      /* 每个档位单独一份文本，抹除只在本档内生效。
       * 共用一份的话，先跑到的档位会把词抹掉、后面的档位永远匹配不上 ——
       * 「舞台全程看稿」会被 B 档的「看稿」先吃掉，C 档的「全程看稿」反而判不出来。 */
      var t = base;
      var n = 0;
      /* 长词优先匹配，匹配过的片段抹掉，避免「卡得比较多」被「卡了」重复计分 */
      hints[tier].slice().sort(function (a, b) { return b.length - a.length; }).forEach(function (w) {
        var i = t.indexOf(w);
        while (i >= 0) {
          n += 1;
          t = t.slice(0, i) + '\u25a1'.repeat(w.length) + t.slice(i + w.length);
          i = t.indexOf(w);
        }
      });
      hit[tier] = n;
    });
    var order = { A: 3, B: 2, C: 1, F: 0 };
    var best = '', bestN = 0;
    Object.keys(hit).forEach(function (k) {
      if (hit[k] > bestN || (hit[k] === bestN && bestN > 0 && order[k] < order[best])) {
        best = k; bestN = hit[k];
      }
    });
    return bestN > 0 ? best : '';
  }

  /* 整段话里没有被点名时的判档。
   *
   * 真实场景：老师面对面点评，说的是「你们两个剧本内容……都可以打A」，
   * 根本不会念名字。这时候按名字归属一个都匹配不上，就得整段当成共同评价。
   * 顺序：先看「维度 + 档位」，再看「都打A」这种整体说法，最后用评定标准的措辞兜底。
   * 窗口只给 12 个字 —— 开大了会把别的维度的档位也拉过来。 */
  function commonTiers(text, rb) {
    var t = String(text || '');
    var out = {};
    var alias = {
      script: ['剧本', '内容'],
      fluency: ['熟练', '流利', '台词'],
      english: ['英文', '发音', '语音', '语调'],
      stage: ['舞台', '表现力']
    };
    (rb.dimensions || []).forEach(function (d) {
      var words = alias[d.key] || [d.short || d.name];
      for (var i = 0; i < words.length; i++) {
        var m = new RegExp(words[i] + '[^A-Fa-f]{0,12}([A-Fa-f])(?![a-zA-Z])').exec(t);
        if (m) { out[d.key] = m[1].toUpperCase(); return; }
      }
    });
    var mAll = /(?:都|全部|统一|整体)[^A-Fa-f]{0,10}([A-Fa-f])(?![a-zA-Z])/.exec(t);
    if (mAll) {
      (rb.dimensions || []).forEach(function (d) {
        if (!out[d.key]) out[d.key] = mAll[1].toUpperCase();
      });
    }
    (rb.dimensions || []).forEach(function (d) {
      if (out[d.key]) return;
      var h = scoreDimByHints(t, d.key);
      if (h) out[d.key] = h;
    });
    return out;
  }

  /* 把一段点评里的档位分给具体的人（这是整个拆分里最关键的算法）。
   * 做法：把人名出现和「维度+档位」按位置排成一条序列，档位归它前面最近的那个人
   * —— 老师是顺着人讲的，这个模型比"谁离得近"更靠谱。
   * 短句里带「都 / 两个 / 两人」时，同时给同组的另一个人（"剧本内容两个人都给 A"）。 */
  function assignTiers(text, rubric, students, groupOf) {
    var t = String(text || '');
    var out = {};
    var events = [];
    (students || []).forEach(function (s) {
      [s.name, s.enName].filter(Boolean).forEach(function (nm) {
        var i = t.indexOf(nm);
        while (i >= 0) {
          events.push({ type: 'name', at: i, sid: s.id });
          i = t.indexOf(nm, i + nm.length);
        }
      });
    });
    var alias = {
      script: ['剧本', '内容', '逻辑'],
      fluency: ['熟练', '流利', '卡壳', '台词'],
      english: ['英文表现', '发音', '语音', '语调', '连读', '爆破', '浊化'],
      stage: ['舞台', '表现力', '台风']
    };
    (rubric && rubric.dimensions || []).forEach(function (d) {
      var words = alias[d.key] || [d.short || d.name];
      words.forEach(function (w) {
        /* 间隔里要允许小写字母：英文名夹在中间会打断 [^A-Fa-f] */
        var re = new RegExp(w + '[^A-F]{0,18}([A-Fa-f])(?![a-zA-Z])', 'g');
        var m;
        while ((m = re.exec(t))) {
          /* at 用「档位字母」的位置，不是维度词的位置：
           * 「英文表现 Lucy 给 B」里 Lucy 夹在中间，用维度词位置会认错人。 */
          events.push({ type: 'tier', at: m.index + m[0].length - 1, dim: d.key, val: m[1].toUpperCase() });
        }
        var re2 = new RegExp('([A-Fa-f])\\s*的?\\s*' + w, 'g');
        while ((m = re2.exec(t))) {
          events.push({ type: 'tier', at: m.index, dim: d.key, val: m[1].toUpperCase() });
        }
      });
    });
    events.sort(function (a, b) { return a.at - b.at; });

    var cur = null;
    events.forEach(function (e) {
      if (e.type === 'name') { cur = e.sid; return; }
      if (!cur) return;
      out[cur] = out[cur] || {};
      if (!out[cur][e.dim]) out[cur][e.dim] = e.val;
      /* 「都 / 两人 / 全组」只在同一短句里才算共用：
       * 窗口开大会把别处的"两个"带进来，把别人的档位也套到自己身上。 */
      var s0 = Math.max(t.lastIndexOf('；', e.at), t.lastIndexOf('。', e.at), t.lastIndexOf('，', e.at));
      var endAt = t.length;
      ['；', '。', '，'].forEach(function (ch) {
        var v = t.indexOf(ch, e.at);
        if (v >= 0 && v < endAt) endAt = v;
      });
      var seg = t.slice(s0 + 1, endAt);
      /* 一组不一定是两个人：老师可能说「全组都给 A」「大家一起看稿」「仨人都卡壳」 */
      if (/都|两人|两个|俩人|二位|仨|三个人|四个人|五个人|全组|大家一起|大家/.test(seg)) {
        (groupOf[cur] || []).forEach(function (other) {
          if (other === cur) return;
          out[other] = out[other] || {};
          if (!out[other][e.dim]) out[other][e.dim] = e.val;
        });
      }
    });
    return out;
  }

  /* 从一段点评里抓六项「细节问题」的短句。抓不到留空。 */
  /* 从一段话里抽「细节问题」的短句。
   *
   * 老版本只认「发音」「连读」几个词，而且只按中文逗号/句号切，
   * 转写稿常常没标点 —— 结果要么抽不到，要么把整段都塞进一个格子里。
   * 现在：关键词按《等级评定标准》的原文扩了一遍，切分认全角半角标点与换行，
   * 遇到没有标点的长句就按关键词前后各取一段，保证落进对应格子里的是那一句。 */
  function parseDetails(text, rubric) {
    var t = String(text || '');
    var out = {};
    var kw = {
      pron: ['发音', '咬字', '口音', '读音', '念错', '读错', '音标', '音准'],
      sound: ['连读', '爆破', '浊化', '语音现象', '音变', '吞音', '弱读', '重读'],
      intonation: ['语调', '中文腔', '中式', '升降调', '语气'],
      grammar: ['语法', '时态', '单复数', '准确度', '说错', '用错', '句型'],
      rhythm: ['节奏', '超时', '起伏', '停顿', '卡', '断句', '语速'],
      stage: ['声音小', '动作', '情绪', '眼神', '台风', '肢体', '表情', '看稿']
    };
    var SEPS = '，。；;！!？?\n';
    function boundary(pos, dir) {
      var i = pos;
      while (i >= 0 && i < t.length) {
        if (SEPS.indexOf(t[i]) >= 0) return i;
        i += dir;
      }
      return dir < 0 ? -1 : t.length;
    }
    (rubric && rubric.details || []).forEach(function (d) {
      var words = kw[d.key] || [d.name];
      for (var i = 0; i < words.length; i++) {
        var pos = t.indexOf(words[i]);
        if (pos < 0) continue;
        var s = boundary(pos, -1) + 1;
        var e = boundary(pos, 1);
        /* 整段没标点时，别把全文都塞进去 */
        if (e - s > 42) { s = Math.max(s, pos - 12); e = Math.min(e, pos + 22); }
        var seg = t.slice(s, e).replace(/^[\s，。；;！!？?]+/, '').trim();
        if (seg) { out[d.key] = seg.slice(0, 60); break; }
      }
    });
    return out;
  }

  /* 总分 → 等级。超出映射范围取最近的一档，不返回空。 */
  function levelOfRubric(rb, total) {
    var map = (rb && rb.levelMap) || [];
    if (!map.length) return '';
    for (var i = 0; i < map.length; i++) {
      if (total >= map[i].min && total <= map[i].max) return map[i].level;
    }
    return total > map[map.length - 1].max ? map[map.length - 1].level : map[0].level;
  }

  /* 区间内每个学生的作业完成情况。
   * 应完成人次只算「真录过的天」——漏录不能当全员已交，否则完成率虚高。
   * 提醒中心和周报都调这一个函数，保证两边数字永远一致。 */
  function hwStatsByStudent(from, to) {
    var out = {}, daysByClass = {};
    if (!db) return { byStudent: out, daysByClass: daysByClass };
    db.students.forEach(function (s) {
      out[s.id] = {
        studentId: s.id, name: s.name, enName: s.en_name || '',
        classId: s.class_id, expected: 0, done: 0, absentDays: [], rate: null
      };
    });
    (db.homework || []).forEach(function (h) {
      if (!h.date || h.date < from || h.date > to) return;
      var abs = {};
      (h.absent || []).forEach(function (id) { abs[id] = 1; });
      daysByClass[h.class_id] = (daysByClass[h.class_id] || 0) + 1;
      db.students.forEach(function (s) {
        if (s.class_id !== h.class_id) return;
        var o = out[s.id];
        if (!o) return;
        o.expected += 1;
        if (abs[s.id]) o.absentDays.push(h.date);
        else o.done += 1;
      });
    });
    Object.keys(out).forEach(function (k) {
      var o = out[k];
      o.rate = o.expected ? o.done / o.expected : null;
      o.absentDays.sort();
    });
    return { byStudent: out, daysByClass: daysByClass };
  }

  /* 两个日期相差几天（to 减 from），用日期字符串算，避开时区问题 */
  function daysBetween(from, to) {
    if (!from || !to) return null;
    var a = new Date(from), b = new Date(to);
    if (isNaN(a) || isNaN(b)) return null;
    return Math.floor((b - a) / 86400000);
  }

  /* 空数据库：不再预置任何演示数据。
   * 老师第一次打开看到的是"还没有班级"，先建班再加学生。 */
  function buildSeed() {
    return {
      version: SCHEMA_VERSION,
      region: '',
      term: { id: 't1', name: '本学期', start_date: '', end_date: '' },
      settings: {
        targetCount: 0, teacherName: '',
        assessRubric: defaultRubric(),      /* 旧版（5 维打分）保留兼容 */
        showRubric: defaultShowRubric(),    /* 星一课堂展示考核 · 等级版 */
        attention: defaultAttention()
      },
      classes: [],
      students: [],
      status_logs: [],
      profiles: {},
      records: [],
      weeklies: [],
      homework: [],
      pastes: [],
      lessons: [],
      tasks: [],
      hwAliases: {},
      handoffs: {},
      /* 新增（批次 0）：课堂展示、升学跟进、教案、录音与转写 */
      assessments: [],        /* 旧：5 维打分（保留字段，新流程用 showRecords） */
      showRecords: [],        /* 课堂展示：两人一组，一条记录 = 一个组的考核 */
      showAudios: [],         /* 录音 + 转写原文（音频本体不进库，只存引用/文本） */
      followups: [],          /* 升学跟进：下一步 + 沟通时间线 */
      plans: [],              /* 旧：教案模板（保留字段，数据已迁到 packs） */
      packs: [],              /* 每课资料：一节课一个包，挂 PPT / 音频 / 视频 / 链接 */
      profileTouchedAt: {},   /* 学生档案最后一次修改日期 {studentId:'YYYY-MM-DD'} */
      /* 备份台账：只记"上次什么时候导出的"，用来提醒老师该存一份了 */
      meta: { lastBackupAt: null, backupCount: 0 },
      /* AI 操作审计：每次 AI 写入留一条，含操作前快照，可撤销 */
      aiAudit: []
    };
  }

  /* ================= 存取 ================= */
  var db = null;
  var lastSaveOk = true;      /* 存不进去（隐私模式 / 配额满）时置 false */
  var lastSaveError = '';

  function load() {
    try {
      var raw = global.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.version === SCHEMA_VERSION) return parsed;
      }
    } catch (e) { /* 数据损坏就重建 */ }
    return null;
  }

  /* ================= 云端：真正的存储 =================
   * 数据写到云数据库，按登录账号隔离 —— 换电脑、清缓存、换浏览器都能拿回来。
   * 浏览器本地只留一份缓存：断网时照样能看，联网后自动同步。 */

  var PUBLIC_CONFIG = {
    endpoint: 'https://cici-workbench-08879.app.workbuddy.host',
    oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
    publishableKey: 'wbpk_g7ELO7YpSNYmlwwdUoBa7V_ws8RIRfbMbkWJ84p821Qg6BcBtqNIgDW'
  };
  var CLOUD_TABLE = 'workbench_data';

  var cloud = null;
  var cloudState = { signedIn: false, user: null, status: 'init', error: '', lastAt: 0, online: true };
  var onCloudChange = null;
  var pushTimer = null;
  var pendingOtp = null;          /* 验证码挑战：发码后留着，登录时再用 */

  function initCloud() {
    if (cloud) return true;
    if (!global.WorkBuddyCloud || !global.WorkBuddyCloud.createWorkBuddyCloud) return false;
    try {
      cloud = global.WorkBuddyCloud.createWorkBuddyCloud({
        endpoint: PUBLIC_CONFIG.endpoint,
        oauthRelayBaseUrl: PUBLIC_CONFIG.oauthRelayBaseUrl,
        publishableKey: PUBLIC_CONFIG.publishableKey
      });
      return true;
    } catch (e) {
      setCloudState({ status: 'error', error: '云服务没连上：' + ((e && e.message) || e) });
      return false;
    }
  }

  function setCloudState(patch) {
    Object.keys(patch).forEach(function (k) { cloudState[k] = patch[k]; });
    if (onCloudChange) { try { onCloudChange(cloudState); } catch (e2) { /* 界面回调出错不影响存储 */ } }
  }

  function maskId(s) {
    s = String(s || '');
    if (s.indexOf('@') > 0) {
      var p = s.split('@');
      return p[0].slice(0, 2) + '***@' + p[1];
    }
    return s.length > 7 ? s.slice(0, 3) + '****' + s.slice(-4) : s;
  }

  async function cloudSession() {
    if (!initCloud()) return null;
    try {
      var r = await cloud.auth.getSession();
      if (r.error || !r.data) return null;
      return r.data;
    } catch (e) { return null; }
  }

  async function refreshCloudState() {
    var s = await cloudSession();
    setCloudState({
      signedIn: !!s,
      user: (s && s.user) ? { name: s.user.name || '', label: maskId(s.user.phone || s.user.email || '') } : null,
      status: s ? (cloudState.status === 'syncing' ? 'syncing' : 'saved') : 'nologin'
    });
    return s;
  }

  /* 把整份数据推到云端。等 800ms 合并连续改动，避免点一下就传一次。 */
  function schedulePush() {
    if (!cloud) return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      pushTimer = null;
      pushToCloud();
    }, 800);
  }

  async function pushToCloud() {
    if (!initCloud()) { setCloudState({ status: 'error', error: '云服务没连上' }); return { ok: false, error: '云服务没连上' }; }
    var s = await cloudSession();
    if (!s) { setCloudState({ status: 'nologin' }); return { ok: false, error: '还没登录' }; }
    setCloudState({ status: 'syncing', error: '' });
    try {
      var cur = await cloud.database.from(CLOUD_TABLE).select('id').maybeSingle();
      if (cur.error) throw cur.error;
      var res;
      if (cur.data) {
        res = await cloud.database.from(CLOUD_TABLE)
          .update({ payload: db, updated_at: new Date().toISOString() })
          .eq('id', cur.data.id).select('updated_at');
      } else {
        res = await cloud.database.from(CLOUD_TABLE)
          .insert({ payload: db, owner_name: (s.user && s.user.name) || null })
          .select('updated_at');
      }
      if (res.error) throw res.error;
      var at = res.data && res.data[0] && res.data[0].updated_at;
      if (at) db.meta.remoteAt = new Date(at).getTime();
      setCloudState({ status: 'saved', error: '', lastAt: Date.now(), online: true });
      return { ok: true, at: db.meta.remoteAt };
    } catch (e) {
      setCloudState({ status: 'error', error: '没同步成功，改动已存在本机，联网后会自动重试' });
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }

  /* 从云端拉回来。云端比本地新（比如换了台电脑改过）就以云端为准。 */
  async function pullFromCloud() {
    if (!initCloud()) return { ok: false, error: '云服务没连上' };
    var s = await cloudSession();
    if (!s) return { ok: false, error: '还没登录' };
    setCloudState({ status: 'syncing', error: '' });
    try {
      var r = await cloud.database.from(CLOUD_TABLE).select('payload, updated_at').maybeSingle();
      if (r.error) throw r.error;
      if (!r.data || !r.data.payload) {
        /* 云端还没有 → 把本机这份传上去 */
        await pushToCloud();
        return { ok: true, fromCloud: false };
      }
      var remoteAt = new Date(r.data.updated_at).getTime();
      var knownAt = db.meta.remoteAt || 0;
      if (remoteAt > knownAt + 1000) {
        db = r.data.payload;
        if (!db.meta) db.meta = {};
        db.meta.remoteAt = remoteAt;
        /* 云端那份可能是旧版本存的（没有 handoffs 等新字段），必须补齐，
         * 不补的话任何写操作都会在 db.handoffs[...] 上抛错，界面上就是"点了没反应"。 */
        normalize();
        save();
        setCloudState({ status: 'saved', error: '', lastAt: Date.now(), online: true });
        return { ok: true, fromCloud: true };
      }
      setCloudState({ status: 'saved', error: '', online: true });
      return { ok: true, fromCloud: false };
    } catch (e) {
      setCloudState({ status: 'error', error: '没读到云端数据，先显示本机的', online: false });
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }

  function save() {
    try {
      db.meta = db.meta || {};
      db.meta.localAt = Date.now();
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
      lastSaveOk = true;
      lastSaveError = '';
    } catch (e) {
      lastSaveOk = false;
      /* 配额满是最常见的失败原因，提示要说到点上 */
      lastSaveError = (e && /quota|exceed/i.test(String(e.name || e.message || e)))
        ? '浏览器存储满了' : '浏览器不让存（可能开了无痕模式）';
    }
    /* 本地写完立刻排队同步到云端；云端才是数据的家，本地只是缓存 */
    schedulePush();
    return lastSaveOk;
  }

  function ensure() {
    if (db) return db;
    db = load();
    if (!db) { db = buildSeed(); save(); return db; }
    return normalize();
  }

  /* 补齐 / 迁移。抽出来是为了「导入备份」也能走一遍：
   * 导入是直接换掉 db，不补这一步的话新字段缺失（例如 targetRate）。 */
  function normalize() {
    /* V0.2 之前存的是百分比达标线，这里换成人数目标。
     * 只改设置项，学生 / 班级 / 日志一条都不动。 */
    /* V0.5 之前没有档案和跟进记录，这里按现有学生补种子，不动状态日志 */
    if (!db.pastes) db.pastes = [];
    if (!db.lessons) db.lessons = [];
    if (!db.tasks) db.tasks = [];
    if (!db.handoffs) { db.handoffs = {}; save(); }
    if (!db.meta) db.meta = { lastBackupAt: null, backupCount: 0 };
    if (!db.weeklies) { db.weeklies = buildWeeklies(db.students, db.classes); save(); }
    if (!db.homework) { db.homework = buildHomework(db.students, db.classes); save(); }
    if (!db.hwAliases) { db.hwAliases = {}; save(); }
    if (!db.profiles || !db.records) {
      db.profiles = db.profiles || buildProfiles(db.students);
      db.records = db.records || buildRecords(db.students, db.classes);
      save();
    }
    /* 学期目标改成百分比（0~1）。
     * 老数据里存的是人数 targetCount，这里按「当前有效人数」换算一次；
     * 算不出来（没有班 / 人数比人还多）就置 0 = 未设置，让老师自己填，不编造。
     * targetCount 字段保留不删：旧备份和新备份互相都还能读。 */
    if (!db.settings) db.settings = {};
    if (typeof db.settings.targetRate !== 'number' || !isFinite(db.settings.targetRate) ||
        db.settings.targetRate < 0) {
      var den = 0;
      db.classes.forEach(function (c) { if (c.in_term) den += (c.effective_count || 0); });
      var oldCount = typeof db.settings.targetCount === 'number' ? db.settings.targetCount : 0;
      db.settings.targetRate = (den > 0 && oldCount > 0 && oldCount <= den) ? oldCount / den : 0;
      save();
    }
    /* 英文名双向互通：主表 students.en_name 和资料 profiles.name_en 是同一个东西。
     * 建学生时没填英文名、后来在「学生信息表」里补上了，主表也要跟着有，
     * 否则学生列表 / 班级名单 / 接龙表都对不上。 */
    if (!db.profiles) db.profiles = {};
    var nameChanged = false;
    db.students.forEach(function (s) {
      var pf = db.profiles[s.id];
      if (!pf) return;
      if (!s.en_name && pf.name_en) { s.en_name = String(pf.name_en).trim(); nameChanged = true; }
      else if (s.en_name && !pf.name_en) { pf.name_en = s.en_name; nameChanged = true; }
    });
    if (nameChanged) save();

    /* ---------- 批次 0 新增表 ----------
     * 只补空表 / 空配置，老数据一个字段都不动。
     * 注意：不能升 SCHEMA_VERSION —— load() 是严格相等比较，
     * 升了版本老数据会被当成不兼容直接重建，等于清空。 */
    var touched = false;
    if (!db.assessments) { db.assessments = []; touched = true; }
    if (!db.showRecords) { db.showRecords = []; touched = true; }
    if (!db.showAudios) { db.showAudios = []; touched = true; }
    if (!db.followups) { db.followups = []; touched = true; }
    if (!db.plans) { db.plans = []; touched = true; }
    if (!db.packs) { db.packs = []; touched = true; }
    if (!db.profileTouchedAt) { db.profileTouchedAt = {}; touched = true; }
    if (!db.aiAudit) { db.aiAudit = []; touched = true; }

    /* 老的「教案模板」迁成「每课资料」：一个方案就当一节课的资料包。
     * 只在 packs 还空的时候迁一次，之后两套各走各的，老字段不删。 */
    if (Array.isArray(db.plans) && db.plans.length && !db.packs.length) {
      db.plans.forEach(function (p) {
        var steps = (p.steps || []).map(function (s) { return s.name + ' ' + (s.minutes || 0) + '分'; });
        db.packs.push({
          id: 'pk' + String(p.id || Date.now()),
          title: p.title || '未命名课件',
          level: p.level || '',
          topic: p.topic || '',
          note: steps.length ? steps.join(' · ') : '',
          files: (p.materials || []).map(function (m, i) {
            return {
              id: 'pf' + i + Date.now(), name: String(m.value || '素材').slice(0, 80),
              kind: fileKind(m.value), source: 'link', url: String(m.value || ''),
              size: 0, added_at: p.created_at || todayStr()
            };
          }),
          used_count: p.used_count || 0,
          last_used_at: p.last_used_at || '',
          created_at: p.created_at || todayStr()
        });
      });
      touched = true;
    }

    /* 评分表：老数据没有就补默认；老师改过的（存在 settings 里）保留不覆盖 */
    if (!db.settings.assessRubric || !Array.isArray(db.settings.assessRubric.dims) ||
        !db.settings.assessRubric.dims.length) {
      db.settings.assessRubric = defaultRubric();
      touched = true;
    } else {
      /* 只补缺的子项，不替换老师的配置 */
      var rb = db.settings.assessRubric;
      if (!Array.isArray(rb.levelMap)) { rb.levelMap = defaultRubric().levelMap; touched = true; }
      if (!Array.isArray(rb.textFields)) { rb.textFields = defaultRubric().textFields; touched = true; }
      if (!rb.name) { rb.name = '课堂展示评分表'; touched = true; }
    }
    /* 课堂展示评分表（等级版）：没有就补默认，老师改过的保留 */
    if (!db.settings.showRubric || !Array.isArray(db.settings.showRubric.dimensions) ||
        !db.settings.showRubric.dimensions.length) {
      db.settings.showRubric = defaultShowRubric();
      touched = true;
    } else {
      var sr = db.settings.showRubric, sd = defaultShowRubric(), sfix = false;
      ['dimensions', 'tiers', 'details', 'groupFields'].forEach(function (k) {
        if (!Array.isArray(sr[k]) || !sr[k].length) { sr[k] = sd[k]; sfix = true; }
      });
      if (!sr.tierDesc) { sr.tierDesc = sd.tierDesc; sfix = true; }
      if (!sr.criteria) { sr.criteria = sd.criteria; sfix = true; }
      if (!sr.name) { sr.name = sd.name; sfix = true; }
      if (sfix) touched = true;
    }
    /* 提醒阈值：同样只补缺项 */
    if (!db.settings.attention || typeof db.settings.attention !== 'object') {
      db.settings.attention = defaultAttention();
      touched = true;
    } else {
      var at0 = db.settings.attention, at1 = defaultAttention(), fixed = false;
      Object.keys(at1).forEach(function (k) {
        if (typeof at0[k] !== 'number' || !isFinite(at0[k])) { at0[k] = at1[k]; fixed = true; }
      });
      /* 旧默认值自愈（2026-10-30 第③批）：上课提醒从"30 分钟"改成"提前 1 天"，
       * 档案停滞从 15 天改成 14 天。这两个值历史上只能来自默认值
       * （页面没有任何地方能改），见到旧值就换新值 —— 不会覆盖任何人的偏好。 */
      if (at0.classSoonMin === 30) { at0.classSoonMin = at1.classSoonMin; fixed = true; }
      if (at0.profileStaleDays === 15) { at0.profileStaleDays = at1.profileStaleDays; fixed = true; }
      if (fixed) touched = true;
    }
    /* 档案更新时间：老数据没有这个 map。
     * 兜底顺序：学生最近一次状态变更 → 建班日期 → 今天，只用日期，不编造具体时间。 */
    if (!touched && Object.keys(db.profileTouchedAt).length === 0 && db.students.length) {
      db.students.forEach(function (s) {
        db.profileTouchedAt[s.id] = s.status_updated_at || todayStr();
      });
      touched = true;
    }
    /* 课堂展示新字段（2026-10-30 第①批）：课次/展示主题 + 本学期第几次考核。
     * 老记录补空值，不编造历史；用 hasOwnProperty 判断，老师填过的值绝不覆盖。 */
    (db.showRecords || []).forEach(function (r) {
      if (!Object.prototype.hasOwnProperty.call(r, 'lesson_topic')) { r.lesson_topic = ''; touched = true; }
      if (!Object.prototype.hasOwnProperty.call(r, 'assessment_no')) { r.assessment_no = null; touched = true; }
    });
    (db.showAudios || []).forEach(function (a) {
      if (!Object.prototype.hasOwnProperty.call(a, 'lesson_topic')) { a.lesson_topic = ''; touched = true; }
      if (!Object.prototype.hasOwnProperty.call(a, 'assessment_no')) { a.assessment_no = null; touched = true; }
    });
    /* 待办来源标记 ref（2026-10-30 第②批）：老待办一律补空，
       * 空 ref 不参与去重，老师手加的待办行为完全不变。 */
    (db.tasks || []).forEach(function (t) {
      if (!Object.prototype.hasOwnProperty.call(t, 'ref')) { t.ref = ''; touched = true; }
    });
    if (touched) save();
    return db;
  }

  /* ================= 计算 ================= */

  /* 按截止日重放状态日志，得到某人当时的真实状态。
   * 这是首页月份筛选能成立的前提：没有快照表，只能从追加日志倒推。 */
  function statusAt(student, logsByStudent, cutoff) {
    var list = logsByStudent[student.id];
    if (!list || !list.length) return student.initial_status;
    var st = student.initial_status;
    for (var i = 0; i < list.length; i++) {
      if (list[i].changed_at > cutoff) break;
      st = list[i].to_status;
    }
    return st;
  }

  function groupLogs() {
    ensure();
    var map = {};
    db.status_logs.forEach(function (l) {
      (map[l.student_id] || (map[l.student_id] = [])).push(l);
    });
    Object.keys(map).forEach(function (k) {
      map[k].sort(function (a, b) { return a.changed_at < b.changed_at ? -1 : 1; });
    });
    return map;
  }

  /* 单班指标。
   * den 用锁定的 effective_count，绝不重算。
   * enrolled / single / joint 按 revenue_class_id 统计（业绩归属）。
   * refund / postpone / marketJoint 按 class_id 统计（人确实在这个班）。 */
  function metricsOf(cls, logsByStudent, cutoff) {
    ensure();
    var m = {
      id: cls.id, name: cls.name, note: cls.note,
      total: cls.total_students,
      den: cls.effective_count,
      marketJoint: 0, enrolled: 0, single: 0, joint: 0,
      refund: 0, postpone: 0, crossBorderEnrolled: 0
    };
    db.students.forEach(function (s) {
      var st = statusAt(s, logsByStudent, cutoff);
      var info = STATUS_BY_ID[st];
      if (s.revenue_class_id === cls.id && info.enrolled) {
        m.enrolled += 1;
        if (st === 3) m.single += 1;
        if (st === 2) m.joint += 1;
        if (s.class_id !== cls.id) m.crossBorderEnrolled += 1;
      }
      if (s.class_id === cls.id) {
        if (st === 1) m.marketJoint += 1;
        if (st === 11) m.refund += 1;
        if (st === 12) m.postpone += 1;
      }
    });
    /* 转出去的人（整班升学）：他们的报名算本班的成绩 */
    (cls.transfers_out || []).forEach(function (t) {
      if (t.at && cutoff && t.at > cutoff) return;
      if (t.status === 1) { m.marketJoint += 1; return; }
      var info2 = STATUS_BY_ID[t.status];
      if (!info2 || !info2.enrolled) return;
      m.enrolled += 1;
      if (t.status === 3) m.single += 1;
      if (t.status === 2) m.joint += 1;
      m.transferredOut = (m.transferredOut || 0) + 1;
    });
    m.transferredOut = m.transferredOut || 0;
    m.rate = m.den ? m.enrolled / m.den : 0;
    m.refundRate = m.den ? m.refund / m.den : 0;
    return m;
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
      save();
      return { ok: true, schedule: cls.schedule || null };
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

    /* ---------------- 待办（课表页里当小本子用） ---------------- */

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
      }).map(function (t) {
        return { id: t.id, date: t.date, time: t.time || '', text: t.text, done: !!t.done, doneAt: t.done_at || '', ref: t.ref || '' };
      });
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
        if (dup) {
          return {
            ok: true, dup: true,
            task: { id: dup.id, date: dup.date, time: dup.time || '', text: dup.text, done: !!dup.done, doneAt: dup.done_at || '', ref: dup.ref || '' }
          };
        }
      }
      var text = String(d.text || '').trim();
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
      var t = {
        id: 'tk' + Date.now() + Math.floor(Math.random() * 1000),
        date: date, time: time, text: text, done: false, done_at: '', created_at: todayStr(),
        ref: ref
      };
      db.tasks.push(t);
      save();
      return { ok: true, dup: false, task: { id: t.id, date: t.date, time: t.time, text: t.text, done: false, doneAt: '', ref: t.ref } };
    },

    async toggleTask(id) {
      ensure();
      var t = (db.tasks || []).filter(function (x) { return x.id === id; })[0];
      if (!t) return { ok: false, error: '这条待办不存在' };
      t.done = !t.done;
      t.done_at = t.done ? todayStr() : '';
      save();
      return { ok: true, done: t.done };
    },

    async deleteTask(id) {
      ensure();
      var i = -1;
      db.tasks.forEach(function (x, k) { if (x.id === id) i = k; });
      if (i < 0) return { ok: false, error: '这条待办不存在' };
      db.tasks.splice(i, 1);
      save();
      return { ok: true };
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
        if (t.done || !t.date) return;
        if (t.date > tTomorrow) return;
        var level = 'mid', when = '今天到期';
        if (t.date < t0) { level = 'high'; when = '已经过期 · ' + t.date; }
        else if (t.date === tTomorrow) { level = 'low'; when = '明天到期'; }
        else {
          var tmm = /^(\d{1,2}):(\d{2})$/.exec(t.time || '');
          if (tmm) {
            var left2 = (+tmm[1] * 60 + +tmm[2]) - nowMin;
            if (left2 >= 0 && left2 <= 120) { level = 'high'; when = '2 小时内到期'; }
          }
        }
        push({
          id: 'todo:' + t.id + ':' + t.date, kind: 'todo',
          level: level,
          title: t.text,
          detail: when + (t.time ? ' ' + t.time : ''),
          route: '#/schedule', studentId: '', classId: '', date: t.date,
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
      if (!hasAny) return { ok: false, error: '九项都是空的，没东西可存' };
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

    /* 手机号 + 密码登录（日常入口，不用再收验证码） */
    async signInWithPassword(o) {
      if (!initCloud()) return { ok: false, error: '云服务没连上，检查网络' };
      var oo = o || {};
      var p = String(oo.phone || '').trim();
      if (!/^1\d{10}$/.test(p)) return { ok: false, error: '请输入正确的 11 位手机号' };
      if (!oo.password) return { ok: false, error: '请输入密码' };
      var r = await cloud.auth.signInWithPassword({ username: p, password: oo.password });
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

    /* 导入后补写/修改某人的未交原因 */
    async setHomeworkReason(classId, date, studentId, reason) {
      ensure();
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

    /* 保存某天。absentIds 为空数组也算"录过了，全员已交"，跟"没录"是两件事。 */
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
     * 漏录的那几天不能当成全员已交，否则完成率会虚高到 100%。 */
    async getHomeworkWeek(classId, ws) {
      ensure();
      var start = ws || weekStart(todayStr());
      var roster = await this.homeworkRoster(classId, addDays(start, 4));
      var cls = db.classes.filter(function (c) { return c.id === classId; })[0];
      var today = todayStr();

      var days = [], missing = [], recordedDays = 0;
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
        if (rec) {
          recordedDays += 1;
          days.push({ date: d, recorded: true, absentCount: rec.absent.length });
        } else {
          missing.push(d);
          days.push({ date: d, recorded: false, absentCount: 0 });
        }
      }

      var absentByStudent = {}, reasonByStudent = {};
      roster.forEach(function (s) { absentByStudent[s.id] = []; reasonByStudent[s.id] = []; });
      days.forEach(function (day) {
        if (!day.recorded) return;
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
