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

  /* ================= 后续跟进卡（第 2 次及以后的录音） =================
   * 第一次录音是「建档」：字段固定，目的是把学生信息表填起来。
   * 后面每次录音的重点不是重复那 21 项，而是：这次聊了什么、画像怎么变、下次盯什么。
   * 所以不再套 28 行定长模板，只约束骨架，内容由模型按这次录音自己组织。
   *
   * 第一行固定以「跟进｜」开头，有两个用处：
   *   1. 列表里一眼能和老档案卡分开；
   *   2. 11b-autofill 靠这个前缀整张跳过 —— 否则跟进卡里出现「学校」两个字
   *      就会被当成档案字段抓去补信息表。
   * ================================================================ */

  var LOGREC_FOLLOW_HEAD = '跟进｜';

  /* 把模型给的数组洗干净：去掉行首的 · / - / 1. 这类记号，空行丢掉 */
  function logrecList(v) {
    if (typeof v === 'string') v = v.split(/\n+/);
    if (!Array.isArray(v)) return [];
    return v.map(function (x) {
      return String(x == null ? '' : x)
        .replace(/^\s*(?:[·•\-*]|\d+[.、)])\s*/, '')
        .trim();
    }).filter(function (x) { return x; });
  }

  /* 渲染跟进卡纯文本。meta = { round, date } */
  function logrecRenderFollow(f, meta) {
    f = f || {}; meta = meta || {};
    var round = parseInt(meta.round, 10) || 2;
    var date = String(meta.date || '').replace(/-/g, '/');
    var head = LOGREC_FOLLOW_HEAD + '第 ' + round + ' 次';
    if (date) head += ' · ' + date;
    var topic = String(f.title || '').trim();
    if (topic) head += ' · ' + topic;

    var lines = [head, '', '【这次的状态】', logrecVal(f.snapshot), ''];

    function block(title, arr, empty) {
      lines.push(title);
      var list = logrecList(arr);
      if (!list.length) lines.push('· ' + empty);
      else list.forEach(function (x) { lines.push('· ' + x); });
      lines.push('');
    }
    block('【谈到的事】', f.facts, '这次没有谈到新的客观信息');
    block('【画像变化】', f.changes, '这次没有新的变化');
    block('【需要留意】', f.needs, '暂时没有');

    lines.push('【下次课盯】');
    var acts = logrecList(f.actions);
    for (var i = 0; i < 3; i++) lines.push((i + 1) + '. ' + (acts[i] || '未提及'));
    return lines.join('\n');
  }

  /* 后续录音的提示词：不填表，只做「这次发生了什么 + 画像怎么变」 */
  var LOGREC_FOLLOW_PROMPT = [
    '你是「学生录音跟进卡」的整理器。这是同一个学生的第 N 次录音，不是第一次建档。',
    '第一次录音已经把学校、专业、家庭这些客观信息记下来了，这次不要重复抄一遍。',
    '这次的重点是：这次录到的情况、学生的画像有什么变化、下次课要盯什么。',
    '',
    '输出格式（严格遵守，只输出 JSON，不要 Markdown，不要代码块）：',
    '{"title":"","snapshot":"","facts":["",""],"changes":["",""],"needs":["",""],"actions":["","",""]}',
    '',
    '各字段含义：',
    'title——一句话主题，概括这次录音最关键的一点，不超过 20 字；不要写成「XX 录音」这种废标题',
    'snapshot——这次录音看下来学生当前的状态，2 到 3 句，要具体，不要「状态良好」这种空话',
    'facts——这次谈到的客观事实（分数、遍数、时长、金额、考试、计划、家里情况），一条一件事',
    'changes——画像的变化，每条写成「意愿 中 → 强（理由）」「新增 每天投入 40 分钟」「执行 到位 → 部分到位（没做对比核对）」',
    'needs——老师要留意的事：风险、异常、需要跟家长沟通的点；没有就给空数组',
    'actions——下次课盯 3 件，动词开头，每条不超过 40 字，三条之间不重复',
    '',
    '规则：',
    '1 只写这次录音里真实出现的内容，不推断、不脑补。没有的给空数组，不要编。',
    '2 保留所有数字：分数、遍数、段数、金额、时长、排名、年级。',
    '3 一条一件事，每条不超过 50 字，不要分行写成长段。',
    '4 不写老师视角的套话（建议加强 / 该生 / 表现良好），学生原话可以加引号。',
    '5 隐私只写事实，不加评判、不加同情。',
    '6 丢掉口语噪声（嗯、那个）、说话人标注、重复卡顿。',
    '',
    '如果下面给了「上一次的卡」，changes 必须对照它来写：只写这次和上次不一样的地方；',
    '和上次一样的别塞进 changes，写进 snapshot 或 facts。没有给上一次的卡，changes 就只写这次新出现的情况。',
    '',
    '只输出 JSON 本体，第一个字符是 {，最后一个字符是 }。'
  ].join('\n');
