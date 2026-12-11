/* 本地助手解析器快照 · 由 tools/build-parser-snapshot.js 自动生成，请勿手改。
 * 事实源：src/data/{02-fields,03-parse-profile,04-weekly,06-parse-checkin}.js
 * 改解析器后重跑本脚本，再把本文件一起打进本地助手包。
 */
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
    { key: 'chenjiang',      label: '晨讲',             group: 'basic',   kind: 'text' , aliases: ['晨讲讲师','晨讲老师','带晨讲','晨讲老师姓名'] },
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
    t = t.replace(/上周|本周|这周|上周|近期|最近/g, '');   /* 学生写「上周」模板写「本周」，抹平 */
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

      /* 嵌套冒号重试：「上周练口语时：能否调配好时间高标准完成任务：yes」
       * 第一个冒号前是时段说明，真正的标签藏在值里。第一刀匹配分不高时，
       * 拿值里的下一个冒号再切一刀重新匹配，谁分高用谁。
       * 同理「任何想说的：对老师的反馈感谢…/其他心里话：很感谢老师…」，
       * 重试后能拿到真正的正文而不是中间那段引导语。 */
      if ((!mt || mt.score < 0.62) && value) {
        var nested = splitColon(value);
        if (nested && nested[1].trim()) {
          var norm2 = normalizeLabel(nested[0]);
          var mt2 = matchField(norm2, fields);
          if (mt2 && (!mt || mt2.score > mt.score)) {
            label = nested[0]; value = nested[1].trim(); norm = norm2; mt = mt2;
          }
        }
      }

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


  /* ================= 学生周自评 · 9 项（按周一条） =================
   * 打分字段是自由长文本，不裁剪成数字（文档 8.3 第 2 条，源于一次真实事故）。
   * 列表徽标与均值只取正文里第一个分数用于展示，不改原文。 */
  var WEEKLY_FIELDS = [
    { key: 'harvest',  label: '本周课堂收获',                 group: 'weekly', kind: 'long',
      aliases: ['课堂收获', '本周收获', '收获', '学到的'] },
    { key: 'progress', label: '本周能明显感受到的进步',       group: 'weekly', kind: 'long',
      aliases: ['明显感受到的进步', '进步', '本周进步', '提升'] },
    { key: 'hardest',  label: '本周练口语最吃力的地方',       group: 'weekly', kind: 'long',
      aliases: ['最吃力的地方', '吃力的地方', '本周最吃力', '困难的地方', '上周练口语最吃力的地方'] },
    { key: 'solution', label: '自己尝试的解决办法',           group: 'weekly', kind: 'long',
      aliases: ['尝试的解决办法', '解决办法', '自己尝试的办法'] },
    { key: 'time_manage', label: '时间与任务完成情况',        group: 'weekly', kind: 'long',
      aliases: ['能否调配好时间高标准完成任务', '能否调配好时间', '时间管理', '时间调配'] },
    { key: 'useless',  label: '本周有没有一瞬间觉得练口语没用，原因是', group: 'weekly', kind: 'long',
      aliases: ['觉得练口语没用', '觉得没用', '有没有觉得没用', '觉得口语没用', '一瞬间觉得没用', '觉得练口语有用', '觉得练口语很有用', '有没有一瞬间觉得练口语很有用'] },
    { key: 'story',    label: '本周发生的小故事或烦心事',     group: 'weekly', kind: 'long',
      aliases: ['小故事', '烦心事', '本周的小故事', '故事或烦心事', '上周发生的小故事或烦心事'] },
    { key: 'score',    label: '本周口语努力打分',             group: 'weekly', kind: 'long',
      aliases: ['口语努力打分', '努力打分', '打分', '评分', '本周打分', '努力度打分', '口语努力度打分'] },
    { key: 'score_reason', label: '扣分原因',                 group: 'weekly', kind: 'long',
      aliases: ['扣分原因'] },
    { key: 'next',     label: '下周想改变和突破的点',         group: 'weekly', kind: 'long',
      aliases: ['下周想改变', '想突破的点', '下周目标', '下周计划', '想改变和突破', '本周最想改变和突破的点'] },
    { key: 'motto',    label: '说一句激励自己的话',           group: 'weekly', kind: 'long',
      aliases: ['激励自己的话', '激励自己', '鼓励自己的话', '一句激励'] },
    { key: 'heart',    label: '任何想对老师说的心里话',       group: 'weekly', kind: 'long',
      aliases: ['想对老师说的心里话', '心里话', '对老师说的话', '想对老师说的'] }
      /* 注意：不能加「任何想说的」别名 —— 真实模板里它是两层冒号的外层，
       * 加了别名第一刀就精确命中，嵌套冒号重试反而失效，值会带上引导语前缀。 */
  ];

  /* 从一段自由文本里抠出第一个分数，只用于展示，绝不改原文 */
  function firstScore(text) {
    var m = String(text || '').match(/(\d{1,2})\s*(?:分|점)?/);
    if (!m) return null;
    var n = parseInt(m[1], 10);
    return (n >= 0 && n <= 10) ? n : null;
  }

  /* 中文数字 → 阿拉伯数字（只处理一~九十九，周数够用了） */
  function cnNum(s) {
    if (/^[0-9]+$/.test(s)) return parseInt(s, 10);
    var D = '一二三四五六七八九';
    if (s === '十') return 10;
    var m = s.match(/^(十|([一二三四五六七八九])?十)?([一二三四五六七八九])?$/);
    if (!m) return null;
    var ten = m[1] ? (m[2] ? D.indexOf(m[2]) + 1 : 1) * 10 : 0;
    var one = m[3] ? D.indexOf(m[3]) + 1 : 0;
    return ten + one;
  }

  /* 从标题行抠学生名和周数：「📌 Lily自评第一周」「张欣怡 周自评第2周」。
   * 本机微信批量导入用：发送者微信备注名是主依据，标题里的名字做交叉验证。 */
  function parseWeeklyTitle(text) {
    var head = String(text || '').split(/\r?\n/)[0] || '';
    /* 微信表情 [流泪] 和所有符号、emoji 一律抹掉，只留汉字/字母/数字 */
    var clean = head.replace(/\[[^\]\n]{1,10}\]/g, '')
                    .replace(/[^\u4e00-\u9fa5·A-Za-z0-9]/g, '');
    if (!clean) return { name: '', week: null };
    var m = clean.match(/^(.+?)(?:周记|周自评|自评)\s*第?\s*([0-9一二三四五六七八九十]{1,3})\s*周?$/);
    if (!m) m = clean.match(/^(.+?)第\s*([0-9一二三四五六七八九十]{1,3})\s*周/);
    if (!m) return { name: clean, week: null };
    var name = m[1].replace(/周$/, '');
    return { name: name, week: cnNum(m[2]) };
  }

  /* 数一条周自评有多少个非空字段（同日多条时用来挑「最全的那条」） */
  function weeklyFieldCount(fields) {
    var f = fields || {};
    return WEEKLY_FIELDS.filter(function (x) { return String(f[x.key] || '').trim(); }).length;
  }

  /* 重排某个学生的周次。老师钉过周次的（week_pinned，比如批量导入时选了「第 3 周」）
   * 保持不动，其余的按日期顺序填进空着的周次号。 */
  function renumberWeeklies(studentId) {
    var mine = db.weeklies.filter(function (w) { return w.student_id === studentId; });
    mine.forEach(function (w, i) { w.__ord = i; });
    var used = {};
    mine.forEach(function (w) {
      if (w.week_pinned) { used[w.week_pinned] = true; }
    });
    var free = mine.filter(function (w) { return !w.week_pinned; });
    free.sort(function (a, b) {
      var ad = a.date || '', bd = b.date || '';
      if (ad !== bd) return ad < bd ? -1 : 1;
      return a.__ord - b.__ord;
    });
    var slots = [];
    for (var k = 1; slots.length < free.length; k++) { if (!used[k]) slots.push(k); }
    free.forEach(function (w, i) { w.week_no = slots[i]; delete w.__ord; });
    mine.forEach(function (w) {
      if (w.week_pinned) { w.week_no = w.week_pinned; delete w.__ord; }
    });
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
      /* 作业名单口径（2026-12-07）：市场连报也计，只排除退款(11)/延期(12)。
       * 跟 12-api.js homeworkRoster 保持一致，否则种子数据把人漏掉，
       * 老师第一次打开看到的名单跟后面实际录入的口径对不上。 */
      var mine = students.filter(function (s) {
        if (s.class_id !== c.id) return false;
        var st = +s.current_status;
        return st !== 11 && st !== 12;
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

  function compactStudentMatchName(value) {
    return String(value || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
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
      var entryName = compactStudentMatchName(e.name);

      /* 1. 记住过的别名 */
      var aliasKey = classId + '||' + e.name;
      if (aliases && aliases[aliasKey]) {
        hit = mine.filter(function (s) { return s.id === aliases[aliasKey]; })[0] || null;
      }

      /* 2/3. 全名或英文名完全相同 */
      if (!hit) {
        var exact = mine.filter(function (s) {
          return entryName && (compactStudentMatchName(s.name) === entryName ||
            (compactStudentMatchName(s.en_name).length >= 3 && compactStudentMatchName(s.en_name) === entryName));
        });
        if (exact.length === 1) hit = exact[0];
      }

      /* 4. 包含关系：接龙表用「欣怡」对应系统里的「张欣怡」
       *    只在唯一命中时才算，避免「宇轩」同时吃掉两个同名学生 */
      if (!hit && entryName.length >= 2) {
        var cands = mine.filter(function (s) {
          var rosterName = compactStudentMatchName(s.name);
          return rosterName && (rosterName.indexOf(entryName) >= 0 || entryName.indexOf(rosterName) >= 0);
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

  /* 班级的分母：总人数减去「市场连报」标记为是的人。
   * 标记随时可改，所以这里实时算，改完标记立即回写。 */
  function recalcClass(classId) {
    var cls = db.classes.filter(function (c) { return c.id === classId; })[0];
    if (!cls) return;
    var mine = db.students.filter(function (s) { return s.class_id === classId; });
    /* 已经整班升上去的人还留在本班的账上：
     * 不然人一走，分母缩水，升学率会凭空变高，历史数据就废了。 */
    var out = (cls.transfers_out || []).filter(function (t) { return !mine.some(function (s) { return s.id === t.studentId; }); });
    var mj = 0;
    mine.forEach(function (s) { if (s.market_joint) mj += 1; });
    out.forEach(function (t) { if (t.market_joint || +t.status === 1) mj += 1; });
    cls.total_students = mine.length + out.length;
    cls.market_joint_count = mj;
    cls.effective_count = Math.max(0, cls.total_students - mj);
  }
