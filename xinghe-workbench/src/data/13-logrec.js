  /* ================= 录音信息表：识别规则 + 生成规则 =================
   * 老师把录音转写整段贴进来 → 大模型按「主题池 + 自由扩展」抽信息
   * → 排成一张「动态主题卡」（不再区分首次建档 / 后续跟进）。
   *
   * 核心变化（2026-12-09）：
   *   1. 字段不再固定 22 项 —— 改成「主题池 + 模型自造」，聊到什么出什么；
   *   2. 「困难与卡点」独立成类，优先级最高（学生遇到的困难、卡点、情绪、风险）；
   *   3. 输出从「固定键 JSON」改成「动态主题数组」{overview, groups, actions}；
   *   4. 「下次课盯 3 件」→「重点关注」，1-3 件，优先来自卡点；
   *   5. 加了说话人区分：只抽学生本人的信息，老师/家长立场单独标注。
   *
   * 改规则只改这一个文件：AI 提示词（LOGREC_PROMPT）、界面渲染（logrecRender）
   * 共用同一份定义，不会出现两边对不上。
   * ================================================================ */

  /* 速览词表：只有「意愿 / 执行」两个格子是强约束（续报看板要锚点），
   * 其它速览格（家庭、花钱等）交给模型自由写，不再限死。 */
  var LOGREC_VOCAB = {
    willing: ['强', '中', '弱', '未判断'],
    execute: ['到位', '部分到位', '不到位', '未判断']
  };

  /* 参考主题池：模型优先从里面找，但允许自造池外字段。只是「参考」，不是「必填」。 */
  var LOGREC_THEME_POOL = {
    /* 困难与卡点（优先抓取） */
    difficulty: ['核心卡点', '学习困难', '听不懂的点', '坚持不下去', '时间不够', '情绪状态', '焦虑压力', '信心不足', '想放弃', '瓶颈'],
    /* 学习状态 */
    learning: ['为什么学', '学习意愿', '课堂执行', '练习方法', '每天投入', '学习方法'],
    /* 家庭与续报 */
    family: ['是否独生', '家庭情况', '父母态度', '后续课程', '续报支持', '花钱阻力', '报班意向'],
    /* 客观信息 */
    profile: ['学校', '专业年级', '籍贯', '高考英语', '大学规划', '性格', '年级', '专业']
  };

  var LOGREC_ACTIONS_TITLE = '【重点关注】';

  /* 速览格子兜底：意愿/执行必须落在词表里，不在就退回默认值 */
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

  /* 洗一组字段项：去掉行首的 · / - / 1. 记号，空项丢掉 */
  function logrecItems(arr) {
    if (typeof arr === 'string') arr = arr.split(/\n+/);
    if (!Array.isArray(arr)) return [];
    var out = [];
    arr.forEach(function (x) {
      if (x && typeof x === 'object') {
        var k = String((x.k || x.label || '')).replace(/^\s*[·•\-*]\s*/, '').trim();
        var v = String((x.v || x.value || '')).trim();
        if (k) out.push({ k: k, v: v });
      } else if (typeof x === 'string') {
        var s = String(x).replace(/^\s*(?:[·•\-*]|\d+[.、)])\s*/, '').trim();
        if (!s) return;
        var m = s.match(/^([^：:]{1,16})[：:]\s*([\s\S]*)$/);
        out.push(m ? { k: m[1].trim(), v: m[2].trim() } : { k: s, v: '' });
      }
    });
    return out;
  }

  /* 把模型的动态抽取结果渲染成「可视化文字表格」纯文本。
   * f = { overview:[{k,v}], groups:[{title,items:[{k,v}]}], actions:[...] } */
  function logrecRender(f) {
    f = f || {};
    var lines = [];

    /* 速览行：有几格画几格 */
    var ov = logrecItems(f.overview);
    if (ov.length) {
      var seg = ov.map(function (o) {
        if (o.k === '意愿') return '意愿 ' + logrecPick(o.v, LOGREC_VOCAB.willing, '未判断');
        if (o.k === '执行') return '执行 ' + logrecPick(o.v, LOGREC_VOCAB.execute, '未判断');
        return o.k + ' ' + (o.v || '未提及');
      });
      lines.push('速览｜' + seg.join(' ｜'));
      lines.push('');
    }

    /* 分组：按模型给的组渲染，组和字段都是动态的 */
    var groups = Array.isArray(f.groups) ? f.groups : [];
    groups.forEach(function (g) {
      if (!g) return;
      var title = String(g.title || '').trim();
      var items = logrecItems(g.items);
      if (!title && !items.length) return;
      if (title) lines.push(title.indexOf('【') === 0 ? title : '【' + title + '】');
      items.forEach(function (it) {
        lines.push(it.k + '：' + logrecVal(it.v));
      });
      lines.push('');
    });

    /* 重点关注：1-3 件，有几件写几件 */
    lines.push(LOGREC_ACTIONS_TITLE);
    var acts = f.actions;
    if (typeof acts === 'string') acts = acts.split(/\n+/);
    if (!Array.isArray(acts)) acts = [];
    var clean = acts.map(function (x) {
      return String(x == null ? '' : x).replace(/^\s*\d+[.、)]\s*/, '').trim();
    }).filter(function (x) { return x; });
    if (!clean.length) {
      lines.push('· 未提及');
    } else {
      for (var i = 0; i < clean.length && i < 5; i++) {
        lines.push((i + 1) + '. ' + clean[i]);
      }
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

  /* AI 抽取提示词：动态主题抽取。
   * 关键点：字段不是固定的，模型按这次录音「长出来」，困难/卡点优先。
   * 主题池从 LOGREC_THEME_POOL 拼出来，改主题只改那一处。 */
  var LOGREC_PROMPT = (function () {
    var order = [
      { key: 'difficulty', title: '困难与卡点', extra: '这是最重要的，只要出现了就单独成组，不要藏进「练习方法」里一笔带过。' },
      { key: 'learning', title: '学习状态', extra: '' },
      { key: 'family', title: '家庭与续报', extra: '' },
      { key: 'profile', title: '客观信息', extra: '' }
    ];
    var seq = order.map(function (o, i) {
      var fields = (LOGREC_THEME_POOL[o.key] || []).join('、');
      return (i + 1) + '. 找「' + o.title + '」——' + fields + '。' + o.extra;
    }).join('\n');
    seq += '\n5. 以上都没覆盖到、但这次明确聊到的内容，自己起组名和字段名写进去（比如「雅思目标」「实习规划」）。';

    return [
      '你是「学生录音信息卡」的整理器。给你一段师生访谈的录音转写，请把它整理成一张结构化信息卡，只输出 JSON。',
      '',
      '这张卡不是固定表格：你按这次录音实际聊到的内容来决定写哪些字段，聊到什么写什么，没聊到的不要出现。',
      '目标是让老师一眼看到这个学生当前的真实状态，尤其是他遇到的困难和卡点。',
      '',
      '输出格式（严格遵守，只输出 JSON，不要多余文字，不要 Markdown，不要代码块）：',
      '{',
      '  "overview": [{"k":"意愿","v":"中"},{"k":"执行","v":"部分到位"}],',
      '  "groups": [',
      '    {"title":"困难与卡点","items":[{"k":"核心卡点","v":"对比核对一直没做，说跟不上原音速度"},{"k":"情绪状态","v":"有点焦虑，怕下次测试垫底"}]},',
      '    {"title":"英语学习","items":[{"k":"练习方法","v":"精听 3/7"},{"k":"每天投入","v":"约 40 分钟"}]}',
      '  ],',
      '  "actions": ["补对比核对，从慢速原音开始","固定时间练，不用整块"]',
      '}',
      '',
      '字段说明：',
      'overview——速览条，1 到 5 格，放最关键的几个判断。前两格固定是「意愿」「执行」，',
      '  后面可以自己加，比如「卡点」「情绪」「家庭」等，格子的 k 自己起名。',
      'groups——正文分组，按这次聊到的话题分，组名自己起，一组里放若干个「标签: 内容」字段。',
      'actions——「重点关注」，1 到 3 件，老师下次该盯或该处理的事，动词开头。',
      '',
      '意愿只能从：强 / 中 / 弱 / 未判断 里选。',
      '  强=自己说想学、主动找方法、自己去练；中=配合但无自发表述；弱=明确不想学、敷衍；未判断=全篇无表态。',
      '执行只能从：到位 / 部分到位 / 不到位 / 未判断 里选。',
      '  到位=有具体方法细节且有次数/时长；部分到位=做了但缺环节；不到位=明确没做没练；未判断=没有方法测试环节。',
      '',
      '抽取顺序（按优先级从上到下，没聊到的跳过）：',
      seq,
      '',
      '规则：',
      '1 只抽取不推断。原文没有的不要编，没聊到的话题整组不出现。',
      '2 保留所有数字：分数、遍数、段数、金额、时长、排名、年级，一个不能丢。',
      '3 每个字段值不超过 50 字，超了先删评价性词，不删数字；同一字段多条用「；」连接。',
      '4 不写老师视角的套话（建议加强 / 该生 / 表现良好），学生原话可以加引号。',
      '5 隐私只写事实，不加评判、不加同情。',
      '6 丢掉口语噪声（嗯、那个）、说话人标注、重复卡顿。',
      '',
      '说话人区分（重要）：',
      '先判断这段录音里有几个人。如果只有师生两人，只抽取「学生」说的和与这个学生直接相关的内容；',
      '老师说的话（纠正、建议、评价）不要混进学生的字段里，如果确实重要，放进 actions 或单独标注「（老师）」。',
      '如果录音里出现了第二个学生或家长，只整理当前这个学生本人的信息，别人的信息不要算进来。',
      '',
      '只输出 JSON 本体，第一个字符是 {，最后一个字符是 }。'
    ].join('\n');
  })();
