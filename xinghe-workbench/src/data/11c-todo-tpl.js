  /* ============================================================
   * 升学待办 · 模板（2026-11-28）
   *
   * 一块逻辑、三套内容：星1 / 星2 / 星3 各一份，结构完全相同。
   *
   *   阶段 period      例如「人设树立期 L1-6」
   *     └─ 任务组 group  表格里那条浅色横条，带【组级凭证要求】
   *        └─ 任务项 task 具体动作，带 lesson 区间 + 证据类型
   *
   * 为什么必须有「任务组」这一层：
   *   Cici 的表里「建立信任（上交跟教总 or 校长考核截图）」是一条横条，
   *   压着下面三列。凭证是整组交一次，不是每个任务各写一遍。
   *   少了这一层，那条横条的信息就没地方存，检查时也没法判「这组交没交考核截图」。
   *
   * 谁改：只有 Cici（TODO_ADMIN_UID）。老师端只读，写权限在云端 RLS 上卡死。
   * 版本：每个级别独立发版，改星1 不影响星2/星3 的版本号。
   * ============================================================ */

  var TODO_ORG = 'xinghe';
  var TODO_TABLE = 'todo_templates';
  /* 管理员就是 Cici 这一个账号。换人要改这里 + 云端三条 RLS 策略，
   * 光改这里没用（前端标记能改，服务端才是门）。 */
  var TODO_ADMIN_UID = '2125864789044367360';

  var TODO_LEVELS = [
    { id: 'star1', name: '星1', full: '星一班' },
    { id: 'star2', name: '星2', full: '星二班' },
    { id: 'star3', name: '星3', full: '星三班' }
  ];

  function todoLevelOk(lv) {
    return TODO_LEVELS.some(function (x) { return x.id === lv; });
  }
  function todoLevelOr(lv) {
    return todoLevelOk(lv) ? lv : 'star1';
  }
  function todoLevelName(lv) {
    var hit = TODO_LEVELS.filter(function (x) { return x.id === lv; })[0];
    return hit ? hit.name : '未定级';
  }
  function todoLevelFull(lv) {
    var hit = TODO_LEVELS.filter(function (x) { return x.id === lv; })[0];
    return hit ? hit.full : '';
  }

  /* 班名里认级别：跟「班名自动认开班日期」是同一套思路。
   * 认错老师能改，比让他每次手选强。 */
  function todoLevelFromName(name) {
    var n = String(name || '');
    if (/星二|星2|中级/.test(n)) return 'star2';
    if (/星三|星3|高级/.test(n)) return 'star3';
    if (/星一|星1|初级/.test(n)) return 'star1';
    return '';
  }

  function todoNewId(prefix) {
    return String(prefix || 'id') + Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36);
  }

  /* ---------- 星1 草稿 ----------
   * 按 Cici 给的表格逐格还原（Cici老师1031班升学待办事项-目前lesson5）。
   * 这是【草稿】，Cici 第一次进编辑器看到的就是它，改完点发布才算数。
   * 发布之前老师端看不到任何内容 —— 不拿我整理的东西冒充她的规则。
   *
   * 三处没读全，留给 Cici 补：
   *   1. 关系升级期第二个组的组名（表头被裁，暂按内容叫「配音 + 二咨」）
   *   2. 产品成交期右侧被裁掉的列
   *   3. 每个任务的证据类型（先按「能截图的一律要图」填） */
  var TODO_STAR1_DRAFT = {
    periods: [
      {
        id: 'p1', name: '人设树立期', lessonFrom: 1, lessonTo: 6,
        teacherGroups: [
          {
            id: 'tg_trust', name: '老师考核',
            tasks: [
              { id: 'tt_photo', name: '考核照片', lessonFrom: 1, lessonTo: 6, type: 'photo', note: 'required' }
            ]
          }
        ],
        groups: [
          {
            id: 'g_trust', name: '建立信任',
            tasks: [
              { id: 't_kaiying', name: '开营自我介绍', lessonFrom: 1, lessonTo: 1, type: 'either', note: 'optional' },
              { id: 't_rule', name: '作业规则塑造', lessonFrom: 1, lessonTo: 2, type: 'photo', note: 'optional' },
              { id: 't_gift', name: '送一份见面礼', lessonFrom: 1, lessonTo: 6, type: 'photo', note: 'optional' }
            ]
          }
        ]
      },
      {
        id: 'p2', name: '关系升级期', lessonFrom: 7, lessonTo: 12,
        teacherGroups: [
          {
            id: 'tg_ta', name: '老师考核',
            tasks: [
              { id: 'tt_ta', name: '考核助教出图', lessonFrom: 7, lessonTo: 8, type: 'photo', note: 'required' }
            ]
          }
        ],
        groups: [
          {
            id: 'g_ta', name: '考核助教出图', lessonFrom: 7, lessonTo: 8,
            tasks: [
              { id: 't_ta_out', name: '考核助教出图', lessonFrom: 7, lessonTo: 8, type: 'photo', note: 'optional' }
            ]
          },
          {
            id: 'g_c2', name: '配音 + 二咨', lessonFrom: 8, lessonTo: 12,
            tasks: [
              { id: 't_dub', name: '配音', lessonFrom: 8, lessonTo: 12, type: 'photo', note: 'optional' },
              { id: 't_c2', name: '二咨', lessonFrom: 8, lessonTo: 12, type: 'either', note: 'optional' }
            ]
          }
        ]
      },
      {
        id: 'p3', name: '认知打通期（课上）', lessonFrom: 12, lessonTo: 14,
        teacherGroups: [
          {
            id: 'tg_need', name: '老师考核',
            tasks: [
              { id: 'tt_need', name: '考核照片', lessonFrom: 12, lessonTo: 14, type: 'photo', note: 'required' }
            ]
          }
        ],
        groups: [
          {
            id: 'g_need', name: '必要性打通期', lessonFrom: 12, lessonTo: 14,
            tasks: [
              { id: 't_oral', name: '口语必要性', lessonFrom: 12, lessonTo: 12, type: 'photo', note: 'optional' },
              { id: 't_invest', name: '投资必要性', lessonFrom: 12, lessonTo: 12, type: 'photo', note: 'optional' },
              { id: 't_parent', name: '说通父母必要性', lessonFrom: 13, lessonTo: 13, type: 'photo', note: 'optional' },
              { id: 't_keep', name: '体系持续必要性', lessonFrom: 14, lessonTo: 14, type: 'photo', note: 'optional' }
            ]
          }
        ]
      },
      {
        id: 'p4', name: '产品成交期', lessonFrom: 15, lessonTo: 20,
        teacherGroups: [
          {
            id: 'tg_pitch', name: '老师考核',
            tasks: [
              { id: 'tt_deal', name: '是否成交', lessonFrom: 15, lessonTo: 20, type: 'choice', options: ['是', '否'], note: 'optional' }
            ]
          }
        ],
        groups: [
          {
            id: 'g_pitch', name: '宣讲话术', lessonFrom: 15, lessonTo: 15,
            tasks: [
              { id: 't_single', name: '单报续班', lessonFrom: 15, lessonTo: 20, type: 'either', note: 'optional' }
            ]
          }
        ]
      }
    ]
  };

  function todoTplClone(p) {
    return JSON.parse(JSON.stringify(p || { periods: [] }));
  }

  /* 空模板（星2 / 星3 一开始是空的，由 Cici 从星1 复制再改） */
  function todoTplEmpty() {
    return { periods: [] };
  }

  /* 编辑器第一次打开时给它看的起点 */
  function todoTplSeed(level) {
    if (level === 'star1') return todoTplClone(TODO_STAR1_DRAFT);
    return todoTplEmpty();
  }

  /* ---------- 拍平：矩阵表要用 ----------
   * 返回 [{periodId, periodName, periodFrom, periodTo, groupId, groupName, task}]
   * 顺序就是渲染顺序（阶段 → 组 → 任务），别再排第二遍。
   * 只拍【学生】任务组；老师任务组单独用 todoTplTeacherFlat 拍。 */
  function todoTplFlat(payload) {
    var out = [];
    var periods = (payload && payload.periods) || [];
    periods.forEach(function (p) {
      (p.groups || []).forEach(function (g) {
        (g.tasks || []).forEach(function (t) {
          if (t.archived) return;
          out.push({
            periodId: p.id, periodName: p.name,
            periodFrom: p.lessonFrom || 1, periodTo: p.lessonTo || 999,
            groupId: g.id, groupName: g.name,
            task: t
          });
        });
      });
    });
    return out;
  }

  /* 拍平【老师任务组】：上半区老师考核卡片用。
   * 结构与学生 flat 完全对称，返回 [{periodId, periodName, periodFrom, periodTo, groupId, groupName, task}] */
  function todoTplTeacherFlat(payload) {
    var out = [];
    var periods = (payload && payload.periods) || [];
    periods.forEach(function (p) {
      (p.teacherGroups || []).forEach(function (g) {
        (g.tasks || []).forEach(function (t) {
          if (t.archived) return;
          out.push({
            periodId: p.id, periodName: p.name,
            periodFrom: p.lessonFrom || 1, periodTo: p.lessonTo || 999,
            groupId: g.id, groupName: g.name,
            task: t
          });
        });
      });
    });
    return out;
  }

  /* 拍平到【阶段】粒度：上半区老师考核卡片的分组用。
   * 返回 [{id, name, lessonFrom, lessonTo, teacherGroups}]，teacherGroups 为空的阶段照样返回，
   * 由渲染层决定显隐。 */
  function todoTplPeriods(payload) {
    var out = [];
    var periods = (payload && payload.periods) || [];
    periods.forEach(function (p) {
      out.push({
        id: p.id, name: p.name,
        lessonFrom: p.lessonFrom || 1, lessonTo: p.lessonTo || 999,
        teacherGroups: p.teacherGroups || []
      });
    });
    return out;
  }

  function todoTplStats(payload) {
    var periods = (payload && payload.periods) || [];
    var g = 0, t = 0, tg = 0, tt = 0;
    periods.forEach(function (p) {
      (p.groups || []).forEach(function (grp) {
        g += 1;
        t += (grp.tasks || []).filter(function (x) { return !x.archived; }).length;
      });
      (p.teacherGroups || []).forEach(function (grp) {
        tg += 1;
        tt += (grp.tasks || []).filter(function (x) { return !x.archived; }).length;
      });
    });
    return { periods: periods.length, groups: g, tasks: t, teacherGroups: tg, teacherTasks: tt };
  }

  /* ---------- 校验：保存 / 发布前跑一遍 ----------
   * 宁可拦住，也不要存进一份渲染不出来的树。 */
  function todoTplValidate(payload) {
    if (!payload || !Array.isArray(payload.periods)) return { ok: false, error: '模板结构不对' };
    var pid = {}, gid = {}, tid = {};
    for (var i = 0; i < payload.periods.length; i++) {
      var p = payload.periods[i];
      if (!p.id) return { ok: false, error: '第 ' + (i + 1) + ' 个阶段没有 id' };
      if (pid[p.id]) return { ok: false, error: '阶段 id 重复：' + p.id };
      pid[p.id] = 1;
      if (!String(p.name || '').trim()) return { ok: false, error: '第 ' + (i + 1) + ' 个阶段没有名字' };
      var lf = parseInt(p.lessonFrom, 10), lt = parseInt(p.lessonTo, 10);
      if (!(lf >= 1) || !(lt >= lf)) return { ok: false, error: '「' + p.name + '」的 lesson 区间不对' };
      var groups = p.groups || [];
      var tgroups = p.teacherGroups || [];
      /* 学生任务组和老师任务组至少要有其一（2026-12-06：阶段可以只有老师任务） */
      if (!groups.length && !tgroups.length) {
        return { ok: false, error: '「' + p.name + '」下面一个任务组都没有（学生任务组和老师任务组至少有一个）' };
      }

      /* 学生任务组 */
      var vg = validateGroups(groups, p.name, '任务组', gid, tid);
      if (!vg.ok) return vg;

      /* 老师任务组（可空，有就校验） */
      var vtg = validateGroups(tgroups, p.name, '老师任务组', gid, tid);
      if (!vtg.ok) return vtg;
    }
    return { ok: true };
  }

  /* 校验一组任务组（学生/老师共用同一套规则） */
  function validateGroups(groups, pname, glabel, gid, tid) {
    for (var j = 0; j < groups.length; j++) {
      var g = groups[j];
      if (!g.id) return { ok: false, error: '「' + pname + '」有' + glabel + '没 id' };
      if (gid[g.id]) return { ok: false, error: glabel + ' id 重复：' + g.id };
      gid[g.id] = 1;
      if (!String(g.name || '').trim()) return { ok: false, error: '「' + pname + '」有' + glabel + '没名字' };
      var tasks = g.tasks || [];
      if (!tasks.length) return { ok: false, error: glabel + '「' + g.name + '」里没有任务' };
      for (var k = 0; k < tasks.length; k++) {
        var t = tasks[k];
        if (!t.id) return { ok: false, error: '「' + g.name + '」有任务没 id' };
        if (tid[t.id]) return { ok: false, error: '任务 id 重复：' + t.id };
        tid[t.id] = 1;
        if (!String(t.name || '').trim()) return { ok: false, error: '「' + g.name + '」有任务没名字' };
        var a = parseInt(t.lessonFrom, 10), b = parseInt(t.lessonTo, 10);
        if (!(a >= 1) || !(b >= a)) return { ok: false, error: '任务「' + t.name + '」的 lesson 区间不对' };
        var ty = t.type || t.evidence || 'either';
        if (['photo', 'text', 'either', 'choice'].indexOf(ty) < 0) {
          return { ok: false, error: '任务「' + t.name + '」的提交类型不对' };
        }
        if (t.note && ['none', 'optional', 'required'].indexOf(t.note) < 0) {
          return { ok: false, error: '任务「' + t.name + '」的备注策略不对' };
        }
      }
    }
    return { ok: true };
  }

  /* 存进云端前只保留认识的字段，防止编辑器里带进来的临时字段污染模板 */
  function todoTplSanitize(payload) {
    var out = { periods: [] };
    ((payload && payload.periods) || []).forEach(function (p) {
      var po = {
        id: String(p.id || ''), name: String(p.name || '').slice(0, 30),
        lessonFrom: parseInt(p.lessonFrom, 10) || 1,
        lessonTo: parseInt(p.lessonTo, 10) || 1,
        groups: [],
        teacherGroups: []
      };
      (p.groups || []).forEach(function (g) {
        po.groups.push(todoGroupSanitize(g));
      });
      (p.teacherGroups || []).forEach(function (g) {
        po.teacherGroups.push(todoGroupSanitize(g));
      });
      out.periods.push(po);
    });
    return out;
  }

  /* 单个任务组的字段清洗（学生/老师任务组共用） */
  function todoGroupSanitize(g) {
    var go = {
      id: String(g.id || ''), name: String(g.name || '').slice(0, 30),
      tasks: []
    };
    if (g.lessonFrom) go.lessonFrom = parseInt(g.lessonFrom, 10);
    if (g.lessonTo) go.lessonTo = parseInt(g.lessonTo, 10);
    (g.tasks || []).forEach(function (t) {
      go.tasks.push(todoTaskSanitize(t));
    });
    return go;
  }

  /* 单个任务的字段清洗 + 旧 evidence 字段映射为新 type/note。
   * 旧数据：evidence = photo/text/either → type 同值，note 默认 optional。 */
  function todoTaskSanitize(t) {
    var to = {
      id: String(t.id || ''), name: String(t.name || '').slice(0, 40),
      lessonFrom: parseInt(t.lessonFrom, 10) || 1,
      lessonTo: parseInt(t.lessonTo, 10) || 1
    };
    /* type：优先用新字段，没有就回退旧 evidence 映射 */
    var ty = t.type || t.evidence || 'either';
    to.type = (['photo', 'text', 'either', 'choice'].indexOf(ty) >= 0 ? ty : 'either');
    /* note：不显示 / 选填 / 必填，默认选填 */
    to.note = (['none', 'optional', 'required'].indexOf(t.note) >= 0 ? t.note : 'optional');
    /* choice 类型的选项，默认是/否 */
    if (to.type === 'choice') {
      var opts = Array.isArray(t.options) ? t.options : ['是', '否'];
      to.options = opts.map(function (o) { return String(o).slice(0, 20); })
        .filter(function (o) { return o.trim(); });
      if (to.options.length < 2) to.options = ['是', '否'];
    }
    if (t.archived) to.archived = true;
    if (t.hint) to.hint = String(t.hint).slice(0, 80);
    return to;
  }

  /* 版本历史（2026-11-28）：表里本来就按版本一行行存着，只是一直没给人看。
   * 改坏了不用手抄旧内容，选一版「重建草稿」再发布即可 —— 回滚 = 发一个新版本，
   * 历史照样不断（表上没有 DELETE 策略，谁都删不了）。 */
  async function todoTplHistory(level) {
    var st = await todoTplState(level);
    if (!st.ok) return st;
    var rows = (st.rows || []).map(function (r) {
      var s = todoTplStats(r.payload);
      return {
        id: r.id, version: r.version, status: r.status,
        published_at: r.published_at || '', updated_at: r.updated_at || '',
        periods: s.periods, tasks: s.tasks
      };
    });
    return { ok: true, rows: rows, current: st.published ? st.published.version : 0 };
  }

  /* 拿某一版的内容重建草稿（不改历史，只写一条新草稿） */
  async function todoTplRollback(level, version) {
    var st = await todoTplState(level);
    if (!st.ok) return st;
    var src = (st.rows || []).filter(function (r) { return r.version === parseInt(version, 10); })[0];
    if (!src) return { ok: false, error: '这一版不存在' };
    var r = await todoTplSaveDraft(level, src.payload);
    if (!r.ok) return r;
    return { ok: true, version: r.version, from: src.version };
  }

  /* ---------- 云端读写 ----------
   * 老师端：只读 status='published' 里版本号最大的那行
   * 管理员：额外能看到自己的草稿（status='draft'）
   *
   * 表结构按 (org_id, level, version) 一行，不覆盖同一条 ——
   * 版本历史是白送的，回滚就是把老 payload 复制成新版本再发。 */

  async function todoTplRows(level) {
    if (!initCloud()) return { ok: false, error: '云服务没连上，检查网络' };
    var res = await cloud.database.from(TODO_TABLE)
      .select('*').eq('org_id', TODO_ORG).eq('level', todoLevelOr(level));
    if (res.error) return { ok: false, error: '拉模板失败：' + (res.error.message || '网络问题') };
    var rows = (res.data || []).slice().sort(function (a, b) {
      return (b.version || 0) - (a.version || 0);
    });
    return { ok: true, rows: rows };
  }

  async function todoTplState(level) {
    var r = await todoTplRows(level);
    if (!r.ok) return r;
    var published = null, draft = null, maxV = 0;
    r.rows.forEach(function (row) {
      maxV = Math.max(maxV, row.version || 0);
      if (row.status === 'draft' && !draft) draft = row;
      else if (row.status === 'published' && !published) published = row;
    });
    return { ok: true, published: published, draft: draft, nextVersion: maxV + 1, rows: r.rows };
  }

  /* 保存草稿：有草稿就改它，没有就新建一条（版本号 = 当前最大 + 1）。
   * 不删旧草稿 —— 表上没有 DELETE 策略，这是故意的，历史不断。 */
  async function todoTplSaveDraft(level, payload) {
    var v = todoTplValidate(payload);
    if (!v.ok) return v;
    var st = await todoTplState(level);
    if (!st.ok) return st;
    var clean = todoTplSanitize(payload);
    var now = new Date().toISOString();
    try {
      if (st.draft) {
        var up = await cloud.database.from(TODO_TABLE)
          .update({ payload: clean, updated_at: now }).eq('id', st.draft.id);
        if (up.error) return { ok: false, error: '存草稿失败：' + (up.error.message || '') };
        return { ok: true, version: st.draft.version, id: st.draft.id };
      }
      var ins = await cloud.database.from(TODO_TABLE).insert({
        org_id: TODO_ORG, level: todoLevelOr(level),
        version: st.nextVersion, status: 'draft',
        payload: clean, updated_at: now
      });
      if (ins.error) return { ok: false, error: '存草稿失败：' + (ins.error.message || '') };
      return { ok: true, version: st.nextVersion };
    } catch (e) {
      return { ok: false, error: '存草稿出错：' + ((e && e.message) || e) };
    }
  }

  /* 发布：草稿 → published。
   * 草稿不存在（比如只想把某一版重发一次）就复制最新已发布版成新版本。 */
  async function todoTplPublish(level, uid) {
    var st = await todoTplState(level);
    if (!st.ok) return st;
    var now = new Date().toISOString();
    try {
      if (st.draft) {
        var up = await cloud.database.from(TODO_TABLE)
          .update({ status: 'published', published_by: String(uid || ''), published_at: now, updated_at: now })
          .eq('id', st.draft.id);
        if (up.error) return { ok: false, error: '发布失败：' + (up.error.message || '') };
        return { ok: true, version: st.draft.version };
      }
      if (!st.published) return { ok: false, error: '还没有任何内容可以发布' };
      var ins = await cloud.database.from(TODO_TABLE).insert({
        org_id: TODO_ORG, level: todoLevelOr(level), version: st.nextVersion,
        status: 'published', payload: st.published.payload,
        published_by: String(uid || ''), published_at: now, updated_at: now
      });
      if (ins.error) return { ok: false, error: '发布失败：' + (ins.error.message || '') };
      return { ok: true, version: st.nextVersion };
    } catch (e) {
      return { ok: false, error: '发布出错：' + ((e && e.message) || e) };
    }
  }

  /* 撤掉草稿（丢弃本次未发布的改动）：把 draft 行的 payload 退回已发布版。
   * 没删除权限，所以是"覆盖回去"而不是"删掉"。 */
  async function todoTplDiscardDraft(level) {
    var st = await todoTplState(level);
    if (!st.ok) return st;
    if (!st.draft) return { ok: true };
    var base = st.published ? st.published.payload : todoTplSeed(level);
    var up = await cloud.database.from(TODO_TABLE)
      .update({ payload: base, updated_at: new Date().toISOString() }).eq('id', st.draft.id);
    if (up.error) return { ok: false, error: '撤销失败：' + (up.error.message || '') };
    return { ok: true };
  }
