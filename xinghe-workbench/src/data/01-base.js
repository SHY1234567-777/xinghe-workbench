/* ============================================================
 * 星禾·教师智能工作台 · 数据层
 * V0.1 / 2026-10-24
 *
 * 三条硬规则（需求文档第 4 章，算错整个产品就废）：
 *   1. effective_count 开班时锁定，之后只读。
 *      退款 / 延期 / 转班 都不减分母；只有「市场连报」标记为是的人要剔除。
 *      （2026-11-27 起市场连报是独立标记，不再是阶段）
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

  /* 班级规划预置事项（2026-11-27）。只放三个咨询期，其余事项由老师自己加。
   * kind: consult=跨天区间 / todo=单日。加新事项不用改这里。 */
  var CLASS_PLAN_PRESETS = [
    { name: '一咨', kind: 'consult' },
    { name: '二咨', kind: 'consult' },
    { name: '三咨', kind: 'consult' }
  ];

  /* ================= 状态模型 v2（2026-11-27） =================
   * 一个「主阶段」（8 个统计取值）+ 三咨多选 + 独立标记。
   * 三咨可选已报星二、已报星三、连报；其他阶段互斥，标记可与阶段共存。
   *
   * 刻意沿用老 12 态的 id，不重新编号 —— 历史日志、云端数据、手机 App
   * 都不用改，改的只是「这个 id 叫什么 / 算不算已报名 / 什么颜色」：
   *   9 父母不知情 → 一咨·父母不知道      8 父母知情  → 一咨·父母知道
   *   4 同意       → 二咨·父母支持        6 不同意    → 二咨·父母不支持
   *   3 单报       → 三咨·单报            2 连报      → 三咨·连报
   *   11 退款 / 12 延期 原样保留
   *   1 市场连报 → 拆成「标记 market_joint=true + 阶段 9」
   *   5 后续沟通 / 10 无意愿 → 并进 6（二咨·父母不支持）
   *   7 首次沟通 → 并进 8（一咨·父母知道）
   *
   * 数组顺序 = 漏斗顺序，也是名单排序依据（不能按 id 大小排）。 */
  var STATUSES = [
    { id: 9,  key: 'c1_unaware',  name: '一咨·父母不知道', short: '父母不知道', group: '一咨', order: 1, enrolled: false, urgent: true  },
    { id: 8,  key: 'c1_aware',    name: '一咨·父母知道',   short: '父母知道',   group: '一咨', order: 2, enrolled: false, urgent: false },
    { id: 6,  key: 'c2_oppose',   name: '二咨·父母不支持', short: '父母不支持', group: '二咨', order: 3, enrolled: false, urgent: true  },
    { id: 4,  key: 'c2_support',  name: '二咨·父母支持',   short: '父母支持',   group: '二咨', order: 4, enrolled: false, urgent: false },
    { id: 3,  key: 'c3_single',   name: '三咨·已报星二/星三', short: '已报星二/星三', group: '三咨', order: 5, enrolled: true,  urgent: false },
    { id: 2,  key: 'c3_joint',    name: '三咨·连报',       short: '连报',       group: '三咨', order: 6, enrolled: true,  urgent: false },
    { id: 11, key: 'sp_refund',   name: '退款',            short: '退款',       group: '特殊', order: 7, enrolled: false, urgent: false },
    { id: 12, key: 'sp_postpone', name: '延期',            short: '延期',       group: '特殊', order: 8, enrolled: false, urgent: false }
  ];

  var STATUS_BY_ID = {};
  STATUSES.forEach(function (s) { STATUS_BY_ID[s.id] = s; });

  /* 这四个老 id 不再作为可选阶段，但历史日志里还有，读的时候归到对应阶段 */
  var LEGACY_STAGE = { 1: 9, 5: 6, 7: 8, 10: 6 };
  Object.keys(LEGACY_STAGE).forEach(function (k) {
    STATUS_BY_ID[k] = STATUS_BY_ID[LEGACY_STAGE[k]];
  });

  function stageIdOf(id) {
    id = +id;
    return LEGACY_STAGE[id] || id;
  }
  function stageOf(id) {
    return STATUS_BY_ID[stageIdOf(id)] || STATUS_BY_ID[9];
  }
  function isStageId(id) {
    id = +id;
    for (var i = 0; i < STATUSES.length; i++) if (STATUSES[i].id === id) return true;
    return false;
  }

  /* 三个独立标记。key 同时也是 status_logs.dim 的取值。
   * group 指定它出现在哪个阶段组（二咨专属的「确认成长」），不填就是通用标记。
   * 三个标记都跟主阶段正交，互不互斥。 */
  var FLAGS = [
    { key: 'market_joint', name: '市场连报', short: '市场', hint: '市场部成交时已连报，留在名单里但不进有效人数' },
    { key: 'maker',        name: '创客',     short: '创客', hint: '创客学员，纯标签，不影响任何统计口径' },
    { key: 'growth_confirmed', name: '确认成长', short: '确认成长', group: '二咨',
      hint: '二咨阶段确认了孩子的成长；纯标签，可与父母支持 / 父母不支持同时存在，不影响任何统计' }
  ];

  /* 结课去向（2026-11-28）：星一结课后，学员去了星二还是星三、在哪个老师手上。
   * 只在已结课的班里显示，平级挂在学生主表（跟 market_joint / maker 一样），
   * 但刻意不进 FLAGS —— 它不是通用标记，不进 flagsOf、不参与阶段回放、不影响任何统计。
   *   new2_status: 'none' 未开班（库存） / 'started' 已开班；缺失或脏值一律当 'none'
   *   new2_star:   '星二' | '星三'
   *   new2_teacher: 该老师姓名（自由文本，最多 12 字） */
  var NEW2_STARS = ['星二', '星三'];

  /* 校区候选项。这里只是给设置页下拉用的建议值，老师可以手填别的。
   * 交接时的老师列表按共享目录里的校区筛，不依赖这份常量。 */
  var CAMPUSES = ['武汉校区', '观时行'];

  function new2Of(s) {
    var status = (s && s.new2_status === 'started') ? 'started' : 'none';
    var star = (status === 'started' && s && (s.new2_star === '星二' || s.new2_star === '星三')) ? s.new2_star : '';
    return { status: status, star: star, teacher: String((s && s.new2_teacher) || '').trim().slice(0, 12) };
  }

  /* 标签文案：「未开班」/「星二·张老师」/「星三·张老师」 */
  function new2Label(status, star, teacher) {
    if (status !== 'started') return '未开班';
    var t = String(teacher || '').trim();
    return (star || '已开班') + (t ? '·' + t : '');
  }

  /* 阶段按组呈现：改状态面板、分布条都按这四组排 */
  var STAGE_GROUPS = [
    { key: 'c1', name: '一咨' },
    { key: 'c2', name: '二咨' },
    { key: 'c3', name: '三咨' },
    { key: 'sp', name: '特殊' }
  ];

  /* ================= 已报级别与三咨 =================
   * 新建学生只选星一/星二/星三中的一级，默认星一，不据此自动推进三咨。
   * 旧的 enroll_levels 和单报/连报转换函数保留，兼容历史数据及旧接口。
   * 新界面使用 consult3_statuses 独立记录三个可多选状态。 */
  var STAR_LEVELS = ['星一', '星二', '星三'];
  var STAR_ORDER = { '星一': 0, '星二': 1, '星三': 2 };

  /* 三咨可多选，和建档时的已报级别分别保存。
   * current_status 保留 2/3，供历史阶段和升学统计按学生去重。 */
  var CONSULT3_OPTIONS = ['已报星二', '已报星三', '连报'];
  function normalizeConsult3(list) {
    return CONSULT3_OPTIONS.filter(function (x) { return Array.isArray(list) && list.indexOf(x) >= 0; });
  }
  function consult3Stage(list, classStar) {
    var selected = normalizeConsult3(list);
    var both = selected.indexOf('已报星二') >= 0 && selected.indexOf('已报星三') >= 0;
    return selected.indexOf('连报') >= 0 || (classStar !== 1 && both) ? 2 : (selected.length ? 3 : 0);
  }
  function consult3Of(s) {
    if (!s) return [];
    var cls = (db.classes || []).filter(function (c) { return c.id === s.class_id; })[0];
    return promotionSelections(s, cls);
  }

  function studentStatusName(s, st) {
    var selected = consult3Of(s);
    return (st === 2 || st === 3) && selected.length ? '三咨·' + selected.join('、') : stageOf(st).name;
  }

  /* 升学按业绩班级的级别解释，不能只看旧的 current_status=2/3。 */
  function promotionLevel(cls) {
    var i = classStarIndex(cls && cls.level);
    if (i < 0) i = classStarIndex(cls && cls.name);
    return i < 0 ? 0 : i;
  }
  function promotionSelections(s, cls, status) {
    var st = stageIdOf(status == null ? (s.current_status == null ? s.initial_status : s.current_status) : status);
    if (st !== 2 && st !== 3) return [];
    if (Array.isArray(s.consult3_statuses)) return normalizeConsult3(s.consult3_statuses);
    if (st === 2) return ['连报'];
    var lv = Array.isArray(s.enroll_levels) ? s.enroll_levels : levelsFromLegacyLabel(s.enroll_level);
    if (promotionLevel(cls) === 1) {
      return lv.indexOf('星三') >= 0 || !lv.length ? ['已报星二', '已报星三'] : ['已报星二'];
    }
    var out = [];
    if (lv.indexOf('星二') >= 0) out.push('已报星二');
    if (lv.indexOf('星三') >= 0) out.push('已报星三');
    return out.length ? out : ['已报星二'];
  }
  function star3Prepaid(s, cls) {
    if (promotionLevel(cls) !== 1) return false;
    if (typeof s.star3_prepaid === 'boolean') return s.star3_prepaid;
    if (Array.isArray(s.entry_consult3)) {
      return s.entry_consult3.indexOf('连报') >= 0 || s.entry_consult3.indexOf('已报星三') >= 0;
    }
    /* 无交接记录的历史双级别按星二新增单报；明确「连报」才按提前报名。 */
    if (Array.isArray(s.consult3_statuses)) return s.consult3_statuses.indexOf('连报') >= 0;
    return +s.current_status === 2 || +s.initial_status === 2;
  }
  function promotionOutcome(s, cls, status) {
    var level = promotionLevel(cls), selected = promotionSelections(s, cls, status);
    var prepaid = star3Prepaid(s, cls);
    var eligible = level !== 2 && !s.market_joint && !prepaid;
    var kind = 'none';
    if (eligible && level === 0) {
      if (selected.indexOf('连报') >= 0 || (selected.indexOf('已报星二') >= 0 && selected.indexOf('已报星三') >= 0)) kind = 'joint';
      else if (selected.indexOf('已报星二') >= 0) kind = 'single';
    } else if (eligible && level === 1 && selected.indexOf('已报星三') >= 0) kind = 'single';
    return { level: level, eligible: eligible, prepaid: prepaid, kind: kind, enrolled: kind !== 'none',
      incomplete: eligible && level === 0 && selected.length === 1 && selected[0] === '已报星三' };
  }

  function promotionSnapshot(s, cls) {
    return { studentId: s.id, name: s.name, at: todayStr(), status: s.current_status,
      consult3_statuses: promotionSelections(s, cls), market_joint: !!s.market_joint,
      star3_prepaid: star3Prepaid(s, cls), promoted_term: s.promoted_term || '', promoted_at: s.promoted_at || '' };
  }
  function enterPromotionClass(s, fromCls, toCls) {
    var selected = promotionSelections(s, fromCls);
    var sameLevel = promotionLevel(fromCls) === promotionLevel(toCls);
    var oldPrepaid = star3Prepaid(s, fromCls);
    s.consult3_statuses = selected;
    s.entry_consult3 = selected.slice();
    s.star3_prepaid = promotionLevel(toCls) === 1 && (sameLevel ? oldPrepaid
      : selected.indexOf('连报') >= 0 || selected.indexOf('已报星三') >= 0);
    if (!sameLevel) { s.promoted_term = ''; s.promoted_at = ''; }
  }

  /* 班级 level 字段（star1/star2/star3）或班名 → 0/1/2，认不出返回 -1 */
  function classStarIndex(level) {
    var m = { star1: 0, star2: 1, star3: 2 };
    if (level && m[level] !== undefined) return m[level];
    var n = String(level || '');
    if (/星三|星3|高级/.test(n)) return 2;
    if (/星二|星2|中级/.test(n)) return 1;
    if (/星一|星1|初级/.test(n)) return 0;
    return -1;
  }

  /* 去重 + 只留三个合法级别 + 按 星一→星三 固定顺序 */
  function normalizeEnrollLevels(list) {
    var seen = {}, out = [];
    (Array.isArray(list) ? list : []).forEach(function (x) {
      var v = String(x == null ? '' : x).trim();
      if (STAR_ORDER[v] === undefined || seen[v]) return;
      seen[v] = 1;
      out.push(v);
    });
    return out.sort(function (a, b) { return STAR_ORDER[a] - STAR_ORDER[b]; });
  }

  /* 由「单报 3 / 连报 2 + 班级级别」反推级别（老数据、手机 App 走 setStatus 时用） */
  function levelsFromStatus(statusId, classStar) {
    var lv = [];
    if (classStar >= 0) lv.push(STAR_LEVELS[classStar]);
    if (+statusId === 3 && classStar >= 0 && classStar < 2) lv.push(STAR_LEVELS[classStar + 1]);
    if (+statusId === 2) {
      for (var i = (classStar >= 0 ? classStar + 1 : 0); i < 3; i++) lv.push(STAR_LEVELS[i]);
    }
    return normalizeEnrollLevels(lv);
  }

  /* 老字段 enroll_level 的取值（星一 / 双连报 / 三连报 / 未报名 / 手填自由文本）→ 级别 */
  function levelsFromLegacyLabel(txt) {
    var t = String(txt == null ? '' : txt).trim();
    if (!t) return [];
    if (t === '星一') return ['星一'];
    if (t === '双连报') return ['星一', '星二'];
    if (t === '三连报') return ['星一', '星二', '星三'];
    if (t === '未报名') return [];
    var out = [];
    if (/星一|星1/.test(t)) out.push('星一');
    if (/星二|星2/.test(t)) out.push('星二');
    if (/星三|星3/.test(t)) out.push('星三');
    return normalizeEnrollLevels(out);
  }

  /* 级别串 → 展示文案：「星二+星三」；空数组 → ''（界面自己显示「未填」） */
  function enrollLevelsLabel(levels) {
    return normalizeEnrollLevels(levels).join('+');
  }

  /* 核心判定：级别 + 班级级别 → { statusId: 3|2|0, beyond: 往后报了几级 }
   * statusId 0 表示「还没往后续报」，不要动当前阶段。 */
  function enrollKindOf(levels, classStar) {
    var lv = normalizeEnrollLevels(levels);
    if (classStar < 0) {
      if (lv.length >= 2) return { statusId: 2, beyond: lv.length };
      if (lv.length === 1) return { statusId: 3, beyond: 1 };
      return { statusId: 0, beyond: 0 };
    }
    var beyond = 0;
    lv.forEach(function (x) { if (STAR_ORDER[x] > classStar) beyond += 1; });
    if (beyond >= 2) return { statusId: 2, beyond: beyond };
    if (beyond === 1) return { statusId: 3, beyond: 1 };
    if (classStar === 2 && lv.indexOf('星三') >= 0) return { statusId: 3, beyond: 0 };
    return { statusId: 0, beyond: 0 };
  }

  /* 判定结果的文案，面板上直接给老师看 */
  function enrollKindLabel(kind) {
    if (!kind || !kind.statusId) return '未报名';
    return kind.statusId === 2 ? '连报' : '单报';
  }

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

  /* ================= 学期（一年两学期）=================
   * 秋学期：8/1 ~ 次年 1/31（跨年）
   * 春学期：2/1 ~ 7/31
   * 一个日期只能属于其中一个学期。返回值是「学期标签」，
   * 形如 '2026秋' / '2026春'，作为学期聚合的唯一 key。
   *
   * 关键坑：1 月属于「上一年秋学期」，不是当年春学期。
   * 比如 2027-01-15 升学，归到「2026秋」，不是「2027春」。 */
  function termOf(s) {
    if (!s) return '';
    var p = String(s).split('-');
    if (p.length < 2) return '';
    var y = +p[0], m = +p[1];
    if (!(y >= 2000 && y <= 2200 && m >= 1 && m <= 12)) return '';
    if (m >= 2 && m <= 7) return y + '春';      /* 2~7 月 → 当年春学期 */
    if (m >= 8 && m <= 12) return y + '秋';     /* 8~12 月 → 当年秋学期 */
    return (y - 1) + '秋';                      /* 1 月 → 上一年秋学期 */
  }

  /* 一个学期标签 → 它的自然起止（闭区间，含两端）。
   * '2026秋' → start '2026-08-01', end '2027-01-31'
   * '2026春' → start '2026-02-01', end '2026-07-31' */
  function termRange(tag) {
    if (!tag) return null;
    var m = String(tag).match(/^(\d{4})(春|秋)$/);
    if (!m) return null;
    var y = +m[1];
    if (m[2] === '春') return { key: tag, start: y + '-02-01', end: y + '-07-31' };
    return { key: tag, start: y + '-08-01', end: (y + 1) + '-01-31' };
  }

  /* 当前日期属于哪个学期（按今天算）。 */
  function currentTerm() {
    return termOf(todayStr());
  }

  /* 一个学期标签的下一个学期。'2026春' → '2026秋'，'2026秋' → '2027春'。
   * 也接受日期，先转学期再推。返回标签字符串。 */
  function nextTerm(tag) {
    var t = /^\d{4}(春|秋)$/.test(String(tag || '')) ? String(tag) : termOf(tag);
    if (!t) return '';
    var m = t.match(/^(\d{4})(春|秋)$/);
    var y = +m[1];
    if (m[2] === '春') return y + '秋';
    return (y + 1) + '春';
  }

  /* 升学待办课次按现实自然周自动推进（2026-12-07）。
   * 规则：老师手设一个课次当基准后，每跨一个自然周（周一 00:00 为界）自动 +2 课。
   * 基准存在班级的 lesson_anchor_week（基准周周一）+ lesson_base_no（那周设的课次）。
   * 注意 anchor 固定在基准周不动，靠周差一次算到位 —— 每周挪 anchor 会把
   * 「基准+2」反复算成同一个数，课次就再也涨不上去。
   *   当前课次 = lesson_base_no + (本周一 - 基准周一) / 7 * 2
   * 关键点：
   *   - 按现实周算，不从老师填写那天算 7 天 —— 周三填的，到下周也算跨了一周。
   *   - 老班没基准：以本周一为基准、课次不动，不补历史（否则一打开就跳几十课）。
   *   - 结课班不推进；基准跟到本周，复课后从当前课次续，不补欠的周。
   *   - 老师手改课次时把基准重置为本周一（见 12-api.js updateClass）。
   * 返回是否发生了改动（供 normalize 决定是否 save）。 */
  function lessonAdvanceByWeek(cls, today) {
    if (!cls || typeof cls !== 'object') return false;
    var thisMon = weekStart(today);
    var anchor = cls.lesson_anchor_week;
    var cur = parseInt(cls.lesson_no, 10) || 1;
    /* 老班/新建但没写入基准：立基准、课次不动 */
    if (typeof anchor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(anchor)) {
      cls.lesson_anchor_week = thisMon;
      cls.lesson_base_no = cur;
      return true;
    }
    /* 结课班：只把基准跟到本周，推进暂停 */
    if (cls.closed) {
      if (anchor !== thisMon) {
        cls.lesson_anchor_week = thisMon;
        cls.lesson_base_no = cur;
        return true;
      }
      return false;
    }
    var base = parseInt(cls.lesson_base_no, 10);
    if (!(base >= 1)) { cls.lesson_base_no = cur; base = cur; }
    var weeks = Math.floor(diffDays(anchor, thisMon) / 7);
    if (weeks < 0) weeks = 0;   /* 系统时钟回拨，别把课次往回推 */
    var next = Math.min(200, base + weeks * 2);
    if (next === cur) return false;
    cls.lesson_no = next;
    return true;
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

