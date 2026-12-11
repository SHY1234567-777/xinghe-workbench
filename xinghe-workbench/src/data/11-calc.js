  /* ================= 计算 ================= */

  /* 按截止日重放状态日志，得到某人当时的真实状态。
   * 这是首页月份筛选能成立的前提：没有快照表，只能从追加日志倒推。 */
  /* 阶段：initial_status + 日志回放。只认 dim='stage' 的日志，
   * 标记变更（dim=market_joint / maker）不参与阶段回放。 */
  function statusAt(student, logsByStudent, cutoff) {
    var list = logsByStudent[student.id];
    if (!list || !list.length) return stageIdOf(student.initial_status);
    var st = student.initial_status;
    for (var i = 0; i < list.length; i++) {
      if (list[i].changed_at > cutoff) break;
      if ((list[i].dim || 'stage') !== 'stage') continue;
      st = list[i].to_status;
    }
    return stageIdOf(st);
  }

  /* 标记：只关心现在是什么，不做历史回放（升学率等统计只算当前）
   * 改标记照样写一条 dim 日志，时间线能看见。 */
  function flagsOf(student) {
    var out = {};
    FLAGS.forEach(function (f) { out[f.key] = !!student[f.key]; });
    return out;
  }

  /* 学生「信息最后变更日」：档案修改 / 状态变更 / 跟进保存 / 沟通记录 / 建档，取最晚的一天。
   * 这是「N 天没变更」的唯一口径 —— 跟进看板、提醒中心、周报都走它，
   * 否则看板说 20 天、提醒中心说 15 天，老师不知道该信谁。
   * 刻意不含作业 / 课堂展示 / 上课记录：这三类天天在录，
   * 算进来这条提示几乎永远不触发，功能等于废掉。 */
  function infoChangedAt(s, fu) {
    if (!s) return '';
    var f = fu || (db.followups || []).filter(function (x) { return x.student_id === s.id; })[0] || {};
    var cands = [
      (db.profileTouchedAt || {})[s.id] || '',
      s.status_updated_at || '',
      f.updated_at || '',
      s.created_at || ''
    ];
    (f.logs || []).forEach(function (l) { if (l && l.date) cands.push(l.date); });
    var best = '';
    cands.forEach(function (x) {
      var d = String(x || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
      if (d > best) best = d;
    });
    return best;
  }

  /* 已结课班级集合：{ classId: true }。
   * 循环里反复 filter 太浪费，统一在这里建一次表。 */
  function closedClassSet() {
    var out = {};
    (db.classes || []).forEach(function (c) { if (c.closed) out[c.id] = true; });
    return out;
  }

  /* 班级所属学期：认新标签和旧有效标签；旧占位值（如 t1）按开班日期回退。
   * 旧开关仍用于识别历史上明确移出学期的班；none 是明确排除标记。 */
  function classTermOf(cls) {
    var tag = String((cls && cls.term_id) || '').trim();
    if (tag === 'none') return 'none';
    if (/^\d{4}(春|秋)$/.test(String(tag || ''))) return String(tag);
    var oldTag = String((cls && cls.term) || '').trim();
    if (oldTag === 'none') return 'none';
    if (/^\d{4}(春|秋)$/.test(oldTag)) return oldTag;
    if (cls && cls.in_term === false) return 'none';
    return termOf(cls && cls.open_date) || termOf(cls && cls.start_date) || '';
  }

  /* 一条日志 → 人话。阶段日志显示状态名，标记日志显示「市场连报 否 → 是」。 */
  function logText(l) {
    var dim = l.dim || 'stage';
    /* 结课去向：日志里带了人话文案（from_text / to_text），直接回放。
     * 不抢在通用分支前面的话，会被当成标记渲染成「new2 否 → 是」。 */
    if (dim === 'new2') {
      return {
        dim: 'new2',
        from: l.from_text || '未开班',
        to: l.to_text || '未开班',
        at: l.changed_at
      };
    }
    if (dim !== 'stage') {
      var f = null;
      for (var i = 0; i < FLAGS.length; i++) if (FLAGS[i].key === dim) f = FLAGS[i];
      var nm = f ? f.name : (dim === 'star3_prepaid' ? '星一已提前报星三' : dim);
      return {
        dim: dim,
        from: nm + ' ' + (l.from_status ? '是' : '否'),
        to: (l.to_status ? '是' : '否'),
        at: l.changed_at
      };
    }
    return {
      dim: 'stage',
      from: l.from_consult3 && l.from_consult3.length ? '三咨·' + l.from_consult3.join('、') : stageOf(l.from_status).name,
      to: l.to_consult3 && l.to_consult3.length ? '三咨·' + l.to_consult3.join('、') : stageOf(l.to_status).name,
      at: l.changed_at
    };
  }

  function groupLogs() {
    ensure();
    var map = {};
    var order = {};
    db.status_logs.forEach(function (l, index) {
      order[l.id] = index;
      (map[l.student_id] || (map[l.student_id] = [])).push(l);
    });
    Object.keys(map).forEach(function (k) {
      map[k].sort(function (a, b) {
        if (a.changed_at !== b.changed_at) return a.changed_at < b.changed_at ? -1 : 1;
        return (order[a.id] || 0) - (order[b.id] || 0);
      });
    });
    return map;
  }

  /* 转出快照只在原记录已离开业绩班时补计，跨老师交接原班保留的人不重复计数。 */
  function promotionRecords(cls, students, cutoff) {
    var rows = [], seen = {};
    (students || []).forEach(function (s) {
      if ((s.revenue_class_id || s.class_id) !== cls.id) return;
      rows.push(s); seen[s.id] = true;
    });
    (cls.transfers_out || []).forEach(function (t) {
      if (seen[t.studentId] || (t.at && cutoff && t.at > cutoff)) return;
      seen[t.studentId] = true;
      var copy = Object.assign({}, t, { id: t.studentId, current_status: t.status, initial_status: t.status, snapshot: true });
      if (+t.status === 1) copy.market_joint = true;
      rows.push(copy);
    });
    return rows;
  }
  function promotionAt(s, cls, logsByStudent, cutoff) {
    var copy = Object.assign({}, s);
    if (!s.snapshot) {
      copy.current_status = statusAt(s, logsByStudent, cutoff);
      var studentLogs = logsByStudent[s.id] || [];
      var prepaidLogs = studentLogs.filter(function (l) { return l.dim === 'star3_prepaid'; });
      var prepaidAtCutoff = prepaidLogs.filter(function (l) { return l.changed_at <= cutoff; });
      if (prepaidAtCutoff.length) copy.star3_prepaid = !!prepaidAtCutoff[prepaidAtCutoff.length - 1].to_status;
      else if (prepaidLogs.length) delete copy.star3_prepaid;
      var relevant = studentLogs.filter(function (l) { return (l.dim || 'stage') === 'stage'; });
      var past = relevant.filter(function (l) { return l.changed_at <= cutoff; });
      if (relevant.some(function (l) { return l.changed_at > cutoff; })) {
        var last = past[past.length - 1], first = relevant[0];
        var choices = last ? last.to_consult3 : first && first.from_consult3;
        if (Array.isArray(choices)) copy.consult3_statuses = choices;
        else delete copy.consult3_statuses;
      }
    }
    return promotionOutcome(copy, cls);
  }
  function promotionDateAt(s, cls, logsByStudent, cutoff) {
    var logs = (logsByStudent[s.id] || []).filter(function (l) {
      return (l.dim || 'stage') === 'stage' && l.changed_at <= cutoff;
    });
    var copy = Object.assign({}, s), earnedAt = '', wasEnrolled = false;
    if (logs.length) {
      var first = logs[0];
      copy.current_status = first.from_status;
      if (Array.isArray(first.from_consult3)) copy.consult3_statuses = first.from_consult3;
      wasEnrolled = promotionOutcome(copy, cls).enrolled;
      logs.forEach(function (log) {
        copy.current_status = log.to_status;
        if (Array.isArray(log.to_consult3)) copy.consult3_statuses = log.to_consult3;
        var nowEnrolled = promotionOutcome(copy, cls).enrolled;
        if (nowEnrolled && !wasEnrolled) earnedAt = log.changed_at;
        wasEnrolled = nowEnrolled;
      });
    }
    if (earnedAt) return earnedAt;
    var corrections = (logsByStudent[s.id] || []).filter(function (log) {
      return log.dim === 'star3_prepaid' && !log.to_status && log.changed_at <= cutoff;
    });
    if (corrections.length) return corrections[corrections.length - 1].changed_at;
    return s.promoted_at || (s.snapshot ? s.at : '') || '';
  }
  function metricsOf(cls, logsByStudent, cutoff) {
    ensure();
    var level = promotionLevel(cls), c = cutoff || todayStr();
    var rows = promotionRecords(cls, db.students, c);
    var m = { id: cls.id, name: cls.name, note: cls.note, level: 'star' + (level + 1), promotionLevel: 'star' + (level + 1),
      total: cls.total_students || 0, den: cls.effective_count || 0, eligible: level !== 2,
      marketJoint: 0, maker: 0, enrolled: 0, single: 0, joint: 0, prepaid: 0,
      refund: 0, postpone: 0, incomplete: 0, crossBorderEnrolled: 0, transferredOut: 0 };
    rows.forEach(function (s) {
      var result = promotionAt(s, cls, logsByStudent, c);
      var st = s.snapshot ? +s.current_status : statusAt(s, logsByStudent, c);
      if (s.market_joint) m.marketJoint++;
      if (s.maker) m.maker++;
      if (st === 11) m.refund++;
      if (st === 12) m.postpone++;
      if (result.prepaid && !s.market_joint) m.prepaid++;
      if (result.incomplete) m.incomplete++;
      if (!result.enrolled) return;
      m.enrolled++; m[result.kind]++;
      if (s.snapshot) m.transferredOut++;
      else if (s.class_id !== cls.id) m.crossBorderEnrolled++;
    });
    m.den = level === 2 ? 0 : Math.max(0, m.den - m.prepaid);
    m.unenrolled = Math.max(0, m.den - m.enrolled);
    m.rate = m.eligible && m.den ? m.enrolled / m.den : null;
    m.singleRate = m.eligible && m.den ? m.single / m.den : null;
    m.jointRate = level === 0 && m.den ? m.joint / m.den : null;
    m.refundRate = m.den ? m.refund / m.den : null;
    return m;
  }

  /* 学期分母按班归期，分子按本级升学时间归期；星三不参与任何升学分子分母。 */
  function termMetricsOf(classes, students, cutoff) {
    ensure();
    var c = cutoff || todayStr(), out = {}, logsByStudent = groupLogs();
    function bucket(tag) {
      if (!out[tag]) out[tag] = { den: 0, enrolled: 0, single: 0, joint: 0, refund: 0, postpone: 0, classes: 0,
        star1Den: 0, star1Single: 0, star1Joint: 0, star2Den: 0, star2Single: 0, prepaid: 0 };
      return out[tag];
    }
    classes.forEach(function (cls) {
      var level = promotionLevel(cls);
      if (level === 2) return;
      var classTag = classTermOf(cls), m = metricsOf(cls, logsByStudent, c);
      if (classTag && classTag !== 'none') {
        var b = bucket(classTag);
        b.den += m.den; b.classes++; b.refund += m.refund; b.postpone += m.postpone; b.prepaid += m.prepaid;
        b[level === 0 ? 'star1Den' : 'star2Den'] += m.den;
      }
      promotionRecords(cls, students, c).forEach(function (s) {
        var result = promotionAt(s, cls, logsByStudent, c);
        if (!result.enrolled) return;
        var tag = String(s.promoted_term || '').trim();
        if (!termRange(tag)) tag = '';
        if (!tag && s.promoted_at) tag = termOf(s.promoted_at);
        if (!tag) {
          var logs = (logsByStudent[s.id] || []).slice().reverse();
          for (var i = 0; i < logs.length; i++) {
            var l = logs[i];
            if (l.changed_at > c || (l.dim || 'stage') !== 'stage') continue;
            if (+l.to_status === 2 || +l.to_status === 3) { tag = termOf(l.changed_at); break; }
          }
        }
        if (!tag && s.snapshot) tag = termOf(s.at);
        if (!tag) return;
        var b = bucket(tag);
        b.enrolled++; b[result.kind]++;
        b[level === 0 ? (result.kind === 'joint' ? 'star1Joint' : 'star1Single') : 'star2Single']++;
      });
    });
    return Object.keys(out).map(function (tag) {
      var m = out[tag], rng = termRange(tag);
      return Object.assign(m, { term: tag, start: rng ? rng.start : '', end: rng ? rng.end : '', rate: m.den ? m.enrolled / m.den : 0 });
    }).sort(function (a, b) { return a.start.localeCompare(b.start); });
  }

  /* 月度只筛选当月新增升学，分母按截至月末已开班级的应升基数计算。
   * 累计榜每个班级的分母只加一次，避免按月累加重复计算。 */
  function promotionMetricsOf(classes, students, period, month, cutoff) {
    ensure();
    var end = period === 'month' ? monthEndDate(month) : (cutoff || todayStr());
    if (period === 'month' && end && end > todayStr()) end = todayStr();
    if (!end) end = cutoff || todayStr();
    var logsByStudent = groupLogs();
    var out = { period: period === 'month' ? 'month' : 'total', month: period === 'month' ? month : '',
      classes: [], den: 0, enrolled: 0, single: 0, joint: 0, prepaid: 0, undated: 0, refund: 0, postpone: 0,
      star1Den: 0, star1Single: 0, star1Joint: 0, star2Den: 0, star2Single: 0 };
    (classes || []).forEach(function (cls) {
      var opened = String(cls.open_date || cls.start_date || '').slice(0, 10);
      if (opened && opened > end) return;
      var m = metricsOf(cls, logsByStudent, end);
      if (m.level === 'star3') return;
      var row = Object.assign({}, m, { enrolled: 0, single: 0, joint: 0, undated: 0, rate: null });
      promotionRecords(cls, students, end).forEach(function (s) {
        var result = promotionAt(s, cls, logsByStudent, end);
        if (!result.enrolled) return;
        var promoted = promotionDateAt(s, cls, logsByStudent, end);
        if (!promoted) {
          row.undated++;
          if (period === 'month') return;
        }
        if (period === 'month' && promoted.slice(0, 7) !== month) return;
        if (promoted && promoted > end) return;
        row.enrolled++;
        row[result.kind]++;
      });
      row.rate = row.den ? row.enrolled / row.den : null;
      out.classes.push(row);
      out.den += row.den; out.enrolled += row.enrolled;
      out.single += row.single; out.joint += row.joint; out.prepaid += row.prepaid; out.undated += row.undated;
      out.refund += row.refund || 0; out.postpone += row.postpone || 0;
      if (row.level === 'star1') {
        out.star1Den += row.den; out.star1Single += row.single; out.star1Joint += row.joint;
      } else if (row.level === 'star2') {
        out.star2Den += row.den; out.star2Single += row.single;
      }
    });
    out.rate = out.den ? out.enrolled / out.den : null;
    return out;
  }

  function monthEndDate(month) {
    var match = String(month || '').match(/^(\d{4})-(\d{2})$/);
    if (!match || +match[2] < 1 || +match[2] > 12) return '';
    var d = new Date(Date.UTC(+match[1], +match[2], 0));
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
