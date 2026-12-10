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

  /* 认证网关有 10%~30% 的实例是坏的：请求会被挂住 10 秒然后 502。
   * 密码登录那边用 8 路并发抢答绕过去了，但「发验证码」「验验证码」都是单发，
   * 撞上坏实例就直接报 bad gateway —— 这里补一层短重试。 */
  function authTransient(msg) {
    return /bad gateway|502|503|504|timed? ?out|timeout|network|failed before a response|云服务没连上|没有响应/i
      .test(String(msg || ''));
  }
  async function withAuthRetry(fn, times) {
    var n = times || 3, last = null;
    for (var i = 0; i < n; i++) {
      try { last = await fn(); }
      catch (e) { last = { error: { message: (e && e.message) || String(e) } }; }
      if (last && !last.error) return last;
      var msg = last && last.error && last.error.message;
      if (!authTransient(msg) || i === n - 1) return last;
      await new Promise(function (r) { setTimeout(r, 500 + i * 700); });
    }
    return last;
  }


  function initCloud() {
    if (cloud) return true;
    /* 优先用本地通道（00-local-cloud.js）：云端托管 2026-11-29 停服，数据改存自建后端。
     * 这里保留原来的 SDK 分支，是为了本地通道出问题时能一行开关退回去排查。 */
    if (global.LocalCloud && global.LocalCloud.create) {
      try {
        cloud = global.LocalCloud.create();
        return true;
      } catch (e) {
        setCloudState({ status: 'error', error: '本地数据通道没起来：' + ((e && e.message) || e) });
        return false;
      }
    }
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
      var cur = await cloud.database.from(CLOUD_TABLE).select('id, updated_at').maybeSingle();
      if (cur.error) throw cur.error;
      var res;
      if (cur.data) {
        /* 云端比本机已知版本新 → 别的设备或别的标签页已经写过。
         * 这时不能拿本机这份覆盖，否则会把别人刚录的数据整份冲掉（2026-11-26 出过一次）。
         * 先拉回云端那份，save() 会重新排队推送。 */
        var serverAt = cur.data.updated_at ? new Date(cur.data.updated_at).getTime() : 0;
        var knownAt = (db.meta && db.meta.remoteAt) || 0;
        if (knownAt && serverAt > knownAt + 5000) {
          var p = await pullFromCloud();
          return { ok: !!p.ok, conflict: true, pulled: p };
        }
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

  function save(opts) {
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
    /* 本地写完立刻排队同步到云端；云端才是数据的家，本地只是缓存。
     * nopush：只落本地、不排推送 —— 首次打开且本机没有数据时用，
     * 否则新设备会先把种子数据推上去，把云端真实数据整份冲掉。 */
    if (!(opts && opts.nopush)) schedulePush();
    return lastSaveOk;
  }

  function ensure() {
    if (db) return db;
    db = load();
    if (!db) {
      db = buildSeed();
      /* 种子也要过一遍 normalize：新集合（forms 等）在这里补齐，
       * 否则首次打开的浏览器里 db.forms 是 undefined，页面直接报错。 */
      normalize();
      save({ nopush: true });
      return db;
    }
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

  /* 状态模型 v2 迁移。返回 true 表示改了东西，调用方负责 save()。
   * 幂等：meta.statusModel === 2 就直接跳过，重复打开不会重复迁。 */
  function migrateStatusModel() {
    if (!db.meta) db.meta = { lastBackupAt: null, backupCount: 0 };
    if (db.meta.statusModel === 2) return false;
    /* 动手前原样备份一份，改坏了能在控制台捞回来 */
    try {
      global.localStorage.setItem(STORAGE_KEY + '_pre_status2', JSON.stringify(db));
    } catch (e) { /* 配额满就算了，云端还有一份 */ }
    var changed = false;
    (db.students || []).forEach(function (s) {
      var cur = (s.current_status === undefined || s.current_status === null) ? s.initial_status : s.current_status;
      if (typeof s.market_joint !== 'boolean') {
        /* 老模型里「市场连报」是独立状态：当前值就是它才说明现在还是市场连报。
         * 中途从市场连报改到别的状态的人，老逻辑已把他算回分母，这里不能补成 true。 */
        s.market_joint = (+cur === 1);
        changed = true;
      }
      if (typeof s.maker !== 'boolean') { s.maker = false; changed = true; }
      if (typeof s.growth_confirmed !== 'boolean') { s.growth_confirmed = false; changed = true; }
      if (!isStageId(s.current_status)) { s.current_status = stageIdOf(cur); changed = true; }
      if (!isStageId(s.initial_status)) { s.initial_status = stageIdOf(s.initial_status); changed = true; }
    });
    db.meta.statusModel = 2;
    (db.classes || []).forEach(function (c) { recalcClass(c.id); });
    return true;
  }

  /* 补齐 / 迁移。抽出来是为了「导入备份」也能走一遍：
   * 导入是直接换掉 db，不补这一步的话新字段缺失（例如 targetRate）。 */
  function normalize() {
    /* ---------- 状态模型 v2 迁移（2026-11-27，只跑一次） ----------
     * 老模型：一个 current_status 装 12 种状态。
     * 新模型：current_status 只装 8 个阶段，市场连报 / 创客拆成布尔标记。
     * 日志一条不动 —— 老的 1/5/7/10 读取时由 LEGACY_STAGE 归到对应阶段。 */
    if (migrateStatusModel()) save();

    /* 老 App / 老备份还可能把 1/5/7/10 这几个老 id 写回来。
     * 每次启动顺手归一（幂等、不写日志，免得时间线被噪音刷屏）。
     * 不这么做的话：手机 App 上把某人改成「市场连报」，网页会当成「父母不知道」
     * 还照常算进分母 —— 数字就错了。 */
    var legacyFix = false;
    (db.students || []).forEach(function (s) {
      var badCur = !isStageId(s.current_status);
      var badInit = (s.initial_status != null && !isStageId(s.initial_status));
      if (!badCur && !badInit) return;
      if (+s.current_status === 1 || (s.current_status == null && +s.initial_status === 1)) s.market_joint = true;
      if (badCur) s.current_status = stageIdOf(s.current_status);
      if (badInit) s.initial_status = stageIdOf(s.initial_status);
      legacyFix = true;
    });
    if (legacyFix) {
      (db.classes || []).forEach(function (c) { recalcClass(c.id); });
      save();
    }

    /* ---------- 已报级别回填（2026-12-10，只跑一次） ----------
     * 老数据只有 enroll_level 文案（星一 / 双连报 / 三连报）或只有状态。
     * 这里一次性补成数组，之后界面只读 enroll_levels，不再反复兜底。
     * 注意：已经写过 enroll_levels（哪怕是空数组）的人一律不动，
     * 否则老师手动清空的「未报名」会被迁移又填回来。 */
    if (!db.meta) db.meta = { lastBackupAt: null, backupCount: 0 };
    if (+db.meta.enrollLevels === 1) {
      /* 已迁过 */
    } else {
      var lvlFix = false;
      (db.students || []).forEach(function (s) {
        if (Array.isArray(s.enroll_levels)) return;
        var cls = (db.classes || []).filter(function (c) { return c.id === s.class_id; })[0];
        var star = -1;
        if (cls) {
          star = classStarIndex(cls.level);
          if (star < 0) star = classStarIndex(cls.name);
        }
        var cur = stageIdOf(s.current_status === undefined || s.current_status === null ? s.initial_status : s.current_status);
        var lv;
        if (cur === 3 || cur === 2) lv = levelsFromStatus(cur, star);
        else lv = levelsFromLegacyLabel(s.enroll_level);
        s.enroll_levels = lv;
        s.enroll_level = enrollLevelsLabel(lv);
        lvlFix = true;
      });
      db.meta.enrollLevels = 1;
      if (lvlFix) save();
    }

    /* V0.2 之前存的是百分比达标线，这里换成人数目标。
     * 只改设置项，学生 / 班级 / 日志一条都不动。 */
    /* V0.5 之前没有档案和跟进记录，这里按现有学生补种子，不动状态日志 */
    if (!db.pastes) db.pastes = [];
    if (!db.lessons) db.lessons = [];
    if (!db.tasks) db.tasks = [];
    if (!db.handoffs) { db.handoffs = {}; save(); }
    /* 学生交接：已接收的交接单 id，重复推送直接跳过 */
    if (!Array.isArray(db.appliedHandoffs)) { db.appliedHandoffs = []; save(); }
    if (!db.meta) db.meta = { lastBackupAt: null, backupCount: 0 };
    /* 第一次见到这份数据的时间：备份提醒的基准。
     * 没有这个字段，「从没备份过」会被判成永久需要提醒，老师每天开首页都弹同一条。 */
    if (!db.meta.firstSeenAt) { db.meta.firstSeenAt = Date.now(); save(); }
    if (!db.weeklies) { db.weeklies = buildWeeklies(db.students, db.classes); save(); }
    if (!db.homework) { db.homework = buildHomework(db.students, db.classes); save(); }
    if (!db.hwAliases) { db.hwAliases = {}; save(); }
    /* 升学待办（2026-11-28）：留痕是追加表，不删只标撤销。
     * todoTpl 是云端模板的本地只读缓存，按级别存，没拉到就是空对象。 */
    if (!db.todoLog) db.todoLog = [];
    if (!db.todoProof) db.todoProof = [];
    if (!db.todoTpl) db.todoTpl = {};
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
    if (typeof db.settings.campus !== 'string') db.settings.campus = '';
    /* 课表单次覆盖（2026-12-08）：在每周重复规则之上，对某一天某一节单独改时间/删掉。
     * 只影响那一周那一天，不动规则本身。字段 {id, classId, date, ruleKey, time, duration, deleted} */
    if (!Array.isArray(db.classOverrides)) { db.classOverrides = []; save(); }
    if (typeof db.settings.targetRate !== 'number' || !isFinite(db.settings.targetRate) ||
        db.settings.targetRate < 0) {
      var den = 0;
      db.classes.forEach(function (c) { if (c.in_term) den += (c.effective_count || 0); });
      var oldCount = typeof db.settings.targetCount === 'number' ? db.settings.targetCount : 0;
      db.settings.targetRate = (den > 0 && oldCount > 0 && oldCount <= den) ? oldCount / den : 0;
      save();
    }
    /* 升学待办课次按现实自然周自动推进（2026-12-07）。
     * 每次打开工作台（ensure / pull 云端后）跑一遍：基准周没到本周就 +2 课/周。
     * 落库到 lesson_no，判定 / 提醒 / 管理后台读的都是推进后的值，不用各改一遍。
     * 幂等：同一周内反复跑不会重复推进。 */
    var lessonMoved = false;
    (db.classes || []).forEach(function (c) {
      if (lessonAdvanceByWeek(c, todayStr())) lessonMoved = true;
    });
    /* 注意 touched 在下方才用 var 初始化，这里不能并进去，末尾统一判断 lessonMoved。 */

    /* 老数据没有「结课」字段，补默认值；班和学生一条都不删，只是默认在课中。 */
    (db.classes || []).forEach(function (c) {
      if (typeof c.closed !== 'boolean') c.closed = false;
      /* 升学待办（2026-11-28）：老班没有级别，留空 —— 打开待办页会提示老师补，
       * 这里不猜（按学生报名类型猜会把双连报的班猜错）。 */
      if (typeof c.level !== 'string') c.level = '';
      if (typeof c.lesson_no !== 'number' || c.lesson_no < 1) c.lesson_no = 1;
      /* 考核起点默认 1 = 从开班就纳入。中途开始用的班由老师在页面上改。 */
      if (typeof c.todo_from !== 'number' || c.todo_from < 1) c.todo_from = 1;
      /* 班级规划事项列表（2026-11-27）。
       * 一二三咨是默认项：每个班都该有，没日期就等老师填（不编造日期）。
       * 其余事项老师自己加。字段：{id, kind, name, start, end, done, note}。 */
      if (!Array.isArray(c.plan)) c.plan = [];
      c.plan.forEach(function (it) {
        if (!it.id) it.id = 'it' + Date.now() + Math.floor(Math.random() * 1000);
        if (typeof it.done !== 'boolean') it.done = false;
        if (it.kind !== 'consult' && it.kind !== 'todo') it.kind = 'todo';
      });
      ['一咨', '二咨', '三咨'].forEach(function (nm) {
        var has = c.plan.some(function (it) { return it.name === nm; });
        if (!has) {
          c.plan.push({ id: 'it' + Date.now() + Math.floor(Math.random() * 10000) + nm.length,
                        kind: 'consult', name: nm, start: '', end: '', done: false, note: '' });
        }
      });
    });
    /* 一次性迁移（2026-11-28）：已结课班学生的「跟进」待办标成「已跳过」。
     * 之前结课只影响作业页，跟进待办照旧天天提醒。
     * 用 settings 里的版本标记守卫，只跑一次 —— 以后老师手动恢复的，
     * 不会每次打开工作台又被压回去。 */
    if (db.settings && db.settings.migClosedFollow !== 'v1') {
      var closedStuIds = {};
      (db.classes || []).forEach(function (c) {
        if (!c.closed) return;
        (db.students || []).forEach(function (s) { if (s.class_id === c.id) closedStuIds[s.id] = 1; });
      });
      var migN = 0;
      (db.tasks || []).forEach(function (t) {
        var ref = String(t.ref || '');
        if (ref.indexOf('fu:') !== 0) return;
        if (!closedStuIds[ref.split(':')[1] || '']) return;
        if (t.done || t.status === 'completed' || t.status === 'skipped') return;
        t.status = 'skipped';
        t.done = false;
        t.closed_skip = true;
        migN++;
      });
      db.settings.migClosedFollow = 'v1';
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
    /* 旧课包字段已下线（2026-11-28）：一次性清掉旧字段。
     * 本机的 cici_files（IndexedDB 文件本体）不在这里动，它不进云端。 */
    if (db.packs !== undefined || db.plans !== undefined) {
      delete db.packs;
      delete db.plans;
      touched = true;
    }
    if (!db.assessments) { db.assessments = []; touched = true; }
    if (!db.showRecords) { db.showRecords = []; touched = true; }
    if (!db.showAudios) { db.showAudios = []; touched = true; }
    if (!db.followups) { db.followups = []; touched = true; }
    if (!db.profileTouchedAt) { db.profileTouchedAt = {}; touched = true; }
    if (!db.aiAudit) { db.aiAudit = []; touched = true; }
    /* 问卷收集（2026-11-27）：forms = 问卷定义；formEntries[formId] = 学生提交的本地缓存。
     * 云端另有 form_submissions（收件箱）和 form_publish（学生端读题）两张表，
     * 这两个集合只存老师自己的统计视图，随主数据一起同步。 */
    if (!db.forms) { db.forms = []; touched = true; }
    if (!db.formEntries) { db.formEntries = {}; touched = true; }
    /* 问卷 AI 归类缓存：<formId>|<fieldId> → {cats, at}。AI 重新归类才覆盖 */
    if (!db.formAI) { db.formAI = {}; touched = true; }
    /* 老师自存抓取模板（周自评/信息表/接龙表），三张卡，没存就是默认空。 */
    if (!db.myTemplates) {
      db.myTemplates = {
        weekly:   { raw: '', parsed: null, savedAt: 0 },
        profile:  { raw: '', parsed: null, savedAt: 0 },
        homework: { raw: '', parsed: null, savedAt: 0 }
      };
      touched = true;
    } else {
      ['weekly', 'profile', 'homework'].forEach(function (k) {
        if (!db.myTemplates[k]) db.myTemplates[k] = { raw: '', parsed: null, savedAt: 0 };
        if (typeof db.myTemplates[k].raw !== 'string') db.myTemplates[k].raw = '';
        if (db.myTemplates[k].savedAt == null) db.myTemplates[k].savedAt = 0;
      });
    }

    /* ---------- 待办换代（2026-11-13） ----------
     * 三个新集合 + 老待办补字段。都不改已有值，所以老数据打开后除了
     * 多了几个默认字段，行为与之前完全一致。 */
    if (!db.templates) { db.templates = []; touched = true; }
    if (!db.weekPlans) { db.weekPlans = {}; touched = true; }
    if (!db.tombstones) { db.tombstones = []; touched = true; }
    (db.tasks || []).forEach(function (t) { if (migrateTask(t)) touched = true; });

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
      /* 2026-12-07：状态停滞从 30 天改成 2 周。同样是"页面没有入口能改"的旧默认值，
       * 见到 30 就换新值，不会覆盖任何人的偏好。 */
      if (at0.statusStaleDays === 30) { at0.statusStaleDays = at1.statusStaleDays; fixed = true; }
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
    /* 教务同步（2026-12-02）：锁状态 + 最近一次从教务拉回的进度快照。
     * eduLocks = { classes: {班级id: true}, students: {学生id: true} } —— 锁了的班级/学生，刷新不覆盖。
     * eduSync  = { at, classes: [{classId, lesson_done, students:[{studentId, my_done}]}] }
     *   只存教务的进度值，不覆盖老师本地的学生/班级记录；展示时读它，没有就是「未同步」。 */
    if (!db.eduLocks || typeof db.eduLocks !== 'object') { db.eduLocks = { classes: {}, students: {} }; }
    if (!db.eduLocks.classes) db.eduLocks.classes = {};
    if (!db.eduLocks.students) db.eduLocks.students = {};
    if (!db.eduSync) db.eduSync = { at: '', classes: [] };
    /* 教务对齐锚点（2026-12-09）：edu_class_id / edu_id 存教务 UUID，
     * 是「同名去重」「增量对齐」的唯一可靠锚点。老记录补空串，不编造。
     * 注意：这里用 hasOwnProperty 判断，不触发 save —— 补字段本身不改业务数据。 */
    (db.classes || []).forEach(function (c) {
      if (!Object.prototype.hasOwnProperty.call(c, 'edu_class_id')) { c.edu_class_id = ''; }
      /* 教务班级级信息（2026-12-09）：校区 / 线上线下 / 班号，展示在班级卡片。 */
      if (!Object.prototype.hasOwnProperty.call(c, 'campus')) { c.campus = ''; }
      if (!Object.prototype.hasOwnProperty.call(c, 'edu_type')) { c.edu_type = ''; }
      if (!Object.prototype.hasOwnProperty.call(c, 'edu_class_no')) { c.edu_class_no = ''; }
    });
    (db.students || []).forEach(function (s) {
      if (!Object.prototype.hasOwnProperty.call(s, 'edu_id')) { s.edu_id = ''; }
    });
    if (touched || lessonMoved) save();
    return db;
  }

