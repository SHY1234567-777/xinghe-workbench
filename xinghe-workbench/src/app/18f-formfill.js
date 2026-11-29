  /* ==================== 学生填写页（免登录） ====================
   * 二维码/链接带 ?form=<id>&t=<口令>&u=<老师uid> 打开时，
   * boot() 直接走这里，不初始化老师工作台、不要求登录。
   * 题目从发布表读（form_publish，匿名只读 open 状态），
   * 提交写到收件箱表（form_submissions），老师端拉回合并。
   * 学生本地不存老师数据；重复提交按「同班同名取最新」覆盖。 */

  var FF = { form: null, clsId: '', clsName: '', name: '', answers: {}, done: false, busy: false };

  function ffParams() {
    var q = /[?&]form=([^&]+)/.exec(location.search);
    var t = /[?&]t=([^&]+)/.exec(location.search);
    var u = /[?&]u=([^&]+)/.exec(location.search);
    return {
      formId: q ? decodeURIComponent(q[1]) : '',
      token: t ? decodeURIComponent(t[1]) : '',
      teacherId: u ? decodeURIComponent(u[1]) : ''
    };
  }

  function ffRenderError(msg) {
    document.body.classList.add('login-mode');
    var v = document.getElementById('view');
    v.innerHTML = '<div class="ffwrap"><div class="ffcard">' +
      '<div class="ff-err">' + esc(msg) + '</div>' +
      '<div class="ff-note">请联系老师重新发一次问卷链接。</div></div></div>';
  }

  function ffRenderLoading() {
    document.body.classList.add('login-mode');
    document.getElementById('view').innerHTML =
      '<div class="ffwrap"><div class="ffcard"><div class="empty">问卷加载中…</div></div></div>';
  }

  async function renderFormFill() {
    ffRenderLoading();
    var p = ffParams();
    if (!p.formId || !p.token) { ffRenderError('链接不完整'); return; }
    var r = await DB.readPublishedForm(p.formId);
    if (!r.ok) { ffRenderError(r.error || '问卷打不开'); return; }
    var form = r.form;
    /* 口令不对：老师换过口令（旧二维码作废）或者链接被改过 */
    if (String(form.token || '') !== p.token) { ffRenderError('这份问卷链接已失效（老师换过口令）'); return; }
    if (!p.teacherId) { ffRenderError('链接不完整'); return; }

    FF.form = form;
    FF.done = false;
    FF.answers = {};
    var classes = (form.classes || []);
    if (classes.length === 1) {
      FF.clsId = classes[0].id;
      FF.clsName = classes[0].name;
    } else {
      FF.clsId = '';
      FF.clsName = '';
    }
    /* 姓名记住：学生重复提交不用再打一遍 */
    try { FF.name = localStorage.getItem('ff_name') || ''; } catch (e) {}
    ffRender();
  }

  function ffRender() {
    var form = FF.form;
    var classes = (form.classes || []);
    var h = '';
    h += '<div class="ffwrap">';
    h += '<div class="ffhead"><div class="ffbrand">问卷填写 · 不用登录</div>';
    h += '<h1 class="ff-title">' + esc(form.title || '问卷') + '</h1>';
    if (form.note) h += '<p class="ff-lead">' + esc(form.note) + '</p>';
    h += '</div>';
    h += '<div class="ffcard">';

    if (FF.done) {
      h += '<div class="ff-done"><div class="ff-done-ic">✓</div>' +
           '<div class="ff-done-t">已提交，老师收到了</div>' +
           '<div class="ff-note">填错了想改？点下面再交一次，以最后一次为准。</div>' +
           '<button class="btn-primary" data-ff="again">再填一次</button></div>';
      h += '</div></div>';
      document.getElementById('view').innerHTML = h;
      return;
    }

    /* 姓名 */
    h += '<div class="ff-q"><label>你的姓名</label>' +
         '<input id="ffName" maxlength="20" placeholder="写真实姓名，老师按名字登记" value="' + esc(FF.name) + '"></div>';

    /* 班级：多班问卷才显示选择 */
    if (classes.length > 1) {
      h += '<div class="ff-q"><label>你的班级</label><div class="ff-opts">';
      classes.forEach(function (c) {
        h += '<button class="ff-opt' + (FF.clsId === c.id ? ' on' : '') + '" data-ffcls="' + esc(c.id) + '" data-ffclsname="' + esc(c.name) + '">' + esc(c.name) + '</button>';
      });
      h += '</div></div>';
    } else if (classes.length === 1) {
      h += '<div class="ff-q"><label>班级</label><div class="ff-clsfix">' + esc(classes[0].name) + '</div></div>';
    } else {
      h += '<div class="ff-q"><label>班级</label><input id="ffClsName" maxlength="30" placeholder="填你的班级"></div>';
    }

    /* 题目 */
    (form.fields || []).forEach(function (fd, i) {
      h += '<div class="ff-q"><label>' + esc(fd.label || ('第 ' + (i + 1) + ' 题')) +
           (fd.required ? '<em class="ff-req">*</em>' : '') + '</label>';
      if (fd.hint) h += '<div class="ff-hint">' + esc(fd.hint) + '</div>';
      if (fd.type === 'text') {
        h += '<input data-fft="' + fd.id + '" maxlength="200" placeholder="请输入" value="' + esc(FF.answers[fd.id] || '') + '">';
      } else if (fd.type === 'textarea') {
        h += '<textarea data-fft="' + fd.id + '" rows="3" maxlength="1000" placeholder="请输入">' + esc(FF.answers[fd.id] || '') + '</textarea>';
      } else if (fd.type === 'radio') {
        h += '<div class="ff-opts">';
        (fd.options || []).forEach(function (o) {
          h += '<button class="ff-opt' + (FF.answers[fd.id] === o ? ' on' : '') + '" data-ffradio="' + fd.id + '" data-ffv="' + esc(o) + '">' + esc(o) + '</button>';
        });
        h += '</div>';
      } else if (fd.type === 'checkbox') {
        h += '<div class="ff-opts">';
        var cur = Array.isArray(FF.answers[fd.id]) ? FF.answers[fd.id] : [];
        (fd.options || []).forEach(function (o) {
          h += '<button class="ff-opt' + (cur.indexOf(o) >= 0 ? ' on' : '') + '" data-ffcheck="' + fd.id + '" data-ffv="' + esc(o) + '">' + esc(o) + '</button>';
        });
        h += '</div>';
        h += '<div class="ff-hint">可多选</div>';
      }
      h += '</div>';
    });

    h += '<button class="btn-primary ff-submit" data-ff="submit" style="width:100%;padding:14px;font-size:17px">' +
         (FF.busy ? '提交中…' : '提交') + '</button>';
    h += '<div class="ff-note">填错了再提交一次就行，老师那边以最后一次为准。</div>';
    h += '</div></div>';
    document.getElementById('view').innerHTML = h;

    var name = document.getElementById('ffName');
    if (name) name.addEventListener('input', function () { FF.name = name.value; });
    var clsName = document.getElementById('ffClsName');
    if (clsName) clsName.addEventListener('input', function () { FF.clsName = clsName.value; });
    document.querySelectorAll('[data-fft]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        FF.answers[inp.getAttribute('data-fft')] = inp.value;
      });
    });
  }

  function ffPickClass(btn) {
    FF.clsId = btn.getAttribute('data-ffcls');
    FF.clsName = btn.getAttribute('data-ffclsname') || '';
    ffRender();
  }

  async function ffSubmit() {
    if (FF.busy) return;
    var name = String(FF.name || '').trim();
    if (!name) { toast('先写姓名', null, 'bad'); return; }
    var p = ffParams();
    var classes = (FF.form.classes || []);
    if (classes.length > 1 && !FF.clsId) { toast('选一下你的班级', null, 'bad'); return; }
    if (!classes.length && !String(FF.clsName || '').trim()) { toast('填一下班级', null, 'bad'); return; }
    /* 必填校验 */
    var answers = [];
    var missing = '';
    (FF.form.fields || []).forEach(function (fd) {
      var v = FF.answers[fd.id];
      if (fd.type === 'checkbox') v = Array.isArray(v) ? v : [];
      else v = v == null ? '' : String(v);
      if (fd.required) {
        var empty = Array.isArray(v) ? !v.length : !String(v).trim();
        if (empty && !missing) missing = fd.label || '有一道必填题';
      }
      if (!(Array.isArray(v) ? v.length : String(v).trim())) return;
      answers.push({ fieldId: fd.id, value: v });
    });
    if (missing) { toast('「' + missing.slice(0, 14) + '」还没填', null, 'bad'); return; }

    FF.busy = true;
    ffRender();
    try {
      var r = await DB.submitFormEntry({
        formId: p.formId, token: p.token, teacherId: p.teacherId,
        classId: FF.clsId || '',
        className: FF.clsName || '',
        studentName: name,
        answers: answers
      });
      if (!r.ok) { toast(r.error || '没提交上，再试一次', null, 'bad'); FF.busy = false; ffRender(); return; }
      try { localStorage.setItem('ff_name', name); } catch (e2) {}
      FF.busy = false;
      FF.done = true;
      ffRender();
    } catch (e3) {
      FF.busy = false;
      toast('网络出问题了：' + String(e3 && e3.message || e3), null, 'bad');
      ffRender();
    }
  }

  /* 学生页事件：独立绑（老师端的 delegate 不会匹配 ff 前缀）。
   * 注意匹配所有 ff 属性：选项按钮是 data-ffradio / data-ffcheck / data-ffcls，
   * 只有提交和"再填一次"才是 data-ff，不能在前置检查里把其他的 return 掉。 */
  document.addEventListener('click', async function (e) {
    if (!e.target || !e.target.closest || !FF.form) return;
    if (!e.target.closest('[data-ff],[data-ffradio],[data-ffcheck],[data-ffcls]')) return;
    var btn = e.target.closest('[data-ff]');
    if (btn) {
      var act = btn.getAttribute('data-ff');
      if (act === 'submit') { await ffSubmit(); return; }
      if (act === 'again') { FF.done = false; FF.busy = false; ffRender(); return; }
    }
    var rbtn = e.target.closest('[data-ffradio]');
    if (rbtn) {
      FF.answers[rbtn.getAttribute('data-ffradio')] = rbtn.getAttribute('data-ffv');
      ffRender();
      return;
    }
    var cbtn = e.target.closest('[data-ffcheck]');
    if (cbtn) {
      var fid = cbtn.getAttribute('data-ffcheck');
      var v = cbtn.getAttribute('data-ffv');
      var cur = Array.isArray(FF.answers[fid]) ? FF.answers[fid].slice() : [];
      var i = cur.indexOf(v);
      if (i >= 0) cur.splice(i, 1); else cur.push(v);
      FF.answers[fid] = cur;
      ffRender();
      return;
    }
    var clsBtn = e.target.closest('[data-ffcls]');
    if (clsBtn) { ffPickClass(clsBtn); return; }
  });
