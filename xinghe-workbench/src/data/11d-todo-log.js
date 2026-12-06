  /* ============================================================
   * 升学待办 · 留痕与判定（2026-11-28）
   *
   * 老师填的每条记录都是追加的，不覆盖、不真删（撤销只打标记）。
   * 判定在这一层做完，界面只负责上色 —— 同一套规则三处复用
   * （矩阵格子、我的待办、导出），别在界面里重写一遍。
   *
   * 两种证据，别混：
   *   任务级 evidence：每个格子里必须有东西（图 / 文字 / 两者）
   *   组级 proof    ：整组做完了要交给教总或校长的考核截图，一个班一份
   * ============================================================ */

  var TODO_EV_NAME = { photo: '照片', text: '文字说明', either: '照片或文字', choice: '打勾选择' };

  /* 老师任务的固定 student_id：老师任务按班级一份，不按学生，
   * 但复用 todoLog 表存留痕，所以用一个不可能跟学生 id 撞的固定值。 */
  var TODO_TEACHER_SID = '__teacher__';

  function todoToday() {
    var d = new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  /* 占位词不算备注：老师顺手打「无」「未提及」等于没写 */
  function todoTextOk(txt) {
    var s = String(txt || '').trim();
    if (s.length < 2) return false;
    return !/^(无|没有|未提及|不详|暂无|—|-|－|\/|N\/A|na)$/i.test(s);
  }

  function todoPhotosOf(rec) {
    return (rec && Array.isArray(rec.photos)) ? rec.photos.filter(function (p) { return p && p.path; }) : [];
  }

  /* ---------- 记录读写 ---------- */

  function todoRecOf(classId, studentId, taskId) {
    var hit = null;
    (db.todoLog || []).forEach(function (r) {
      if (r.revoked) return;
      if (r.class_id !== classId || r.student_id !== studentId || r.task_id !== taskId) return;
      if (!hit || (r.updated_at || 0) > (hit.updated_at || 0)) hit = r;
    });
    return hit;
  }

  function todoProofOf(classId, periodId) {
    var hit = null;
    (db.todoProof || []).forEach(function (r) {
      if (r.revoked) return;
      if (r.class_id !== classId || r.period_id !== periodId) return;
      if (!hit || (r.updated_at || 0) > (hit.updated_at || 0)) hit = r;
    });
    return hit;
  }

  function todoUpsert(field, key, patch) {
    ensure();
    if (!db[field]) db[field] = [];
    var rec = null;
    (db[field] || []).forEach(function (r) {
      if (r.revoked) return;
      var same = true;
      Object.keys(key).forEach(function (k) { if (r[k] !== key[k]) same = false; });
      if (same) rec = r;
    });
    var now = Date.now();
    if (!rec) {
      rec = Object.assign({ id: todoNewId('tl') }, key, {
        created_at: now, updated_at: now, revoked: false
      });
      db[field].push(rec);
    }
    Object.keys(patch || {}).forEach(function (k) { rec[k] = patch[k]; });
    rec.updated_at = now;
    save();
    return rec;
  }

  function todoSetRecord(classId, studentId, taskId, patch) {
    var p = Object.assign({}, patch || {});
    p.class_id = classId;
    p.student_id = studentId;
    p.task_id = taskId;
    if (p.done_at === undefined) p.done_at = todoToday();
    return todoUpsert('todoLog', { class_id: classId, student_id: studentId, task_id: taskId }, p);
  }

  function todoSetProof(classId, periodId, patch) {
    var p = Object.assign({}, patch || {});
    p.class_id = classId;
    p.period_id = periodId;
    if (p.at === undefined) p.at = todoToday();
    return todoUpsert('todoProof', { class_id: classId, period_id: periodId }, p);
  }

  /* 撤销：不删记录，只打标记。谁在什么时候撤的都要留得住 ——
   * 集团检查看的是"有没有做过"，不是"现在还剩什么"。 */
  function todoRevokeRecord(id, by) {
    ensure();
    var rec = (db.todoLog || []).filter(function (r) { return r.id === id; })[0];
    if (!rec || rec.revoked) return { ok: false, error: '记录不存在' };
    rec.revoked = true;
    rec.revoked_at = Date.now();
    rec.revoked_by = String(by || '');
    rec.updated_at = Date.now();
    save();
    return { ok: true };
  }

  /* ---------- 判定 ----------
   * 五态：done 已完成 / lack 缺证据 / overdue 逾期 / todo 该做没做 / future 未到
   * 外加 dup 重复用图（在 done 的基础上再挂一个标记） */
  function todoJudge(rec, task, lessonNo, startFrom) {
    var ln = parseInt(lessonNo, 10) || 1;
    var from = parseInt(task.lessonFrom, 10) || 1;
    var to = parseInt(task.lessonTo, 10) || from;
    /* 考核起点（2026-11-28）：整步都在起点之前的，不纳入、不催、不算逾期。
     * 中途开始用的班全靠这条，否则一上来满屏红，页面直接废掉。
     * 已经填过的照常显示成「已填」—— 留痕不因为改起点而消失。 */
    var start = parseInt(startFrom, 10) || 1;
    if (!rec) {
      if (to < start) return { state: 'skip', why: '第 ' + start + ' 课之前，不纳入考核' };
      if (ln > to) return { state: 'overdue', why: 'lesson ' + to + ' 就该做了' };
      if (ln < from) return { state: 'future', why: '第 ' + from + ' 课才要' };
      return { state: 'todo', why: '该做了还没填' };
    }
    var photos = todoPhotosOf(rec);
    var hasText = todoTextOk(rec.note);
    /* 提交类型（2026-12-06）：photo/text/either/choice */
    var ty = task.type || task.evidence || 'either';
    var ok;
    if (ty === 'photo') ok = photos.length > 0;
    else if (ty === 'text') ok = hasText;
    else if (ty === 'choice') ok = !!rec.choice && todoTextOk(rec.choice);
    else ok = (photos.length > 0 || hasText);
    if (!ok) {
      return {
        state: 'lack',
        why: ty === 'photo' ? '这一步要照片'
          : (ty === 'text' ? '这一步要写说明'
            : (ty === 'choice' ? '这一步要选一下'
              : '照片和说明都空着'))
      };
    }
    /* 备注策略（2026-12-06）：必填却没写备注，算缺证据 */
    var notePolicy = task.note || 'optional';
    if (notePolicy === 'required' && !hasText) {
      return { state: 'lack', why: '这一步还要写备注' };
    }
    return { state: 'done', why: '', photos: photos.length, text: hasText };
  }

  /* 同一张图交了两个任务 → 后交的那个标重复。
   * 人工检查看得出来的事，系统也必须能看出来。 */
  function todoDupSha(classId, studentId) {
    var seen = {};
    var dup = {};
    (db.todoLog || []).forEach(function (r) {
      if (r.revoked) return;
      if (r.class_id !== classId || r.student_id !== studentId) return;
      todoPhotosOf(r).forEach(function (p) {
        var s = p.sha || '';
        if (!s) return;
        if (seen[s] && seen[s] !== r.task_id) { dup[r.task_id] = 1; }
        else seen[s] = r.task_id;
      });
    });
    return dup;
  }

  /* ---------- 一个班的全貌 ----------
   * 页面只调这一个函数，需要的东西都在里面，避免反复遍历。 */
  function todoBoard(classId) {
    ensure();
    var cls = db.classes.filter(function (c) { return c.id === classId; })[0];
    if (!cls) return null;
    var level = todoLevelOr(cls.level);
    var cached = (db.todoTpl || {})[level] || null;
    var payload = cached && cached.payload ? cached.payload : null;
    var lessonNo = parseInt(cls.lesson_no, 10) || 1;
    var todoFrom = parseInt(cls.todo_from, 10) || 1;
    /* 空模板等于没有模板：periods 是空的还当有模板，页面会出来一张零列的空表 */
    var hasTpl = !!(payload && Array.isArray(payload.periods) && payload.periods.length);

    var flat = payload ? todoTplFlat(payload) : [];
    var teacherFlat = payload ? todoTplTeacherFlat(payload) : [];
    /* 按名单原序（= 老师加人的顺序），不按字码排 —— 按 Unicode 排出来
     * 「倪/谭/贾」这种顺序对老师是乱的，找个人要扫一遍整列。 */
    var students = db.students.filter(function (s) { return s.class_id === classId; });

    /* 全部任务列一次性铺出来（2026-11-28 按老师要求改）：
     * 老师要一开始就看到完整的流程会有哪几步，而不是上一节课冒一列。
     * 还没到的课次用「未到」灰着显示，不算进「应完成」，也不催。
     * 这样也方便提前把下一步做了（提前填不会被判逾期）。 */
    var cols = flat;

    var cells = {};
    var stat = { done: 0, lack: 0, overdue: 0, todo: 0, future: 0, dup: 0 };
    var dueTotal = 0;

    students.forEach(function (s) {
      var dup = todoDupSha(classId, s.id);
      cells[s.id] = {};
      flat.forEach(function (x) {
        var rec = todoRecOf(classId, s.id, x.task.id);
        var j = todoJudge(rec, x.task, lessonNo, todoFrom);
        if (j.state === 'done' && dup[x.task.id]) {
          j.state = 'dup';
          j.why = '这张图和别的步骤重复了';
        }
        cells[s.id][x.task.id] = { state: j.state, why: j.why, rec: rec, task: x.task };
        if (j.state === 'skip') return;
        if (lessonNo >= parseInt(x.task.lessonFrom, 10)) {
          dueTotal += 1;
          if (j.state === 'done') stat.done += 1;
          else if (j.state === 'lack') stat.lack += 1;
          else if (j.state === 'overdue') stat.overdue += 1;
          else if (j.state === 'dup') { stat.dup += 1; stat.done += 1; }
          else if (j.state === 'todo') stat.todo += 1;
          else if (j.state === 'future') stat.future += 1;
        }
      });
    });

    /* 老师任务：按班级一份，student_id 用固定值 '__teacher__'，跟学生留痕共用 todoLog 表 */
    var teacherCells = {};
    var teacherStat = { done: 0, lack: 0, overdue: 0, todo: 0, future: 0 };
    teacherFlat.forEach(function (x) {
      var rec = todoRecOf(classId, TODO_TEACHER_SID, x.task.id);
      var j = todoJudge(rec, x.task, lessonNo, todoFrom);
      teacherCells[x.task.id] = { state: j.state, why: j.why, rec: rec, task: x.task };
      if (j.state === 'done') teacherStat.done += 1;
      else if (j.state === 'lack') teacherStat.lack += 1;
      else if (j.state === 'overdue') teacherStat.overdue += 1;
      else if (j.state === 'todo') teacherStat.todo += 1;
      else if (j.state === 'future') teacherStat.future += 1;
    });

    return {
      cls: cls, level: level, levelName: todoLevelName(level),
      version: cached ? cached.version : 0,
      hasTpl: hasTpl, flat: flat, cols: cols,
      teacherFlat: teacherFlat, teacherCells: teacherCells, teacherStat: teacherStat,
      students: students, cells: cells,
      lessonNo: lessonNo, todoFrom: todoFrom, stat: stat, dueTotal: dueTotal,
      doneTotal: stat.done
    };
  }

  /* ---------- 我的待办：跨班清单 ----------
   * 按"逾期 → 该做 → 缺证据"排，一天过一遍用。 */
  function todoMyList() {
    ensure();
    var out = [];
    (db.classes || []).forEach(function (c) {
      if (c.closed) return;
      var b = todoBoard(c.id);
      if (!b || !b.hasTpl) return;
      b.students.forEach(function (s) {
        b.cols.forEach(function (x) {
          var cell = (b.cells[s.id] || {})[x.task.id];
          if (!cell) return;
          if (cell.state === 'done' || cell.state === 'future' || cell.state === 'skip') return;
          out.push({
            classId: c.id, className: c.name, level: b.levelName,
            studentId: s.id, studentName: s.name,
            taskId: x.task.id, taskName: x.task.name,
            groupName: x.groupName, periodName: x.periodName,
            state: cell.state, why: cell.why, lessonNo: b.lessonNo
          });
        });
      });
    });
    var rank = { overdue: 0, todo: 1, lack: 2, dup: 3 };
    out.sort(function (a, b) {
      var ra = rank[a.state] == null ? 9 : rank[a.state];
      var rb = rank[b.state] == null ? 9 : rank[b.state];
      if (ra !== rb) return ra - rb;
      if (a.className !== b.className) return a.className < b.className ? -1 : 1;
      return a.studentName < b.studentName ? -1 : 1;
    });
    return out;
  }

  /* ---------- 导出 ----------
   * 列结构对齐 Cici 现在那张表：学生一列，任务一列，格子里写填了什么。
   * 带 BOM，否则老师用 Excel 打开是乱码。 */
  function todoExportCsv(classId) {
    var b = todoBoard(classId);
    if (!b) return { ok: false, error: '班级不存在' };
    var head = ['序号', '学生'];
    b.flat.forEach(function (x) { head.push(x.periodName + '·' + x.task.name); });
    head.push('完成数', '应完成', '合规');
    var lines = [head.map(csvCell).join(',')];

    b.students.forEach(function (s, i) {
      var row = [String(i + 1), s.name];
      var done = 0, due = 0, bad = 0;
      b.flat.forEach(function (x) {
        var cell = (b.cells[s.id] || {})[x.task.id] || {};
        var st = cell.state;
        if (st === 'done' || st === 'dup') {
          var ty = x.task.type || x.task.evidence || 'either';
          if (ty === 'choice') {
            row.push(cell.rec && cell.rec.choice ? ('选「' + cell.rec.choice + '」') : '已选');
          } else {
            var ph = cell.rec ? todoPhotosOf(cell.rec).length : 0;
            row.push(ph ? (ph + ' 张图') : '文字');
          }
          done += 1;
        } else if (st === 'lack') { row.push('缺证据'); bad += 1; }
        else if (st === 'overdue') { row.push('逾期未填'); bad += 1; }
        else if (st === 'todo') { row.push('未填'); bad += 1; }
        else if (st === 'skip') { row.push('不纳入'); }
        else { row.push(''); }
        if (b.lessonNo >= parseInt(x.task.lessonFrom, 10)) due += 1;
      });
      row.push(String(done), String(due), bad ? '不合规' : '合规');
      lines.push(row.map(csvCell).join(','));
    });

    return {
      ok: true,
      csv: '\uFEFF' + lines.join('\r\n'),
      filename: '升学待办_' + String(b.cls.name || '班级').replace(/[\\/:*?"<>|]/g, '_') + '_' + todoToday() + '.csv'
    };
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
