  /* ================= 云端：真正的存储 =================
   * 数据写到云数据库，按登录账号隔离 —— 换电脑、清缓存、换浏览器都能拿回来。
   * 浏览器本地只留一份缓存：断网时照样能看，联网后自动同步。 */

  var PUBLIC_CONFIG = {
    endpoint: 'https://xinghe-workbench-20448.app.workbuddy.host',
    oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
    publishableKey: 'wbpk_7xslw7KdLVcVm637NSs99b_DbjzLJsdRe6dSZeNCNovjjyEkXYXZ1fA'
  };
  var CLOUD_TABLE = 'workbench_data';

  var cloud = null;
  var cloudState = { signedIn: false, user: null, status: 'init', error: '', lastAt: 0, online: true };
  var onCloudChange = null;
  var pushTimer = null;
  var pendingOtp = null;          /* 验证码挑战：发码后留着，登录时再用 */

  /* 云认证接口的直连辅助：SDK 没暴露"手机号找回密码"，这三个函数补上。
   * 接口路径与响应格式与 SDK 内部一致（成功返回裸 JSON，失败返回 code/error_description）。 */
  function fmtCloudPhone(p) { return '+86 ' + p; }

  async function authFetch(path, body) {
    if (!initCloud()) return { error: { message: '云服务没连上，检查网络' } };
    var base = String(PUBLIC_CONFIG.endpoint || '').replace(/\/+$/, '') + '/.cloud/auth';
    try {
      var resp = await fetch(base + path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-wb-webapp-access-key': PUBLIC_CONFIG.publishableKey
        },
        body: JSON.stringify(body || {})
      });
      var data = null;
      try { data = await resp.json(); } catch (e2) { data = null; }
      if (!resp.ok || (data && data.error)) {
        return { error: { message: (data && (data.error_description || data.error || data.code)) || ('HTTP ' + resp.status) } };
      }
      return { data: data || {} };
    } catch (e3) {
      return { error: { message: '网络不通，稍后再试' } };
    }
  }

  function cloudAuthErrMsg(err, fallback) {
    var msg = err && err.message ? String(err.message) : '';
    if (msg.indexOf('账号不存在') >= 0) return '这个手机号还没注册过，请用「验证码登录」注册';
    return msg || fallback || '操作没成功，稍后再试';
  }


  function initCloud() {
    if (cloud) return true;
    if (!global.WorkBuddyCloud || !global.WorkBuddyCloud.createWorkBuddyCloud) return false;
    try {
      cloud = global.WorkBuddyCloud.createWorkBuddyCloud({
        endpoint: PUBLIC_CONFIG.endpoint,
        oauthRelayBaseUrl: PUBLIC_CONFIG.oauthRelayBaseUrl,
        publishableKey: PUBLIC_CONFIG.publishableKey
      });
      return true;
    } catch (e) {
      setCloudState({ status: 'error', error: '云服务没连上：' + ((e && e.message) || e) });
      return false;
    }
  }

  function setCloudState(patch) {
    Object.keys(patch).forEach(function (k) { cloudState[k] = patch[k]; });
    if (onCloudChange) { try { onCloudChange(cloudState); } catch (e2) { /* 界面回调出错不影响存储 */ } }
  }

  function maskId(s) {
    s = String(s || '');
    if (s.indexOf('@') > 0) {
      var p = s.split('@');
      return p[0].slice(0, 2) + '***@' + p[1];
    }
    return s.length > 7 ? s.slice(0, 3) + '****' + s.slice(-4) : s;
  }

  async function cloudSession() {
    if (!initCloud()) return null;
    try {
      var r = await cloud.auth.getSession();
      if (r.error || !r.data) return null;
      return r.data;
    } catch (e) { return null; }
  }

  async function refreshCloudState() {
    var s = await cloudSession();
    setCloudState({
      signedIn: !!s,
      user: (s && s.user) ? { name: s.user.name || '', label: maskId(s.user.phone || s.user.email || '') } : null,
      status: s ? (cloudState.status === 'syncing' ? 'syncing' : 'saved') : 'nologin'
    });
    return s;
  }

  /* 把整份数据推到云端。等 800ms 合并连续改动，避免点一下就传一次。 */
  function schedulePush() {
    if (!cloud) return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      pushTimer = null;
      pushToCloud();
    }, 800);
  }

  async function pushToCloud() {
    if (!initCloud()) { setCloudState({ status: 'error', error: '云服务没连上' }); return { ok: false, error: '云服务没连上' }; }
    var s = await cloudSession();
    if (!s) { setCloudState({ status: 'nologin' }); return { ok: false, error: '还没登录' }; }
    setCloudState({ status: 'syncing', error: '' });
    try {
      var cur = await cloud.database.from(CLOUD_TABLE).select('id').maybeSingle();
      if (cur.error) throw cur.error;
      var res;
      if (cur.data) {
        res = await cloud.database.from(CLOUD_TABLE)
          .update({ payload: db, updated_at: new Date().toISOString() })
          .eq('id', cur.data.id).select('updated_at');
      } else {
        res = await cloud.database.from(CLOUD_TABLE)
          .insert({ payload: db, owner_name: (s.user && s.user.name) || null })
          .select('updated_at');
      }
      if (res.error) throw res.error;
      var at = res.data && res.data[0] && res.data[0].updated_at;
      if (at) db.meta.remoteAt = new Date(at).getTime();
      setCloudState({ status: 'saved', error: '', lastAt: Date.now(), online: true });
      return { ok: true, at: db.meta.remoteAt };
    } catch (e) {
      setCloudState({ status: 'error', error: '没同步成功，改动已存在本机，联网后会自动重试' });
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }

  /* 从云端拉回来。云端比本地新（比如换了台电脑改过）就以云端为准。 */
  async function pullFromCloud() {
    if (!initCloud()) return { ok: false, error: '云服务没连上' };
    var s = await cloudSession();
    if (!s) return { ok: false, error: '还没登录' };
    setCloudState({ status: 'syncing', error: '' });
    try {
      var r = await cloud.database.from(CLOUD_TABLE).select('payload, updated_at').maybeSingle();
      if (r.error) throw r.error;
      if (!r.data || !r.data.payload) {
        /* 云端还没有 → 把本机这份传上去 */
        await pushToCloud();
        return { ok: true, fromCloud: false };
      }
      var remoteAt = new Date(r.data.updated_at).getTime();
      var knownAt = db.meta.remoteAt || 0;
      if (remoteAt > knownAt + 1000) {
        db = r.data.payload;
        if (!db.meta) db.meta = {};
        db.meta.remoteAt = remoteAt;
        /* 云端那份可能是旧版本存的（没有 handoffs 等新字段），必须补齐，
         * 不补的话任何写操作都会在 db.handoffs[...] 上抛错，界面上就是"点了没反应"。 */
        normalize();
        save();
        setCloudState({ status: 'saved', error: '', lastAt: Date.now(), online: true });
        return { ok: true, fromCloud: true };
      }
      setCloudState({ status: 'saved', error: '', online: true });
      return { ok: true, fromCloud: false };
    } catch (e) {
      setCloudState({ status: 'error', error: '没读到云端数据，先显示本机的', online: false });
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }

  function save() {
    try {
      db.meta = db.meta || {};
      db.meta.localAt = Date.now();
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
      lastSaveOk = true;
      lastSaveError = '';
    } catch (e) {
      lastSaveOk = false;
      /* 配额满是最常见的失败原因，提示要说到点上 */
      lastSaveError = (e && /quota|exceed/i.test(String(e.name || e.message || e)))
        ? '浏览器存储满了' : '浏览器不让存（可能开了无痕模式）';
    }
    /* 本地写完立刻排队同步到云端；云端才是数据的家，本地只是缓存 */
    schedulePush();
    return lastSaveOk;
  }

  function ensure() {
    if (db) return db;
    db = load();
    if (!db) { db = buildSeed(); save(); return db; }
    return normalize();
  }

  /* 待办：老数据只有 8 个字段和 done 布尔，补成新模型。
   * 只补缺（undefined/null），不覆盖老师填过的值；空字符串算"填过"，不重写。
   * 补完 status 和 done 仍然双向同步，所以只认 done 的老代码不用改。 */
  function migrateTask(t) {
    if (!t || typeof t !== 'object') return false;
    var changed = false;
    function fill(k, v) {
      if (t[k] === undefined || t[k] === null) { t[k] = v; changed = true; }
    }
    fill('status', t.done ? 'completed' : 'pending_followup');
    fill('source', 'adhoc');
    fill('tag', '');
    fill('due', '');
    fill('time_label', '');
    fill('target', '');
    fill('waiting', '');
    fill('next_step', '');
    fill('follow_up', '');
    fill('note', '');
    fill('genKey', '');
    fill('origin_date', t.date || '');
    return changed;
  }

  /* 补齐 / 迁移。抽出来是为了「导入备份」也能走一遍：
   * 导入是直接换掉 db，不补这一步的话新字段缺失（例如 targetRate）。 */
  function normalize() {
    /* V0.2 之前存的是百分比达标线，这里换成人数目标。
     * 只改设置项，学生 / 班级 / 日志一条都不动。 */
    /* V0.5 之前没有档案和跟进记录，这里按现有学生补种子，不动状态日志 */
    if (!db.pastes) db.pastes = [];
    if (!db.lessons) db.lessons = [];
    if (!db.tasks) db.tasks = [];
    if (!db.handoffs) { db.handoffs = {}; save(); }
    if (!db.meta) db.meta = { lastBackupAt: null, backupCount: 0 };
    if (!db.weeklies) { db.weeklies = buildWeeklies(db.students, db.classes); save(); }
    if (!db.homework) { db.homework = buildHomework(db.students, db.classes); save(); }
    if (!db.hwAliases) { db.hwAliases = {}; save(); }
    if (!db.profiles || !db.records) {
      db.profiles = db.profiles || buildProfiles(db.students);
      db.records = db.records || buildRecords(db.students, db.classes);
      save();
    }
    /* 学期目标改成百分比（0~1）。
     * 老数据里存的是人数 targetCount，这里按「当前有效人数」换算一次；
     * 算不出来（没有班 / 人数比人还多）就置 0 = 未设置，让老师自己填，不编造。
     * targetCount 字段保留不删：旧备份和新备份互相都还能读。 */
    if (!db.settings) db.settings = {};
    if (typeof db.settings.targetRate !== 'number' || !isFinite(db.settings.targetRate) ||
        db.settings.targetRate < 0) {
      var den = 0;
      db.classes.forEach(function (c) { if (c.in_term) den += (c.effective_count || 0); });
      var oldCount = typeof db.settings.targetCount === 'number' ? db.settings.targetCount : 0;
      db.settings.targetRate = (den > 0 && oldCount > 0 && oldCount <= den) ? oldCount / den : 0;
      save();
    }
    /* 英文名双向互通：主表 students.en_name 和资料 profiles.name_en 是同一个东西。
     * 建学生时没填英文名、后来在「学生信息表」里补上了，主表也要跟着有，
     * 否则学生列表 / 班级名单 / 接龙表都对不上。 */
    if (!db.profiles) db.profiles = {};
    var nameChanged = false;
    db.students.forEach(function (s) {
      var pf = db.profiles[s.id];
      if (!pf) return;
      if (!s.en_name && pf.name_en) { s.en_name = String(pf.name_en).trim(); nameChanged = true; }
      else if (s.en_name && !pf.name_en) { pf.name_en = s.en_name; nameChanged = true; }
    });
    if (nameChanged) save();

    /* ---------- 批次 0 新增表 ----------
     * 只补空表 / 空配置，老数据一个字段都不动。
     * 注意：不能升 SCHEMA_VERSION —— load() 是严格相等比较，
     * 升了版本老数据会被当成不兼容直接重建，等于清空。 */
    var touched = false;
    if (!db.assessments) { db.assessments = []; touched = true; }
    if (!db.showRecords) { db.showRecords = []; touched = true; }
    if (!db.showAudios) { db.showAudios = []; touched = true; }
    if (!db.followups) { db.followups = []; touched = true; }
    if (!db.plans) { db.plans = []; touched = true; }
    if (!db.packs) { db.packs = []; touched = true; }
    if (!db.profileTouchedAt) { db.profileTouchedAt = {}; touched = true; }
    if (!db.aiAudit) { db.aiAudit = []; touched = true; }

    /* ---------- 待办换代（2026-11-13） ----------
     * 三个新集合 + 老待办补字段。都不改已有值，所以老数据打开后除了
     * 多了几个默认字段，行为与之前完全一致。 */
    if (!db.templates) { db.templates = []; touched = true; }
    if (!db.weekPlans) { db.weekPlans = {}; touched = true; }
    if (!db.tombstones) { db.tombstones = []; touched = true; }
    (db.tasks || []).forEach(function (t) { if (migrateTask(t)) touched = true; });

    /* 老的「教案模板」迁成「每课资料」：一个方案就当一节课的资料包。
     * 只在 packs 还空的时候迁一次，之后两套各走各的，老字段不删。 */
    if (Array.isArray(db.plans) && db.plans.length && !db.packs.length) {
      db.plans.forEach(function (p) {
        var steps = (p.steps || []).map(function (s) { return s.name + ' ' + (s.minutes || 0) + '分'; });
        db.packs.push({
          id: 'pk' + String(p.id || Date.now()),
          title: p.title || '未命名课件',
          level: p.level || '',
          topic: p.topic || '',
          note: steps.length ? steps.join(' · ') : '',
          files: (p.materials || []).map(function (m, i) {
            return {
              id: 'pf' + i + Date.now(), name: String(m.value || '素材').slice(0, 80),
              kind: fileKind(m.value), source: 'link', url: String(m.value || ''),
              size: 0, added_at: p.created_at || todayStr()
            };
          }),
          used_count: p.used_count || 0,
          last_used_at: p.last_used_at || '',
          created_at: p.created_at || todayStr()
        });
      });
      touched = true;
    }

    /* 评分表：老数据没有就补默认；老师改过的（存在 settings 里）保留不覆盖 */
    if (!db.settings.assessRubric || !Array.isArray(db.settings.assessRubric.dims) ||
        !db.settings.assessRubric.dims.length) {
      db.settings.assessRubric = defaultRubric();
      touched = true;
    } else {
      /* 只补缺的子项，不替换老师的配置 */
      var rb = db.settings.assessRubric;
      if (!Array.isArray(rb.levelMap)) { rb.levelMap = defaultRubric().levelMap; touched = true; }
      if (!Array.isArray(rb.textFields)) { rb.textFields = defaultRubric().textFields; touched = true; }
      if (!rb.name) { rb.name = '课堂展示评分表'; touched = true; }
    }
    /* 课堂展示评分表（等级版）：没有就补默认，老师改过的保留 */
    if (!db.settings.showRubric || !Array.isArray(db.settings.showRubric.dimensions) ||
        !db.settings.showRubric.dimensions.length) {
      db.settings.showRubric = defaultShowRubric();
      touched = true;
    } else {
      var sr = db.settings.showRubric, sd = defaultShowRubric(), sfix = false;
      ['dimensions', 'tiers', 'details', 'groupFields'].forEach(function (k) {
        if (!Array.isArray(sr[k]) || !sr[k].length) { sr[k] = sd[k]; sfix = true; }
      });
      if (!sr.tierDesc) { sr.tierDesc = sd.tierDesc; sfix = true; }
      if (!sr.criteria) { sr.criteria = sd.criteria; sfix = true; }
      if (!sr.name) { sr.name = sd.name; sfix = true; }
      if (sfix) touched = true;
    }
    /* 提醒阈值：同样只补缺项 */
    if (!db.settings.attention || typeof db.settings.attention !== 'object') {
      db.settings.attention = defaultAttention();
      touched = true;
    } else {
      var at0 = db.settings.attention, at1 = defaultAttention(), fixed = false;
      Object.keys(at1).forEach(function (k) {
        if (typeof at0[k] !== 'number' || !isFinite(at0[k])) { at0[k] = at1[k]; fixed = true; }
      });
      /* 旧默认值自愈（2026-10-30 第③批）：上课提醒从"30 分钟"改成"提前 1 天"，
       * 档案停滞从 15 天改成 14 天。这两个值历史上只能来自默认值
       * （页面没有任何地方能改），见到旧值就换新值 —— 不会覆盖任何人的偏好。 */
      if (at0.classSoonMin === 30) { at0.classSoonMin = at1.classSoonMin; fixed = true; }
      if (at0.profileStaleDays === 15) { at0.profileStaleDays = at1.profileStaleDays; fixed = true; }
      if (fixed) touched = true;
    }
    /* 档案更新时间：老数据没有这个 map。
     * 兜底顺序：学生最近一次状态变更 → 建班日期 → 今天，只用日期，不编造具体时间。 */
    if (!touched && Object.keys(db.profileTouchedAt).length === 0 && db.students.length) {
      db.students.forEach(function (s) {
        db.profileTouchedAt[s.id] = s.status_updated_at || todayStr();
      });
      touched = true;
    }
    /* 课堂展示新字段（2026-10-30 第①批）：课次/展示主题 + 本学期第几次考核。
     * 老记录补空值，不编造历史；用 hasOwnProperty 判断，老师填过的值绝不覆盖。 */
    (db.showRecords || []).forEach(function (r) {
      if (!Object.prototype.hasOwnProperty.call(r, 'lesson_topic')) { r.lesson_topic = ''; touched = true; }
      if (!Object.prototype.hasOwnProperty.call(r, 'assessment_no')) { r.assessment_no = null; touched = true; }
    });
    (db.showAudios || []).forEach(function (a) {
      if (!Object.prototype.hasOwnProperty.call(a, 'lesson_topic')) { a.lesson_topic = ''; touched = true; }
      if (!Object.prototype.hasOwnProperty.call(a, 'assessment_no')) { a.assessment_no = null; touched = true; }
    });
    /* 待办来源标记 ref（2026-10-30 第②批）：老待办一律补空，
       * 空 ref 不参与去重，老师手加的待办行为完全不变。 */
    (db.tasks || []).forEach(function (t) {
      if (!Object.prototype.hasOwnProperty.call(t, 'ref')) { t.ref = ''; touched = true; }
    });
    if (touched) save();
    return db;
  }
