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
      /* 待办升级（2026-11-13）：tasks 仍是同一个数组，只是字段变多了。
       * 老字段 id/date/time/text/done/done_at/sort/ref 一个不动，
       * 新增 status/source/tag/due/... 由 normalize 补默认值。 */
      templates: [],          /* 固定规则：每周几要做什么，用来生成 tasks */
      weekPlans: {},          /* 周计划：{ '周一日期': { items: [...] } }，三层树 */
      tombstones: [],         /* 墓碑：['规则id|日期']，删掉的实例不再复活 */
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
