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
