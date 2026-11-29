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
