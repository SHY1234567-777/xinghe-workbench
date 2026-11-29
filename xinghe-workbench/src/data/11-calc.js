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
      var nm = f ? f.name : dim;
      return {
        dim: dim,
        from: nm + ' ' + (l.from_status ? '是' : '否'),
        to: (l.to_status ? '是' : '否'),
        at: l.changed_at
      };
    }
    return {
      dim: 'stage',
      from: stageOf(l.from_status).name,
      to: stageOf(l.to_status).name,
      at: l.changed_at
    };
  }

  function groupLogs() {
    ensure();
    var map = {};
    db.status_logs.forEach(function (l) {
      (map[l.student_id] || (map[l.student_id] = [])).push(l);
    });
    Object.keys(map).forEach(function (k) {
      map[k].sort(function (a, b) { return a.changed_at < b.changed_at ? -1 : 1; });
    });
    return map;
  }

  /* 单班指标。
   * den 用锁定的 effective_count，绝不重算。
   * enrolled / single / joint 按 revenue_class_id 统计（业绩归属）。
   * 退款 / 延期 / 市场连报 / 创客 按 class_id 统计（人确实在这个班）。 */
  function metricsOf(cls, logsByStudent, cutoff) {
    ensure();
    var m = {
      id: cls.id, name: cls.name, note: cls.note,
      total: cls.total_students,
      den: cls.effective_count,
      marketJoint: 0, maker: 0, enrolled: 0, single: 0, joint: 0,
      refund: 0, postpone: 0, crossBorderEnrolled: 0
    };
    db.students.forEach(function (s) {
      var st = statusAt(s, logsByStudent, cutoff);
      var info = STATUS_BY_ID[st];
      var fl = flagsOf(s);
      if (s.revenue_class_id === cls.id && info.enrolled) {
        m.enrolled += 1;
        if (st === 3) m.single += 1;
        if (st === 2) m.joint += 1;
        if (s.class_id !== cls.id) m.crossBorderEnrolled += 1;
      }
      if (s.class_id === cls.id) {
        if (fl.market_joint) m.marketJoint += 1;
        if (fl.maker) m.maker += 1;
        if (st === 11) m.refund += 1;
        if (st === 12) m.postpone += 1;
      }
    });
    /* 转出去的人（整班升学）：他们的报名算本班的成绩 */
    (cls.transfers_out || []).forEach(function (t) {
      if (t.at && cutoff && t.at > cutoff) return;
      var tStage = stageIdOf(t.status);
      var info2 = STATUS_BY_ID[tStage];
      /* 老快照里市场连报是 status=1，新快照写 market_joint:true */
      if (t.market_joint || +t.status === 1) { m.marketJoint += 1; return; }
      if (!info2 || !info2.enrolled) return;
      m.enrolled += 1;
      if (tStage === 3) m.single += 1;
      if (tStage === 2) m.joint += 1;
      m.transferredOut = (m.transferredOut || 0) + 1;
    });
    m.transferredOut = m.transferredOut || 0;
    m.rate = m.den ? m.enrolled / m.den : 0;
    m.refundRate = m.den ? m.refund / m.den : 0;
    return m;
  }

