  /* ================= 计算 ================= */

  /* 按截止日重放状态日志，得到某人当时的真实状态。
   * 这是首页月份筛选能成立的前提：没有快照表，只能从追加日志倒推。 */
  function statusAt(student, logsByStudent, cutoff) {
    var list = logsByStudent[student.id];
    if (!list || !list.length) return student.initial_status;
    var st = student.initial_status;
    for (var i = 0; i < list.length; i++) {
      if (list[i].changed_at > cutoff) break;
      st = list[i].to_status;
    }
    return st;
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
   * refund / postpone / marketJoint 按 class_id 统计（人确实在这个班）。 */
  function metricsOf(cls, logsByStudent, cutoff) {
    ensure();
    var m = {
      id: cls.id, name: cls.name, note: cls.note,
      total: cls.total_students,
      den: cls.effective_count,
      marketJoint: 0, enrolled: 0, single: 0, joint: 0,
      refund: 0, postpone: 0, crossBorderEnrolled: 0
    };
    db.students.forEach(function (s) {
      var st = statusAt(s, logsByStudent, cutoff);
      var info = STATUS_BY_ID[st];
      if (s.revenue_class_id === cls.id && info.enrolled) {
        m.enrolled += 1;
        if (st === 3) m.single += 1;
        if (st === 2) m.joint += 1;
        if (s.class_id !== cls.id) m.crossBorderEnrolled += 1;
      }
      if (s.class_id === cls.id) {
        if (st === 1) m.marketJoint += 1;
        if (st === 11) m.refund += 1;
        if (st === 12) m.postpone += 1;
      }
    });
    /* 转出去的人（整班升学）：他们的报名算本班的成绩 */
    (cls.transfers_out || []).forEach(function (t) {
      if (t.at && cutoff && t.at > cutoff) return;
      if (t.status === 1) { m.marketJoint += 1; return; }
      var info2 = STATUS_BY_ID[t.status];
      if (!info2 || !info2.enrolled) return;
      m.enrolled += 1;
      if (t.status === 3) m.single += 1;
      if (t.status === 2) m.joint += 1;
      m.transferredOut = (m.transferredOut || 0) + 1;
    });
    m.transferredOut = m.transferredOut || 0;
    m.rate = m.den ? m.enrolled / m.den : 0;
    m.refundRate = m.den ? m.refund / m.den : 0;
    return m;
  }
