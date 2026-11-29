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
      var f = t.getAttribute('data-tdfield');
      var P = ed.working.periods[pi];
      if (!P) return;
      if (gi == null) {
        P[f] = (f === 'name') ? t.value : (parseInt(t.value, 10) || 1);
      } else {
        var G = (P.groups || [])[parseInt(gi, 10)];
        if (!G) return;
        if (ti == null) {
          if (f === 'name') G.name = t.value;
          else if (f === 'proofType') {
            G.proof = t.value ? { type: t.value, label: (G.proof && G.proof.label) || '' } : null;
          } else if (f === 'proofLabel') {
            if (G.proof) G.proof.label = t.value;
          }
        } else {
          var T = (G.tasks || [])[parseInt(ti, 10)];
          if (!T) return;
          if (f === 'name') T.name = t.value;
          else if (f === 'evidence') T.evidence = t.value;
          else T[f] = parseInt(t.value, 10) || 1;
        }
      }
      ed.dirty = true;
      var el = document.getElementById('tdDirty');
      if (el) { el.className = 'td-warn'; el.textContent = '有改动没保存'; }
      return;
    }
  });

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

    /* 从「我的待办」点进来 */
    if ((hit = t.closest('[data-tdopen]'))) {
      S.todoClass = hit.getAttribute('data-cls');
      S.todoView = 'board';
      await renderTodoBoard();
      openTodoCell(hit.getAttribute('data-cls'), hit.getAttribute('data-stu'), hit.getAttribute('data-task'));
      return;
    }

    if (t.closest('[data-tdclosecell]')) { closeTodoCell(); return; }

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

    /* 拍照 / 上传（学生任务） */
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

    /* 组级凭证面板 */
    if ((hit = t.closest('[data-tdproof]'))) {
      await openTodoProof(S.todoClass, hit.getAttribute('data-tdproof'));
      return;
    }
    if (t.closest('[data-tdcloseproof]')) {
      var root0 = document.getElementById('modalRoot');
      if (root0) root0.innerHTML = '';
      return;
    }
    if (t.closest('[data-tdpickproof]')) {
      todoPickFile(async function (file) {
        toast('正在压缩上传…');
        var gid = S.todoProofGid;
        var up = await DB.todoAddProofPhoto(S.todoClass, gid, file);
        if (up.ok) toast('凭证已保存');
        else if (up.queued) toast('先排队，联网后自动补');
        else toast(up.error || '上传失败');
        await renderTodoBoard();
        await openTodoProof(S.todoClass, gid);
      }, true);
      /* 当前打开的是哪个组：从标题里反查太脆，存一份 */
      return;
    }
    if (t.closest('[data-tdsaveproof]')) {
      var gid2 = S.todoProofGid;
      var pn = document.getElementById('tdProofNote');
      var pr = await DB.todoSaveProof(S.todoClass, gid2, { note: pn ? pn.value : '' });
      if (!pr.ok) { toast(pr.error || '保存失败'); return; }
      toast('已保存');
      await renderTodoBoard();
      await openTodoProof(S.todoClass, gid2);
      return;
    }
    if ((hit = t.closest('[data-tdproofdel]'))) {
      var gid3 = S.todoProofGid;
      var dr2 = await DB.todoDropProofPhoto(S.todoClass, gid3, hit.getAttribute('data-tdproofdel'));
      if (!dr2.ok) { toast(dr2.error || '删不掉'); return; }
      await renderTodoBoard();
      await openTodoProof(S.todoClass, gid3);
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
        id: id, name: '新阶段', lessonFrom: 1, lessonTo: 6,
        groups: [{ id: id + 'g1', name: '新任务组', proof: null, tasks: [] }]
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
      P2.groups.push({ id: 'g' + Date.now().toString(36), name: '新任务组', proof: null, tasks: [] });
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
        lessonFrom: P3.lessonFrom, lessonTo: P3.lessonTo, evidence: 'either'
      });
      ed3.dirty = true;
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

  /* 打开组级凭证面板时记住是哪个组 —— 按钮上带 groupId 会跟标题对不上 */
  document.addEventListener('click', function (e) {
    var hit = e.target && e.target.closest && e.target.closest('[data-tdproof]');
    if (hit) S.todoProofGid = hit.getAttribute('data-tdproof');
  }, true);
