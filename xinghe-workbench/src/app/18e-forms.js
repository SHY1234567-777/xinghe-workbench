  /* ==================== 问卷收集（老师端） ====================
   * 结构：#/forms 列表 → #/form/<id> 详情（编辑 / 结果 两个 tab）。
   * 编辑数据流：进编辑页先把定义深拷到 FM.editData，改动只碰草稿，
   * 点「保存」才落库；开着状态的问卷保存后自动重推发布表。
   * 结果数据流：本地 formEntries 缓存统计（离线可用），点「刷新」或
   * 30 秒定时去云表收件箱拉新提交（pullFormEntries 内做同名匹配）。 */

  var FM = {
    editId: null,        /* 当前详情页的问卷 id */
    editTab: 'edit',     /* 'edit' | 'result' */
    editData: null,      /* 编辑草稿（formOut 形状 + fields 可变） */
    editDirty: false,
    qrOpen: false, qrUrl: '', qrBusy: false,
    claim: null,         /* { entryId, name } 认领中 */
    pullTimer: null, pullBusy: false,
    listCache: null
  };

  function fmStatusName(st) {
    return { draft: '草稿', open: '收集中', closed: '已截止' }[st] || st;
  }
  /* 兜底：有人直接打开 #/form/new 时回到列表（新建走列表页的按钮） */
  async function renderFormNew() { await renderForms(); }
  function fmStatusClass(st) {
    return { draft: 'fm-pill-draft', open: 'fm-pill-open', closed: 'fm-pill-closed' }[st] || '';
  }
  function fmTypeName(t) {
    return { text: '填空', textarea: '多行', radio: '单选', checkbox: '多选' }[t] || t;
  }

  function fmCopyText(txt, okMsg) {
    var done = function () { toast(okMsg || '已复制', null, 'ok'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(done, function () { fmCopyFallback(txt, done); });
    } else fmCopyFallback(txt, done);
  }
  function fmCopyFallback(txt, done) {
    var ta = document.createElement('textarea');
    ta.value = txt;
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast('复制失败，手动选中复制'); }
    document.body.removeChild(ta);
  }

  /* ---------- 二维码 ---------- */
  function fmBuildUrl(f, uid) {
    var origin = DB.formPublicOrigin();
    var sc = (/[?&]sharecode=([^&]+)/.exec(location.search) || [])[1] || 'JTJCEA3UE7';
    return origin + '/?sharecode=' + encodeURIComponent(sc) +
           '&form=' + encodeURIComponent(f.id) +
           '&t=' + encodeURIComponent(f.token) +
           '&u=' + encodeURIComponent(uid || '');
  }
  function fmQrTag(url, cell, margin) {
    var qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    return qr;
  }
  function fmRenderQr(box, url) {
    try {
      var qr = fmQrTag(url);
      box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
    } catch (e) {
      box.innerHTML = '<div class="empty">二维码生成失败（链接太长？）</div>';
    }
  }
  function fmDownloadQrPng(url, title) {
    try {
      var qr = fmQrTag(url);
      var n = qr.getModuleCount();
      var cell = 10, margin = 40;
      var size = (n + margin * 2) * cell;
      var cv = document.createElement('canvas');
      cv.width = size; cv.height = size;
      var ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#1c1b18';
      for (var r = 0; r < n; r++) {
        for (var c = 0; c < n; c++) {
          if (qr.isDark(r, c)) ctx.fillRect((c + margin) * cell, (r + margin) * cell, cell, cell);
        }
      }
      var a = document.createElement('a');
      a.href = cv.toDataURL('image/png');
      a.download = '星禾·教师智能工作台_问卷二维码_' + DB.today().replace(/-/g, '') + '.png';
      document.body.appendChild(a); a.click(); a.remove();
      toast('二维码图片已下载', null, 'ok');
    } catch (e) {
      toast('图片生成失败：' + (e && e.message || e));
    }
  }
  function renderQrModal() {
    var root = document.getElementById('modalRoot');
    if (!FM.qrOpen) return;
    var h = '';
    h += '<div class="pmask" data-fmqr="mask"><div class="formbox" style="width:min(420px,100%)">';
    h += '<div class="pm-head"><b>学生填写二维码</b><span class="sp"></span>' +
         '<button class="x" data-fmqr="close">×</button></div>';
    h += '<div class="fb-body" style="text-align:center">';
    h += '<div class="fm-qrbox" id="fmQrBox"></div>';
    h += '<div class="fm-qrlink" id="fmQrLink">' + esc(FM.qrUrl) + '</div>';
    h += '<div class="fm-qracts">' +
         '<button class="btn-ghost" data-fmqr="copy">复制链接</button>' +
         '<button class="btn-ghost" data-fmqr="png">下载图片</button></div>';
    h += '<div class="fm-qrhint">发到班级群，学生扫码直接填，不用登录。口令换了旧码就作废。</div>';
    h += '</div></div></div>';
    root.innerHTML = h;
    var box = document.getElementById('fmQrBox');
    if (box) fmRenderQr(box, FM.qrUrl);
  }

  /* ---------- 列表页 ---------- */
  async function renderForms() {
    if (FM.pullTimer) { clearInterval(FM.pullTimer); FM.pullTimer = null; }
    var view = document.getElementById('view');
    var list = await DB.listForms();

    var h = '';
    h += '<div class="crumb"><a href="#/" data-nav="#/">← 首页</a></div>';
    h += '<div class="phead"><h1>问卷收集</h1>' +
         '<span class="muted small">制作问卷发给学生，提交自动汇总到这里</span>' +
         '<span class="sp"></span>' +
         '<button class="btn-ghost" data-fmnew="promo">升学时间模板</button>' +
         '<button class="btn-primary" data-fmnew="blank">新建空白问卷</button></div>';

    if (!list.length) {
      h += '<div class="empty" style="margin-top:30px">还没有问卷。<br><br>' +
           '「升学时间模板」一键生成学生空闲时间统计表（姓名、班级、可选时段、特殊情况），<br>' +
           '生成后可以改题、换班级，再发给学生。</div>';
    } else {
      h += '<div class="fmlist">';
      list.forEach(function (f) {
        var pc = f.expect ? Math.min(100, Math.round(f.got / f.expect * 100)) : 0;
        h += '<div class="fmcard">';
        h += '<div class="fmc-head"><a class="fmc-title" href="#/form/' + f.id + '" data-nav="#/form/' + f.id + '">' +
             esc(f.title) + '</a>' +
             '<span class="fm-pill ' + fmStatusClass(f.status) + '">' + fmStatusName(f.status) + '</span></div>';
        h += '<div class="fmc-sub">' +
             (f.classNames.length ? esc(f.classNames.join('、')) : '<em>还没选班级</em>') +
             ' · 已收 <b class="num">' + f.got + '</b>' + (f.expect ? ' / ' + f.expect + ' 人' : ' 份') +
             (f.raw > f.got ? ' <span class="muted">（含 ' + (f.raw - f.got) + ' 份待认领）</span>' : '') +
             ' <span class="muted small">' + esc(f.updatedAt) + '</span></div>';
        if (f.expect) {
          h += '<div class="fm-bar"><i style="width:' + pc + '%"></i></div>';
        }
        h += '<div class="fmc-acts">' +
             '<button class="tinybtn" data-fmqr="' + f.id + '">二维码</button>' +
             '<a class="tinybtn" href="#/form/' + f.id + '" data-nav="#/form/' + f.id + '">' +
             (f.status === 'draft' ? '继续编辑' : '查看结果') + '</a>' +
             '<button class="tinybtn danger" data-fmdel="' + f.id + '" data-fmdelname="' + esc(f.title) + '">删除</button>' +
             '</div>';
        h += '</div>';
      });
      h += '</div>';
    }
    view.innerHTML = h;
  }

  /* ---------- 详情页外壳 ---------- */
  async function renderFormDetail(id) {
    if (FM.pullTimer) { clearInterval(FM.pullTimer); FM.pullTimer = null; }
    var view = document.getElementById('view');
    var d = await DB.getForm(id);
    if (!d) { go('#/forms'); return; }
    FM.editId = id;
    if (!FM.editData || FM.editData.id !== id) {
      FM.editData = JSON.parse(JSON.stringify(d.form));
      FM.editDirty = false;
      /* 默认 tab 只在进入「新问卷」时定：草稿 → 编辑；已收到提交 → 结果。
       * 不能每次都强制 —— 草稿期老师点「填写结果」看预览会被拽回去。 */
      FM.editTab = d.form.status === 'draft' ? 'edit' : ((d.entries.length || d.got) ? 'result' : 'edit');
    }

    var f = d.form;
    var h = '';
    h += '<div class="crumb"><a href="#/forms" data-nav="#/forms">← 问卷</a></div>';
    h += '<div class="phead"><h1>' + esc(f.title) + '</h1>' +
         '<span class="fm-pill ' + fmStatusClass(f.status) + '">' + fmStatusName(f.status) + '</span>' +
         '<span class="sp"></span>' +
         '<button class="btn-ghost" data-fmqr="' + f.id + '">二维码</button>' +
         (f.status === 'open' ? '<button class="btn-ghost" data-fmclose="' + f.id + '">停止收集</button>' : '') +
         (f.status === 'closed' ? '<button class="btn-primary" data-fmreopen="' + f.id + '">重新开放</button>' : '') +
         '<button class="btn-ghost danger" data-fmdel="' + f.id + '" data-fmdelname="' + esc(f.title) + '">删除</button>' +
         '</div>';
    h += '<div class="tabs">' +
         '<button class="tab' + (FM.editTab === 'edit' ? ' on' : '') + '" data-fmtab="edit">编辑问卷</button>' +
         '<button class="tab' + (FM.editTab === 'result' ? ' on' : '') + '" data-fmtab="result">填写结果' +
         (d.orphans.length ? '<i class="fm-orphan-dot">' + d.orphans.length + '</i>' : '') +
         '</button></div>';
    h += '<div id="fmPane"></div>';
    view.innerHTML = h;

    if (FM.editTab === 'edit') {
      renderFormEditor();
    } else {
      renderFormResult(d);
      fmSchedulePull(id);
      /* 进结果页顺手拉一次收件箱，别让老师手动点 */
      fmPullNow(id, false);
    }
  }

  /* ---------- 编辑器 ---------- */
  function renderFormEditor() {
    var pane = document.getElementById('fmPane');
    if (!pane) return;
    var f = FM.editData;
    if (!f) return;
    var classes = [];
    /* 班级清单用 DB.listClasses 的本地对应：直接从 api 拿一次 */
    DB.listClasses().then(function (cls) {
      classes = cls;

      var h = '';
      h += '<div class="fmedit">';
      h += '<div class="fmrow"><label>标题</label>' +
           '<input id="fmTitle" maxlength="40" value="' + esc(f.title) + '" placeholder="比如：升学时间统计"></div>';
      h += '<div class="fmrow"><label>说明 <i>显示在学生填写页顶部</i></label>' +
           '<textarea id="fmNote" rows="2" placeholder="告诉学生这份问卷是干什么的、什么时候截止">' + esc(f.note || '') + '</textarea></div>';

      h += '<div class="fmrow"><label>发给哪些班 <i>学生页按这个列出班级；单班不显示班级选择</i></label>';
      h += '<div class="fmchips" id="fmClasses">';
      classes.forEach(function (c) {
        var on = (f.classes || []).indexOf(c.id) >= 0;
        h += '<button class="fmchip' + (on ? ' on' : '') + '" data-fmcls="' + c.id + '">' + esc(c.name) + '</button>';
      });
      if (!classes.length) h += '<span class="muted small">还没有班级，先去建班</span>';
      h += '</div></div>';

      h += '<div class="fmrow"><label>应填范围 <i>用于算「还没填」的名单</i></label>' +
           '<div class="fmseg">' +
           '<button class="fmsegbtn' + (f.audience !== 'enrolled' ? ' on' : '') + '" data-fmaud="all">全班在读（不含退款）</button>' +
           '<button class="fmsegbtn' + (f.audience === 'enrolled' ? ' on' : '') + '" data-fmaud="enrolled">只算已报名的（单报 / 连报 / 市场连报）</button>' +
           '</div></div>';

      h += '<div class="fmsec">题目 <span class="muted small">姓名和班级是固定收集项，不用加题</span></div>';
      h += '<div id="fmFields">';
      (f.fields || []).forEach(function (fd, i) { h += fmFieldHTML(fd, i); });
      h += '</div>';
      h += '<div class="fmaddbar">' +
           '<span class="muted small">加一题：</span>' +
           '<button class="tinybtn" data-fmadd="text">填空</button>' +
           '<button class="tinybtn" data-fmadd="textarea">多行</button>' +
           '<button class="tinybtn" data-fmadd="radio">单选</button>' +
           '<button class="tinybtn" data-fmadd="checkbox">多选</button></div>';

      h += '<div class="fmsavebar">';
      if (FM.editDirty) h += '<span class="fm-dirty">有未保存的修改</span>';
      h += '<span class="sp"></span>';
      if (f.status !== 'open') {
        h += '<button class="btn-ghost" data-fmsave="0">保存</button>';
        h += '<button class="btn-primary" data-fmsave="1">' + (f.status === 'draft' ? '保存并发布' : '保存并重新开放') + '</button>';
      } else {
        h += '<button class="btn-primary" data-fmsave="0">保存（自动重新发布）</button>';
      }
      h += '</div>';
      h += '</div>';
      pane.innerHTML = h;
      fmBindEditor();
    });
  }

  function fmFieldHTML(fd, i) {
    var h = '';
    h += '<div class="fmfield" data-fmfid="' + fd.id + '">';
    h += '<div class="fmf-head">' +
         '<span class="fm-type">' + fmTypeName(fd.type) + '</span>' +
         '<label class="fm-req"><input type="checkbox" data-fmreq="' + i + '"' + (fd.required ? ' checked' : '') + '> 必填</label>' +
         '<span class="sp"></span>' +
         '<button class="tinybtn" data-fmmove="' + i + '" data-dir="-1" title="上移">↑</button>' +
         '<button class="tinybtn" data-fmmove="' + i + '" data-dir="1" title="下移">↓</button>' +
         '<button class="tinybtn danger" data-fmdelfield="' + i + '">删除</button></div>';
    h += '<input class="fmf-label" data-fmlabel="' + i + '" maxlength="80" value="' + esc(fd.label) + '" placeholder="题干，比如：新阶段可以上课的时间">';
    if (fd.type === 'radio' || fd.type === 'checkbox') {
      h += '<div class="fmf-opts">';
      fd.options.forEach(function (o, oi) {
        h += '<div class="fmf-opt"><input data-fmopt="' + i + '" data-oi="' + oi + '" value="' + esc(o) + '" placeholder="选项文字">' +
             '<button class="tinybtn danger" data-fmdelopt="' + i + '" data-oi="' + oi + '">×</button></div>';
      });
      h += '<button class="tinybtn" data-fmaddopt="' + i + '">+ 选项</button>';
      h += '</div>';
    } else {
      h += '<input class="fmf-hint" data-fmhint="' + i + '" maxlength="120" value="' + esc(fd.hint || '') + '" placeholder="填写提示（可不填）">';
    }
    h += '</div>';
    return h;
  }

  function fmBindEditor() {
    var pane = document.getElementById('fmPane');
    if (!pane) return;
    var f = FM.editData;
    var markDirty = function () { FM.editDirty = true; };
    var title = document.getElementById('fmTitle');
    var note = document.getElementById('fmNote');
    if (title) title.addEventListener('input', function () { f.title = title.value; markDirty(); });
    if (note) note.addEventListener('input', function () { f.note = note.value; markDirty(); });
    pane.querySelectorAll('[data-fmlabel]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        f.fields[+inp.getAttribute('data-fmlabel')].label = inp.value;
        markDirty();
      });
    });
    pane.querySelectorAll('[data-fmhint]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        f.fields[+inp.getAttribute('data-fmhint')].hint = inp.value;
        markDirty();
      });
    });
    pane.querySelectorAll('[data-fmopt]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        var fi = +inp.getAttribute('data-fmopt'), oi = +inp.getAttribute('data-oi');
        var opt = f.fields[fi].options[oi];
        if (opt !== undefined) f.fields[fi].options[oi] = inp.value;
        markDirty();
      });
    });
  }

  /* ---------- 结果页 ---------- */
  function fmAnswerText(fd, v) {
    if (Array.isArray(v)) return v.length ? v.join(' / ') : '—';
    return v ? String(v) : '—';
  }

  async function renderFormResult(d) {
    var pane = document.getElementById('fmPane');
    if (!pane) return;
    if (!d) d = await DB.getForm(FM.editId);
    if (!d) return;
    var f = d.form, entries = d.entries;
    var h = '';
    h += '<div class="fmres">';

    /* 概览 */
    var pc = d.expect ? Math.min(100, Math.round(d.got / d.expect * 100)) : 0;
    h += '<div class="kpis kpis-fm">';
    h += '<div class="kpi"><div class="k">应填</div><div class="v num">' + d.expect + '<small> 人</small></div></div>';
    h += '<div class="kpi"><div class="k">已收</div><div class="v num" style="color:var(--ok)">' + d.got + '<small> 人</small></div></div>';
    h += '<div class="kpi"><div class="k">还没填</div><div class="v num"' + (d.missing.length ? ' style="color:var(--warn)"' : '') + '>' + d.missing.length + '<small> 人</small></div></div>';
    h += '<div class="kpi"><div class="k">收集进度</div><div class="v num">' + pc + '<small>%</small></div></div>';
    h += '</div>';

    h += '<div class="fmres-acts">' +
         '<button class="btn-ghost" data-fmpull="1">' + (FM.pullBusy ? '刷新中…' : '立即刷新') + '</button>' +
         '<button class="btn-ghost" data-fmcopymissing="1">复制没填的名单</button>' +
         '<button class="btn-ghost" data-fmexport="1">导出 CSV</button>' +
         '<span class="muted small">面板开着时每 30 秒自动收一次</span></div>';

    /* 未填名单 */
    if (d.missing.length) {
      h += '<div class="fm-missing"><b>还没填（' + d.missing.length + '）：</b>' +
           d.missing.map(function (s) { return '<span class="fmchip static">' + esc(s.name) + '</span>'; }).join('') +
           '</div>';
    }

    /* 待认领 */
    if (d.orphans.length) {
      h += '<div class="fm-orphan"><div class="fm-orphan-h">有 ' + d.orphans.length + ' 份提交没匹配上（名字对不上或班级选错），点「认领」指到对应学生：</div>';
      d.orphans.forEach(function (e) {
        h += '<div class="fm-orphan-row"><b>' + esc(e.name) + '</b>' +
             '<span class="muted small">' + esc(e.className || '没选班级') + ' · ' + fmAnswerSummary(e, f) + '</span>' +
             '<span class="sp"></span>' +
             '<button class="tinybtn" data-fmclaim="' + e.id + '" data-fmclaimname="' + esc(e.name) + '">认领</button>' +
             '<button class="tinybtn danger" data-fmdrop="' + e.id + '">剔除</button></div>';
      });
      h += '</div>';
    }

    /* 分组视图：选择题按选项出名单 */
    var pickFields = (f.fields || []).filter(function (fd) { return fd.type === 'radio' || fd.type === 'checkbox'; });
    pickFields.forEach(function (fd) {
      var counts = {};
      var answered = 0;
      entries.forEach(function (e) {
        if (e.status !== 'matched') return;
        var v = fmAnswerValue(e, fd.id);
        if (v === null || (Array.isArray(v) && !v.length) || v === '') return;
        answered += 1;
        var arr = Array.isArray(v) ? v : [v];
        arr.forEach(function (o) {
          if (!counts[o]) counts[o] = [];
          counts[o].push(e);
        });
      });
      h += '<div class="fmgrp"><div class="fmgrp-h">' + esc(fd.label) +
           ' <span class="muted small">' + answered + ' 人答了</span></div>';
      if (!answered) {
        h += '<div class="empty">还没有人提交</div>';
      } else {
        (fd.options || []).forEach(function (o) {
          var members = counts[o] || [];
          h += '<div class="fmopt"><div class="fmopt-l"><b>' + esc(o) + '</b>' +
               '<span class="num">' + members.length + ' 人</span></div>' +
               '<div class="fmopt-m">' + (members.length
                 ? members.map(function (e) { return '<span class="fmchip static">' + esc(e.name) + '</span>'; }).join('')
                 : '<span class="muted small">没人选</span>') + '</div></div>';
        });
        /* 选项外的答案（老师后来改过选项文案） */
        Object.keys(counts).forEach(function (o) {
          if ((fd.options || []).indexOf(o) < 0) {
            h += '<div class="fmopt"><div class="fmopt-l"><b>' + esc(o) + '</b><span class="muted">（已不在选项里）</span>' +
                 '<span class="num">' + counts[o].length + ' 人</span></div>' +
                 '<div class="fmopt-m">' + counts[o].map(function (e) { return '<span class="fmchip static">' + esc(e.name) + '</span>'; }).join('') + '</div></div>';
          }
        });
      }
      h += '</div>';
    });

    /* 文字题：AI 归类（有缓存显示类别卡，没有显示按钮 + 原文） */
    var textFields = (f.fields || []).filter(function (fd) { return fd.type === 'text' || fd.type === 'textarea'; });
    var aiMap = d.formAI || {};
    textFields.forEach(function (fd) {
      var cache = aiMap[f.id + '|' + fd.id];
      var items = entries.filter(function (e) {
        var v = fmAnswerValue(e, fd.id);
        return !Array.isArray(v) && String(v == null ? '' : v).trim();
      });
      h += '<div class="fmgrp"><div class="fmgrp-h">' + esc(fd.label) +
           ' <span class="muted small">' + items.length + ' 人答了</span>' +
           '<span class="sp"></span>' +
           '<button class="tinybtn" data-fmai="' + fd.id + '"' + (FM.aiBusy[fd.id] ? ' disabled' : '') + '>' +
           (FM.aiBusy[fd.id] ? 'AI 归类中…' : (cache ? 'AI 重新归类' : 'AI 归类')) + '</button></div>';
      if (cache && cache.cats && cache.cats.length) {
        cache.cats.forEach(function (c) {
          h += '<div class="fmopt"><div class="fmopt-l"><b>' + esc(c.label) + '</b>' +
               '<span class="num">' + (c.names || []).length + ' 人</span></div>' +
               '<div class="fmopt-m">' +
               (c.names || []).map(function (n) { return '<span class="fmchip static">' + esc(n) + '</span>'; }).join('') +
               '</div></div>';
        });
        h += '<div class="ff-hint" style="margin-top:6px">归类于 ' + esc(fmTime(cache.at)) + '，学生新提交后点「AI 重新归类」刷新</div>';
      } else if (items.length) {
        h += '<div class="fm-rawlist">' + items.map(function (e) {
          var v = fmAnswerValue(e, fd.id);
          return '<div class="fm-raw"><b>' + esc(e.name) + '</b>' + esc(String(v).slice(0, 60)) + '</div>';
        }).join('') + '</div>';
      } else {
        h += '<div class="empty">还没有人回答</div>';
      }
      h += '</div>';
    });

    /* AI 总结 */
    h += '<div class="fmgrp"><div class="fmgrp-h">AI 总结' +
         '<span class="sp"></span>' +
         '<button class="tinybtn" data-fmsummary="1"' + (FM.aiBusy.sum ? ' disabled' : '') + '>' +
         (FM.aiBusy.sum ? '生成中…' : (FM.summary ? '重新生成' : '生成')) + '</button>' +
         (FM.summary ? '<button class="tinybtn" data-fmcopysum="1">复制</button>' : '') +
         '</div>';
    if (FM.aiBusy.sum) {
      h += '<div class="empty">AI 正在读提交记录…</div>';
    } else if (FM.summary) {
      h += '<div class="fm-summary">' + esc(FM.summary) + '</div>';
    } else {
      h += '<div class="ff-hint">把整份结果压成一段能直接发微信的话。文字归类和总结都是增强功能，AI 挂了不影响上面的统计。</div>';
    }
    h += '</div>';

    /* 交叉分组 */
    h += '<div class="fmgrp"><div class="fmgrp-h">交叉分组 <span class="muted small">两道选择题交叉看，比如「时间 × 状态」</span></div>' +
         fmCrossHTML(entries, f.fields || []) +
         '</div>';

    /* 明细表 */
    h += '<div class="fmsec">提交明细 <span class="muted small">' + entries.length + ' 条</span></div>';
    if (!entries.length) {
      h += '<div class="empty">还没有提交。把二维码发到班级群，学生填完这里就会出现。</div>';
    } else {
      h += '<div style="overflow-x:auto"><table class="roster fmtab"><thead><tr>' +
           '<th style="width:110px">姓名</th><th style="width:110px">班级</th>';
      (f.fields || []).forEach(function (fd) {
        h += '<th>' + esc(fd.label.slice(0, 12)) + '</th>';
      });
      h += '<th style="width:130px">提交时间</th></tr></thead><tbody>';
      entries.slice().reverse().forEach(function (e) {
        h += '<tr><td><b>' + esc(e.name) + '</b>' +
             (e.status === 'orphan' ? '<span class="fm-pill fm-pill-closed" style="margin-left:6px">待认领</span>' : '') +
             '</td><td class="muted">' + esc(e.className || '—') + '</td>';
        (f.fields || []).forEach(function (fd) {
          h += '<td>' + esc(fmAnswerText(fd, fmAnswerValue(e, fd.id))) + '</td>';
        });
        h += '<td class="muted small">' + esc(fmTime(e.at)) + '</td></tr>';
      });
      h += '</tbody></table></div>';
    }
    h += '</div>';
    pane.innerHTML = h;
  }

  function fmAnswerValue(e, fieldId) {
    for (var i = 0; i < (e.answers || []).length; i++) {
      if (e.answers[i].fieldId === fieldId) return e.answers[i].value;
    }
    return null;
  }
  function fmAnswerSummary(e, f) {
    var parts = [];
    (f.fields || []).slice(0, 2).forEach(function (fd) {
      var v = fmAnswerValue(e, fd.id);
      if (v === null) return;
      parts.push(fmAnswerText(fd, v).slice(0, 30));
    });
    return parts.filter(Boolean).join(' · ') || '（没答选题）';
  }
  function fmTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 16);
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function fmSchedulePull(formId) {
    if (FM.pullTimer) clearInterval(FM.pullTimer);
    FM.pullTimer = setInterval(async function () {
      if ((location.hash || '').indexOf('#/form/' + formId) !== 0) {
        clearInterval(FM.pullTimer); FM.pullTimer = null; return;
      }
      if (FM.editTab !== 'result' || FM.pullBusy) return;
      var r = await fmPullNow(formId, true);
      if (r && r.pulled) toast('收到 ' + r.pulled + ' 份新提交', null, 'ok');
    }, 30000);
  }
  async function fmPullNow(formId, silent) {
    if (FM.pullBusy) return null;
    FM.pullBusy = true;
    var btn = document.querySelector('[data-fmpull]');
    if (btn) { btn.textContent = '刷新中…'; }
    var r = null;
    try {
      r = await DB.pullFormEntries(formId);
      if (r.ok && r.pulled) {
        await renderFormResult(null);
      } else if (!r.ok && !silent) {
        toast(r.error || '没拉到新提交');
      }
    } finally {
      FM.pullBusy = false;
      if (btn) btn.textContent = '立即刷新';
    }
    return r;
  }

  /* 认领弹窗：列出目标班学生 */
  function renderClaimModal() {
    var root = document.getElementById('modalRoot');
    if (!FM.claim) return;
    var f = FM.editData || {};
    var cids = f.classes || [];
    var h = '';
    h += '<div class="pmask" data-fmclaimmask="1"><div class="formbox" style="width:min(430px,100%)">';
    h += '<div class="pm-head"><b>认领「' + esc(FM.claim.name) + '」</b><span class="sp"></span>' +
         '<button class="x" data-fmclaimcancel="1">×</button></div>';
    h += '<div class="fb-body"><div class="hint" style="margin-bottom:10px">点一下对应的学生，这份提交就归到他名下</div>';
    h += '<div id="fmClaimList"><div class="empty">加载中…</div></div>';
    h += '</div></div></div>';
    root.innerHTML = h;
    DB.listClasses().then(async function (cls) {
      var box = document.getElementById('fmClaimList');
      if (!box) return;
      var targets = cls.filter(function (c) { return cids.indexOf(c.id) >= 0; });
      if (!targets.length) { box.innerHTML = '<div class="empty">这份问卷还没选班级，先去编辑页选</div>'; return; }
      var rosters = await Promise.all(targets.map(function (c) { return DB.listStudents(c.id); }));
      var out = '';
      targets.forEach(function (c, i) {
        out += '<div class="fmgrp-h" style="margin-top:8px">' + esc(c.name) + '</div><div class="fmchips">';
        out += (rosters[i] || []).map(function (s) {
          return '<button class="fmchip" data-fmclaimpick="' + s.id + '">' + esc(s.name) +
                 (s.enName ? ' <em>' + esc(s.enName) + '</em>' : '') + '</button>';
        }).join('') || '<span class="muted small">这个班没有学生</span>';
        out += '</div>';
      });
      box.innerHTML = out;
    });
  }

  /* ---------- 导出 ---------- */
  function fmExportCsv() {
    var f = FM.editData;
    var d = null;
    DB.getForm(FM.editId).then(function (data) {
      d = data;
      if (!d || !d.entries.length) { toast('还没有提交可导出'); return; }
      var head = ['姓名', '班级', '提交时间'].concat((f.fields || []).map(function (fd) { return fd.label; }));
      var lines = [head];
      d.entries.forEach(function (e) {
        var row = [e.name, e.className || '', fmTime(e.at)];
        (f.fields || []).forEach(function (fd) {
          var v = fmAnswerValue(e, fd.id);
          row.push(Array.isArray(v) ? v.join(' / ') : String(v == null ? '' : v));
        });
        lines.push(row);
      });
      var csv = lines.map(function (row) {
        return row.map(function (c) {
          var s = String(c == null ? '' : c);
          return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
        }).join(',');
      }).join('\r\n');
      var blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = '星禾·教师智能工作台_问卷_' + (f.title || '结果') + '_' + DB.today().replace(/-/g, '') + '.csv';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
      toast('已导出 ' + d.entries.length + ' 条提交', null, 'ok');
    });
  }

  /* ================= 二期：AI 归类 / AI 总结 / 交叉分组 ================= */

  FM.aiBusy = {};       /* 正在跑的 AI 任务：sum=true, fieldId=true */
  FM.summary = '';      /* 本会话内的 AI 总结文本（不落库） */
  FM.cross = { a: '', b: '' };   /* 交叉分组选的两道题 */

  /* 走工作台同一条 /ai 通道（小星同款）。失败返回 null，调用方降级。 */
  async function fmAiCall(prompt, body) {
    var base = AI_CHAT_ENDPOINT;
    var url = base + (shareCode() ? ((base.indexOf('?') >= 0 ? '&' : '?') +
      'sharecode=' + encodeURIComponent(shareCode())) : '');
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-asr-token': ASR_TOKEN },
      body: JSON.stringify({
        messages: [{ role: 'user', content: prompt + '\n\n' + body }],
        tools: []
      })
    });
    var txt = await res.text();
    var j = null;
    try { j = JSON.parse(txt); } catch (e) { j = null; }
    if (!j || !j.ok) throw new Error((j && j.message) || ('HTTP ' + res.status));
    return String((j.message && j.message.content) || '');
  }

  function fmParseJSONLoose(s) {
    var a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
  }

  /* ---------- 文字题 AI 归类 ---------- */
  var FM_CLASSIFY_PROMPT = [
    '你是问卷结果的归类器。给你一道文字题的所有学生回答（每行「姓名：回答」），按含义分成几类，让老师一眼看懂。',
    '',
    '规则：',
    '1 类别 2-6 个，类别名不超过 10 个字，比如：实习冲突、课程冲突、时间都行、没有特殊情况。',
    '2 每个学生只归一类；确实归不进的放「其他」。',
    '3 名字必须用给出的原名，绝不编造、不遗漏；空回答不参与。',
    '4 类别按人数从多到少排。',
    '',
    '只输出 JSON 本体（第一个字符是 {，最后一个字符是 }），格式：',
    '{"categories":[{"label":"类别名","names":["姓名"]}]}'
  ].join('\n');

  async function fmClassifyField(formId, field) {
    var d = await DB.getForm(formId);
    if (!d) return { ok: false, error: '问卷不存在' };
    /* 待认领的提交也参与归类：老师要先看懂大家写了什么，认领是归属问题，两回事 */
    var lines = [];
    d.entries.forEach(function (e) {
      var v = fmAnswerValue(e, field.id);
      var s = Array.isArray(v) ? '' : String(v == null ? '' : v).trim();
      if (!s) return;
      lines.push(e.name + '：' + s.slice(0, 120));
    });
    if (!lines.length) return { ok: false, error: '这道题还没有人回答' };
    FM.aiBusy[field.id] = true;
    renderFormResult(null);
    try {
      var out = await fmAiCall(FM_CLASSIFY_PROMPT, lines.join('\n').slice(0, 8000));
      var data = fmParseJSONLoose(out);
      var cats = data && Array.isArray(data.categories) ? data.categories : null;
      if (!cats) return { ok: false, error: 'AI 没按格式返回，再点一次试试' };
      /* 兜底校验：名字必须在提交名单里，没覆盖到的塞「其他」 */
      var valid = {};
      d.entries.forEach(function (e) {
        var v = fmAnswerValue(e, field.id);
        if (Array.isArray(v) || !String(v == null ? '' : v).trim()) return;
        valid[e.name] = true;
      });
      var seen = {};
      var clean = [];
      cats.forEach(function (c) {
        var names = (c && c.names || []).filter(function (n) { return valid[n] && !seen[n]; });
        names.forEach(function (n) { seen[n] = true; });
        if (names.length) clean.push({ label: String(c && c.label || '其他').slice(0, 20), names: names });
      });
      var rest = Object.keys(valid).filter(function (n) { return !seen[n]; });
      if (rest.length) clean.push({ label: '其他', names: rest });
      if (!clean.length) return { ok: false, error: 'AI 没分出有效的类别' };
      await DB.saveFormAI(formId, field.id, clean);
      await renderFormResult(null);
      toast('归类完成', null, 'ok');
      return { ok: true };
    } catch (e2) {
      return { ok: false, error: 'AI 没连上：' + String(e2 && e2.message || e2) + '（文字归类是增强功能，基础统计不受影响）' };
    } finally {
      FM.aiBusy[field.id] = false;
    }
  }

  /* ---------- AI 总结 ---------- */
  var FM_SUMMARY_PROMPT = [
    '你是老师工作台的助教。给你一份问卷的统计结果（JSON），写一段 150 字以内的大白话总结，老师会直接发到微信。',
    '',
    '要求：',
    '1 先说收集情况（收了几份、缺谁），再说最集中的选择和人数，最后点出值得注意的特殊情况。',
    '2 没填的名单只报人数和前几个名字，别全列。',
    '3 不要客套话、不要 Markdown、不要列序号，就一段话。',
    '只输出总结正文。'
  ].join('\n');

  async function fmMakeSummary() {
    var d = await DB.getForm(FM.editId);
    if (!d) return { ok: false, error: '问卷不存在' };
    var f = d.form;
    var payload = {
      title: f.title,
      expect: d.expect,
      got: d.got,
      missing: d.missing.map(function (s) { return s.name; }).slice(0, 15),
      fields: []
    };
    (f.fields || []).forEach(function (fd) {
      var item = { label: fd.label, type: fd.type, answers: {} };
      if (fd.type === 'radio' || fd.type === 'checkbox') {
        item.options = {};
        (fd.options || []).forEach(function (o) { item.options[o] = 0; });
        d.entries.forEach(function (e) {
          if (e.status !== 'matched') return;
          var v = fmAnswerValue(e, fd.id);
          (Array.isArray(v) ? v : [v]).forEach(function (o) {
            if (o in item.options) item.options[o] += 1;
            else item.options[o] = (item.options[o] || 0) + 1;
          });
        });
      } else {
        d.entries.forEach(function (e) {
          if (e.status !== 'matched') return;
          var v = fmAnswerValue(e, fd.id);
          if (Array.isArray(v) || !String(v == null ? '' : v).trim()) return;
          item.answers[e.name] = String(v).slice(0, 40);
        });
      }
      payload.fields.push(item);
    });
    FM.aiBusy.sum = true;
    FM.summary = '';
    renderFormResult(null);
    try {
      var out = await fmAiCall(FM_SUMMARY_PROMPT, JSON.stringify(payload));
      FM.summary = out.replace(/```[a-z]*|```/g, '').trim();
      renderFormResult(null);
      return { ok: true };
    } catch (e2) {
      return { ok: false, error: 'AI 没连上：' + String(e2 && e2.message || e2) };
    } finally {
      FM.aiBusy.sum = false;
    }
  }

  /* ---------- 交叉分组 ---------- */
  function fmCrossCell(entries, fa, va, fb, vb) {
    return entries.filter(function (e) {
      if (e.status !== 'matched') return false;
      var x = fmAnswerValue(e, fa.id);
      var y = fmAnswerValue(e, fb.id);
      var xa = Array.isArray(x) ? x.indexOf(va) >= 0 : x === va;
      var ya = Array.isArray(y) ? y.indexOf(vb) >= 0 : y === vb;
      return xa && ya;
    });
  }

  function fmCrossHTML(entries, fields) {
    var picks = fields.filter(function (fd) { return fd.type === 'radio' || fd.type === 'checkbox'; });
    if (picks.length < 2) {
      return '<div class="empty">需要至少两道单选 / 多选题才能交叉。在编辑页加题后回来。</div>';
    }
    if (!FM.cross.a || picks.every(function (fd) { return fd.id !== FM.cross.a; })) FM.cross.a = picks[0].id;
    if (!FM.cross.b || picks.every(function (fd) { return fd.id !== FM.cross.b; })) FM.cross.b = picks[1].id;
    var fa = picks.filter(function (fd) { return fd.id === FM.cross.a; })[0];
    var fb = picks.filter(function (fd) { return fd.id === FM.cross.b; })[0];
    var sel = function (cur) {
      return picks.map(function (fd) {
        return '<option value="' + esc(fd.id) + '"' + (fd.id === cur ? ' selected' : '') + '>' + esc(fd.label.slice(0, 18)) + '</option>';
      }).join('');
    };
    var h = '';
    h += '<div class="fm-cross-sel">行 ' +
         '<select data-fmcross="a">' + sel(FM.cross.a) + '</select> × 列 ' +
         '<select data-fmcross="b">' + sel(FM.cross.b) + '</select></div>';
    var same = fa.id === fb.id;
    h += '<div style="overflow-x:auto"><table class="roster fmtab fmcross"><thead><tr><th></th>';
    (fb.options || []).forEach(function (vb) { h += '<th>' + esc(vb) + '</th>'; });
    h += '</tr></thead><tbody>';
    (fa.options || []).forEach(function (va) {
      h += '<tr><th>' + esc(va) + '</th>';
      (fb.options || []).forEach(function (vb) {
        var cell = same
          ? entries.filter(function (e) {
              if (e.status !== 'matched') return false;
              var v = fmAnswerValue(e, fa.id);
              return Array.isArray(v) ? (v.indexOf(va) >= 0 && v.indexOf(vb) >= 0 && va !== vb) : false;
            })
          : fmCrossCell(entries, fa, va, fb, vb);
        h += '<td>' + (cell.length
          ? '<b class="num">' + cell.length + '</b> ' + cell.map(function (e) { return esc(e.name); }).join(' ')
          : '<span class="muted">·</span>') + '</td>';
      });
      h += '</tr>';
    });
    h += '</tbody></table></div>';
    return h;
  }

  /* ---------- 事件 ---------- */
  document.addEventListener('click', async function (e) {
    if (!e.target || !e.target.closest) return;

    /* 新建问卷 */
    var btnNew = e.target.closest('[data-fmnew]');
    if (btnNew) {
      var tpl = btnNew.getAttribute('data-fmnew');
      btnNew.disabled = true;
      var cr = await DB.createForm({ template: tpl === 'promo' ? 'promo' : '' });
      if (cr.ok) { go('#/form/' + cr.id); }
      else { toast(cr.error || '没建成功'); btnNew.disabled = false; }
      return;
    }

    /* 二维码：详情页和列表页都发 data-fmqr=<formId>；弹窗内部是 close/copy/png/mask */
    var btnQr = e.target.closest('[data-fmqr]');
    if (btnQr) {
      var qa = btnQr.getAttribute('data-fmqr');
      if (qa === 'close' || qa === 'mask') { FM.qrOpen = false; document.getElementById('modalRoot').innerHTML = ''; return; }
      if (qa === 'copy') { fmCopyText(FM.qrUrl, '链接已复制，发群里就行'); return; }
      if (qa === 'png') { fmDownloadQrPng(FM.qrUrl, ''); return; }
      /* 是 formId：打开弹窗 */
      FM.qrOpen = true;
      FM.qrUrl = '';
      renderQrModal();
      var f = await DB.getForm(qa);
      if (!f) { FM.qrOpen = false; document.getElementById('modalRoot').innerHTML = ''; return; }
      if (f.form.status === 'draft') {
        FM.qrOpen = false;
        document.getElementById('modalRoot').innerHTML = '';
        toast('先发布问卷（编辑页里点「保存并发布」），再生成二维码');
        return;
      }
      var uid = await DB.myUid();
      FM.qrUrl = fmBuildUrl(f.form, uid);
      renderQrModal();
      return;
    }

    /* 删除问卷（两步确认，防手滑） */
    var btnDel = e.target.closest('[data-fmdel]');
    if (btnDel) {
      if (btnDel.__fmArm) {
        var dr = await DB.deleteForm(btnDel.getAttribute('data-fmdel'));
        toast(dr.ok ? '问卷已删除' + (dr.cloudErr ? '（' + dr.cloudErr + '）' : '') : (dr.error || '没删掉'));
        if (dr.ok) go('#/forms');
        return;
      }
      btnDel.__fmArm = true;
      btnDel.textContent = '确认删除？';
      setTimeout(function () { btnDel.__fmArm = false; btnDel.textContent = '删除'; }, 3000);
      return;
    }

    /* 详情页 tab */
    var btnTab = e.target.closest('[data-fmtab]');
    if (btnTab) {
      FM.editTab = btnTab.getAttribute('data-fmtab');
      await renderFormDetail(FM.editId);
      return;
    }

    /* 编辑器内的操作 */
    var pane = document.getElementById('fmPane');
    if (pane && FM.editData && FM.editTab === 'edit') {
      var f0 = FM.editData;
      var btnCls = e.target.closest('[data-fmcls]');
      if (btnCls) {
        var cid = btnCls.getAttribute('data-fmcls');
        var i0 = f0.classes.indexOf(cid);
        if (i0 >= 0) f0.classes.splice(i0, 1); else f0.classes.push(cid);
        FM.editDirty = true;
        renderFormEditor();
        return;
      }
      var btnAud = e.target.closest('[data-fmaud]');
      if (btnAud) {
        f0.audience = btnAud.getAttribute('data-fmaud');
        FM.editDirty = true;
        renderFormEditor();
        return;
      }
      var btnAdd = e.target.closest('[data-fmadd]');
      if (btnAdd) {
        f0.fields.push({
          id: 'f' + Date.now() + Math.floor(Math.random() * 100),
          type: btnAdd.getAttribute('data-fmadd'),
          label: '', required: false, hint: '', options: []
        });
        FM.editDirty = true;
        renderFormEditor();
        return;
      }
      var btnMove = e.target.closest('[data-fmmove]');
      if (btnMove) {
        var mi = +btnMove.getAttribute('data-fmmove');
        var dir = +btnMove.getAttribute('data-dir');
        var ni = mi + dir;
        if (ni >= 0 && ni < f0.fields.length) {
          var tmp = f0.fields[mi];
          f0.fields[mi] = f0.fields[ni];
          f0.fields[ni] = tmp;
          FM.editDirty = true;
          renderFormEditor();
        }
        return;
      }
      var btnDelField = e.target.closest('[data-fmdelfield]');
      if (btnDelField) {
        if (!confirm('删掉这道题？已经收到的这题答案会在结果里标「已不在选项里」/不再显示列。')) return;
        f0.fields.splice(+btnDelField.getAttribute('data-fmdelfield'), 1);
        FM.editDirty = true;
        renderFormEditor();
        return;
      }
      var btnDelOpt = e.target.closest('[data-fmdelopt]');
      if (btnDelOpt) {
        var dfi = +btnDelOpt.getAttribute('data-fmdelopt'), doi = +btnDelOpt.getAttribute('data-oi');
        f0.fields[dfi].options.splice(doi, 1);
        FM.editDirty = true;
        renderFormEditor();
        return;
      }
      var btnAddOpt = e.target.closest('[data-fmaddopt]');
      if (btnAddOpt) {
        f0.fields[+btnAddOpt.getAttribute('data-fmaddopt')].options.push('');
        FM.editDirty = true;
        renderFormEditor();
        return;
      }
      var btnSave = e.target.closest('[data-fmsave]');
      if (btnSave) {
        var publish = btnSave.getAttribute('data-fmsave') === '1';
        btnSave.disabled = true;
        var cur = await DB.getForm(FM.editId);
        var curStatus = cur && cur.form ? cur.form.status : 'draft';
        var patch = {
          title: f0.title, note: f0.note,
          classes: f0.classes, audience: f0.audience,
          fields: f0.fields,
          status: publish ? 'open' : curStatus
        };
        if (!publish && curStatus === 'closed') patch.status = 'closed';
        var sr = await DB.updateForm(FM.editId, patch);
        btnSave.disabled = false;
        if (!sr.ok) { toast(sr.error || '没保存上'); return; }
        FM.editDirty = false;
        FM.editData = null;
        /* 发布推送失败（云抖动 / 掉登录）必须说清楚，不然老师以为学生已经能填了 */
        if (publish && sr.publish && !sr.publish.ok) {
          toast('问卷已保存，但发布没推上云：' + (sr.publish.error || '稍后在编辑页再点一次保存'));
        } else {
          toast(publish ? '已保存并发布，可以生成二维码了' : '已保存', null, 'ok');
        }
        await renderFormDetail(FM.editId);
        return;
      }
    }

    /* 详情页顶部动作 */
    var btnClose = e.target.closest('[data-fmclose]');
    if (btnClose) {
      var cr1 = await DB.updateForm(btnClose.getAttribute('data-fmclose'), { status: 'closed' });
      toast(cr1.ok ? '已停止收集，学生端打不开这份问卷了' : (cr1.error || '没改成功'));
      if (cr1.ok) { FM.editData = null; await renderFormDetail(FM.editId); }
      return;
    }
    var btnReopen = e.target.closest('[data-fmreopen]');
    if (btnReopen) {
      var cr2 = await DB.updateForm(btnReopen.getAttribute('data-fmreopen'), { status: 'open' });
      toast(cr2.ok ? '重新开放了' : (cr2.error || '没改成功'));
      if (cr2.ok) { FM.editData = null; await renderFormDetail(FM.editId); }
      return;
    }

    /* 结果页动作 */
    var btnPull = e.target.closest('[data-fmpull]');
    if (btnPull) {
      var pr = await fmPullNow(FM.editId, false);
      if (pr && pr.ok && !pr.pulled) toast('没有新提交');
      return;
    }
    var btnCopyMiss = e.target.closest('[data-fmcopymissing]');
    if (btnCopyMiss) {
      var d2 = await DB.getForm(FM.editId);
      if (!d2 || !d2.missing.length) { toast('都交齐了'); return; }
      var names = d2.missing.map(function (s) { return s.name; }).join('、');
      fmCopyText(names, '已复制 ' + d2.missing.length + ' 个还没填的名字');
      return;
    }
    var btnExport = e.target.closest('[data-fmexport]');
    if (btnExport) { fmExportCsv(); return; }

    /* 认领 */
    var btnClaim = e.target.closest('[data-fmclaim]');
    if (btnClaim) {
      FM.claim = { entryId: btnClaim.getAttribute('data-fmclaim'), name: btnClaim.getAttribute('data-fmclaimname') || '' };
      renderClaimModal();
      return;
    }
    var btnClaimCancel = e.target.closest('[data-fmclaimcancel]');
    if (btnClaimCancel || (e.target.hasAttribute && e.target.hasAttribute('data-fmclaimmask'))) {
      FM.claim = null;
      document.getElementById('modalRoot').innerHTML = '';
      return;
    }
    var btnClaimPick = e.target.closest('[data-fmclaimpick]');
    if (btnClaimPick) {
      var sid = btnClaimPick.getAttribute('data-fmclaimpick');
      var eid = FM.claim ? FM.claim.entryId : '';
      var clr = await DB.claimFormEntry(FM.editId, eid, sid);
      FM.claim = null;
      document.getElementById('modalRoot').innerHTML = '';
      if (clr.ok) { toast('已认领', null, 'ok'); await renderFormResult(null); }
      else toast(clr.error || '没认领上');
      return;
    }
    var btnDrop = e.target.closest('[data-fmdrop]');
    if (btnDrop) {
      if (!confirm('剔除这份提交？如果是学生填错了想重填，让他再提交一次就行。')) return;
      await DB.removeFormEntry(FM.editId, btnDrop.getAttribute('data-fmdrop'));
      toast('已剔除');
      await renderFormResult(null);
      return;
    }

    /* 二期：AI 归类 / AI 总结 / 复制总结 */
    var btnAi = e.target.closest('[data-fmai]');
    if (btnAi) {
      var fid = btnAi.getAttribute('data-fmai');
      var f3 = FM.editData;
      var fd3 = f3 && (f3.fields || []).filter(function (x) { return x.id === fid; })[0];
      if (!fd3) return;
      var r3 = await fmClassifyField(FM.editId, fd3);
      if (!r3.ok) toast(r3.error || '归类没成功');
      return;
    }
    var btnSum = e.target.closest('[data-fmsummary]');
    if (btnSum) {
      var rs = await fmMakeSummary();
      if (!rs.ok) toast(rs.error || '总结没生成');
      return;
    }
    var btnCopySum = e.target.closest('[data-fmcopysum]');
    if (btnCopySum) {
      if (FM.summary) fmCopyText(FM.summary, '总结已复制，可以直接发');
      return;
    }
  });

  /* 交叉分组的两个下拉是 change 事件 */
  document.addEventListener('change', async function (e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    var cross = t.getAttribute && t.getAttribute('data-fmcross');
    if (cross && FM.editId && FM.editTab === 'result') {
      FM.cross[cross] = t.value;
      await renderFormResult(null);
    }
  });

  /* 必填勾选是 change 事件，单独绑 */
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (!t || !t.getAttribute || FM.editTab !== 'edit') return;
    var req = t.getAttribute('data-fmreq');
    if (req !== null && FM.editData) {
      FM.editData.fields[+req].required = t.checked;
      FM.editDirty = true;
    }
  });
