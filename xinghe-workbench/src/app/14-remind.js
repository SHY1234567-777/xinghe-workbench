  /* ============================================================
   * 提醒中心（批次 2）
   * 规则全在数据层 attention()，这里只负责展示和「稍后」。
   * ============================================================ */
  async function renderRemind() {
    var view = document.getElementById('view');
    if (!S.remindData) {
      view.innerHTML = '<div class="skel"><i></i><i></i><i></i></div>';
    }
    var res = await DB.attention();
    S.remindData = res;

    /* 2026-12-07 按老师规定重排：周待办 → 上课 → 出勤 → 班级今天的事 →
     * 咨询阶段 → 学生状态。顺序就是老师一天里的思考顺序。 */
    var groups = [
      { key: 'routine', name: '今天的例行' },
      { key: 'todo', name: '待办到期' },
      { key: 'class', name: '上课提醒' },
      { key: 'attend', name: '出勤没记' },
      { key: 'classplan', name: '班级今天有事' },
      { key: 'consult', name: '咨询窗口到点' },
      { key: 'consultnext', name: '下一咨没排期' },
      { key: 'todolack', name: '升学待办欠着' },
      { key: 'status', name: '状态 2 周没变' },
      { key: 'profile', name: '信息待更新' },
      { key: 'hw', name: '作业欠交' }
    ];

    var h = '';
    /* 副标题按分组动态拼，以后再加规则不用改这里 */
    var subTxt = groups.map(function (g) {
      return g.name + ' ' + (res.counts[g.key] || 0);
    }).join(' · ');
    h += '<div class="pagehead"><div class="ph-txt"><h1>提醒中心</h1>' +
         '<span class="ph-sub">共 ' + res.counts.total + ' 条 · ' + subTxt + '</span></div>' +
         '<div class="ph-ops">' +
         '<button class="btn-ghost" data-nav="#/remindpush">微信提醒设置</button>' +
         (res.counts.total > 0
           ? '<button class="btn-ghost" data-remindclear="1">清空全部提醒</button>' : '') +
         '</div></div>';

    if (!res.items.length) {
      h += emptyState({
        icon: '✓', title: '都处理完了',
        desc: '待办、上课、作业、学生状态和档案都没有要提醒的事。',
        btns: ''
      });
      view.innerHTML = h; renderAllModals(); return;
    }

    groups.forEach(function (g) {
      var items = res.items.filter(function (x) { return x.kind === g.key; });
      if (!items.length) return;
      h += '<div class="rmgroup"><div class="rg-h">' + g.name + '<b>' + items.length + '</b></div>';
      items.forEach(function (it) {
        h += '<div class="rmitem' + (it.level === 'high' ? ' hot' : '') + '">' +
             '<div class="ri-b"><b>' + esc(it.title) + '</b>' +
             (it.detail ? '<span>' + esc(it.detail) + '</span>' : '') + '</div>' +
             '<div class="ri-f">' +
             '<button class="mini" data-remindgo="' + esc(it.route) + '">去处理</button>' +
             '<button class="mini ghost" data-remindsnooze="' + esc(it.id) + '">稍后</button>' +
             '</div></div>';
      });
      h += '</div>';
    });

    view.innerHTML = h;
    renderAllModals();
  }

