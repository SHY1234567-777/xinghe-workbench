  /* ============================================================
   * 升学跟进看板（批次 1）
   * 和「升学情况」列表看的是同一份数据，只是换了视图。
   * 状态不另存一份，永远读 students.current_status，改状态走 DB.setStatus。
   * ============================================================ */
  async function renderFollow() {
    var classes = await DB.listClasses();
    var view = document.getElementById('view');
    if (!classes.length) {
      view.innerHTML = emptyState({
        icon: '▤', title: '还没有班级',
        desc: '升学跟进挂在班级学生上。先建一个班。',
        btns: '<button class="btn-primary" data-newclass="1">新建班级</button>'
      });
      renderAllModals(); return;
    }
    var rows = await DB.listFollowUps({ classId: S.followClass || '' });

    /* 过滤。已结课班的学生 quietDays 是 null，所以「2 周没变更」筛选天然不命中它们。 */
    var list = rows.filter(function (r) {
      if (S.followOnly === 'todo' && !(r.nextDate && r.nextDate <= DB.today())) return false;
      if (S.followOnly === 'quiet' && !(!r.closed && r.quietDays != null && r.quietDays >= 14)) return false;
      return true;
    });

    /* 顶部三个数字：需跟进 / 没变更只算在读班，已转化按全部算
     * （结课不等于没转化，这个数字不能因为结课就变小）。 */
    var dueN = rows.filter(function (r) { return !r.closed && r.nextDate && r.nextDate <= DB.today(); }).length;
    var quietN = rows.filter(function (r) { return !r.closed && r.quietDays != null && r.quietDays >= 14; }).length;
    var enrolledN = rows.filter(function (r) { return r.promotion && r.promotion.enrolled; }).length;

    var h = '';
    /* 标题交给顶上的二级 tab；这个 segctrl 是同一份跟进数据的两种看法，保留 */
    h += '<div class="pagehead"><div class="ph-txt">' +
         '<span class="ph-sub" style="margin-top:0">本周需跟进 ' + dueN + ' 人 · 超过 2 周没变更 ' + quietN + ' 人 · 本级已转化 ' + enrolledN + ' 人</span></div>' +
         '<div class="ph-ops"><div class="segctrl">' +
         '<button data-followview="list">列表</button>' +
         '<button class="on" data-followview="board">看板</button>' +
         '</div></div></div>';

    h += '<div class="showbar">' +
         '<select class="sel" data-followcls="1"><option value="">全部班级</option>' +
         classes.map(function (c) {
           return '<option value="' + c.id + '"' + (c.id === S.followClass ? ' selected' : '') + '>' +
                  esc(c.name) + (c.closed ? '（已结课）' : '') + '</option>';
         }).join('') + '</select>' +
         '<div class="segctrl">' +
         '<button class="' + (S.followOnly === 'all' ? 'on' : '') + '" data-followonly="all">全部</button>' +
         '<button class="' + (S.followOnly === 'todo' ? 'on' : '') + '" data-followonly="todo">今天该跟</button>' +
         '<button class="' + (S.followOnly === 'quiet' ? 'on' : '') + '" data-followonly="quiet">2 周没变更</button>' +
         '</div></div>';

    if (!rows.length) {
      h += '<div class="sres-none" style="padding:30px;text-align:center">还没有学生<br>' +
           '<span class="small">先在班级里加学生，这里会自动出现</span></div>';
      view.innerHTML = h; renderAllModals(); return;
    }

    /* 8 个阶段区块，从上到下；学生多就在区块内换行，不用左右滚 */
    h += '<div class="fboard">';
    DB.STATUSES.forEach(function (st) {
      var col = list.filter(function (r) { return r.statusId === st.id; });
      h += '<div class="fcol' + (col.length ? '' : ' empty') + '"><div class="fcol-h">' + esc(st.name) + '<b>' + col.length + '</b></div>' +
           '<div class="fcol-b">';
      if (!col.length) {
        h += '<div class="fcol-empty">暂无</div>';
      }
      col.forEach(function (r) {
        /* 结课班学生不标红、不报天数：quietDays 已经是 null，这里再显式拦一道，
         * 免得以后有人改 listFollowUps 忘了这个约定。 */
        var warn = !r.closed && r.quietDays != null && r.quietDays >= 14;
        var soon = !r.closed && r.nextDate && r.nextDate <= DB.today();
        var f = r.flags || {};
        h += '<button class="fcard' + (warn ? ' warn' : '') + (r.closed ? ' closed' : '') + '" data-followcard="' + r.studentId + '">' +
             '<span class="fc-n">' + esc(r.name) + (r.enName ? '<em>' + esc(r.enName) + '</em>' : '') +
             (f.market_joint ? '<span class="fx fx-mj">市场</span>' : '') +
             (f.maker ? '<span class="fx fx-mk">创客</span>' : '') +
             (f.growth_confirmed ? '<span class="fx fx-gc">确认成长</span>' : '') + '</span>' +
             '<span class="fc-c">' + esc((classes.filter(function (c) { return c.id === r.classId; })[0] || {}).name || '') + '</span>' +
             '<span class="fc-c">' + esc(promotionDescription(r.promotion)) + '</span>' +
             (r.nextAction ? '<span class="fc-a">' + esc(r.nextAction) + '</span>' : '') +
             '<span class="fc-m">' +
             (soon ? '<b class="fc-due">⏰ ' + esc(r.nextDate) + '</b>' : '') +
             (warn ? '<b class="fc-warn">' + r.quietDays + ' 天没变更</b>' : '') +
             (r.closed ? '<b class="fc-closed">已结课 · 不用跟进</b>' : '') +
             '</span></button>';
      });
      h += '</div></div>';
    });
    h += '</div>';

    /* 右侧抽屉：跟进详情 */
    if (S.followDrawer) {
      var r = rows.filter(function (x) { return x.studentId === S.followDrawer; })[0];
      if (r) {
        var fu = await DB.getFollowUp(r.studentId);
        h += '<div class="fdrawer">' +
             '<div class="fd-h"><b>' + esc(r.name) + '</b><em>' + esc(r.enName || '') + '</em>' +
             '<button class="mini ghost" data-followclose="1" style="margin-left:auto">关</button></div>' +
             '<div class="fd-b">' +
             /* 一个班结课了就写明白，否则老师会以为保存没生效（待办没生成） */
             (r.closed ? '<div class="fd-note">这个班已结课，不用再跟进；保存只改信息，不会生成待办。</div>' : '') +
             '<label class="sf-lab">当前状态（改了就同步到升学情况）</label>' +
             '<select class="sel" data-fustatus="' + r.studentId + '">' +
             DB.STATUSES.map(function (st) {
               return '<option value="' + st.id + '"' + (st.id === r.statusId ? ' selected' : '') + '>' + esc(st.name) + '</option>';
             }).join('') + '</select>' +
             '<label class="sf-lab">下一步做什么</label>' +
             '<input class="sel" id="fuNext" maxlength="60" value="' + esc(fu.nextAction || '') + '" placeholder="例：约家长电话">' +
             '<label class="sf-lab">下次跟进日期</label>' +
             '<input class="sel" type="date" id="fuDate" value="' + esc(fu.nextDate || '') + '">' +
             '<button class="btn-ghost" data-fusave="' + r.studentId + '">保存跟进信息</button>' +
             /* 天数口径摆在这里：老师点了「N 天没变更」会想知道是拿哪天算的 */
             (r.changedAt
               ? '<div class="fd-note">最近一次变更：' + esc(r.changedAt) +
                 (r.quietDays != null ? '（' + r.quietDays + ' 天前）' : '') + '</div>'
               : '<div class="fd-note">还没有任何信息变更记录</div>') +
             /* 抽屉原来是「沟通记录」列表 + 录入区。老师在这里真正想要的
              * 是"看这个学生的完整信息"，所以整块换成详情页入口 ——
              * data-nav 的委托已存在，跳过去就是 renderStudent。 */
             '<button class="btn-ghost fd-go" data-nav="#/student/' + r.studentId + '">查看学生详情 →</button>';
        h += '</div></div>';
      }
    }

    view.innerHTML = h;
    renderAllModals();
  }

  /* ============================================================
   * 备课资源库（批次 2）
   * ============================================================ */
