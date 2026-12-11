  /* ============================================================
   * 问问AI（工具调用）
   * 服务端只做模型代理；工具全部在本地执行。
   * 读工具直接跑；写工具先出提案，老师确认后才落库并记审计。
   * ============================================================ */
  /* 同 11-show.js：只有 file:// 才连本机 8848，其余同源 */
  var AI_CHAT_ENDPOINT = (location.protocol === 'file:')
    ? 'http://127.0.0.1:8848/ai' : 'ai';

  var AI_PROFILE_KEYS = ['name_cn', 'name_en', 'school', 'major', 'grade', 'hometown', 'birthday', 'chenjiang',
    'gaokao_english', 'self_drive', 'english_history', 'why_oral', 'college_plan', 'stage2_expect',
    'self_problem', 'breakthrough', 'strengths', 'proudest', 'dream', 'idol', 'mental_health'];

  var AI_TOOLS = [
    { type: 'function', function: { name: 'searchStudents', description: '按姓名/英文名/班级搜索学生，最多返回 8 个。', parameters: { type: 'object', properties: { query: { type: 'string', description: '关键词' } }, required: ['query'] } } },
    { type: 'function', function: { name: 'getStudentOverview', description: '读取一个学生的概况：基本信息、当前状态、状态时间线、近4周作业、最近展示记录、跟进。', parameters: { type: 'object', properties: { studentId: { type: 'string' } }, required: ['studentId'] } } },
    { type: 'function', function: { name: 'getClassSummary', description: '读取一个班的基本信息和学生名单概况。', parameters: { type: 'object', properties: { classId: { type: 'string' } }, required: ['classId'] } } },
    { type: 'function', function: { name: 'getHomeworkSummary', description: '读取某个班某一周的作业完成情况。weekStart 为周一日期 YYYY-MM-DD，可省略=本周。', parameters: { type: 'object', properties: { classId: { type: 'string' }, weekStart: { type: 'string' } }, required: ['classId'] } } },
    { type: 'function', function: { name: 'listClasses', description: '列出所有班级（id、名称、有效人数）。填学生/写作业前不知道 classId 时先调它。', parameters: { type: 'object', properties: {} } } },
    { type: 'function', function: { name: 'diagnoseClass', description: '【分析】对一个班做交叉诊断：作业完成率、风险学生（作业/展示/升学状态/档案）、可执行建议。问「这个班为什么…/怎么提升」时先用它。', parameters: { type: 'object', properties: { classId: { type: 'string' }, className: { type: 'string' } } } } },
    { type: 'function', function: { name: 'diagnoseStudent', description: '【分析】对一个学生做趋势分析：作业、展示档位序列、升学状态停留、跟进，并给建议。', parameters: { type: 'object', properties: { studentId: { type: 'string' } }, required: ['studentId'] } } },
    { type: 'function', function: { name: 'getSchedule', description: '读取排课：每周几节课、各班周几/几点/时长，以及指定周的课次。问「我每周几节课」用它。', parameters: { type: 'object', properties: { classId: { type: 'string' }, className: { type: 'string' }, weekStart: { type: 'string' } } } } },
    { type: 'function', function: { name: 'getLessonRecords', description: '读取上课记录（到课/请假/缺勤/备注）。', parameters: { type: 'object', properties: { classId: { type: 'string' }, className: { type: 'string' }, limit: { type: 'number' } } } } },
    { type: 'function', function: { name: 'getWeeklyReport', description: '读取教学周报：授课节数、出勤率、作业完成率、展示均档、需跟进/优秀名单。', parameters: { type: 'object', properties: { classId: { type: 'string' }, className: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' } } } } },
    { type: 'function', function: { name: 'getTerm', description: '读取学期信息与升学目标：学期名、起止、目标升学率、当前升学率。', parameters: { type: 'object', properties: {} } } },
    { type: 'function', function: { name: 'fillStudentInfo', description: '【写】把学生资料填进档案。已有 studentId 时更新该生；否则按 classId（或 className）新建。fields 的键只能用：' + AI_PROFILE_KEYS.join(',') + '。', parameters: { type: 'object', properties: { classId: { type: 'string' }, className: { type: 'string' }, studentId: { type: 'string' }, overwrite: { type: 'boolean' }, fields: { type: 'object' } }, required: ['fields'] } } },
    { type: 'function', function: { name: 'fillHomework', description: '【写】按接龙表写某天的作业记录。rows=[{studentId,done,reason}]，done=false 表示未交。classId 或 className 二选一。', parameters: { type: 'object', properties: { classId: { type: 'string' }, className: { type: 'string' }, date: { type: 'string' }, rows: { type: 'array', items: { type: 'object' } }, rawText: { type: 'string' } }, required: ['date', 'rows'] } } },
    { type: 'function', function: { name: 'importFromWechat', description: '【读】从本机微信拉最新数据并自动对应学生。kind=jielong（某班最新接龙，需 classId 或 className）或 weekly（全体学生的周自评私聊）。返回待确认名单；写入分别用 fillHomework / saveWeeklyBatch，且要老师确认。', parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['jielong', 'weekly'] }, classId: { type: 'string' }, className: { type: 'string' }, hours: { type: 'number' } }, required: ['kind'] } } },
    { type: 'function', function: { name: 'listChatContacts', description: '【读】列出老师微信最近 31 天里的私聊联系人（名字、消息条数、最后联系时间、最后一句话）。分析某个学生前，先用它把学生名字对应到微信联系人——名字对得上就用搜到的联系人名去搜原文。', parameters: { type: 'object', properties: {} } } },
    { type: 'function', function: { name: 'searchChatHistory', description: '【读】读取老师与某联系人的微信聊天原文。先 listChatContacts 找准联系人名再搜，或直接用学生姓名试搜（模糊匹配会话名和发送者名）。hours=最近多少小时（默认一周，上限 31 天）；keyword 可选，按内容过滤；返回按时间排序的原文（默认最多 80 条）。适合「根据聊天记录分析学生状态」「TA 最近说过什么」这类问题。', parameters: { type: 'object', properties: { contact: { type: 'string', description: '联系人或会话名（模糊匹配）' }, hours: { type: 'number' }, keyword: { type: 'string' }, limit: { type: 'number' } }, required: ['contact'] } } },
    { type: 'function', function: { name: 'saveWeeklyBatch', description: '【写】把上一步 importFromWechat(kind=weekly) 拉到的周自评批量写入。不需要传参数；未对应到学生的自动跳过，同日多条只写最全的一条，同日期已录过的会按周次去重或挪到当前所选周次。', parameters: { type: 'object', properties: {} } } },
    { type: 'function', function: { name: 'createTask', description: '【写】在待办里新建一条待办。date=YYYY-MM-DD，time=HH:MM 可省略。', parameters: { type: 'object', properties: { text: { type: 'string' }, date: { type: 'string' }, time: { type: 'string' } }, required: ['text'] } } }
  ];
  var AI_WRITE = { fillStudentInfo: 1, fillHomework: 1, saveWeeklyBatch: 1, createTask: 1 };

  function aiState() {
    if (!S.aiChat) S.aiChat = { msgs: [], views: [], pending: null, pendingImages: [], inputDraft: '', busy: false };
    if (!Array.isArray(S.aiChat.pendingImages)) S.aiChat.pendingImages = [];
    return S.aiChat;
  }

  function aiToolLabel(n) {
    var m = {
      searchStudents: '学生', getStudentOverview: '学生档案', getClassSummary: '班级',
      getHomeworkSummary: '作业', listClasses: '班级列表', diagnoseClass: '班级诊断',
      diagnoseStudent: '学生分析', getSchedule: '课表', getLessonRecords: '上课记录',
      getWeeklyReport: '周报', getTerm: '学期目标',
      importFromWechat: '微信导入', saveWeeklyBatch: '写入周自评',
      listChatContacts: '微信联系人', searchChatHistory: '聊天记录'
    };
    return m[n] || '资料';
  }

  function aiStartProgress(stage) {
    var st = aiState();
    st.progress = { stage: stage, t0: Date.now() };
    st.cancelled = false;
    if (st.ptimer) clearInterval(st.ptimer);
    st.ptimer = setInterval(function () {
      var el = document.getElementById('aiElapsed');
      if (!el || !st.progress) return;
      el.textContent = Math.floor((Date.now() - st.progress.t0) / 1000) + ' 秒';
    }, 1000);
  }

  function aiStage(text) {
    var st = aiState();
    if (!st.progress) return;
    st.progress.stage = text;
    var el = document.getElementById('aiStage');
    if (el) el.textContent = text;
  }

  function aiStopProgress() {
    var st = aiState();
    if (st.ptimer) { clearInterval(st.ptimer); st.ptimer = null; }
    st.progress = null;
    st.abort = null;
  }

  function aiCancelRun() {
    var st = aiState();
    st.cancelled = true;
    try { if (st.abort) st.abort.abort(); } catch (e) {}
    aiStopProgress();
    st.busy = false;
    st.views.push({ role: 'note', text: '已取消这次请求' });
    renderAi();
  }

  /* ===== 语音输入（复用现有录音 + /asr） ===== */
  var AI_REC = { mr: null, chunks: [], stream: null, t0: 0, timer: null };

  function aiVoiceMsg(txt) {
    var el = document.getElementById('aiMicTxt');
    if (el) el.textContent = txt || '';
  }
  function aiVoiceClass(c) {
    var b = document.querySelector('[data-ai-mic]');
    if (!b) return;
    b.className = 'ai-mic' + (c ? ' ' + c : '');
    b.disabled = c === 'busy';
  }
  function aiVoiceReset() {
    if (AI_REC.timer) { clearInterval(AI_REC.timer); AI_REC.timer = null; }
    if (AI_REC.stream) { try { AI_REC.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} }
    AI_REC.stream = null; AI_REC.mr = null; AI_REC.chunks = [];
    aiVoiceClass(''); aiVoiceMsg('');
  }
  async function aiVoiceStart() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      toast('这个浏览器不能录音，用 Edge 或 Chrome'); return;
    }
    try {
      AI_REC.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    } catch (e) { toast('没拿到麦克风权限，在地址栏左边允许一下'); return; }
    var mime = (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) ? 'audio/webm;codecs=opus' : '';
    AI_REC.chunks = [];
    try {
      AI_REC.mr = mime ? new MediaRecorder(AI_REC.stream, { mimeType: mime }) : new MediaRecorder(AI_REC.stream);
    } catch (e) { aiVoiceReset(); toast('录音器起不来，换个浏览器试试'); return; }
    AI_REC.mr.ondataavailable = function (e) { if (e.data && e.data.size) AI_REC.chunks.push(e.data); };
    AI_REC.mr.onstop = function () { aiVoiceDone(); };
    AI_REC.mr.start();
    AI_REC.t0 = Date.now();
    aiVoiceClass('rec'); aiVoiceMsg('0:00');
    AI_REC.timer = setInterval(function () {
      var sec = Math.floor((Date.now() - AI_REC.t0) / 1000);
      aiVoiceMsg(Math.floor(sec / 60) + ':' + ('0' + (sec % 60)).slice(-2));
      if (sec >= 60 && AI_REC.mr && AI_REC.mr.state !== 'inactive') { try { AI_REC.mr.stop(); } catch (e) {} }
    }, 500);
  }
  function aiVoiceStop() {
    if (AI_REC.mr && AI_REC.mr.state !== 'inactive') {
      try { AI_REC.mr.stop(); } catch (e) { aiVoiceReset(); }
    } else aiVoiceReset();
  }
  async function aiVoiceDone() {
    if (AI_REC.timer) { clearInterval(AI_REC.timer); AI_REC.timer = null; }
    var blob = new Blob(AI_REC.chunks, { type: 'audio/webm' });
    AI_REC.chunks = [];
    if (AI_REC.stream) { try { AI_REC.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} }
    AI_REC.stream = null; AI_REC.mr = null;
    if (!blob.size) { aiVoiceReset(); toast('没录到声音，检查一下麦克风'); return; }
    aiVoiceClass('busy'); aiVoiceMsg('转写中');
    try {
      var pcm = await decodeToPcm(blob);
      if (pcm.length / 16000 > 300) throw new Error('录音太长，单次最多 5 分钟');
      var r = await transcribePcm(pcm, 16000, function (d, n) { aiVoiceMsg(d + '/' + n); });
      var text = String((r && r.text) || '').trim();
      if (!text) { toast((r && r.error) || '没识别出内容，再说一次'); aiVoiceReset(); return; }
      var inp = document.getElementById('aiInput');
      if (inp) { inp.value = (inp.value ? inp.value.replace(/\s*$/, ' ') : '') + text; inp.focus(); }
      aiVoiceReset();
      toast('转写好了，确认后发送', null, 'ok');
    } catch (e) {
      aiVoiceReset();
      toast('转写失败：' + String(e && e.message || e));
    }
  }
  function aiMicClick() {
    if (aiState().busy) return;
    if (AI_REC.mr && AI_REC.mr.state === 'recording') aiVoiceStop();
    else aiVoiceStart();
  }

  /* ===== 添加图片到待发送内容 =====
   * 先保留图片，让老师补充问题或操作要求，再由发送动作统一处理。 */
  var AI_IMG_INPUT = null;

  function aiImgClick() {
    var st = aiState();
    if (st.busy) return;
    if (!AI_IMG_INPUT) {
      AI_IMG_INPUT = document.createElement('input');
      AI_IMG_INPUT.type = 'file';
      AI_IMG_INPUT.accept = 'image/*';
      AI_IMG_INPUT.multiple = true;
      AI_IMG_INPUT.style.display = 'none';
      document.body.appendChild(AI_IMG_INPUT);
      AI_IMG_INPUT.addEventListener('change', aiImgSelected);
    }
    AI_IMG_INPUT.value = '';
    AI_IMG_INPUT.click();
  }

  async function aiImgSelected(e) {
    var files = e.target && e.target.files ? Array.prototype.slice.call(e.target.files) : [];
    if (!files.length) return;
    var st = aiState();
    if (st.busy) return;
    files.forEach(function (f) {
      if (!f) return;
      if (f.size > 6 * 1024 * 1024) { toast('图片太大，压缩一下再添加（6MB 以内）'); return; }
      st.pendingImages.push(f);
    });
    if (st.pendingImages.length) {
      var input = document.getElementById('aiInput');
      if (input) st.inputDraft = input.value;
      await renderAi();
      var nextInput = document.getElementById('aiInput');
      if (nextInput) nextInput.focus();
    }
  }

  async function aiReadImage(file, instruction) {
    var dataUrl = await readFileAsDataUrl(file);
    var m = /^data:(image\/[a-z+]+);base64,/.exec(dataUrl);
    var mime = m ? m[1] : 'image/png';
    var base = AI_CHAT_ENDPOINT;
    var url = base + '/vision' + (shareCode() ? ((base.indexOf('?') >= 0 ? '&' : '?') + 'sharecode=' + encodeURIComponent(shareCode())) : '');
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-asr-token': ASR_TOKEN },
      body: JSON.stringify({ image: dataUrl, mime: mime, prompt: instruction || '' })
    });
    var j = null;
    try { j = await res.json(); } catch (err) { j = null; }
    if (!j || !j.ok) throw new Error(String((j && j.message) || ('HTTP ' + res.status)));
    var text = String(j.text || '').trim();
    if (!text || (!instruction && text.indexOf('未识别到表格') >= 0)) throw new Error('没从图片里认出表格，请换一张清晰的表格图片。');
    return text;
  }

  function aiRemovePendingImage(index) {
    var st = aiState();
    st.pendingImages.splice(index, 1);
    var input = document.getElementById('aiInput');
    if (input) st.inputDraft = input.value;
    renderAi();
  }

  function readFileAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result || '')); };
      r.onerror = function () { reject(new Error('文件读取失败')); };
      r.readAsDataURL(file);
    });
  }

  /* ===== 发文件：解析文件（Excel/Word/CSV/TXT/MD） =====
   * 文件转 base64 → 后端 /ai/file 解析成文字 → 文字交给 DeepSeek 走现有流程。 */
  var AI_FILE_INPUT = null;

  function aiFileClick() {
    var st = aiState();
    if (st.busy) return;
    if (!AI_FILE_INPUT) {
      AI_FILE_INPUT = document.createElement('input');
      AI_FILE_INPUT.type = 'file';
      AI_FILE_INPUT.accept = '.xlsx,.xls,.csv,.txt,.md,.markdown,.docx';
      AI_FILE_INPUT.style.display = 'none';
      document.body.appendChild(AI_FILE_INPUT);
      AI_FILE_INPUT.addEventListener('change', aiFileSelected);
    }
    AI_FILE_INPUT.value = '';
    AI_FILE_INPUT.click();
  }

  async function aiFileSelected(e) {
    var f = e.target && e.target.files && e.target.files[0];
    if (!f) return;
    var st = aiState();
    if (st.busy) return;
    if (f.size > 20 * 1024 * 1024) { toast('文件太大，精简一下再发（20MB 以内）'); return; }
    st.busy = true;
    st.views.push({ role: 'user', text: '[文件] ' + (f.name || '未命名文件') });
    aiStartProgress('正在读文件…');
    await renderAi();
    try {
      var dataUrl = await readFileAsDataUrl(f);
      var base = AI_CHAT_ENDPOINT;
      var url = base + '/file' + (shareCode() ? ((base.indexOf('?') >= 0 ? '&' : '?') + 'sharecode=' + encodeURIComponent(shareCode())) : '');
      var res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-asr-token': ASR_TOKEN },
        body: JSON.stringify({ file: dataUrl, name: f.name })
      });
      var j = null;
      try { j = await res.json(); } catch (err) { j = null; }
      if (!j || !j.ok) {
        st.views.push({ role: 'error', text: '读文件没成功：' + String((j && j.message) || ('HTTP ' + res.status)) });
      } else {
        var txt = String(j.text || '').trim();
        if (!txt) {
          st.views.push({ role: 'error', text: '文件里没读出文字。确认不是空的，或换一种格式（比如另存为 .xlsx 或 .csv）。' });
        } else {
          /* 读出的文字交给 DeepSeek：让它自己判断这是不是晨讲表/名单，
           * 然后按姓名匹配学生、填对应字段。走现有 confirm 流程。 */
          var instruct = '下面是从文件「' + (f.name || '') + '」里读出来的内容。' +
            '请先判断它是什么（晨讲表/学生名单/其它），如果是晨讲表（有姓名、学校、专业、晨讲/讲师列），' +
            '就用 searchStudents / listClasses 对应学生，然后调用 fillStudentInfo 把「晨讲」字段（chenjiang）填进对应学生档案；' +
            '对不上的学生列出来告诉我，不要硬填。如果不是晨讲表，就按内容回答或做对应的操作。\n\n【文件内容】\n' + txt;
          st.msgs.push({ role: 'user', content: instruct });
          st.views.push({ role: 'note', text: '已读出 ' + txt.length + ' 字' + (j.truncated ? '（内容太长已截断前 2 万字）' : '') + '，正在处理…' });
        }
      }
    } catch (err) {
      st.views.push({ role: 'error', text: '读文件失败：' + String(err && err.message || err) });
    }
    aiStopProgress();
    st.busy = false;
    await renderAi();
    if (!st.cancelled && st.msgs.length && st.msgs[st.msgs.length - 1].role === 'user') {
      await aiRunLoop();
    }
  }

  /* ===== 拖拽文件/图片进入对话框 =====
   * 微信窗口拖文件过来 → 松开即解析。判断是图片还是文档，分别复用上面的处理逻辑。 */

  function aiHandleDroppedFiles(files) {
    if (!files || !files.length) return;
    var st = aiState();
    if (st.busy) { toast('正在处理上一条，稍等'); return; }
    var imgExt = /\.(png|jpe?g|gif|webp|bmp)$/i;
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (!f) continue;
      var isImg = imgExt.test(f.name) || (f.type && f.type.indexOf('image/') === 0);
      if (isImg) aiProcessImage(f);
      else aiProcessFile(f);
    }
  }

  /* 拖拽用：把 File 对象塞进已有的 file input 再触发 change，复用现有处理流程 */
  function aiProcessImage(file) {
    var dt = new DataTransfer();
    dt.items.add(file);
    if (!AI_IMG_INPUT) {
      AI_IMG_INPUT = document.createElement('input');
      AI_IMG_INPUT.type = 'file';
      AI_IMG_INPUT.accept = 'image/*';
      AI_IMG_INPUT.multiple = true;
      AI_IMG_INPUT.style.display = 'none';
      document.body.appendChild(AI_IMG_INPUT);
      AI_IMG_INPUT.addEventListener('change', aiImgSelected);
    }
    AI_IMG_INPUT.files = dt.files;
    AI_IMG_INPUT.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function aiProcessFile(file) {
    var dt = new DataTransfer();
    dt.items.add(file);
    if (!AI_FILE_INPUT) {
      AI_FILE_INPUT = document.createElement('input');
      AI_FILE_INPUT.type = 'file';
      AI_FILE_INPUT.accept = '.xlsx,.xls,.csv,.txt,.md,.markdown,.docx';
      AI_FILE_INPUT.style.display = 'none';
      document.body.appendChild(AI_FILE_INPUT);
      AI_FILE_INPUT.addEventListener('change', aiFileSelected);
    }
    AI_FILE_INPUT.files = dt.files;
    AI_FILE_INPUT.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function aiBindDragDrop() {
    var wrap = document.querySelector('.ai-main');
    if (!wrap || wrap.dataset.dragBound) return;
    wrap.dataset.dragBound = '1';
    var inputbar = wrap.querySelector('.ai-inputbar');

    wrap.addEventListener('dragover', function (e) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (inputbar) inputbar.classList.add('ai-dragging');
    });
    wrap.addEventListener('dragleave', function (e) {
      if (!wrap.contains(e.relatedTarget)) {
        if (inputbar) inputbar.classList.remove('ai-dragging');
      }
    });
    wrap.addEventListener('drop', function (e) {
      e.preventDefault();
      if (inputbar) inputbar.classList.remove('ai-dragging');
      var files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) {
        toast('没拿到文件。微信里请用「文件传输助手」或聊天窗口的「文件」图标拖出来，别拖消息气泡本身。');
        return;
      }
      aiHandleDroppedFiles(files);
    });
  }

  function aiTime(ts) {
    var d = new Date(ts || Date.now());
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function aiReadNote(name, out) {
    out = out || {};
    if (name === 'searchStudents') return '查了学生：' + ((out.students || []).length) + ' 人';
    if (name === 'getStudentOverview') return '读了学生：' + ((out.student && out.student.name) || '') + ' 的档案 / 作业 / 展示';
    if (name === 'getClassSummary') return '读了班级：' + ((out.class && out.class.name) || '');
    if (name === 'getHomeworkSummary') return '读了作业周报：' + (out.className || '');
    if (name === 'listClasses') return '读了班级列表';
    if (name === 'diagnoseClass') return '诊断了班级：' + ((out.class && out.class.name) || '') + '（' + ((out.risks || []).length) + ' 条风险）';
    if (name === 'diagnoseStudent') return '分析了学生：' + ((out.student && out.student.name) || '');
    if (name === 'getSchedule') return '读了排课：每周 ' + ((out.totalPerWeek || 0)) + ' 节';
    if (name === 'getLessonRecords') return '读了上课记录 ' + ((out.records || []).length) + ' 条';
    if (name === 'getWeeklyReport') return '读了教学周报';
    if (name === 'getTerm') return '读了学期目标';
    return '读取数据';
  }

  function aiProposalTitle(name) {
    var m = { fillStudentInfo: '准备填学生信息', fillHomework: '准备写作业表', createTask: '准备新建待办' };
    return m[name] || '准备执行操作';
  }

  function aiProposalLines(name, a) {
    a = a || {};
    if (name === 'fillStudentInfo') {
      var out = [];
      if (a.studentId) out.push('更新学生：' + (a._studentName || a.studentId));
      else out.push('新建学生，班级：' + (a.className || a.classId || '未指定'));
      var f = a.fields || {};
      Object.keys(f).forEach(function (k) {
        var v = String(f[k] == null ? '' : f[k]).trim();
        if (v) out.push(k + '：' + v.slice(0, 60));
      });
      return out;
    }
    if (name === 'fillHomework') {
      var rows = a.rows || [];
      var names = a._names || {};
      var absent = rows.filter(function (r) { return r && !r.done; });
      return ['日期：' + (a.date || ''),
        (a.className ? ('班级：' + a.className) : ''),
        '共 ' + rows.length + ' 人',
        '未交 ' + absent.length + ' 人' + (absent.length ? ('：' + absent.slice(0, 8).map(function (r) { return names[r.studentId] || r.studentId; }).join('、')) : '')].filter(Boolean);
    }
    if (name === 'createTask') return ['内容：' + (a.text || ''), '日期：' + (a.date || '今天'), a.time ? ('时间：' + a.time) : '无具体时间'];
    return ['工具：' + name];
  }

  function aiSummary(name, a) {
    a = a || {};
    if (name === 'fillStudentInfo') {
      var f = a.fields || {};
      return (a.studentId ? ('更新「' + (a._studentName || '') + '」档案') : ('新建学生「' + (f.name_cn || '') + '」')) +
        '（' + Object.keys(f).length + ' 个字段）';
    }
    if (name === 'fillHomework') return '写 ' + (a.date || '') + ' 作业（' + ((a.rows || []).length) + ' 人）';
    if (name === 'createTask') return '新建待办「' + (a.text || '') + '」';
    return name;
  }

  function aiTarget(name, a) {
    a = a || {};
    if (name === 'fillStudentInfo') return a.studentId || a.classId || '';
    if (name === 'fillHomework') return a.classId || '';
    return '';
  }

  async function aiExecRead(name, args) {
    args = args || {};
    if (name === 'searchStudents') {
      var q = String(args.query || '').trim().toLowerCase();
      var all = await DB.listAllStudents();
      var hit = all.filter(function (s) {
        if (!q) return true;
        return (s.name || '').toLowerCase().indexOf(q) >= 0 ||
          (s.enName || '').toLowerCase().indexOf(q) >= 0 ||
          (s.className || '').toLowerCase().indexOf(q) >= 0;
      }).slice(0, 8);
      return { students: hit.map(function (s) {
        return { id: s.id, name: s.name, enName: s.enName, className: s.className, statusName: s.statusName };
      }) };
    }
    if (name === 'getStudentOverview') {
      var s = await DB.getStudent(args.studentId);
      if (!s) return { error: '学生不存在' };
      var logs = await DB.listLogs(s.id);
      var hw = await DB.getStudentHomework(s.id, 4);
      var shows = await DB.listShowRecords({ studentId: s.id });
      var fu = await DB.getFollowUp(s.id);
      var prof = {};
      Object.keys(s.profile || {}).forEach(function (k) { if (k !== 'mental_health') prof[k] = s.profile[k]; });
      return {
        student: { id: s.id, name: s.name, enName: s.enName, className: s.className, enrollLevel: s.enrollLevel, statusName: s.statusName, statusUpdatedAt: s.statusUpdatedAt, days: s.days },
        profile: prof,
        statusTimeline: logs.slice(0, 6).map(function (l) { return l.at + ' ' + l.from + '→' + l.to; }),
        homework: { rate: hw.rate, weeks: (hw.weeks || []).slice(-4) },
        shows: shows.slice(0, 6).map(function (r) {
          var sc = (r.scores || {})[s.id] || {};
          return { date: r.date, groupName: r.groupName, lessonTopic: r.lessonTopic, overall: sc.overall || '' };
        }),
        followup: { nextAction: fu.nextAction, nextDate: fu.nextDate, logCount: (fu.logs || []).length }
      };
    }
    if (name === 'getClassSummary') {
      var clsList = await DB.listClasses();
      var c = clsList.filter(function (x) { return x.id === args.classId; })[0];
      if (!c) return { error: '班级不存在' };
      var ss = await DB.listStudents(args.classId);
      return {
        class: { id: c.id, name: c.name, effectiveCount: c.effectiveCount, totalStudents: c.totalStudents, nextLesson: c.nextLesson || '' },
        students: ss.slice(0, 40).map(function (x) { return { id: x.id, name: x.name, enName: x.enName, statusName: x.statusName }; })
      };
    }
    if (name === 'getHomeworkSummary') {
      var w = await DB.getHomeworkWeek(args.classId, args.weekStart);
      return {
        className: w.className, weekStart: w.weekStart, weekEnd: w.weekEnd,
        recordedDays: w.recordedDays, rate: w.rate,
        perStudent: (w.perStudent || []).slice(0, 30).map(function (p) { return { name: p.name, done: p.done, expected: p.expected, rate: p.rate }; })
      };
    }
    if (name === 'diagnoseClass') {
      var dcid = await aiResolveClassId(args);
      var cls = (await DB.listClasses()).filter(function (c) { return c.id === dcid; })[0];
      if (!cls) return { error: '班级不存在' };
      var studs = await DB.listStudents(dcid);
      var byId = {};
      studs.forEach(function (s) { byId[s.id] = s; });
      var hw = await DB.getHomeworkWeek(dcid);
      var shows = await DB.listShowRecords({ classId: dcid });
      var att = await DB.attention();
      var risks = (att.items || []).filter(function (x) {
        return x.classId === dcid || (x.studentId && byId[x.studentId]);
      }).map(function (x) {
        return { kind: x.kind, level: x.level, title: x.title, detail: x.detail, student: x.studentId ? ((byId[x.studentId] || {}).name || '') : '' };
      });
      var weak = (hw.perStudent || []).filter(function (p) { return p.rate != null && p.rate < 0.6; })
        .map(function (p) { return { name: p.name, rate: Math.round(p.rate * 100) }; });
      var sug = [];
      if (hw.rate != null && hw.rate < 0.6) sug.push('本周作业完成率 ' + Math.round(hw.rate * 100) + '%，先查是任务量过大还是没提醒');
      if (weak.length) sug.push('优先跟进作业最低的：' + weak.slice(0, 3).map(function (x) { return x.name + '(' + x.rate + '%)'; }).join('、'));
      var nStatus = risks.filter(function (r) { return r.kind === 'status'; }).length;
      if (nStatus) sug.push(nStatus + ' 人升学状态超 30 天没动，安排一次家长沟通');
      var nProfile = risks.filter(function (r) { return r.kind === 'profile'; }).length;
      if (nProfile) sug.push(nProfile + ' 人信息超 2 周没更新，补一次档案');
      var nShow = risks.filter(function (r) { return r.kind === 'showprog'; }).length;
      if (nShow) sug.push(nShow + ' 人展示档位连续 3 次没提升，先把目标降到「稳 B」');
      return {
        class: { id: cls.id, name: cls.name, students: studs.length, effective: cls.effectiveCount },
        homework: { rate: hw.rate, recordedDays: hw.recordedDays, weak: weak },
        showRecordCount: shows.length,
        risks: risks.slice(0, 20),
        suggestions: sug
      };
    }
    if (name === 'diagnoseStudent') {
      var ov = await aiExecRead('getStudentOverview', { studentId: args.studentId });
      if (!ov || ov.error) return ov || { error: '学生不存在' };
      var s0 = ov.student || {};
      var dsug = [];
      if (ov.homework && ov.homework.rate != null && ov.homework.rate < 0.6) {
        dsug.push('近 4 周作业完成率 ' + Math.round(ov.homework.rate * 100) + '%，先问原因再定任务量');
      }
      var seq = (ov.shows || []).map(function (x) { return x.overall; }).filter(Boolean);
      if (seq.length >= 3 && seq[0] === seq[1] && seq[1] === seq[2]) {
        dsug.push('最近 3 次展示都停在 ' + seq[0] + '，把目标拆小一档（先稳住再冲）');
      }
      if (s0.days > 30) dsug.push('升学状态 ' + s0.days + ' 天没动，安排一次沟通');
      if (ov.followup && !ov.followup.nextDate) dsug.push('还没设下次跟进日期，先把时间定下来');
      return { student: s0, homework: ov.homework, shows: ov.shows, followup: ov.followup, suggestions: dsug };
    }
    if (name === 'getSchedule') {
      var allC = await DB.listClasses();
      var tc = args.classId ? allC.filter(function (c) { return c.id === args.classId; })[0]
        : (args.className ? allC.filter(function (c) { return String(c.name).indexOf(String(args.className).trim()) >= 0; })[0] : null);
      var isoName = { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };
      var perWeek = 0, clsRows = [];
      allC.forEach(function (c) {
        if (tc && c.id !== tc.id) return;
        var sc = DB.normSchedule(c.schedule);
        var ds = [];
        sc.forEach(function (r) { r.days.forEach(function (d) { if (ds.indexOf(d) < 0) ds.push(d); }); });
        perWeek += ds.length;
        var times = sc.map(function (r) { return r.time + '(' + (r.duration || 120) + '分)'; });
        clsRows.push({ className: c.name, days: ds.map(function (d) { return isoName[d] || ('周' + d); }), time: times.join('、') || '', duration: 0, openDate: c.openDate || c.open_date || '' });
      });
      var wk = await DB.weekSchedule(args.weekStart);
      var wls = [];
      (wk.days || []).forEach(function (d) {
        (d.lessons || []).forEach(function (l) {
          if (tc && l.classId !== tc.id) return;
          wls.push({ date: d.date, className: l.className, time: l.time, duration: l.duration, recorded: !!l.recorded, absentCount: l.absentCount || 0 });
        });
      });
      return { totalPerWeek: perWeek, classes: clsRows, week: { start: wk.start, end: wk.end, lessons: wls } };
    }
    if (name === 'getLessonRecords') {
      var lcid = await aiResolveClassId(args);
      if (!lcid) return { error: '先指定班级' };
      var lr = await DB.listLessons(lcid, parseInt(args.limit, 10) || 10);
      return { records: lr.map(function (l) { return { date: l.date, time: l.time, absent: l.absentNames || [], leave: l.leaveNames || [], note: l.note || '' }; }) };
    }
    if (name === 'getWeeklyReport') {
      var wcid = await aiResolveClassId(args);
      var rep = await DB.weeklyReport({ from: args.from, to: args.to, classId: wcid || '' });
      return {
        from: rep.from, to: rep.to,
        kpi: rep.kpi,
        needFollow: (rep.needFollow || []).slice(0, 10).map(function (x) { return { name: x.name || '', level: x.level || '', reasons: x.reasons || [] }; }),
        excellent: (rep.excellent || []).slice(0, 8).map(function (x) { return { name: x.name || '', reasons: x.reasons || [] }; }),
        next: rep.next || null
      };
    }
    if (name === 'getTerm') {
      var term = await DB.getTerm();
      var sem = await DB.getSemester();
      return { name: term.name || '', start: term.start_date || '', end: term.end_date || '', targetRate: sem.targetRate, rate: sem.rate, enrolled: sem.enrolled, den: sem.den };
    }
    if (name === 'listClasses') {
      var cs = await DB.listClasses();
      return { classes: cs.map(function (c) { return { id: c.id, name: c.name, effectiveCount: c.effectiveCount, students: c.totalStudents }; }) };
    }
    if (name === 'listChatContacts' || name === 'searchChatHistory') {
      var wxst2 = await DB.wechatStatus();
      if (!wxst2.ok) return { error: '连不上微信数据服务：' + (wxst2.message || '') };
      if (!wxst2.wechat || !wxst2.wechat.authorized) {
        return { error: '还没读到本机微信数据：确认微信在这台电脑上登录着，并跑过 tools\\setup-wechat.bat 装读取环境。' };
      }
      var acc2 = (wxst2.accounts || [])[0] && wxst2.accounts[0].account_id;
      if (!acc2) return { error: '没读到已登录的微信账号' };
      if (name === 'listChatContacts') {
        var cc = await DB.wechatChatContacts(acc2);
        if (!cc.ok) return { error: cc.message || '读聊天联系人失败' };
        return {
          totalMessages: cc.totalMessages,
          contacts: cc.contacts.slice(0, 60).map(function (c) {
            return { name: c.name, count: c.count,
              lastTime: c.lastTimeMs ? new Date(c.lastTimeMs).toLocaleString('zh-CN', { hour12: false }) : '',
              lastText: c.lastText };
          }),
          note: '按最后联系时间排序，只列前 60 个。要用某人名字搜原文用 searchChatHistory。'
        };
      }
      var cs = await DB.wechatChatSearch(acc2, {
        contact: args.contact, keyword: args.keyword,
        hours: args.hours || 168, limit: args.limit || 80
      });
      if (!cs.ok) return { error: cs.message || '搜聊天记录失败' };
      if (!cs.totalMatched) {
        return { totalMatched: 0, note: '没搜到。可以换联系人名再试（先 listChatContacts 看看微信里实际叫什么），或放大 hours。' };
      }
      return {
        contact: cs.contact, hours: cs.hours, totalMatched: cs.totalMatched,
        returned: cs.returned, truncated: cs.truncated,
        messages: cs.messages,
        note: cs.truncated ? '命中 ' + cs.totalMatched + ' 条，只返回了最近的 ' + cs.returned + ' 条；要看更早的缩小 hours 或用 keyword 过滤。' : ''
      };
    }
    if (name === 'importFromWechat') {
      var kind = String(args.kind || 'jielong');
      var st = aiState();   /* 缓存本次拉到的数据，写入工具直接用，不用模型转述 */
      var wxst = await DB.wechatStatus();
      if (!wxst.ok) return { error: '连不上微信数据服务：' + (wxst.message || '') };
      if (!wxst.wechat || !wxst.wechat.authorized) {
        return { error: '还没读到本机微信数据。确认微信在这台电脑登录着，并跑过 tools\\setup-wechat.bat；然后在「学生信息」页点「从微信拉周自评」试一次。' };
      }
      var accId = (wxst.accounts || [])[0] && wxst.accounts[0].account_id;
      if (!accId) return { error: '没读到已登录的微信账号' };
      if (kind === 'weekly') {
        var wr = await DB.wechatWeeklyPreview(accId, args.hours || 168);
        if (!wr.ok) return { error: wr.message || '拉取失败' };
        st.lastWxImport = { kind: 'weekly', rows: wr.rows };
        return {
          kind: 'weekly',
          total: wr.rows.length,
          matched: wr.rows.filter(function (r) { return r.studentId; }).length,
          unmatched: wr.rows.filter(function (r) { return !r.studentId; }).map(function (r) { return r.senderName; }),
          rows: wr.rows.slice(0, 40).map(function (r) {
            return {
              studentId: r.studentId || null, studentName: r.studentName || '', sender: r.senderName,
              date: r.date, titleWeek: r.titleWeek,
              fieldsFilled: r.hitCount, highConfidence: r.highCount,
              preview: Object.keys(r.fields).slice(0, 12).map(function (k) {
                return { key: k, value: String(r.fields[k] || '').slice(0, 60) };
              })
            };
          }),
          note: '日期按消息发出当天算；写入用 saveWeeklyBatch（自动跳过未对应和同日期重复）。'
        };
      }
      /* 接龙：班级 → 群名按数字猜 */
      var jcid = await aiResolveClassId(args);
      if (!jcid) return { error: '不知道拉哪个班的接龙，先指定 classId 或 className' };
      var clsInfo = await DB.getClass(jcid);
      var cvr = await DB.wechatConversations(accId);
      if (!cvr.ok) return { error: '拉群列表失败：' + (cvr.message || '') };
      var conv = '';
      var dm2 = /(\d{3,4})/.exec(String(clsInfo && clsInfo.name || ''));
      if (dm2) {
        var gh = (cvr.items || []).filter(function (c) { return (c.name || '').indexOf(dm2[1]) >= 0; })[0];
        if (gh) conv = gh.username;
      }
      if (!conv) {
        return { error: '按班名（' + (clsInfo && clsInfo.name || '') + '）没猜到对应的微信群。让学生在作业页的接龙导入里手动选一次群。' };
      }
      var jr = await DB.wechatJielongPreview(accId, conv, args.hours || 48, jcid);
      if (!jr.ok) return { error: jr.message || '拉取失败' };
      st.lastWxImport = { kind: 'jielong', classId: jcid, date: jr.preview.date, entries: jr.preview.entries, raw: jr.preview.raw };
      return {
        kind: 'jielong',
        className: clsInfo && clsInfo.name || '',
        date: jr.preview.date, dayNo: jr.preview.dayNo, taskCount: jr.preview.taskCount,
        reposts: jr.preview.wechat && jr.preview.wechat.repostCount,
        dateCandidates: (jr.preview.wechat && jr.preview.wechat.dateCandidates) || [],
        entries: jr.preview.entries.map(function (e) {
          return { studentId: e.studentId || null, name: e.name, studentName: e.studentName || '', marks: e.marks, need: e.need, status: e.status, dup: !!e.dup };
        }),
        unmatchedCount: jr.preview.unmatchedCount,
        note: '学生复制粘贴常带错日期：群里出现过多个日期时务必提醒老师确认。写入用 fillHomework（rows=[{studentId,done}]）。'
      };
    }
    return { error: '未知读取工具' };
  }

  async function aiResolveClassId(args) {
    args = args || {};
    if (args.classId) return args.classId;
    var nm = String(args.className || '').trim();
    if (!nm) return '';
    var cs = await DB.listClasses();
    var hit = cs.filter(function (c) { return String(c.name || '').indexOf(nm) >= 0; })[0];
    return hit ? hit.id : '';
  }

  async function aiExecWrite(name, args) {
    args = args || {};
    if (name === 'fillStudentInfo') {
      var fields = {};
      Object.keys(args.fields || {}).forEach(function (k) {
        if (AI_PROFILE_KEYS.indexOf(k) >= 0) fields[k] = args.fields[k];
      });
      if (!Object.keys(fields).length) return { ok: false, error: '没有可填的字段' };
      if (args.studentId) {
        return await DB.applyRecognition(args.studentId, fields, { overwrite: !!args.overwrite, rawText: args.rawText || '' });
      }
      if (!args.classId) args.classId = await aiResolveClassId(args);
      if (!args.classId) return { ok: false, error: '新建学生需要先指定班级' };
      var nm = fields.name_cn;
      if (!nm) return { ok: false, error: '缺少学生姓名' };
      var cr = await DB.createStudent({ classId: args.classId, name: nm, enName: fields.name_en || '', statusId: args.statusId || 9, enrollLevel: args.enrollLevel });
      if (!cr.ok) return cr;
      var r2 = await DB.applyRecognition(cr.student.id, fields, { overwrite: true, rawText: args.rawText || '' });
      if (r2 && r2.ok === false) return r2;
      return { ok: true, studentId: cr.student.id, name: cr.student.name, written: (r2 && r2.written) || [] };
    }
    if (name === 'fillHomework') {
      var cid = await aiResolveClassId(args);
      if (!cid || !args.date) return { ok: false, error: '缺少班级或日期' };
      return await DB.applyHomeworkImport(cid, args.date, args.rows || [], args.rawText || '');
    }
    if (name === 'saveWeeklyBatch') {
      var cached = aiState().lastWxImport;
      if (!cached || cached.kind !== 'weekly' || !(cached.rows || []).length) {
        return { ok: false, error: '没有可写入的数据：先用 importFromWechat(kind=weekly) 拉一次' };
      }
      return await DB.applyWeeklyBatch(cached.rows);
    }
    if (name === 'createTask') return await DB.addTask(args);
    return { ok: false, error: '未知写入工具' };
  }

  function aiInline(s) {
    return esc(s)
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  /* 轻量 Markdown：标题 / 列表 / 表格 / 加粗。先转义再拼，避免 XSS。 */
  function aiFormat(text) {
    var lines = String(text || '').split('\n');
    var out = [], i = 0;
    while (i < lines.length) {
      var ln = lines[i];
      /* 表格：| a | b |  + 分隔行 |---|---| */
      if (/^\s*\|/.test(ln) && i + 1 < lines.length &&
          /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].indexOf('-') >= 0) {
        function cellsOf(row) {
          var c = row.split('|').map(function (x) { return x.trim(); });
          if (c.length && c[0] === '') c.shift();
          if (c.length && c[c.length - 1] === '') c.pop();
          return c;
        }
        var head = cellsOf(ln);
        i += 2;
        var rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(cellsOf(lines[i])); i++; }
        out.push('<div class="ai-table"><table><thead><tr>' +
          head.map(function (h) { return '<th>' + aiInline(h) + '</th>'; }).join('') +
          '</tr></thead><tbody>' +
          rows.map(function (r) {
            return '<tr>' + r.map(function (c) { return '<td>' + aiInline(c) + '</td>'; }).join('') + '</tr>';
          }).join('') +
          '</tbody></table><button class="mini ghost" data-ai-csv="1">导出 CSV</button></div>');
        continue;
      }
      var hm = /^(#{1,4})\s+(.*)$/.exec(ln);
      if (hm) { out.push('<div class="ai-h">' + aiInline(hm[2]) + '</div>'); i++; continue; }
      if (/^\s*[-*]\s+/.test(ln)) {
        var li = [];
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) { li.push(lines[i].replace(/^\s*[-*]\s+/, '')); i++; }
        out.push('<ul>' + li.map(function (x) { return '<li>' + aiInline(x) + '</li>'; }).join('') + '</ul>');
        continue;
      }
      if (/^\s*\d+\.\s+/.test(ln)) {
        var oi = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) { oi.push(lines[i].replace(/^\s*\d+\.\s+/, '')); i++; }
        out.push('<ol>' + oi.map(function (x) { return '<li>' + aiInline(x) + '</li>'; }).join('') + '</ol>');
        continue;
      }
      if (ln.trim() === '') { i++; continue; }
      out.push('<div>' + aiInline(ln) + '</div>');
      i++;
    }
    return out.join('');
  }

  function aiBubbleHtml(v) {
    if (v.role === 'user') return '<div class="ai-row user"><div class="ai-msg user">' + esc(v.text).replace(/\n/g, '<br>') + '</div><span class="ai-ava me">我</span></div>';
    if (v.role === 'ai') return '<div class="ai-row ai"><span class="ai-ava">星</span><div class="ai-msg ai">' + aiFormat(v.text) + '</div></div>';
    if (v.role === 'note') return '<div class="ai-msg note">' + esc(v.text) + '</div>';
    if (v.role === 'error') {
      var ea = v.action === 'new' ? ' <button class="mini" data-ai-new="1">开新会话</button>' : '';
      return '<div class="ai-msg error">' + esc(v.text) + ea + '</div>';
    }
    if (v.role === 'proposal') {
      var ops = v.done
        ? '<div class="ai-ops"><span class="sub">已处理</span></div>'
        : '<div class="ai-ops"><button class="btn" data-ai-confirm="1">确认写入</button>' +
          '<button class="btn-ghost" data-ai-cancel="1">取消</button></div>';
      return '<div class="ai-proposal"><h4>' + esc(aiProposalTitle(v.name)) + '</h4><ul>' +
        aiProposalLines(v.name, v.args).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') +
        '</ul>' + ops + '</div>';
    }
    if (v.role === 'export') {
      return '<div class="ai-proposal"><h4>选择要导出的评价表</h4><div class="ai-files">' +
        v.items.map(function (it) {
          return '<div class="ai-file"><span class="sp">' + esc(it.label) + '</span>' +
            '<button class="mini" data-ai-export="' + esc(it.id) + '">导出</button></div>';
        }).join('') + '</div></div>';
    }
    return '';
  }

  function aiAuditHtml(arr) {
    var h = '<div class="ai-card"><h3>操作记录</h3><div class="sub">AI 每次写入都记在这，最近一次可撤销</div>';
    if (!arr.length) { h += '<div class="sub">还没有 AI 写入记录</div>'; }
    else {
      var latest = '';
      for (var i = 0; i < arr.length; i++) { if (arr[i].status === 'applied') { latest = arr[i].id; break; } }
      h += '<div class="ai-audit">';
      arr.forEach(function (e) {
        h += '<div class="ai-audit-item' + (e.status === 'undone' ? ' undone' : '') + '">' +
          '<b>' + esc(e.summary || e.tool) + '</b>' +
          '<div class="t">' + esc(aiTime(e.ts)) + (e.status === 'undone' ? ' · 已撤销' : '') + '</div>' +
          (e.status === 'applied' && e.id === latest ? '<button class="mini ghost" data-ai-undo="' + esc(e.id) + '">撤销</button>' : '') +
          '</div>';
      });
      h += '</div>';
    }
    return h + '</div>';
  }

  async function renderAi() {
    var st = aiState();
    var currentInput = document.getElementById('aiInput');
    if (currentInput) st.inputDraft = currentInput.value;
    var view = document.getElementById('view');
    var audit = [], settings = null;
    try { audit = await DB.listAiAudit(20); } catch (e) { audit = []; }
    try { settings = await DB.getSettings(); } catch (e) { settings = null; }
    var tname = String((settings && settings.teacherName) || '').trim() || '老师';

    var h = '<div class="pagehead"><div class="ph-txt"><h1>问问AI</h1>' +
      '<span class="ph-sub">工作台智能助教 · 会查、会析、会给方案、能出表格</span></div>' +
      '<div class="ph-ops"><button class="btn-ghost" data-ai-new="1">新会话</button></div></div>';

    h += '<div class="ai-wrap"><div class="ai-main">' +
      '<div class="ai-head"><b>小星 · 工作台助教</b><span class="sp"></span>' +
      (st.busy ? '<span class="sub">我翻一下记录…</span>' : '<span class="sub">问事实、做分析、出方案</span>') + '</div>';

    h += '<div class="ai-chat" id="aiChat">';
    if (!st.views.length) {
      h += '<div class="ai-welcome"><div class="ai-ava-lg">星</div>' +
        '<h2>' + esc(tname) + '，我在</h2>' +
        '<p>查事实、做诊断、给方案，也能把结果做成表格。</p>' +
        '<div class="ai-start">' +
        '<button class="ai-startcard" data-ai-ask="帮我诊断一下「」这个班，主要问题是什么，下一步怎么做？"><b>班级诊断</b><span>作业 / 展示 / 升学一起看</span></button>' +
        '<button class="ai-startcard" data-ai-ask="这个班为什么续报低？给我一个可执行的提升方案。"><b>找问题</b><span>为什么续报低、怎么补</span></button>' +
        '<button class="ai-startcard" data-ai-ask="帮我生成一份课堂方案：班级「」、主题「」、时长 60 分钟。"><b>出方案</b><span>按班级情况生成</span></button>' +
        '<button class="ai-startcard" data-ai-ask="帮我排一份本月的阶段课表，并说明安排理由。"><b>排课表</b><span>直接出表格</span></button>' +
        '</div></div>';
    } else {
      st.views.forEach(function (v) { h += aiBubbleHtml(v); });
    }
    if (st.progress) {
      h += '<div class="ai-progress" id="aiProgress"><span class="ai-dots"><i></i><i></i><i></i></span>' +
        '<b id="aiStage">' + esc(st.progress.stage) + '</b>' +
        '<span class="t" id="aiElapsed">' + Math.floor((Date.now() - st.progress.t0) / 1000) + ' 秒</span>' +
        '<button class="mini ghost" data-ai-cancel-run="1">取消</button></div>';
    }
    if (!st.busy && st.views.length && st.views[st.views.length - 1].role === 'ai') {
      h += '<div class="ai-follow">' +
        '<button class="ai-chip" data-ai-ask="把上面的结论整理成一张表。">整理成表</button>' +
        '<button class="ai-chip" data-ai-ask="针对最需要优先处理的 3 个人，给出下一步动作。">下一步动作</button>' +
        '</div>';
    }
    h += '</div>';

    h += '<div class="ai-inputbar"><div class="ai-composer">';
    if (st.pendingImages.length) {
      h += '<div class="ai-attachments" aria-label="待发送图片">';
      st.pendingImages.forEach(function (file, index) {
        h += '<span class="ai-attachment" title="' + esc(file.name || '图片') + '">🖼 ' + esc(file.name || '图片') +
          '<button type="button" data-ai-remove-image="' + index + '" aria-label="移除图片">×</button></span>';
      });
      h += '</div>';
    }
    h += '<textarea id="aiInput" placeholder="问我，或贴一段资料…（Enter 发送，Shift+Enter 换行）">' + esc(st.inputDraft || '') + '</textarea></div>' +
      '<button class="ai-mic" data-ai-mic="1" title="语音输入"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><rect x="6" y="2.4" width="4" height="7" rx="2"/><path d="M3.8 8a4.2 4.2 0 0 0 8.4 0M8 12.2v1.6"/></svg><span id="aiMicTxt"></span></button>' +
      '<button class="ai-mic" data-ai-img="1" title="添加图片，写好要求后再发送"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><circle cx="5.5" cy="6" r="1.4"/><path d="M2.5 12l3.5-3.5 2.5 2.5 2-2 3 3"/></svg></button>' +
      '<button class="ai-mic" data-ai-file="1" title="发文件（Excel/Word/CSV/TXT/MD，AI 读内容）"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2.5h6l4 4v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z"/><path d="M9 2.5v4h4"/></svg></button>' +
      '<button class="btn" data-ai-send="1"' + (st.busy ? ' disabled' : '') + '>发送</button></div>';
    h += '</div>'; /* ai-main */

    h += '<div class="ai-side">' +
      '<div class="ai-card"><h3>小星能做什么</h3><div class="sub">' +
      '<b>查</b>：班级、学生档案、作业、课堂展示、跟进<br>' +
      '<b>析</b>：交叉看作业 / 出勤 / 展示 / 升学，找原因和风险<br>' +
      '<b>谋</b>：给分优先级的可执行方案<br>' +
      '<b>产</b>：表格（可导出 CSV）、方案、沟通稿<br>' +
      '<span style="color:var(--ink-3)">写数据仍要你确认；不做删除、清空、改账号。</span>' +
      '</div></div>' +
      '<div class="ai-card"><h3>快捷指令</h3><div class="sub">点一下把模板填进输入框</div>' +
      '<div class="ai-chips" style="flex-direction:column">' +
      '<button class="ai-chip" data-ai-chip="diagnose">班级诊断</button>' +
      '<button class="ai-chip" data-ai-chip="student">填学生信息</button>' +
      '<button class="ai-chip" data-ai-chip="homework">填作业表</button>' +
      '<button class="ai-chip" data-ai-chip="chenjiang">填晨讲表</button>' +
      '<button class="ai-chip" data-ai-chip="export">导出评价表</button>' +
      '</div></div>' + aiAuditHtml(audit) + '</div>';

    view.innerHTML = h;
    var box = document.getElementById('aiChat');
    if (box) box.scrollTop = box.scrollHeight;
    aiBindDragDrop();
  }

  function aiSetInput(text) {
    var el = document.getElementById('aiInput');
    if (!el) return;
    el.value = text;
    el.focus();
    try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) {}
  }

  /* 服务端上限 24 条消息。按「用户轮次」裁，绝不把 tool_call 和它的 tool 结果拆开。
   * 保留最近 3 轮（约 9~15 条），远低于上限。 */
  function aiTrimMessages() {
    var st = aiState();
    if (!st.msgs || st.msgs.length <= 16) return false;
    var starts = [];
    for (var i = 0; i < st.msgs.length; i++) {
      if (st.msgs[i].role === 'user') starts.push(i);
    }
    if (starts.length <= 3) return false;
    st.msgs = st.msgs.slice(starts[starts.length - 3]);
    st.views.push({ role: 'note', text: '（较早的对话已折叠，保留最近 3 轮）' });
    return true;
  }

  /* 工具结果太长会撑爆单轮 24000 字上限；截断但保持 JSON 合法 */
  function aiToolContent(out) {
    var s;
    try { s = JSON.stringify(out); } catch (e) { s = '{"error":"结果无法序列化"}'; }
    if (s.length <= 6000) return s;
    return JSON.stringify({ truncated: true, note: '结果过长，仅保留前 6000 字', preview: s.slice(0, 5900) });
  }

  async function aiCallModel() {
    var st = aiState();
    aiTrimMessages();
    var base = AI_CHAT_ENDPOINT;
    var url = base + (shareCode() ? ((base.indexOf('?') >= 0 ? '&' : '?') + 'sharecode=' + encodeURIComponent(shareCode())) : '');
    var res;
    try {
      st.abort = new AbortController();
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-asr-token': ASR_TOKEN },
        body: JSON.stringify({ messages: st.msgs, tools: AI_TOOLS }),
        signal: st.abort.signal
      });
    } catch (e) {
      if (st.cancelled) return null;
      /* 本地版：页面能开着但后台服务可能已经被关掉，这时纯报 Failed to fetch
       * 老师根本不知道该怎么办，直接告诉她去点桌面图标。 */
      var isLocal = (location.hostname === '127.0.0.1' || location.hostname === 'localhost');
      st.views.push({ role: 'error', text: isLocal
        ? '本地服务没在运行了（窗口被关掉或进程退出）。双击桌面上的「星禾·教师智能工作台」重新启动，然后再发一次。'
        : '连不上 AI 服务：' + String(e && e.message || e) });
      return null;
    }
    var raw = '';
    try { raw = await res.text(); } catch (e) { raw = ''; }
    var j = null;
    try { j = JSON.parse(raw); } catch (e) { j = null; }
    if (!j) {
      var m0 = (raw && raw.indexOf('链接不完整') >= 0)
        ? '连接被拦截：分享码可能失效了。请用完整分享链接重新打开工作台。'
        : 'AI 服务没返回内容（HTTP ' + res.status + '），可能是网络或网关拦截。';
      st.views.push({ role: 'error', text: m0 });
      return null;
    }
    if (!j.ok) {
      var msg = String(j.message || 'AI 调用失败');
      var tooLong = msg.indexOf('太长') >= 0 || msg.indexOf('太多') >= 0;
      st.views.push({ role: 'error', text: msg, action: tooLong ? 'new' : '' });
      if (tooLong) aiTrimMessages();
      return null;
    }
    return j.message;
  }

  async function aiRunLoop() {
    var st = aiState();
    if (st.busy) return;
    st.busy = true;
    st.cancelled = false;
    aiStartProgress('正在理解你的问题…');
    await renderAi();
    try {
      for (var round = 0; round < 5; round++) {
        if (st.cancelled) break;
        aiStage('正在理解你的问题…');
        var msg = await aiCallModel();
        if (!msg) break;
        if (st.cancelled) break;
        var content = String(msg.content || '').trim();
        var calls = msg.tool_calls || [];
        if (!calls.length) {
          if (content) { st.msgs.push({ role: 'assistant', content: content }); st.views.push({ role: 'ai', text: content }); }
          break;
        }
        var c = calls[0];
        var nm = (c.function && c.function.name) || '';
        var args = {};
        try { args = JSON.parse((c.function && c.function.arguments) || '{}'); } catch (e) { args = {}; }
        st.msgs.push({ role: 'assistant', content: content || '', tool_calls: [c] });
        /* 带工具调用时的 content 多半是「我先查一下」这类过渡语，不单独出气泡，
         * 免得聊天区一半句一半句地闪。最终回答会在工具跑完后作为一条消息出现。 */

        if (AI_WRITE[nm]) {
          /* 给预览补上可读的名字，避免只显示 id */
          if (nm === 'fillStudentInfo' && args.studentId) {
            try { var stu = await DB.getStudent(args.studentId); if (stu) args._studentName = stu.name; } catch (e) {}
          }
          if (nm === 'fillHomework') {
            try {
              var cid2 = await aiResolveClassId(args);
              if (cid2 && !args.classId) args.classId = cid2;
              if (args.classId) {
                var roster = await DB.listStudents(args.classId);
                var map = {};
                roster.forEach(function (x) { map[x.id] = x.name; });
                args._names = map;
              }
            } catch (e) {}
          }
          st.pending = { id: c.id, name: nm, args: args };
          st.views.push({ role: 'proposal', name: nm, args: args, done: false });
          break;
        }

        aiStage('正在查「' + aiToolLabel(nm) + '」…');
        var out = await aiExecRead(nm, args);
        st.msgs.push({ role: 'tool', tool_call_id: c.id, content: aiToolContent(out) });
        st.views.push({ role: 'note', text: aiReadNote(nm, out) });
        aiStage('正在整理结论…');
        await renderAi();
      }
    } catch (e) {
      if (!st.cancelled) st.views.push({ role: 'error', text: '出错了：' + String(e && e.message || e) });
    }
    aiStopProgress();
    st.busy = false;
    await renderAi();
  }

  async function aiSend() {
    var st = aiState();
    if (st.busy) return;
    var el = document.getElementById('aiInput');
    if (!el) return;
    var text = String(el.value || '').trim();
    if (!text && !st.pendingImages.length) return;
    var images = st.pendingImages.slice();
    st.pendingImages = [];
    st.inputDraft = '';
    el.value = '';
    if (images.length) {
      st.busy = true;
      aiStartProgress('正在读图片…');
      await renderAi();
      var recognized = [];
      var failed = [];
      for (var i = 0; i < images.length; i++) {
        aiStage('正在读图片 ' + (i + 1) + '/' + images.length + '…');
        try {
          var imageText = await aiReadImage(images[i], text);
          recognized.push('【' + (images[i].name || '图片') + '】\n' + imageText);
        } catch (imageError) {
          failed.push((images[i].name || '图片') + '：' + String(imageError && imageError.message || imageError));
        }
      }
      aiStopProgress();
      st.busy = false;
      if (failed.length) st.views.push({ role: 'error', text: '部分图片没读成功：' + failed.join('；') });
      if (!recognized.length) {
        await renderAi();
        return;
      }
      var prompt = text || '请识别图片内容并告诉我重点。';
      prompt += '\n\n【图片识别内容】\n' + recognized.join('\n\n');
      st.msgs.push({ role: 'user', content: prompt });
      st.views.push({ role: 'user', text: (text ? text + '\n\n' : '') + '已附图片：' + images.map(function (f) { return f.name || '图片'; }).join('、') });
    } else {
      st.msgs.push({ role: 'user', content: text });
      st.views.push({ role: 'user', text: text });
    }
    await aiRunLoop();
  }

  async function aiConfirm() {
    var st = aiState();
    var p = st.pending;
    if (!p || st.busy) return;
    st.busy = true;
    st.pending = null;
    for (var i = st.views.length - 1; i >= 0; i--) { if (st.views[i].role === 'proposal') { st.views[i].done = true; break; } }
    var before = await DB.aiSnapshot();
    var r = await aiExecWrite(p.name, p.args);
    if (!r || r.ok === false) {
      st.msgs.push({ role: 'tool', tool_call_id: p.id, content: JSON.stringify({ ok: false, error: (r && r.error) || '执行失败' }) });
      st.views.push({ role: 'error', text: '没有写入：' + ((r && r.error) || '执行失败') });
    } else {
      await DB.aiLog({ tool: p.name, summary: aiSummary(p.name, p.args), target: aiTarget(p.name, p.args), before: before });
      st.msgs.push({ role: 'tool', tool_call_id: p.id, content: JSON.stringify({ ok: true, result: r }) });
      st.views.push({ role: 'note', text: '已写入：' + aiSummary(p.name, p.args) });
    }
    st.busy = false;
    await renderAi();
    await aiRunLoop();
  }

  async function aiCancel() {
    var st = aiState();
    var p = st.pending;
    if (!p || st.busy) return;
    st.pending = null;
    for (var i = st.views.length - 1; i >= 0; i--) { if (st.views[i].role === 'proposal') { st.views[i].done = true; break; } }
    st.msgs.push({ role: 'tool', tool_call_id: p.id, content: JSON.stringify({ ok: false, cancelled: true }) });
    st.views.push({ role: 'note', text: '已取消，没有写入任何数据' });
    await renderAi();
    await aiRunLoop();
  }

  async function aiUndo(id) {
    var r = await DB.aiUndo(id);
    if (!r.ok) { toast(r.error || '撤销失败'); return; }
    toast('已撤销这次 AI 操作', null, 'ok');
    await renderAi();
  }

  async function aiExportPicker() {
    var st = aiState();
    var recs = [];
    try { recs = await DB.listShowRecords({}); } catch (e) { recs = []; }
    if (!recs.length) { toast('还没有课堂展示记录'); return; }
    var items = recs.slice(0, 8).map(function (r) {
      var names = (r.members || []).map(function (m) { return m.name; }).join('、');
      return { id: r.id, label: (r.className || '') + ' · ' + r.date + ' · ' + (r.groupName || '') + ' · ' + names };
    });
    st.views.push({ role: 'export', items: items });
    await renderAi();
  }

  function aiAsk(text) {
    if (aiState().busy) return;
    var el = document.getElementById('aiInput');
    if (el) el.value = String(text || '');
    aiSend();
  }

  function aiChip(kind) {
    if (kind === 'diagnose') return aiSetInput('帮我诊断一下「」这个班：主要问题是什么，下一步怎么做？');
    if (kind === 'student') return aiSetInput('帮我填学生信息。原资料如下：\n');
    if (kind === 'homework') return aiSetInput('帮我把下面这份作业接龙填进作业表：\n');
    if (kind === 'chenjiang') return aiSetInput('帮我把下面这份晨讲表填进学生档案的「晨讲」字段（表里有：姓名、学校、专业、晨讲讲师名）：\n');
    if (kind === 'export') return aiExportPicker();
  }

  /* 表格导出 CSV：直接读渲染后的 table，避免把数据塞在属性里 */
  function aiExportTableCsv(btn) {
    var wrap = btn && btn.closest ? btn.closest('.ai-table') : null;
    var table = wrap && wrap.querySelector('table');
    if (!table) return;
    var rows = [];
    Array.prototype.forEach.call(table.querySelectorAll('tr'), function (tr) {
      var cells = Array.prototype.map.call(tr.children, function (td) {
        return '"' + String(td.textContent || '').replace(/"/g, '""') + '"';
      });
      rows.push(cells.join(','));
    });
    try {
      var blob = new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = '小星导出_' + new Date().toISOString().slice(0, 10) + '.csv';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      toast('表格已导出', null, 'ok');
    } catch (e) { toast('导出失败：' + String(e && e.message || e)); }
  }

  function aiNewChat() {
    S.aiChat = { msgs: [], views: [], pending: null, pendingImages: [], inputDraft: '', busy: false };
    renderAi();
  }

  /* 录音转写 → 卡片：走同一条 /ai 通道，但不带工具，只要一段 JSON。
   * 统一走动态主题卡（不再分首次建档/后续跟进），规则在 src/data/13-logrec.js，
   * 这里只负责网络和解析。解析失败绝不写库，交回界面让老师重试。 */
  async function aiGenLogCard(rawText, opts) {
    opts = opts || {};
    var parts = [LOGREC_PROMPT];
    /* 上一次的卡作参考，让 AI 能写出「这次和上次有什么变化」。没有也不影响。 */
    if (opts.prev) {
      parts.push('', '【上一次的卡（供对照，只写这次和上次不一样的地方）】',
        String(opts.prev).slice(0, 3000));
    }
    parts.push('', '【录音转写原文】', String(rawText || '').slice(0, 12000));

    var base = AI_CHAT_ENDPOINT;
    var url = base + (shareCode() ? ((base.indexOf('?') >= 0 ? '&' : '?') + 'sharecode=' + encodeURIComponent(shareCode())) : '');
    var res = null, txt = '';
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-asr-token': ASR_TOKEN },
        body: JSON.stringify({
          messages: [{ role: 'user', content: parts.join('\n') }],
          tools: []
        })
      });
      txt = await res.text();
    } catch (e) {
      return { ok: false, message: '连不上 AI 服务：' + String(e && e.message || e) };
    }
    var j = null;
    try { j = JSON.parse(txt); } catch (e) { j = null; }
    if (!j) return { ok: false, message: 'AI 返回异常（HTTP ' + res.status + '），再点一次试试' };
    if (!j.ok) return { ok: false, message: String(j.message || 'AI 调用失败') };
    var content = String((j.message && j.message.content) || '');
    var data = logrecParseJSON(content);
    if (!data) return { ok: false, message: 'AI 没按格式返回，再点一次「分析并生成」' };
    return { ok: true, fields: data, body: logrecRender(data) };
  }


  /* ==================== 跨表自动补全 · AI 核对 ====================
   * 程序先从别的表抽出候选，再由 AI 对着原始资料逐条判断能不能补。
   * AI 只当判官：只能剔除，不能新增字段、不能改值、不能自己写库。
   * 任何异常（连不上 / 超时 / 返回格式不对）都返回 ok:false，
   * 由调用方降级处理，绝不把没核对过的内容当成核对通过。
   * ================================================================ */
  async function aiVerifyAutoFill(items, evidence) {
    if (!items || !items.length) return { ok: true, kept: [], rejected: 0 };

    var lines = items.map(function (it, i) {
      return i + '. 字段「' + it.label + '」\n' +
             '   拟填：' + it.value + '\n' +
             '   来源：' + it.source + (it.note ? ' · ' + it.note : '');
    }).join('\n');

    var prompt = [
      '你在核对「学生信息表自动补全」，任务是防止把不对的信息补进档案。',
      '下面是程序从录音信息表 / 学生对接表 / 周自评里抽出来的候选，以及对应的原始资料。',
      '对每一条候选判断三件事：',
      '1) 这个值是不是真的在原始资料里明确写了（不是推断、不是脑补）；',
      '2) 它是不是确实属于标注的那个字段（例如「为什么学英语」不等于「想学好口语的原因」，「下周想突破的点」不等于「最想突破的三个点」）；',
      '3) 它是不是这个学生本人的信息（原文里出现别人的名字就不算）。',
      '证据充分才认可。原文写「未提及 / 不详」、语义只是接近、靠猜的，一律不认可。',
      '你只能剔除，不能新增候选，不能修改拟填的值。',
      '只输出 JSON：{"ok":[序号, ...]}。序号从 0 开始，全部认可就全列出来，全不认可就 {"ok":[]}。不要输出其它任何文字。',
      '',
      '【候选】', lines,
      '',
      '【原始资料】', String(evidence || '').slice(0, 12000)
    ].join('\n');

    var base = AI_CHAT_ENDPOINT;
    var url = base + (shareCode() ? ((base.indexOf('?') >= 0 ? '&' : '?') + 'sharecode=' + encodeURIComponent(shareCode())) : '');
    var txt = '';
    try {
      var res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-asr-token': ASR_TOKEN },
        body: JSON.stringify({
          messages: [{ role: 'user', content: prompt }],
          tools: []
        })
      });
      txt = await res.text();
    } catch (e) {
      return { ok: false, reason: '连不上 AI：' + String(e && e.message || e) };
    }
    var j = null;
    try { j = JSON.parse(txt); } catch (e) { return { ok: false, reason: 'AI 返回异常' }; }
    if (!j || !j.ok) return { ok: false, reason: String((j && j.message) || 'AI 调用失败') };

    var obj = logrecParseJSON(String((j.message && j.message.content) || ''));
    if (!obj || !Array.isArray(obj.ok)) return { ok: false, reason: 'AI 没按格式返回' };

    var seen = {}, kept = [];
    obj.ok.forEach(function (v) {
      var n = typeof v === 'string' ? parseInt(v, 10) : v;
      if (Number.isInteger(n) && n >= 0 && n < items.length && !seen[n]) { seen[n] = 1; kept.push(n); }
    });
    kept.sort(function (a, b) { return a - b; });
    return { ok: true, kept: kept, rejected: items.length - kept.length };
  }
