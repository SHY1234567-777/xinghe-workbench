  /* ================= 学生交接 · 共享目录与交接单（2026-11-28） =================
   * 三张云表：teacher_directory / class_directory / student_handoffs。
   * 不写死任何老师名字或 uid：每个登录账号自己注册目录，
   * 交接选择器只从目录读数据。这个文件在 12-api.js 之前拼接，
   * 下面的 ho* 函数与 12-api.js 在同一个 IIFE 作用域里。 */
  var HO_ORG = 'xinghe';
  var HO_T_TEACHER = 'teacher_directory';
  var HO_T_CLASS = 'class_directory';
  var HO_T_HANDOFF = 'student_handoffs';
  var hoApplying = false;
  var hoSyncTimer = null;

  /* 班级/姓名/校区改完后合并一次目录同步，避免每敲一下都写云端 */
  function hoSyncSoon() {
    if (hoSyncTimer) clearTimeout(hoSyncTimer);
    hoSyncTimer = setTimeout(function () {
      hoSyncTimer = null;
      hoSyncDirectory().catch(function () {});
    }, 800);
  }

  async function hoSession() {
    if (!initCloud()) return null;
    return await cloudSession();
  }

  async function hoUid() {
    var s = await hoSession();
    return (s && s.user && String(s.user.id || '')) || '';
  }

  /* 登录自注册：老师本人写自己的目录行，班级全量 upsert。
   * 已删除的班不删除目录行，只置 active=false，保留历史可追溯。 */
  async function hoSyncDirectory() {
    var s = await hoSession();
    if (!s || !s.user) return { ok: false, error: '还没登录' };
    var uid = String(s.user.id || '');
    if (!uid) return { ok: false, error: '读不到账号身份' };
    ensure();

    var name = String((db.settings && db.settings.teacherName) || s.user.name || '').trim().slice(0, 30) || '老师';
    var campus = String((db.settings && db.settings.campus) || '');
    var at = new Date().toISOString();

    var r = await cloud.database.from(HO_T_TEACHER).upsert({
      /* id 必须稳定：没有它，后端每次 upsert 都会新建一行，
       * 老师目录越攒越多，交接弹层里一个人会重复几十次。 */
      id: 'teacher:' + uid,
      uid: uid, org_id: HO_ORG, teacher_name: name,
      campus: campus, active: true, updated_at: at
    });
    if (r.error) return { ok: false, error: r.error.message || '老师目录没写上去' };

    var ids = [], failed = 0;
    for (var ci = 0; ci < (db.classes || []).length; ci++) {
      var c = db.classes[ci];
      ids.push(String(c.id || ''));
      var cr = await cloud.database.from(HO_T_CLASS).upsert({
        id: 'class:' + uid + ':' + String(c.id || ''),
        org_id: HO_ORG,
        teacher_uid: uid,
        class_id: String(c.id || ''),
        class_name: String(c.name || '').slice(0, 60),
        campus: campus,
        level: String(c.level || ''),
        closed: !!c.closed,
        active: true,
        updated_at: at
      });
      if (cr.error) failed += 1;
    }

    var old = (db.settings && Array.isArray(db.settings.dirClassIds)) ? db.settings.dirClassIds : [];
    for (var i = 0; i < old.length; i++) {
      if (ids.indexOf(old[i]) < 0) {
        await cloud.database.from(HO_T_CLASS)
          .update({ active: false, updated_at: at })
          .eq('teacher_uid', uid).eq('class_id', old[i]);
      }
    }
    db.settings.dirClassIds = ids;
    save();
    return { ok: true, uid: uid, name: name, classes: ids.length, failed: failed };
  }

  /* 目录表在 2026-12-07 之前没写稳定 id，同一个 uid / class_id 被同步了几十次。
   * 后端已改成稳定 id，但旧脏行还在；这里按业务主键去重、保留最新一条，
   * 免得交接弹层里一个老师出现十几遍。 */
  function hoDedupeBy(rows, keyOf) {
    var byKey = {};
    (rows || []).forEach(function (x) {
      var k = keyOf(x);
      if (!k) return;
      var at = String(x.updated_at || '');
      var old = byKey[k];
      if (!old || at >= String(old.updated_at || '')) byKey[k] = x;
    });
    return Object.keys(byKey).map(function (k) { return byKey[k]; });
  }

  async function hoListTeachers(campus) {
    if (!initCloud()) return { ok: false, error: '云服务没连上' };
    var r = await cloud.database.from(HO_T_TEACHER)
      .select('id, uid, teacher_name, campus, active, updated_at')
      .eq('active', true).order('teacher_name');
    if (r.error) return { ok: false, error: r.error.message || '老师目录读不到' };
    var list = hoDedupeBy(r.data || [], function (x) { return String(x.uid || ''); })
      .filter(function (x) {
        var n = String(x.teacher_name || '').trim();
        /* 名字是空的、或者只有数字（测试账号留下的 "1"）都不给选 */
        return !!String(x.uid || '').trim() && !!n && !/^\d+$/.test(n);
      });
    var c = String(campus || '').trim();
    if (c) list = list.filter(function (x) { return String(x.campus || '') === c; });
    list.sort(function (a, b) {
      return String(a.teacher_name || '').localeCompare(String(b.teacher_name || ''));
    });
    return { ok: true, items: list.map(function (x) {
      return { uid: x.uid, name: String(x.teacher_name || ''), campus: String(x.campus || '') };
    }) };
  }

  async function hoListClasses(teacherUid) {
    if (!teacherUid) return { ok: false, error: '请先选老师' };
    if (!initCloud()) return { ok: false, error: '云服务没连上' };
    var r = await cloud.database.from(HO_T_CLASS)
      .select('id, teacher_uid, class_id, class_name, campus, level, closed, active, updated_at')
      .eq('teacher_uid', teacherUid).eq('active', true).order('class_name');
    if (r.error) return { ok: false, error: r.error.message || '班级目录读不到' };
    var list = hoDedupeBy(r.data || [], function (x) { return String(x.class_id || ''); });
    list.sort(function (a, b) {
      return String(a.class_name || '').localeCompare(String(b.class_name || ''));
    });
    return { ok: true, items: list.map(function (x) {
      return {
        teacherUid: x.teacher_uid, id: x.class_id, name: String(x.class_name || ''),
        campus: String(x.campus || ''), level: String(x.level || ''), closed: !!x.closed
      };
    }) };
  }

  /* 交接包：转交那一刻的快照。handoff 存"手填优先"的解析值，
   * 跟来源老师界面上看到的一致。 */
  function hoPayload(studentId, at) {
    var st = (db.students || []).filter(function (x) { return x.id === studentId; })[0];
    if (!st) return null;
    var pf = (db.profiles || {})[studentId] || {};
    var hv = null;
    try { hv = (typeof buildHandoff === 'function') ? buildHandoff(studentId).values : null; } catch (e) { hv = null; }
    return {
      student: {
        name: String(st.name || ''),
        en_name: String(st.en_name || ''),
        initial_status: st.initial_status,
        current_status: st.current_status,
        enroll_level: String(st.enroll_level || ''),
        enroll_levels: levelsOfStudent(st),
        consult3_statuses: consult3Of(st),
        star3_prepaid: star3Prepaid(st, { level: 'star' + (classStarOf(st) + 1) }),
        source_level: 'star' + (classStarOf(st) + 1),
        promoted_term: st.promoted_term || '', promoted_at: st.promoted_at || '',
        market_joint: !!st.market_joint,
        maker: !!st.maker,
        growth_confirmed: !!st.growth_confirmed
      },
      profile: JSON.parse(JSON.stringify(pf)),
      handoff: JSON.parse(JSON.stringify(hv || {})),
      transferred_at: at || todayStr()
    };
  }

  /* 把一条交接单写进本账号。只动本地 db，云端状态由调用方回写。
   * 抽出来是为了能在 Node 里离线测试接收逻辑。 */
  function hoApplyLocal(row) {
    ensure();
    var tid = String((row && row.transfer_id) || '');
    if (!tid) return { ok: false, error: '交接单没有编号' };
    db.appliedHandoffs = db.appliedHandoffs || [];
    if (db.appliedHandoffs.indexOf(tid) >= 0) return { ok: true, duplicate: true, name: '' };

    var cls = (db.classes || []).filter(function (c) { return c.id === row.to_class_id; })[0];
    if (!cls) return { ok: false, error: '目标班不存在' };

    var p = row.payload || {};
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { p = {}; } }
    var src = p.student || {};
    var n = 1, sid;
    do { sid = cls.id + '-s' + pad(n); n += 1; }
    while (db.students.some(function (x) { return x.id === sid; }));

    var cur = isStageId(src.current_status) ? +src.current_status : 9;
    var init = isStageId(src.initial_status) ? +src.initial_status : cur;
    var stu = {
      id: sid,
      name: String(src.name || '未命名').slice(0, 20),
      en_name: String(src.en_name || '').trim(),
      class_id: cls.id,
      revenue_class_id: cls.id,
      revenue_teacher_id: String(row.to_uid || ''),
      enroll_level: String(src.enroll_level || '星一'),
      initial_status: cur,
      current_status: cur,
      market_joint: !!src.market_joint,
      maker: !!src.maker,
      growth_confirmed: !!src.growth_confirmed,
      status_updated_at: todayStr(),
      note: '',
      new2_status: 'none',
      new2_star: '',
      new2_teacher: '',
      created_at: todayStr(),
      transfer_id: tid,
      from_teacher: String(row.from_teacher || ''),
      transferred_in: true
    };
    stu.enroll_levels = Array.isArray(src.enroll_levels) ? src.enroll_levels.slice() : levelsFromLegacyLabel(src.enroll_level);
    if (Array.isArray(src.consult3_statuses)) stu.consult3_statuses = src.consult3_statuses.slice();
    stu.promoted_term = src.promoted_term || ''; stu.promoted_at = src.promoted_at || '';
    if (typeof src.star3_prepaid === 'boolean') stu.star3_prepaid = src.star3_prepaid;
    enterPromotionClass(stu, { level: src.source_level || 'star1' }, cls);
    db.students.push(stu);
    db.profiles = db.profiles || {};
    db.handoffs = db.handoffs || {};
    db.profiles[sid] = p.profile || {};
    db.handoffs[sid] = p.handoff || {};
    db.appliedHandoffs.push(tid);
    recalcClass(cls.id);
    save();
    return { ok: true, duplicate: false, student: stu, name: stu.name };
  }

  async function hoInsertHandoff(row) {
    /* from_uid 不传：数据库用 DEFAULT auth.uid() 填，并拒绝伪造 */
    var r = await cloud.database.from(HO_T_HANDOFF).insert(row).select('id, transfer_id, status');
    if (r.error) return { ok: false, error: r.error.message || '交接单没写上去' };
    return { ok: true, row: (r.data && r.data[0]) || null };
  }

  async function hoPendingHandoffs(uid) {
    var r = await cloud.database.from(HO_T_HANDOFF)
      .select('*').eq('to_uid', uid).eq('status', 'pending').order('created_at');
    if (r.error) return { ok: false, error: r.error.message || '待接收列表读不到' };
    return { ok: true, items: r.data || [] };
  }

  async function hoMarkApplied(id, uid) {
    var r = await cloud.database.from(HO_T_HANDOFF)
      .update({ status: 'applied', applied_at: new Date().toISOString(), applied_by: uid })
      .eq('id', id).eq('to_uid', uid).select('id');
    if (r.error) return { ok: false, error: r.error.message || '状态没更新' };
    if (!r.data || !r.data.length) return { ok: false, error: '没有权限更新这条交接单' };
    return { ok: true };
  }

  /* ---------- 校区候选：全员可读，只有管理员能增删（2026-11-28） ----------
   * 管理员名单放 admin_registry（前端只读，写入只能由主账号在云端做）。
   * 校区候选放 campus_options，删除用 active=false，不加回就不会再出现。 */
  var HO_T_ADMIN = 'admin_registry';
  var HO_T_CAMPUS = 'campus_options';

  async function hoIsAdmin() {
    /* 新部署认后端 role：loadIdentity 把 /api/session 的 is_admin 写进 window.__TG_USER。
     * 旧云端 admin_registry 只在拿不到身份时兜底（本地 edge 部署仍走这条）。 */
    if (window.__TG_USER && typeof window.__TG_USER.is_admin === 'boolean') {
      return !!window.__TG_USER.is_admin;
    }
    var uid = await hoUid();
    if (!uid || !initCloud()) return false;
    var r = await cloud.database.from(HO_T_ADMIN)
      .select('uid').eq('org_id', HO_ORG).eq('uid', uid);
    if (r.error) return false;
    return (r.data || []).length > 0;
  }

  async function hoListCampuses() {
    if (!initCloud()) return { ok: false, error: '云服务没连上' };
    var r = await cloud.database.from(HO_T_CAMPUS)
      .select('name, sort_order, active')
      .eq('org_id', HO_ORG).eq('active', true);
    if (r.error) return { ok: false, error: r.error.message || '校区列表没读到' };
    var rows = (r.data || []).slice().sort(function (a, b) {
      var d = (+a.sort_order || 0) - (+b.sort_order || 0);
      return d ? d : String(a.name || '').localeCompare(String(b.name || ''));
    });
    var items = [];
    rows.forEach(function (x) {
      var n = String(x.name || '').trim();
      if (n && items.indexOf(n) < 0) items.push(n);
    });
    /* 空就返回空。以前这里会退回内置常量 CAMPUSES，
     * 结果管理员把候选删光后界面又冒出「武汉校区 / 观时行」，
     * 看着像「删了没生效」（2026-11-30 修）。 */
    return { ok: true, items: items };
  }

  async function hoAddCampus(name) {
    if (!await hoIsAdmin()) return { ok: false, error: '只有管理员老师能改校区列表' };
    var n = String(name || '').trim().slice(0, 40);
    if (!n) return { ok: false, error: '先写校区名' };
    var at = new Date().toISOString();
    /* 先看有没有同名的旧行（之前删过、或重复加过）。
     * 有就直接改成 active 并复用那一条，避免每加一次就多一行脏数据。 */
    var found = await cloud.database.from(HO_T_CAMPUS)
      .select('id, name, active').eq('org_id', HO_ORG).eq('name', n);
    if (found.error) return { ok: false, error: found.error.message || '没读到候选表' };
    var exist = (found.data || [])[0];
    if (exist && exist.id) {
      var up = await cloud.database.from(HO_T_CAMPUS)
        .update({ active: true, updated_at: at }).eq('id', exist.id);
      if (up.error) return { ok: false, error: up.error.message || '没加上，重试一次' };
      return { ok: true, name: n };
    }
    var r = await cloud.database.from(HO_T_CAMPUS).upsert({
      id: 'campus:' + HO_ORG + ':' + n,
      org_id: HO_ORG, name: n, sort_order: Date.now() % 1000000,
      active: true, updated_at: at
    });
    if (r.error) return { ok: false, error: r.error.message || '没加上，重试一次' };
    return { ok: true, name: n };
  }

  async function hoRemoveCampus(name) {
    if (!await hoIsAdmin()) return { ok: false, error: '只有管理员老师能改校区列表' };
    var n = String(name || '').trim().slice(0, 40);
    if (!n) return { ok: false, error: '校区名是空的' };
    var r = await cloud.database.from(HO_T_CAMPUS)
      .update({ active: false, updated_at: new Date().toISOString() })
      .eq('org_id', HO_ORG).eq('name', n);
    if (r.error) return { ok: false, error: r.error.message || '没删掉，重试一次' };
    /* 一行都没改到，说明表里根本没这条（或被权限挡住），必须报错而不是假装成功 */
    if (Array.isArray(r.data) && !r.data.length) {
      return { ok: false, error: '候选表里没有「' + n + '」，它没被真正删掉' };
    }
    return { ok: true, name: n };
  }
