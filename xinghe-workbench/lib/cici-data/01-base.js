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

