  /* ================= 跨表自动补全 =================
   * 学生信息表（20 项）里有不少字段，在别的表其实已经出现过：
   *   录音信息表（档案卡）→ 学校 / 专业 / 年级 / 家乡 / 高考英语 / 大学规划 / 为什么学
   *   学生对接表（老师手填）→ 学校 / 专业 / 年级 / 英文成绩 / 英文需求
   *   周自评 → 下周想突破的点 / 英文名（标题里带）
   *
   * 三条硬规则：
   *   1. 只补「信息表里还是空」的字段，已有值一律不覆盖；
   *   2. 不改原文、不做推断：档案卡里写「未提及」的直接跳过；
   *   3. 每条候选都带来源和可信度，老师确认后才落库。
   *
   * 这个文件只做识别，不读写数据库 —— 落库在 12-api.js 的 applyAutoFill。
   * ================================================================ */

  /* 可信度：high 直接可用 / medium 需要看一眼 / low 仅供参考（周自评推测） */
  var AF_RANK = { high: 3, medium: 2, low: 1 };

  /* 「没谈到」不算信息。整值匹配，避免把「无领导小组」这种正常内容误杀 */
  var AF_EMPTY_RE = /^(未提及|未谈及|未判断|未知情|未采集|未采集到|未填写|未填|不详|不知道|暂无|没有|无|—|-|－|\/|无相关信息)$/;

  var AF_FIELD_BY_KEY = null;
  function afField(key) {
    if (!AF_FIELD_BY_KEY) {
      AF_FIELD_BY_KEY = {};
      PROFILE_FIELDS.forEach(function (f) { AF_FIELD_BY_KEY[f.key] = f; });
    }
    return AF_FIELD_BY_KEY[key] || null;
  }

  function afCleanValue(v, long) {
    var s = String(v === undefined || v === null ? '' : v).replace(/\r/g, '').trim();
    if (!s) return '';
    s = s.replace(/^[\s\u3000:：、,，;；]+/, '').replace(/[\s\u3000;；]+$/, '');
    s = long ? s.replace(/\s*\n+\s*/g, '；').replace(/；{2,}/g, '；')
             : s.replace(/\s*\n+\s*/g, ' ').replace(/[ \t\u3000]{2,}/g, ' ');
    var probe = s.replace(/[\s\u3000]/g, '');
    if (!probe || AF_EMPTY_RE.test(probe)) return '';
    return s;
  }

  function afNormLabel(s) {
    return String(s || '')
      .replace(/[（(][^）)]{0,20}[）)]/g, '')
      .replace(/[\s\u3000:：、,，.。;；·\-—_*]/g, '')
      .replace(/[A-Z]/g, function (c) { return c.toLowerCase(); });
  }

  function afMMDD(d) {
    var s = String(d || '');
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(5, 10).replace('-', '/') : '';
  }

  /* 档案卡标签 → 内部字段。只认固定模板和常见变体，不做模糊匹配，
   * 避免把「家庭情况」这类内容错认成档案字段。 */
  var AF_CARD_LABELS = {
    '学校': 'school', '学校名称': 'school', '院校': 'school',
    '就读学校': 'school', '就读院校': 'school', '所在学校': 'school',
    '专业年级': 'major_grade', '专业及年级': 'major_grade', '专业和年级': 'major_grade',
    '专业与年级': 'major_grade', '年级专业': 'major_grade',
    '专业': 'major', '所学专业': 'major',
    '年级': 'grade',
    '籍贯': 'hometown', '家乡': 'hometown', '老家': 'hometown', '籍贯家乡': 'hometown',
    '高考英语': 'gaokao_english', '高考英语分数': 'gaokao_english',
    '高考英语成绩': 'gaokao_english', '英语高考分数': 'gaokao_english',
    '大学规划': 'college_plan', '大学计划': 'college_plan', '未来规划': 'college_plan',
    '为什么学': 'why_learn', '为什么学英语': 'why_learn', '为什么想学': 'why_learn',
    '为什么想学好英语': 'why_learn', '学英语的原因': 'why_learn',
    '姓名': 'name_cn', '中文名': 'name_cn', '中文姓名': 'name_cn', '名字': 'name_cn',
    '英文名': 'name_en', '英文姓名': 'name_en', 'englishname': 'name_en'
  };

  /* 解析一张录音档案卡。返回 { fields, hit }：
   *   hit    = 认出来的固定标签行数（不管值是不是「未提及」）；
   *   fields = 其中值真实有效的字段。
   *
   * 为什么要分开数：一张标准档案卡如果大半写「未提及」、只有学校填了真实值，
   * 它依然是一张档案卡，那个学校就该被补进信息表。按「有效值条数」判会整张丢掉，
   * 恰好漏掉老师最想自动补的那种情况。
   * 判定门槛仍是 2 个固定标签，防止聊天正文里偶然一句「学校：」被当成档案卡。 */
  function afParseCardBody(body) {
    var fields = {}, hit = 0;
    var src = String(body || '');
    /* 后续跟进卡（第一行以「跟进｜」开头）不是建档卡，里面出现「学校」也只是叙述，
     * 不能当档案字段抓走。整张跳过，返回 hit=0，调用方按「不是档案卡」处理。 */
    if (/^\s*跟进\s*[｜|]/.test(src)) return { fields: fields, hit: 0 };
    src.split(/\r?\n/).forEach(function (ln) {
      var line = String(ln || '').trim();
      if (!line) return;
      if (/^【[^】]{1,12}】$/.test(line)) return;   /* 分组标题 */
      if (/^速览[\s｜|]/.test(line)) return;        /* 速览条不参与补全 */
      var m = line.match(/^([^：:]{1,16})[：:]\s*([\s\S]*)$/);
      if (!m) return;
      var key = AF_CARD_LABELS[afNormLabel(m[1])];
      if (!key) return;
      hit += 1;                                    /* 认出标签就算一条，占位词也算 */
      if (fields[key]) return;                     /* 同一张卡里同字段只取第一条 */
      var v = afCleanValue(m[2], true);
      if (!v) return;                              /* 「未提及 / 不详 / —」不落进 fields */
      fields[key] = v;
    });
    return { fields: fields, hit: hit };
  }

  /* 「小学教育（小教），大一（26 级）」→ { major:'小学教育（小教）', grade:'大一（26 级）' }
   * 只处理常见的「年级」写法；认不出年级就整段当专业，不硬拆。 */
  var AF_GRADE_RE = /(大[一二三四五六七八九]|研[一二三四五六七八九]|博[一二三四五六七八九]|20\d{2}\s*级|\d{2}\s*级|20\d{2}\s*届|\d{2}\s*届)/;

  function afSplitMajorGrade(raw) {
    var s = afCleanValue(raw, false);
    if (!s) return { major: '', grade: '' };
    var m = s.match(AF_GRADE_RE);
    if (!m) return { major: s, grade: '' };

    var grade = m[1];
    var rest = s.slice(m.index + m[0].length);
    var pm = rest.match(/^\s*[（(]([^）)]{0,14})[）)]/);
    if (pm) {                                   /* 大一（26 级）把括号里的届别带上 */
      grade += '（' + pm[1].trim() + '）';
      rest = rest.slice(pm[0].length);
    }
    var major = afCleanValue(
      (s.slice(0, m.index) + ' ' + rest).replace(/[，,、；;\/|]+/g, ' ').replace(/\s{2,}/g, ' '),
      false
    );
    if (/^(专业|年级)$/.test(major)) major = '';
    return { major: major, grade: grade };
  }

  /* 录音卡的「为什么学」和档案的「想学好口语的原因」语义有重叠，但不是同一句话，
   * 所以标 medium，让老师看一眼再决定。 */
  function afPushCandidate(box, key, value, source, confidence, note) {
    var f = afField(key);
    if (!f) return;
    var v = afCleanValue(value, f.kind === 'long');
    if (!v) return;

    /* 短字段内容太长，多半是把一段话塞进来了：降级，提示确认 */
    if (f.kind !== 'long' && v.length > 48) {
      confidence = 'medium';
      note = note || '内容偏长，确认一下';
    }

    var old = box[key];
    if (!old) {
      box[key] = { key: key, label: f.label, value: v, source: source, confidence: confidence, note: note || '', alt: null };
      return;
    }
    /* 已有更可信的来源：保留它，把这次的值挂成「另一处」供对照 */
    if (AF_RANK[confidence] <= AF_RANK[old.confidence]) {
      if (v !== old.value && !old.alt) old.alt = { value: v, source: source };
      return;
    }
    if (v !== old.value) old.alt = { value: old.value, source: old.source };
    box[key] = { key: key, label: f.label, value: v, source: source, confidence: confidence, note: note || '', alt: old.alt || null };
  }

  /* 老师手填的对接表：可信度最高。自动带出的值（来源不是「手填」）不收，
   * 那些本来就是从信息表反推出去的，收进来会绕圈。 */
  function afFromHandoff(ho) {
    var box = {};
    if (!ho || !ho.values || !ho.sources) return box;
    var map = {
      school: ['school', 'high'],
      major: ['major', 'high'],
      grade: ['grade', 'high'],
      english_score: ['gaokao_english', 'high'],
      english_need: ['why_oral', 'medium']
    };
    Object.keys(map).forEach(function (k) {
      if (ho.sources[k] !== '手填') return;
      afPushCandidate(box, map[k][0], ho.values[k], '学生对接表（手填）', map[k][1], '');
    });
    return box;
  }

  /* 录音信息表：新卡优先，单字段回退到旧卡（新卡这次没谈到学校，不代表以前没谈过）。
   * 只有「像档案卡」的记录才参与（认得 2 个以上固定标签）。 */
  function afFromRecords(records) {
    var box = {};
    var list = (records || []).filter(function (r) {
      return (r.type === 'voice' || r.type === 'consult') && r.body;
    }).sort(function (a, b) {
      return String(b.date || '').localeCompare(String(a.date || ''));
    });

    list.forEach(function (r) {
      var p = afParseCardBody(r.body);
      if (p.hit < 2) return;
      var f = p.fields;
      var src = '录音信息表' + (afMMDD(r.date) ? ' ' + afMMDD(r.date) : '');

      if (f.school) afPushCandidate(box, 'school', f.school, src, 'high', '');
      if (f.hometown) afPushCandidate(box, 'hometown', f.hometown, src, 'high', '');
      if (f.gaokao_english) afPushCandidate(box, 'gaokao_english', f.gaokao_english, src, 'high', '');
      if (f.college_plan) afPushCandidate(box, 'college_plan', f.college_plan, src, 'high', '');
      if (f.why_learn) afPushCandidate(box, 'why_oral', f.why_learn, src, 'medium', '录音里说的是「为什么学」，确认一下措辞');
      if (f.major) afPushCandidate(box, 'major', f.major, src, 'high', '');
      if (f.grade) afPushCandidate(box, 'grade', f.grade, src, 'high', '');

      if (f.major_grade) {
        var mg = afSplitMajorGrade(f.major_grade);
        if (mg.major) afPushCandidate(box, 'major', mg.major, src, 'medium', '从「专业年级」拆出来的');
        if (mg.grade) afPushCandidate(box, 'grade', mg.grade, src, 'medium', '从「专业年级」拆出来的');
      }
    });
    return box;
  }

  /* 周自评：只有「下周想改变和突破的点」跟档案的「最想突破的三个点」重叠，
   * 而且一周的目标不等于三个突破点，所以只给参考级、默认不勾。 */
  function afFromWeeklies(weeklies) {
    var box = {};
    var list = (weeklies || []).slice().sort(function (a, b) {
      return (b.week_no || 0) - (a.week_no || 0);
    });
    for (var i = 0; i < list.length; i++) {
      var w = list[i];
      var f = w.fields || {};
      var v = afCleanValue(f.next, true);
      if (v) {
        afPushCandidate(box, 'breakthrough', v, '第 ' + (w.week_no || 1) + ' 周自评', 'low', '这是「下周想突破的点」，不是完整的三点');
        break;
      }
    }
    return box;
  }

  /* 英文名：常见写法「我叫 Lily」「英文名：Lily」「Lily 周自评第一周」。
   * 只认首字母大写的拉丁词，全大写缩写（CET/AI/VIP）不算名字。 */
  var AF_NAME_STOP = { 'CET': 1, 'CET4': 1, 'CET6': 1, 'AI': 1, 'OK': 1, 'VIP': 1, 'PPT': 1, 'APP': 1, 'QQ': 1, 'WEIXIN': 1, 'ENGLISH': 1, 'HELLO': 1 };

  function afLatinName(raw) {
    var s = String(raw || '');
    var m = s.match(/(?:我叫|英文名(?:字)?|English\s*name)\s*[：:是为]?\s*([A-Z][A-Za-z'\-]{1,15}(?:\s+[A-Z][A-Za-z'\-]{1,15})?)/);
    if (!m) return '';
    var name = m[1].replace(/\s+$/, '');
    return AF_NAME_STOP[name.toUpperCase()] ? '' : name;
  }

  function afLatinFromTitle(raw) {
    var s = String(raw || '').split(/\r?\n/)[0] || '';
    var m = s.match(/(?:^|[\s\-_—·（(])([A-Z][A-Za-z'\-]{1,15}(?:\s+[A-Z][A-Za-z'\-]{1,15})?)(?=$|[\s\-_—·）),，:：])/);
    if (!m) return '';
    var name = m[1].replace(/\s+$/, '');
    return AF_NAME_STOP[name.toUpperCase()] ? '' : name;
  }

  function afCnName(raw) {
    var m = String(raw || '').match(/(?:我叫|姓名|中文名|中文姓名|名字)\s*[：:是为]?\s*([\u4e00-\u9fa5·]{2,4})/);
    return m ? m[1] : '';
  }

  /* 名字只补空的；档案卡里写了别人的名字（跟学生对不上）一律不认 */
  function afNames(bundle, box) {
    var s = bundle.student || {};
    var pf = bundle.profile || {};
    var needCn = !afCleanValue(pf.name_cn || s.name, false);
    var needEn = !afCleanValue(pf.name_en || s.enName, false);
    if (!needCn && !needEn) return;

    var recs = (bundle.records || []).slice().sort(function (a, b) {
      return String(b.date || '').localeCompare(String(a.date || ''));
    });

    recs.forEach(function (r) {
      var card = afParseCardBody(r.body);
      var src = '录音信息表' + (afMMDD(r.date) ? ' ' + afMMDD(r.date) : '');
      if (needCn && card.fields.name_cn && !box.name_cn) {
        var cn = card.fields.name_cn;
        if (!s.name || String(s.name).trim() === cn) afPushCandidate(box, 'name_cn', cn, src, 'high', '');
      }
      if (needEn && card.fields.name_en && !box.name_en) {
        afPushCandidate(box, 'name_en', card.fields.name_en, src, 'high', '');
      }
      if (needEn && !box.name_en) {
        var en1 = afLatinName(r.body) || afLatinFromTitle(r.title);
        if (en1) afPushCandidate(box, 'name_en', en1, src + '标题', 'medium', '从正文/标题里的名字认出来的');
      }
      if (needCn && !box.name_cn) {
        var cn1 = afCnName(r.body);
        if (cn1 && (!s.name || String(s.name).trim() === cn1)) {
          afPushCandidate(box, 'name_cn', cn1, src, 'medium', '从正文里的名字认出来的');
        }
      }
    });

    if (needEn && !box.name_en) {
      (bundle.weeklies || []).forEach(function (w) {
        var t = '';
        if (typeof parseWeeklyTitle === 'function') t = (parseWeeklyTitle(w.raw_text || '') || {}).name || '';
        if (!t) return;
        if (/^[A-Za-z][A-Za-z'\-]{1,19}$/.test(t) && !AF_NAME_STOP[t.toUpperCase()]) {
          afPushCandidate(box, 'name_en', t, '周自评标题', 'medium', '从周自评标题里的英文名认出来的');
        }
      });
    }
  }

  /* 把原始资料拼成给 AI 核对用的证据。
   * 只含真实原文，不含任何抽取结果 —— AI 要自己对着原文判断，
   * 不能让它看抽完的结论再点头，那就成了走过场。 */
  function afEvidence(bundle) {
    var parts = [];
    var recs = (bundle.records || []).slice().sort(function (a, b) {
      return String(b.date || '').localeCompare(String(a.date || ''));
    });
    recs.forEach(function (r) {
      if (!r.body) return;
      var tag = r.type === 'voice' ? '录音信息表' : (r.type === 'consult' ? '咨询记录' : '其它记录');
      parts.push('【' + tag + (afMMDD(r.date) ? ' ' + afMMDD(r.date) : '') + '】\n' +
        String(r.body).slice(0, 3000));
    });
    (bundle.weeklies || []).slice().sort(function (a, b) {
      return (b.week_no || 0) - (a.week_no || 0);
    }).forEach(function (w) {
      var t = String(w.raw_text || '').slice(0, 1500);
      if (t) parts.push('【第 ' + (w.week_no || 1) + ' 周自评原文】\n' + t);
    });
    return parts.join('\n\n').slice(0, 12000);
  }

  /* 主入口：传一个学生的全部资料，返回可以补的字段。
   * 不写库、不改 bundle；返回值直接给界面渲染。 */
  function afScanStudent(bundle) {
    bundle = bundle || {};
    var profile = bundle.profile || {};
    var box = {};

    /* 来源优先级：老师手填的对接表 > 录音信息表 > 周自评 */
    var ho = afFromHandoff(bundle.handoff);
    Object.keys(ho).forEach(function (k) { box[k] = ho[k]; });

    var rec = afFromRecords(bundle.records);
    Object.keys(rec).forEach(function (k) {
      var r = rec[k];
      afPushCandidate(box, k, r.value, r.source, r.confidence, r.note);
      if (box[k] && r.alt && !box[k].alt) box[k].alt = r.alt;
    });

    var wk = afFromWeeklies(bundle.weeklies);
    Object.keys(wk).forEach(function (k) { afPushCandidate(box, k, wk[k].value, wk[k].source, wk[k].confidence, wk[k].note); });

    afNames(bundle, box);

    var items = [];
    Object.keys(box).forEach(function (k) {
      var f = afField(k);
      if (!f) return;
      if (f.group === 'sensitive') return;                 /* 心理疾病永不自动补 */
      var cur = afCleanValue(profile[k], f.kind === 'long');
      if (cur) return;                                     /* 已有值，不动 */
      var it = box[k];
      if (!it || !afCleanValue(it.value, f.kind === 'long')) return;
      items.push(it);
    });

    var order = {};
    PROFILE_FIELDS.forEach(function (f, i) { order[f.key] = i; });
    items.sort(function (a, b) { return order[a.key] - order[b.key]; });

    var high = 0, medium = 0, low = 0;
    items.forEach(function (x) {
      if (x.confidence === 'high') high += 1;
      else if (x.confidence === 'medium') medium += 1;
      else low += 1;
    });

    return {
      items: items,
      total: items.length,
      high: high,
      medium: medium,
      low: low,
      direct: high + medium       /* 可以直接补的（不含参考级） */
    };
  }
