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

