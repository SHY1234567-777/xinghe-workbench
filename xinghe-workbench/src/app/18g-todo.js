  /* ============================================================
   * 升学待办 · 事件（2026-11-28）
   *
   * 单独一个文件挂自己的监听，不去挤 18-events.js ——
   * 那个文件已经很长，两边都在里面加容易互相踩。
   * ============================================================ */

  function todoPickFile(cb, capture) {
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    if (capture) inp.setAttribute('capture', 'environment');
    inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.addEventListener('change', function () {
      var f = inp.files && inp.files[0];
      if (f) cb(f);
      setTimeout(function () { if (inp.parentNode) inp.parentNode.removeChild(inp); }, 600);
    });
    inp.click();
  }

  /* 升学待办照片墙拖放（2026-12-07）：把图片拖到弹层照片墙即可逐张录入。
   * document 级委托，弹层重绘不用重新绑；只接管 #tdPhotoWall 内部，不影响别处拖拽。 */
  function bindTodoPhotoDrop() {
    if (window.__todoPhotoDropBound) return;
    window.__todoPhotoDropBound = 1;
    function wallOf(ev) {
      var t = ev.target;
      return (t && t.closest) ? t.closest('#tdPhotoWall') : null;
    }
    document.addEventListener('dragover', function (e) {
      var wall = wallOf(e);
      if (!wall) return;
      var types = (e.dataTransfer && e.dataTransfer.types) || [];
      if (Array.prototype.indexOf.call(types, 'Files') < 0) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {}
      wall.classList.add('drop-hot');
    });
    document.addEventListener('dragleave', function (e) {
      var wall = wallOf(e);
      if (wall && !wall.contains(e.relatedTarget)) wall.classList.remove('drop-hot');
    });
    document.addEventListener('drop', async function (e) {
      var wall = wallOf(e);
      if (!wall) return;
      e.preventDefault();
      wall.classList.remove('drop-hot');
      if (!S.todoCell) { toast('先选中一个格子再拖照片'); return; }
      var files = e.dataTransfer && e.dataTransfer.files;
      var imgs = [];
      Array.prototype.forEach.call(files || [], function (f) { if (logFileIsImage(f)) imgs.push(f); });
      if (!imgs.length) { toast('只认图片（jpg / png / webp）'); return; }
      var c = S.todoCell;
      for (var i = 0; i < imgs.length; i++) {
        var up = await DB.todoAddPhoto(c.classId, c.studentId, c.taskId, imgs[i]);
        if (!up.ok && !up.queued) { toast(up.error || '有一张没传上去'); }
      }
      await todoRefreshAll(true);
      toast('已录入 ' + imgs.length + ' 张');
    });
  }

  async function todoRefreshAll(keepCell) {
    await renderTodoBoard();
    if (keepCell && S.todoCell) await renderTodoCellModal();
  }

  /* ---------- change ---------- */
  document.addEventListener('change', async function (e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;

    if (t.hasAttribute && t.hasAttribute('data-tdcls')) {
      S.todoClass = t.value;
      await renderTodoBoard();
      return;
    }

    if (t.hasAttribute && t.hasAttribute('data-tdpicklevel')) {
      var lv = t.value;
      if (!lv) return;
      var r = await DB.todoSetClassLevel(S.todoClass, lv);
      if (!r.ok) { toast(r.error || '设置失败'); return; }
      toast('已设为' + DB.todoLevelName(lv));
      await DB.todoSyncTemplates([lv]);
      await renderTodoBoard();
      return;
    }

    if (t.hasAttribute && t.hasAttribute('data-tdlesson')) {
      var n = parseInt(t.value, 10);
      var rr = await DB.todoSetLessonNo(S.todoClass, n);
      if (!rr.ok) { toast(rr.error || '改不了'); return; }
      await renderTodoBoard();
      return;
    }

    /* 考核起点：第几课之前的不纳入 */
    if (t.hasAttribute && t.hasAttribute('data-tdfrom')) {
      var tf = parseInt(t.value, 10);
      var tr = await DB.todoSetTodoFrom(S.todoClass, tf);
      if (!tr.ok) { toast(tr.error || '改不了'); return; }
      await renderTodoBoard();
      return;
    }

    /* 模板编辑器：字段改动 */
    if (t.hasAttribute && t.hasAttribute('data-tdfield')) {
      var ed = S.todoTplEdit;
      if (!ed) return;
      var pi = parseInt(t.getAttribute('data-tdp'), 10);
      var gi = t.getAttribute('data-tdg');
      var ti = t.getAttribute('data-tdt');
      var tgi = t.getAttribute('data-tdtg');
      var tti = t.getAttribute('data-tdtt');
      var f = t.getAttribute('data-tdfield');
      var P = ed.working.periods[pi];
      if (!P) return;

      /* 老师任务组字段 */
      if (tgi != null) {
        if (!P.teacherGroups) P.teacherGroups = [];
        var TG = P.teacherGroups[parseInt(tgi, 10)];
        if (!TG) return;
        if (tti == null) {
          if (f === 'name') TG.name = t.value;
        } else {
          var TT = (TG.tasks || [])[parseInt(tti, 10)];
          if (!TT) return;
          applyTaskField(TT, f, t.value);
        }
        ed.dirty = true; markDirty();
        return;
      }

      if (gi == null) {
        /* 阶段级字段：name / lessonFrom / lessonTo */
        if (f === 'name') P.name = t.value;
        else P[f] = parseInt(t.value, 10) || 1;
      } else {
        var G = (P.groups || [])[parseInt(gi, 10)];
        if (!G) return;
        if (ti == null) {
          if (f === 'name') G.name = t.value;
        } else {
          var T = (G.tasks || [])[parseInt(ti, 10)];
          if (!T) return;
          applyTaskField(T, f, t.value);
        }
      }
      ed.dirty = true; markDirty();
      return;
    }
  });

  /* 任务字段的统一写入（学生/老师任务共用）：name/type/note/options/lessonFrom/lessonTo */
  function applyTaskField(T, f, value) {
    if (f === 'name') T.name = value;
    else if (f === 'type') {
      T.type = value;
      if (value === 'choice' && !T.options) T.options = ['是', '否'];
    }
    else if (f === 'note') T.note = value;
    else if (f === 'options') {
      T.options = value.split(/[,，]/).map(function (o) { return o.trim(); }).filter(function (o) { return o; });
    }
    else T[f] = parseInt(value, 10) || 1;
  }

  function markDirty() {
    var el = document.getElementById('tdDirty');
    if (el) { el.className = 'td-warn'; el.textContent = '有改动没保存'; }
  }

  /* ---------- click ---------- */
  document.addEventListener('click', async function (e) {
    var t = e.target;
    if (!t || !t.closest) return;

    var hit;

    /* 视图切换 */
    if ((hit = t.closest('[data-tdview]'))) {
      S.todoView = hit.getAttribute('data-tdview');
      await renderTodoBoard();
      return;
    }

    /* 打开格子 */
    if ((hit = t.closest('[data-tdcell]'))) {
      var st = hit.getAttribute('data-stu');
      var tk = hit.getAttribute('data-task');
      if (S.todoClass) openTodoCell(S.todoClass, st, tk);
      return;
    }

    /* 打开老师考核任务格子（一个班一份） */
    if ((hit = t.closest('[data-tdteachercell]'))) {
      var tk2 = hit.getAttribute('data-task');
      if (S.todoClass) openTodoCell(S.todoClass, '__teacher__', tk2);
      return;
    }

    /* 从「我的待办」点进来 */
    if ((hit = t.closest('[data-tdopen]'))) {
      S.todoClass = hit.getAttribute('data-cls');
      S.todoView = 'board';
      await renderTodoBoard();
      openTodoCell(hit.getAttribute('data-cls'), hit.getAttribute('data-stu'), hit.getAttribute('data-task'));
      return;
    }

    if (t.closest('[data-tdclosecell]')) { closeTodoCell(); return; }

    /* 打勾选择：点选项即存，立刻上色 */
    if ((hit = t.closest('[data-tdchoice]')) && S.todoCell) {
      var cc0 = S.todoCell;
      var choiceVal = hit.getAttribute('data-tdchoice');
      var rr0 = await DB.todoSaveRecord(cc0.classId, cc0.studentId, cc0.taskId, { choice: choiceVal });
      if (!rr0.ok) { toast(rr0.error || '保存失败'); return; }
      toast('已选「' + choiceVal + '」');
      await todoRefreshAll(true);
      return;
    }

    /* 存备注 / 标记完成 */
    if (t.closest('[data-tdsavecell]') && S.todoCell) {
      var c = S.todoCell;
      var noteEl = document.getElementById('tdNote');
      var note = noteEl ? noteEl.value : '';
      var r = await DB.todoSaveRecord(c.classId, c.studentId, c.taskId, { note: note });
      if (!r.ok) { toast(r.error || '保存失败'); return; }
      toast('已保存');
      await todoRefreshAll(true);
      return;
    }

    /* 撤销一条记录 */
    if (t.closest('[data-tdrevoke]') && S.todoCell) {
      var cc = S.todoCell;
      var b = await DB.todoBoard(cc.classId);
      var cell = b && b.cells[cc.studentId] && b.cells[cc.studentId][cc.taskId];
      if (!cell || !cell.rec) { toast('没有可撤销的记录'); return; }
      if (!confirm('撤销后这条留痕会被标记为已撤销（记录不删除，检查时能看到撤过）。确定？')) return;
      var rv = await DB.todoRevokeRecord(cell.rec.id);
      if (!rv.ok) { toast(rv.error || '撤销失败'); return; }
      toast('已撤销');
      await todoRefreshAll(true);
      return;
    }

    /* 删照片 */
    if ((hit = t.closest('[data-tdphotodel]')) && S.todoCell) {
      var idx = hit.getAttribute('data-tdphotodel');
      var c2 = S.todoCell;
      var dr = await DB.todoDropPhoto(c2.classId, c2.studentId, c2.taskId, idx);
      if (!dr.ok) { toast(dr.error || '删不掉'); return; }
      await todoRefreshAll(true);
      return;
    }

    /* 点缩略图看原图（× 已被上面的删除分支拦截）
     * 注意用 data-tdphoto 而不是 data-tdview：后者已被「视图切换」占用，会拦截点击。 */
    var tdPhoto = t.closest('[data-tdphoto]');
    if (tdPhoto) {
      openPhotoViewer(tdPhoto.getAttribute('data-tdphoto'));
      return;
    }

    /* 拍照 / 上传（学生任务 / 老师任务共用，student_id 决定存哪） */
    if (t.closest('[data-tdpickphoto]') && S.todoCell) {
      var c3 = S.todoCell;
      todoPickFile(async function (file) {
        toast('正在压缩上传…');
        var up = await DB.todoAddPhoto(c3.classId, c3.studentId, c3.taskId, file);
        if (up.ok) toast('照片已保存');
        else if (up.queued) toast('网络不稳，先排队，联网后自动补');
        else toast(up.error || '上传失败');
        await todoRefreshAll(true);
      }, true);
      return;
    }

    /* 一键把考核起点设成当前课次（中途开始用的班） */
    if (t.closest('[data-tdfromcur]')) {
      var b0 = await DB.todoBoard(S.todoClass);
      if (!b0) return;
      var fr = await DB.todoSetTodoFrom(S.todoClass, b0.lessonNo);
      if (!fr.ok) { toast(fr.error || '设置失败'); return; }
      toast('已从第 ' + b0.lessonNo + ' 课开始考核');
      await renderTodoBoard();
      return;
    }

    /* 导出 */
    if (t.closest('[data-tdexport]')) {
      var ex = await DB.todoExport(S.todoClass);
      if (!ex.ok) { toast(ex.error || '导出失败'); return; }
      todoDl(ex.filename, ex.csv, 'text/csv;charset=utf-8');
      toast('已导出，Excel 直接打开');
      return;
    }

    /* 手动重试队列 */
    if (t.closest('[data-tdflush]')) {
      toast('正在补传…');
      var fq = await DB.todoFlushQueue();
      toast(fq.sent ? ('补传了 ' + fq.sent + ' 张') : '还是传不上去，检查网络');
      await renderTodoBoard();
      return;
    }

    /* ---------- 模板编辑器 ---------- */
    if ((hit = t.closest('[data-tdtpllevel]'))) {
      var nl = hit.getAttribute('data-tdtpllevel');
      if (S.todoTplEdit && S.todoTplEdit.dirty) {
        if (!confirm('当前级别还有没保存的改动，切过去会丢。继续？')) return;
      }
      S.todoTplLevel = nl;
      S.todoTplEdit = null;
      await renderTodoBoard();
      return;
    }

    if ((hit = t.closest('[data-tdcopy]'))) {
      var from = hit.getAttribute('data-tdcopy');
      var ed0 = S.todoTplEdit;
      if (!ed0) return;
      if (ed0.working.periods.length && !confirm('会用「' + DB.todoLevelName(from) + '」的整棵树覆盖当前内容，确定？')) return;
      var src = await DB.todoTemplate(from);
      if (!src.ok) { toast(src.error || '读不到源模板'); return; }
      ed0.working = JSON.parse(JSON.stringify(src.working));
      ed0.dirty = true;
      toast('已复制，改完记得保存并发布');
      await renderTodoBoard();
      return;
    }

    if ((hit = t.closest('[data-tdaddperiod]'))) {
      var ed1 = S.todoTplEdit; if (!ed1) return;
      var id = 'p' + Date.now().toString(36);
      ed1.working.periods.push({
        id: id, name: '新阶段', lessonFrom: 1, lessonTo: 6, proof: null,
        groups: [{ id: id + 'g1', name: '新任务组', tasks: [] }]
      });
      ed1.dirty = true;
      await renderTodoBoard();
      return;
    }

    if ((hit = t.closest('[data-tdaddgroup]'))) {
      var ed2 = S.todoTplEdit; if (!ed2) return;
      var pi2 = parseInt(hit.getAttribute('data-tdaddgroup'), 10);
      var P2 = ed2.working.periods[pi2]; if (!P2) return;
      if (!P2.groups) P2.groups = [];
      P2.groups.push({ id: 'g' + Date.now().toString(36), name: '新任务组', tasks: [] });
      ed2.dirty = true;
      await renderTodoBoard();
      return;
    }

    if ((hit = t.closest('[data-tdaddtask]'))) {
      var ed3 = S.todoTplEdit; if (!ed3) return;
      var parts = hit.getAttribute('data-tdaddtask').split(',');
      var P3 = ed3.working.periods[parseInt(parts[0], 10)];
      var G3 = P3 && (P3.groups || [])[parseInt(parts[1], 10)];
      if (!G3) return;
      if (!G3.tasks) G3.tasks = [];
      G3.tasks.push({
        id: 't' + Date.now().toString(36), name: '新任务',
        lessonFrom: P3.lessonFrom, lessonTo: P3.lessonTo, type: 'either', note: 'optional'
      });
      ed3.dirty = true;
      await renderTodoBoard();
      return;
    }

    /* 老师任务组增删 */
    if ((hit = t.closest('[data-tdaddteachergroup]'))) {
      var e1 = S.todoTplEdit; if (!e1) return;
      var pi1 = parseInt(hit.getAttribute('data-tdaddteachergroup'), 10);
      var P1 = e1.working.periods[pi1]; if (!P1) return;
      if (!P1.teacherGroups) P1.teacherGroups = [];
      P1.teacherGroups.push({ id: 'tg' + Date.now().toString(36), name: '老师考核', tasks: [] });
      e1.dirty = true;
      await renderTodoBoard();
      return;
    }

    if ((hit = t.closest('[data-tdaddteachertask]'))) {
      var e2 = S.todoTplEdit; if (!e2) return;
      var pp = hit.getAttribute('data-tdaddteachertask').split(',');
      var P2t = e2.working.periods[parseInt(pp[0], 10)];
      var TG = P2t && (P2t.teacherGroups || [])[parseInt(pp[1], 10)];
      if (!TG) return;
      if (!TG.tasks) TG.tasks = [];
      TG.tasks.push({
        id: 'tt' + Date.now().toString(36), name: '新考核',
        lessonFrom: P2t.lessonFrom, lessonTo: P2t.lessonTo, type: 'photo', note: 'optional'
      });
      e2.dirty = true;
      await renderTodoBoard();
      return;
    }

    if ((hit = t.closest('[data-tddelteachergroup]'))) {
      var e3 = S.todoTplEdit; if (!e3) return;
      var gg = hit.getAttribute('data-tddelteachergroup').split(',');
      var P3t = e3.working.periods[parseInt(gg[0], 10)];
      if (!P3t || !P3t.teacherGroups) return;
      if (!confirm('删掉这个老师任务组？')) return;
      P3t.teacherGroups.splice(parseInt(gg[1], 10), 1);
      e3.dirty = true;
      await renderTodoBoard();
      return;
    }

    if ((hit = t.closest('[data-tddelteachertask]'))) {
      var e4 = S.todoTplEdit; if (!e4) return;
      var dd = hit.getAttribute('data-tddelteachertask').split(',');
      var P4t = e4.working.periods[parseInt(dd[0], 10)];
      var TG4 = P4t && (P4t.teacherGroups || [])[parseInt(dd[1], 10)];
      if (!TG4) return;
      if (!confirm('删掉这个老师任务？')) return;
      TG4.tasks.splice(parseInt(dd[2], 10), 1);
      e4.dirty = true;
      await renderTodoBoard();
      return;
    }

    if ((hit = t.closest('[data-tdarch]'))) {
      var ed4 = S.todoTplEdit; if (!ed4) return;
      var a = hit.getAttribute('data-tdarch').split(',');
      var T4 = ed4.working.periods[parseInt(a[0], 10)].groups[parseInt(a[1], 10)].tasks[parseInt(a[2], 10)];
      if (!T4) return;
      /* 归档不是删除：老师已经填过的留痕还挂在 id 上，恢复得回来 */
      if (!confirm('归档后老师那边不再显示这一步，但已填的记录保留、可恢复。继续？')) return;
      T4.archived = true;
      ed4.dirty = true;
      await renderTodoBoard();
      return;
    }

    if ((hit = t.closest('[data-tdunarch]'))) {
      var ed5 = S.todoTplEdit; if (!ed5) return;
      var u = hit.getAttribute('data-tdunarch').split(',');
      var T5 = ed5.working.periods[parseInt(u[0], 10)].groups[parseInt(u[1], 10)].tasks[parseInt(u[2], 10)];
      if (!T5) return;
      delete T5.archived;
      ed5.dirty = true;
      await renderTodoBoard();
      return;
    }

    if ((hit = t.closest('[data-tddelperiod]'))) {
      var ed6 = S.todoTplEdit; if (!ed6) return;
      var pi6 = parseInt(hit.getAttribute('data-tddelperiod'), 10);
      if (!confirm('删掉这个阶段？已经填过的记录会看不到（发布后老师那边会少一整块）。')) return;
      ed6.working.periods.splice(pi6, 1);
      ed6.dirty = true;
      await renderTodoBoard();
      return;
    }

    if ((hit = t.closest('[data-tddelgroup]'))) {
      var ed7 = S.todoTplEdit; if (!ed7) return;
      var gg = hit.getAttribute('data-tddelgroup').split(',');
      var P7 = ed7.working.periods[parseInt(gg[0], 10)];
      if (!P7) return;
      if (!confirm('删掉这个任务组？（建议用归档，别真删）')) return;
      P7.groups.splice(parseInt(gg[1], 10), 1);
      ed7.dirty = true;
      await renderTodoBoard();
      return;
    }

    /* 历史版本：展开 / 收起 */
    if ((hit = t.closest('[data-tdhist]'))) {
      S.todoTplHistOpen = hit.getAttribute('data-tdhist') === '1';
      if (!S.todoTplHistOpen) S.todoTplHist = null;
      await renderTodoBoard();
      return;
    }

    /* 用某一版重建草稿（回滚） */
    if ((hit = t.closest('[data-tdroll]'))) {
      var rv = hit.getAttribute('data-tdroll');
      if (!confirm('把 v' + rv + ' 的内容复制成一份新草稿？\n现有草稿会被替换，之后还要点「发布」才生效。')) return;
      var lvlR = S.todoTplEdit ? S.todoTplEdit.level : S.todoTplLevel;
      var rb = await DB.todoTplRollback(lvlR, rv);
      if (!rb.ok) { toast(rb.error || '回滚失败'); return; }
      toast('已用 v' + rb.from + ' 重建草稿，检查后点发布');
      S.todoTplEdit = null;
      S.todoTplHist = null;
      await renderTodoBoard();
      return;
    }

    if (t.closest('[data-tdsavedraft]')) {
      var ed8 = S.todoTplEdit; if (!ed8) return;
      var sv = await DB.todoSaveDraft(ed8.level, ed8.working);
      if (!sv.ok) { toast(sv.error || '保存失败'); return; }
      toast('草稿已保存（v' + sv.version + '）');
      S.todoTplEdit = null;
      await renderTodoBoard();
      return;
    }

    if (t.closest('[data-tdpublish]')) {
      var ed9 = S.todoTplEdit; if (!ed9) return;
      var cnt = 0, tasks = 0;
      ed9.working.periods.forEach(function (p) {
        cnt += 1;
        (p.groups || []).forEach(function (g) {
          tasks += (g.tasks || []).filter(function (x) { return !x.archived; }).length;
        });
      });
      if (!confirm('发布「' + DB.todoLevelName(ed9.level) + '」：' + cnt + ' 个阶段 / ' + tasks + ' 个任务。\n发布后所有班老师会看到这份清单。确定？')) return;
      var s1 = await DB.todoSaveDraft(ed9.level, ed9.working);
      if (!s1.ok) { toast(s1.error || '发布前保存失败'); return; }
      var pb = await DB.todoPublish(ed9.level);
      if (!pb.ok) { toast(pb.error || '发布失败'); return; }
      toast('已发布 v' + pb.version + '，老师那边刷新就能看到');
      S.todoTplEdit = null;
      await renderTodoBoard();
      return;
    }

    if (t.closest('[data-tddiscard]')) {
      if (!confirm('丢弃未保存的改动，回到线上版本？')) return;
      var lvl = S.todoTplEdit ? S.todoTplEdit.level : S.todoTplLevel;
      var dc = await DB.todoDiscardDraft(lvl);
      if (!dc.ok) { toast(dc.error || '撤销失败'); return; }
      toast('已回到线上版本');
      S.todoTplEdit = null;
      await renderTodoBoard();
      return;
    }

    if (t.closest('[data-tdpreview]')) {
      var lvl2 = S.todoTplLevel || 'star1';
      var cls = (await DB.listClasses()).filter(function (c) { return c.level === lvl2; })[0];
      if (!cls) { toast('还没有' + DB.todoLevelName(lvl2) + '的班，建一个再看'); return; }
      S.todoClass = cls.id;
      S.todoView = 'board';
      await renderTodoBoard();
      return;
    }
  });
