  /* ==================== 班级作业 ==================== */
  var WD_CN = ['日', '一', '二', '三', '四', '五', '六'];

  function greetText() {
    var hh = new Date().getHours();
    if (hh < 5) return '夜深了';
    if (hh < 11) return '早上好';
    if (hh < 13) return '中午好';
    if (hh < 18) return '下午好';
    return '晚上好';
  }
  function todayLabel() {
    var t = DB.today();
    var p = t.split('-');
    return (+p[1]) + ' 月 ' + (+p[2]) + ' 日 · 周' + WD_CN[DB.weekday(t)];
  }
  function mdLabel(d) { return d.slice(5).replace('-', '/'); }
  function wdLabel(d) { return '周' + WD_CN[DB.weekday(d)]; }
  /* 课表文案：单对象 {days:[1,4], time:'19:00'} → 周一、周四 19:00；
   * 数组 [{days,time,duration},...] → 各条规则用「；」拼接 */
  function scheduleText(sc) {
    var rules = DB.normSchedule(sc);
    if (!rules.length) return '未排课';
    return rules.map(function (r) {
      return r.days.map(function (d) { return '周' + WD_CN[d % 7]; }).join('、') + ' ' + (r.time || '');
    }).join('；');
  }

  function hwAbsentList() {
    return Object.keys(S.hwAbsent).filter(function (k) { return S.hwAbsent[k]; });
  }

  /* 未交原因区：只列当前标为未交的人，标完就能顺手写一句 */
  function buildWhyBox() {
    var ids = hwAbsentList();
    if (!ids.length) return '';
    var roster = S.hwRoster || {};
    var h = '<div class="whybox"><div class="wh"><b>未交 ' + ids.length + ' 人</b>' +
            '<span>顺手写一句为什么，周报和档案都会带上</span><span class="sp"></span></div>';
    ids.forEach(function (id) {
      var st = roster[id];
      if (!st) return;
      h += '<div class="whyrow"><span class="wn">' + esc(st.name) + '</span>' +
           '<input data-why="' + id + '" value="' + esc(st.reason || '') + '"' +
           ' placeholder="比如：说社团排练 / 忘记带书">' +
           '</div>';
    });
    h += '</div>';
    return h;
  }

  /* 点格子只更新局部（要即时反馈），停手后再整页重算完成率 —— 否则下面的数字是旧的 */
  var hwRefreshTimer = null;
  function scheduleHwRefresh() {
    if (hwRefreshTimer) clearTimeout(hwRefreshTimer);
    hwRefreshTimer = setTimeout(async function () {
      hwRefreshTimer = null;
      var y = window.scrollY;
      await renderHomework();
      window.scrollTo(0, y);
    }, 1200);
  }

  function refreshWhyBox() {
    var box = document.getElementById('hwWhyBox');
    if (box) box.innerHTML = buildWhyBox();
  }

  function refreshHwStat(total) {
    var n = hwAbsentList().length;
    var el = document.getElementById('hwStatText');
    if (el) {
      el.innerHTML = S.hwExists
        ? '已录入 · 未交 <b>' + n + '</b> 人 · 已交 ' + (total - n) + ' / ' + total
        : '还没录 · 默认全员已交 <b>' + total + '</b> 人';
    }
    var foot = document.getElementById('hwFootNote');
    if (foot) {
      foot.textContent = n === 0
        ? '全员已交，无需修改'
        : '已自动保存 · 点第二次可以改回来';
    }
  }

