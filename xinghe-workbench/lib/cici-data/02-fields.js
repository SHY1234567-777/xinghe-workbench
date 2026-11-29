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

