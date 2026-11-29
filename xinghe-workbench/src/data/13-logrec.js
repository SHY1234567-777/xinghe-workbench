  /* ================= 录音信息表：识别规则 + 生成规则 =================
   * 老师把录音转写整段贴进来 → 按下面的口径抽 22 个字段 → 按固定模板排成 28 行档案卡
   * → 存进该生的「录音信息表」。
   *
   * 改规则只改这一个文件：AI 提示词（LOGREC_PROMPT）、界面渲染（logrecRender）、
   * 速览词表（LOGREC_VOCAB）共用同一份定义，不会出现两边对不上。
   * 规则说明见工作区根目录《录音信息表_识别与生成规则_v1.md》。
   * ================================================================ */

  var LOGREC_VOCAB = {
    willing: ['强', '中', '弱', '未判断'],
    execute: ['到位', '部分到位', '不到位', '未判断'],
    family: ['支持', '有条件支持', '未知情', '反对', '未提及'],
    spend: ['爽快', '要说服', '有困难', '未提及']
  };

  var LOGREC_LABELS = {
    school: '学校', major_grade: '专业年级', hometown: '籍贯',
    gaokao_english: '高考英语', college_plan: '大学规划', personality: '性格',
    why_learn: '为什么学', learning_intent: '学习意愿', class_exec: '课堂执行',
    practice_method: '练习方法', daily_time: '每天投入',
    only_child: '是否独生', family_situation: '家庭情况', parent_attitude: '父母态度',
    next_course: '后续课程', renew_support: '续报支持'
  };

  /* 分组顺序 = 卡片上的显示顺序，不能随意调整 */
  var LOGREC_BLOCKS = [
    { title: '【基本信息】', keys: ['school', 'major_grade', 'hometown', 'gaokao_english', 'college_plan', 'personality'] },
    { title: '【英语学习】', keys: ['why_learn', 'learning_intent', 'class_exec', 'practice_method', 'daily_time'] },
    { title: '【家庭与续报】', keys: ['only_child', 'family_situation', 'parent_attitude', 'next_course', 'renew_support'] }
  ];

  var LOGREC_ACTIONS_TITLE = '【下次课盯 3 件】';

  /* 速览格子兜底：值必须落在词表里，不在就退回默认值 */
  function logrecPick(v, list, dflt) {
    var s = String(v == null ? '' : v).trim();
    for (var i = 0; i < list.length; i++) if (list[i] === s) return s;
    return dflt;
  }

  function logrecVal(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '未提及';
    return s.replace(/\s*\n+\s*/g, '；').replace(/；{2,}/g, '；');
  }

  /* 把抽取结果渲染成固定 28 行的档案卡纯文本 */
  function logrecRender(f) {
    f = f || {};
    var lines = [];
    lines.push('速览｜意愿 ' + logrecPick(f.willing, LOGREC_VOCAB.willing, '未判断') +
      ' ｜执行 ' + logrecPick(f.execute, LOGREC_VOCAB.execute, '未判断') +
      ' ｜家庭 ' + logrecPick(f.family, LOGREC_VOCAB.family, '未提及') +
      ' ｜花钱 ' + logrecPick(f.spend, LOGREC_VOCAB.spend, '未提及'));
    lines.push('');
    LOGREC_BLOCKS.forEach(function (b) {
      lines.push(b.title);
      b.keys.forEach(function (k) {
        lines.push(LOGREC_LABELS[k] + '：' + logrecVal(f[k]));
      });
      lines.push('');
    });
    lines.push(LOGREC_ACTIONS_TITLE);
    var acts = f.actions;
    if (typeof acts === 'string') acts = acts.split(/\n+/);
    if (!Array.isArray(acts)) acts = [];
    var clean = acts.map(function (x) {
      return String(x == null ? '' : x).replace(/^\s*\d+[.、)]\s*/, '').trim();
    }).filter(function (x) { return x; });
    for (var i = 0; i < 3; i++) {
      lines.push((i + 1) + '. ' + (clean[i] || '未提及'));
    }
    return lines.join('\n');
  }

  /* 从模型回复里取出 JSON：容忍 ```json 包裹、前后寒暄、多余空行 */
  function logrecParseJSON(text) {
    var s = String(text || '').trim();
    if (!s) return null;
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    var a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    var obj = null;
    try { obj = JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
    if (!obj || typeof obj !== 'object') return null;
    return obj;
  }

  /* AI 抽取提示词：与上面的词表/字段一一对应，改动要同步 */
  var LOGREC_PROMPT = [
    '你是「学生录音信息卡」的字段抽取器。给你一段师生访谈的录音转写，请按固定字段抽取，只输出 JSON。',
    '',
    '输出格式（严格遵守，不要多余文字，不要 Markdown，不要代码块）：',
    '{"willing":"","execute":"","family":"","spend":"","school":"","major_grade":"","hometown":"",',
    '"gaokao_english":"","college_plan":"","personality":"","why_learn":"","learning_intent":"",',
    '"class_exec":"","practice_method":"","daily_time":"","only_child":"","family_situation":"",',
    '"parent_attitude":"","next_course":"","renew_support":"","actions":["","",""]}',
    '',
    '速览四格只能从下面词表里选，一个字都不能改：',
    'willing 意愿：强 / 中 / 弱 / 未判断',
    'execute 执行：到位 / 部分到位 / 不到位 / 未判断',
    'family 家庭：支持 / 有条件支持 / 未知情 / 反对 / 未提及',
    'spend 花钱：爽快 / 要说服 / 有困难 / 未提及',
    '',
    '判定口径：',
    '意愿——强=自己说想学、主动找方法、自己去练；中=配合但无自发表述；弱=明确不想学、敷衍；未判断=全篇无表态',
    '执行——到位=有具体方法细节且有次数/时长；部分到位=做了但缺环节；不到位=明确没做没练；未判断=没有方法测试环节',
    '家庭——支持=父母知道且明确支持；有条件支持=带条件/只有一方支持/要再商量；未知情=家里不知道或瞒着级别；反对=明确反对；未提及=没谈到',
    '花钱——爽快=家里主动提钱或直接答应；要说服=要看效果、要再沟通；有困难=经济紧张、要自己挣；未提及=没谈到',
    '',
    '抽取规则：',
    '1 只抽取不推断。原文没有的写「未提及」，速览没表态写「未判断」，绝不猜。',
    '2 保留所有数字：分数、遍数、段数、金额、时长、排名、年级。',
    '3 一句一条，同一字段多条用「；」连接，不分行、不加序号。',
    '4 单个字段不超过 50 字，超了先删评价性词，不删数字。',
    '5 不写老师视角的话（建议/需要加强/该生/老师评），学生原话可保留引号。',
    '6 隐私只写事实，不加评判、不加同情。',
    '7 丢掉口语噪声（嗯、那个）、说话人标注、重复卡顿。',
    '',
    'actions 是「下次课盯 3 件」：只能来自学生自己说的卡点、老师当场指出的问题、原文里明确的未完事项；',
    '动词开头，每条不超过 40 字，三条之间不重复。',
    '',
    '只输出 JSON 本体，第一个字符是 {，最后一个字符是 }。'
  ].join('\n');
