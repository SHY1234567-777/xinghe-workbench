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
    { type: 'function', function: { name: 'listQuestionnaires', description: '【读】读取问卷列表及收集进度。', parameters: { type: 'object', properties: {} } } },
    { type: 'function', function: { name: 'getQuestionnaire', description: '【读】读取一份问卷的题目、状态、提交数和未提交名单。先用 listQuestionnaires 找 formId。', parameters: { type: 'object', properties: { formId: { type: 'string' } }, required: ['formId'] } } },
    { type: 'function', function: { name: 'createQuestionnaire', description: '【写】按老师要求创建问卷。先列班级并确认目标班级，生成题目草稿；publish=true 时发布给学生填写。字段类型 text/textarea/radio/checkbox，单选和多选需提供至少两个 options。', parameters: { type: 'object', properties: { title: { type: 'string' }, note: { type: 'string' }, classIds: { type: 'array', items: { type: 'string' } }, audience: { type: 'string', enum: ['all', 'enrolled'] }, template: { type: 'string', enum: ['blank', 'promo'] }, fields: { type: 'array', items: { type: 'object', properties: { type: { type: 'string', enum: ['text', 'textarea', 'radio', 'checkbox'] }, label: { type: 'string' }, required: { type: 'boolean' }, hint: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, required: ['type', 'label'] } }, publish: { type: 'boolean' } }, required: ['title', 'classIds', 'fields'] } } },
    { type: 'function', function: { name: 'setStudentStatus', description: '【写】更新学生升学跟进阶段。status 可用当前工作台阶段名称；转为单报或连报时必须提供 promotedAt（YYYY-MM-DD）或 promotedTerm（如 2026秋）。', parameters: { type: 'object', properties: { studentId: { type: 'string' }, status: { type: 'string' }, reason: { type: 'string' }, promotedAt: { type: 'string' }, promotedTerm: { type: 'string' } }, required: ['studentId', 'status'] } } },
    { type: 'function', function: { name: 'saveFollowUp', description: '【写】更新一名学生的下次跟进安排。nextDate 使用 YYYY-MM-DD。', parameters: { type: 'object', properties: { studentId: { type: 'string' }, nextAction: { type: 'string' }, nextDate: { type: 'string' } }, required: ['studentId', 'nextAction', 'nextDate'] } } },
    { type: 'function', function: { name: 'addFollowLog', description: '【写】给学生追加一条已发生的沟通记录，不代表系统已向家长发送消息。', parameters: { type: 'object', properties: { studentId: { type: 'string' }, date: { type: 'string' }, channel: { type: 'string' }, content: { type: 'string' } }, required: ['studentId', 'content'] } } },
    { type: 'function', function: { name: 'recordLesson', description: '【写】记录某班某日的上课情况，填写缺勤/请假学生 ID 列表及课堂备注。先查班级名单确定学生 ID。保存会覆盖该班同一天已有的记录。', parameters: { type: 'object', properties: { classId: { type: 'string' }, date: { type: 'string' }, absentStudentIds: { type: 'array', items: { type: 'string' } }, leaveStudentIds: { type: 'array', items: { type: 'string' } }, note: { type: 'string' } }, required: ['classId', 'date'] } } },
    { type: 'function', function: { name: 'setClassSchedule', description: '【写】替换一个班的每周排课规则。days 使用 ISO 星期，周一=1、周日=7。先读取班级和课表，提交完整规则列表。', parameters: { type: 'object', properties: { classId: { type: 'string' }, rules: { type: 'array', items: { type: 'object', properties: { days: { type: 'array', items: { type: 'number' } }, time: { type: 'string' }, duration: { type: 'number' } }, required: ['days', 'time'] } } }, required: ['classId', 'rules'] } } },
    { type: 'function', function: { name: 'listTasks', description: '【读】读取指定日期范围内的待办。日期格式 YYYY-MM-DD。', parameters: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } } } },
    { type: 'function', function: { name: 'setTaskStatus', description: '【写】更新待办状态。先用 listTasks 找到任务 ID。status 可用 pending_followup、in_progress、pending_review、completed、skipped。', parameters: { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string', enum: ['pending_followup', 'in_progress', 'pending_review', 'completed', 'skipped'] } }, required: ['id', 'status'] } } },
    { type: 'function', function: { name: 'createClass', description: '【写】创建班级。开班日期、班名和级别必须由老师提供；级别为星1、星2或星3。', parameters: { type: 'object', properties: { name: { type: 'string' }, openDate: { type: 'string' }, level: { type: 'string', enum: ['星1', '星2', '星3'] }, termId: { type: 'string' }, note: { type: 'string' } }, required: ['name', 'openDate', 'level'] } } },
    { type: 'function', function: { name: 'updateClass', description: '【写】修改班级名称、学期、课次或结课状态。结课/恢复会同步处理该班跟进待办；修改级别前系统会检查已有待办记录。', parameters: { type: 'object', properties: { classId: { type: 'string' }, name: { type: 'string' }, termId: { type: 'string' }, openDate: { type: 'string' }, level: { type: 'string', enum: ['星1', '星2', '星3'] }, lessonNo: { type: 'number' }, todoFrom: { type: 'number' }, closed: { type: 'boolean' } }, required: ['classId'] } } },
    { type: 'function', function: { name: 'setStudentFlag', description: '【写】设置学生的独立标记。先用 getStudentOverview 核对目标学生。key 可用 market_joint、maker、growth_confirmed。', parameters: { type: 'object', properties: { studentId: { type: 'string' }, key: { type: 'string', enum: ['market_joint', 'maker', 'growth_confirmed'] }, value: { type: 'boolean' }, reason: { type: 'string' } }, required: ['studentId', 'key', 'value'] } } },
    { type: 'function', function: { name: 'getShowRubric', description: '【读】读取课堂展示的评分维度和可用档位，录入展示评价前先调用。', parameters: { type: 'object', properties: {} } } },
    { type: 'function', function: { name: 'listShowRecords', description: '【读】读取课堂展示评价记录，可按班级筛选。', parameters: { type: 'object', properties: { classId: { type: 'string' }, limit: { type: 'number' } } } } },
    { type: 'function', function: { name: 'saveShowRecord', description: '【写】保存一组课堂展示评价。同班同组同日已有记录时会覆盖，先读取评分维度并确认学生名单。scores 按学生 ID 对应维度档位。', parameters: { type: 'object', properties: { classId: { type: 'string' }, date: { type: 'string' }, groupName: { type: 'string' }, lessonTopic: { type: 'string' }, members: { type: 'array', items: { type: 'string' } }, scores: { type: 'object' }, comments: { type: 'object' }, remarks: { type: 'object' }, rawText: { type: 'string' } }, required: ['classId', 'members', 'scores'] } } },
    { type: 'function', function: { name: 'updateQuestionnaire', description: '【写】修改已有问卷标题、说明、班级、收集范围或题目。publish=true 会保存后立即发布更新。先用 listQuestionnaires/getQuestionnaire 确认目标问卷。', parameters: { type: 'object', properties: { formId: { type: 'string' }, title: { type: 'string' }, note: { type: 'string' }, classIds: { type: 'array', items: { type: 'string' } }, audience: { type: 'string', enum: ['all', 'enrolled'] }, fields: { type: 'array', items: { type: 'object' } }, publish: { type: 'boolean' } }, required: ['formId'] } } },
    { type: 'function', function: { name: 'deleteTeacherItem', description: '【危险写入】删除老师端数据。只能在老师明确要求删除并确认预览后执行。kind 可选 student/class/task/questionnaire/lesson/showRecord，id 来自对应读取工具。班级删除会连带删除其学生和相关教学数据，问卷删除会清除本地提交及云端发布/收件箱记录。', parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['student', 'class', 'task', 'questionnaire', 'lesson', 'showRecord'] }, id: { type: 'string' } }, required: ['kind', 'id'] } } },
    { type: 'function', function: { name: 'createTask', description: '【写】在待办里新建一条待办。date=YYYY-MM-DD，time=HH:MM 可省略。', parameters: { type: 'object', properties: { text: { type: 'string' }, date: { type: 'string' }, time: { type: 'string' } }, required: ['text'] } } }
  ];
  var AI_WRITE = { fillStudentInfo: 1, fillHomework: 1, saveWeeklyBatch: 1, createTask: 1, createQuestionnaire: 1, setStudentStatus: 1, saveFollowUp: 1, addFollowLog: 1, recordLesson: 1, setClassSchedule: 1, setTaskStatus: 1, createClass: 1, updateClass: 1, setStudentFlag: 1, saveShowRecord: 1, updateQuestionnaire: 1, deleteTeacherItem: 1 };
  var AI_NO_UNDO = { deleteTeacherItem: 1 };

  function aiState() {
    if (!S.aiChat) S.aiChat = { msgs: [], views: [], pending: null, pendingAttachments: [], inputDraft: '', busy: false };
    if (!Array.isArray(S.aiChat.pendingAttachments)) {
      S.aiChat.pendingAttachments = (Array.isArray(S.aiChat.pendingImages) ? S.aiChat.pendingImages : [])
        .map(aiMakeAttachment).filter(Boolean);
    }
    if (Array.isArray(S.aiChat.pendingImages)) delete S.aiChat.pendingImages;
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
      if (inp) { inp.value = (inp.value ? inp.value.replace(/\s*$/, ' ') : '') + text; aiState().inputDraft = inp.value; aiResizeInput(inp); inp.focus(); }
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
  var AI_FILE_INPUT = null;
  var AI_IMAGE_MAX_BYTES = 6 * 1024 * 1024;
  var AI_FILE_MAX_BYTES = 20 * 1024 * 1024;
  var AI_ATTACHMENTS_MAX = 10;
  var AI_ATTACHMENT_TEXT_LIMIT = 18000;

  function aiAttachmentKind(file) {
    var name = String((file && file.name) || '').toLowerCase();
    var type = String((file && file.type) || '').toLowerCase();
    if (/^image\/(png|jpeg|gif|webp|bmp)$/.test(type) || /\.(png|jpe?g|gif|webp|bmp)$/i.test(name)) return 'image';
    if (/\.(xlsx|xls|csv|txt|md|markdown|docx)$/i.test(name) || (!name && type === 'text/plain')) return 'document';
    return '';
  }

  function aiMakeAttachment(file) {
    var kind = aiAttachmentKind(file);
    if (!kind) return null;
    var name = String((file && file.name) || '');
    if (!name) {
      var subtype = String(file.type || '').split('/')[1] || '';
      name = kind === 'image' ? '粘贴图片.' + (subtype === 'jpeg' ? 'jpg' : (subtype || 'png')) : '粘贴文本.txt';
    }
    var previewUrl = '';
    if (kind === 'image' && typeof URL !== 'undefined' && URL.createObjectURL) {
      try { previewUrl = URL.createObjectURL(file); } catch (e) {}
    }
    return { file: file, name: name, kind: kind, previewUrl: previewUrl };
  }

  function aiReleaseAttachment(attachment) {
    if (attachment && attachment.previewUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
      try { URL.revokeObjectURL(attachment.previewUrl); } catch (e) {}
    }
  }

  function aiAddAttachments(files) {
    var st = aiState();
    if (st.busy) { toast('正在处理上一条，稍等'); return; }
    var added = 0, tooLargeImages = 0, tooLargeFiles = 0, unsupported = 0, tooMany = 0;
    Array.prototype.forEach.call(files || [], function (file) {
      if (!file) return;
      var kind = aiAttachmentKind(file);
      if (!kind) { unsupported++; return; }
      if (st.pendingAttachments.length >= AI_ATTACHMENTS_MAX) { tooMany++; return; }
      if (kind === 'image' && file.size > AI_IMAGE_MAX_BYTES) { tooLargeImages++; return; }
      if (kind === 'document' && file.size > AI_FILE_MAX_BYTES) { tooLargeFiles++; return; }
      var attachment = aiMakeAttachment(file);
      if (!attachment) { unsupported++; return; }
      st.pendingAttachments.push(attachment);
      added++;
    });

    var notices = [];
    if (tooLargeImages) notices.push('图片需小于 6MB');
    if (tooLargeFiles) notices.push('文档需小于 20MB');
    if (unsupported) notices.push('仅支持图片、Excel、Word、CSV、TXT 和 Markdown');
    if (tooMany) notices.push('每次最多添加 10 个附件');
    if (notices.length) toast(notices.join('；'));
    if (!added) return;

    var input = document.getElementById('aiInput');
    if (input) st.inputDraft = input.value;
    renderAi().then(function () {
      var nextInput = document.getElementById('aiInput');
      if (nextInput) nextInput.focus();
    });
  }

  function aiImgClick() {
    var st = aiState();
    if (st.busy) return;
    if (!AI_IMG_INPUT) {
      AI_IMG_INPUT = document.createElement('input');
      AI_IMG_INPUT.type = 'file';
      AI_IMG_INPUT.accept = 'image/png,image/jpeg,image/gif,image/webp,image/bmp';
      AI_IMG_INPUT.multiple = true;
      AI_IMG_INPUT.style.display = 'none';
      document.body.appendChild(AI_IMG_INPUT);
      AI_IMG_INPUT.addEventListener('change', aiImgSelected);
    }
    AI_IMG_INPUT.value = '';
    AI_IMG_INPUT.click();
  }

  function aiImgSelected(e) {
    var files = e.target && e.target.files ? Array.prototype.slice.call(e.target.files) : [];
    if (e.target) e.target.value = '';
    aiAddAttachments(files);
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
    if (!text) throw new Error('没能读出图片内容，请换一张清晰的图片。');
    return text;
  }

  function aiRemovePendingAttachment(index) {
    var st = aiState();
    var removed = st.pendingAttachments.splice(index, 1)[0];
    aiReleaseAttachment(removed);
    var input = document.getElementById('aiInput');
    if (input) st.inputDraft = input.value;
    return renderAi();
  }

  function readFileAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result || '')); };
      r.onerror = function () { reject(new Error('文件读取失败')); };
      r.readAsDataURL(file);
    });
  }

  function aiResizeInput(input) {
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = Math.max(64, Math.min(input.scrollHeight || 64, 220)) + 'px';
  }

  function aiComposerPaste(e) {
    var clipboard = e.clipboardData;
    var items = clipboard && clipboard.items;
    if (!items || !items.length) return;
    var files = [];
    for (var i = 0; i < items.length; i++) {
      var file = items[i].getAsFile && items[i].getAsFile();
      if (file && aiAttachmentKind(file)) files.push(file);
    }
    if (!files.length) return;

    e.preventDefault();
    var pastedText = clipboard.getData('text/plain');
    var input = e.target;
    if (pastedText && input && typeof input.setRangeText === 'function') {
      input.setRangeText(pastedText, input.selectionStart, input.selectionEnd, 'end');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    aiAddAttachments(files);
  }

  /* ===== 添加文档到待发送内容 ===== */
  function aiFileClick() {
    var st = aiState();
    if (st.busy) return;
    if (!AI_FILE_INPUT) {
      AI_FILE_INPUT = document.createElement('input');
      AI_FILE_INPUT.type = 'file';
      AI_FILE_INPUT.accept = '.xlsx,.xls,.csv,.txt,.md,.markdown,.docx';
      AI_FILE_INPUT.multiple = true;
      AI_FILE_INPUT.style.display = 'none';
      document.body.appendChild(AI_FILE_INPUT);
      AI_FILE_INPUT.addEventListener('change', aiFileSelected);
    }
    AI_FILE_INPUT.value = '';
    AI_FILE_INPUT.click();
  }

  function aiFileSelected(e) {
    var files = e.target && e.target.files ? Array.prototype.slice.call(e.target.files) : [];
    if (e.target) e.target.value = '';
    aiAddAttachments(files);
  }

  async function aiReadDocument(attachment) {
    var dataUrl = await readFileAsDataUrl(attachment.file);
    var base = AI_CHAT_ENDPOINT;
    var url = base + '/file' + (shareCode() ? ((base.indexOf('?') >= 0 ? '&' : '?') + 'sharecode=' + encodeURIComponent(shareCode())) : '');
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-asr-token': ASR_TOKEN },
      body: JSON.stringify({ file: dataUrl, name: attachment.name })
    });
    var j = null;
    try { j = await res.json(); } catch (err) { j = null; }
    if (!j || !j.ok) throw new Error(String((j && j.message) || ('HTTP ' + res.status)));
    var text = String(j.text || '').trim();
    if (!text) throw new Error('文件里没读出文字，请确认文件不为空或换一种格式。');
    return { text: text, truncated: !!j.truncated };
  }

  /* ===== 拖拽文件/图片进入对话框 ===== */

  function aiHandleDroppedFiles(files) {
    aiAddAttachments(files);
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
    if (name === 'listQuestionnaires') return '读了问卷列表：' + ((out.forms || []).length) + ' 份';
    if (name === 'getQuestionnaire') return '读了问卷：' + ((out.form && out.form.title) || '');
    if (name === 'listTasks') return '读了待办：' + ((out.tasks || []).length) + ' 条';
    if (name === 'getShowRubric') return '读了课堂展示评分标准';
    if (name === 'listShowRecords') return '读了课堂展示记录：' + ((out.records || []).length) + ' 条';
    if (name === 'createClass') return '创建班级：' + ((out.class && out.class.name) || '');
    return '读取数据';
  }

  function aiProposalTitle(name) {
    var m = { fillStudentInfo: '准备填学生信息', fillHomework: '准备写作业表', createTask: '准备新建待办',
      createQuestionnaire: '准备创建问卷', setStudentStatus: '准备更新学生阶段', saveFollowUp: '准备更新跟进安排', addFollowLog: '准备记录沟通', recordLesson: '准备记录上课情况', setClassSchedule: '准备更新排课' };
    m.setTaskStatus = '准备更新待办状态'; m.saveShowRecord = '准备保存课堂展示评价'; m.updateQuestionnaire = '准备修改问卷';
    m.createClass = '准备创建班级'; m.updateClass = '准备修改班级'; m.setStudentFlag = '准备更新学生标记';
    m.deleteTeacherItem = '准备删除教师端数据';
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
    if (name === 'createQuestionnaire') {
      var fields = a.fields || [];
      var lines = ['标题：' + (a.title || ''), '班级：' + (a._classNames || []).join('、'), '题目数：' + fields.length,
        '收集范围：' + (a.audience === 'enrolled' ? '已报名学生' : '全班在读学生'), '创建后：' + (a.publish ? '立即发布' : '保存为草稿')];
      fields.forEach(function (field, index) { lines.push((index + 1) + '. ' + field.label + '（' + field.type + (field.required ? '，必填' : '') + '）'); });
      return lines;
    }
    if (name === 'setStudentStatus') return ['学生：' + (a._studentName || a.studentId), '阶段：' + (a._statusName || a.status), a.reason ? ('原因：' + a.reason) : '', a.promotedAt ? ('升学日期：' + a.promotedAt) : (a.promotedTerm ? ('升学学期：' + a.promotedTerm) : '')].filter(Boolean);
    if (name === 'saveFollowUp') return ['学生：' + (a._studentName || a.studentId), '下次跟进：' + (a.nextAction || ''), '日期：' + (a.nextDate || '未设置')];
    if (name === 'addFollowLog') return ['学生：' + (a._studentName || a.studentId), '日期：' + (a.date || '今天'), '渠道：' + (a.channel || '微信'), '沟通内容：' + (a.content || '')];
    if (name === 'recordLesson') return ['班级：' + (a._className || a.classId), '日期：' + (a.date || ''), '缺勤：' + (a._absentNames || []).join('、'), '请假：' + (a._leaveNames || []).join('、'), a.note ? ('备注：' + a.note) : '', a._overwrite ? '将覆盖同班同日已有记录' : '新增上课记录'].filter(Boolean);
    if (name === 'setClassSchedule') return ['班级：' + (a._className || a.classId), '规则数：' + ((a.rules || []).length), (a.rules || []).map(function (r) { return (r.days || []).map(function (d) { return ['','周一','周二','周三','周四','周五','周六','周日'][d] || d; }).join('、') + ' ' + r.time + '（' + (r.duration || 120) + ' 分钟）'; }).join('；'), '将替换该班当前全部每周排课规则'];
    if (name === 'setTaskStatus') return ['待办：' + (a._taskTitle || a.id), '状态：' + a.status];
    if (name === 'saveShowRecord') {
      var scoreLines = (a.members || []).map(function (id) {
        var score = a.scores && a.scores[id] || {};
        var scoreText = Object.keys(score).filter(function (key) { return key !== 'overall' && score[key]; }).map(function (key) { return key + ' ' + score[key]; }).join('、');
        return ((a._studentNamesById || {})[id] || id) + (scoreText ? '：' + scoreText : '：未填分');
      });
      return ['班级：' + (a._className || a.classId), '日期：' + (a.date || DB.today()), '小组：' + (a.groupName || ''), '主题：' + (a.lessonTopic || ''), '评价：' + scoreLines.join('；'), a._overwrite ? '将覆盖同组同日已有评价' : '新增评价'];
    }
    if (name === 'updateQuestionnaire') return ['问卷：' + (a._formTitle || a.formId), a.title ? '新标题：' + a.title : '', a.classIds ? '班级：' + (a._classNames || []).join('、') : '', a.fields ? '替换题目：' + a.fields.length + ' 题' : '', a.publish ? '保存后发布' : (a._wasOpen ? '保存后自动更新正在收集的问卷' : '保存问卷修改')].filter(Boolean);
    if (name === 'createClass') return ['班级名称：' + (a.name || ''), '开班日期：' + (a.openDate || ''), '级别：' + (a.level || ''), a.termId ? '所属学期：' + a.termId : '按开班日期自动归学期', a.note ? '备注：' + a.note : ''];
    if (name === 'updateClass') return ['班级：' + (a._className || a.classId), a.name ? '新名称：' + a.name : '', a.termId ? '学期：' + a.termId : '', a.lessonNo ? '当前课次：' + a.lessonNo : '', a.closed !== undefined ? ('结课状态：' + (a.closed ? '结课' : '开课中') + '，会同步更新跟进待办') : ''].filter(Boolean);
    if (name === 'setStudentFlag') return ['学生：' + (a._studentName || a.studentId), '标记：' + (a._flagName || a.key), '设置为：' + (a.value ? '是' : '否'), a.reason ? '原因：' + a.reason : ''].filter(Boolean);
    if (name === 'deleteTeacherItem') {
      var lines = ['对象：' + (a._deleteLabel || a.id)];
      if (a.kind === 'class' && a._impact) lines.push('将连带删除 ' + a._impact.students + ' 名学生、' + a._impact.homeworkDays + ' 天作业、' + a._impact.weeklies + ' 份周评、' + a._impact.records + ' 条学生记录和 ' + a._impact.logs + ' 条状态日志');
      if (a.kind === 'student' && a._impact) lines.push('该学生有 ' + a._impact.logs + ' 条状态日志、' + a._impact.records + ' 条学生记录、' + a._impact.weeklies + ' 份周评');
      if (a.kind === 'questionnaire' && a._impact) lines.push('将删除 ' + a._impact.entries + ' 份本地提交，并清除云端问卷及收件箱记录');
      lines.push('此操作不可撤销');
      return lines;
    }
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
    if (name === 'createQuestionnaire') return (a.publish ? '发布' : '创建草稿') + '问卷「' + (a.title || '') + '」';
    if (name === 'setStudentStatus') return '更新「' + (a._studentName || a.studentId || '') + '」阶段为' + (a._statusName || a.status || '');
    if (name === 'saveFollowUp') return '更新「' + (a._studentName || a.studentId || '') + '」跟进安排';
    if (name === 'addFollowLog') return '记录「' + (a._studentName || a.studentId || '') + '」的一次沟通';
    if (name === 'recordLesson') return '记录「' + (a._className || a.classId || '') + '」' + (a.date || '') + '上课情况';
    if (name === 'setClassSchedule') return '更新「' + (a._className || a.classId || '') + '」每周排课';
    if (name === 'setTaskStatus') return '更新待办「' + (a._taskTitle || a.id || '') + '」状态为' + a.status;
    if (name === 'saveShowRecord') return '保存「' + (a._className || a.classId || '') + '」课堂展示评价';
    if (name === 'updateQuestionnaire') return '修改问卷「' + (a._formTitle || a.formId || '') + '」';
    if (name === 'createClass') return '创建班级「' + (a.name || '') + '」';
    if (name === 'updateClass') return '修改班级「' + (a._className || a.classId || '') + '」';
    if (name === 'setStudentFlag') return '更新「' + (a._studentName || a.studentId || '') + '」标记';
    if (name === 'deleteTeacherItem') return '删除教师端数据「' + (a._deleteLabel || a.id || '') + '」';
    return name;
  }

  function aiTarget(name, a) {
    a = a || {};
    if (name === 'fillStudentInfo') return a.studentId || a.classId || '';
    if (name === 'fillHomework') return a.classId || '';
    if (name === 'createQuestionnaire' || name === 'updateQuestionnaire') return a.formId || a.title || '';
    if (name === 'createClass') return a.name || '';
    if (name === 'updateClass') return a.classId || '';
    if (name === 'setStudentStatus' || name === 'saveFollowUp' || name === 'addFollowLog') return a.studentId || '';
    if (name === 'setStudentFlag') return a.studentId || '';
    if (name === 'recordLesson' || name === 'setClassSchedule' || name === 'saveShowRecord') return a.classId || '';
    if (name === 'setTaskStatus') return a.id || '';
    if (name === 'deleteTeacherItem') return a.id || '';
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
    if (name === 'listQuestionnaires') {
      return { forms: (await DB.listForms()).map(function (f) { return { id: f.id, title: f.title, status: f.status, classes: f.classNames, got: f.got, expect: f.expect }; }) };
    }
    if (name === 'getQuestionnaire') {
      var formData = await DB.getForm(args.formId);
      if (!formData) return { error: '问卷不存在' };
      return { form: formData.form, got: formData.got, expect: formData.expect,
        missing: (formData.missing || []).slice(0, 30).map(function (s) { return s.name; }),
        entries: (formData.entries || []).slice(-30).map(function (e) { return { name: e.name, at: e.at, answers: e.answers }; }) };
    }
    if (name === 'listTasks') return { tasks: await DB.listTasks(args.from, args.to) };
    if (name === 'getShowRubric') return await DB.getShowRubric();
    if (name === 'listShowRecords') {
      var showRows = await DB.listShowRecords({ classId: args.classId || '' });
      return { records: showRows.slice(0, Math.min(30, parseInt(args.limit, 10) || 15)).map(function (record) {
        return { id: record.id, className: record.className, date: record.date, groupName: record.groupName, lessonTopic: record.lessonTopic, members: record.members, scores: record.scores };
      }) };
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
    if (name === 'createQuestionnaire') {
      var classes = await DB.listClasses();
      var classIds = (args.classIds || []).filter(function (id, index, ids) {
        return classes.some(function (c) { return c.id === id; }) && ids.indexOf(id) === index;
      });
      if (!classIds.length) return { ok: false, error: '请先选择至少一个有效班级' };
      var fields = (args.fields || []).map(function (field) {
        return { type: field.type, label: String(field.label || '').trim(), required: !!field.required,
          hint: String(field.hint || ''), options: Array.isArray(field.options) ? field.options : [] };
      });
      if (!fields.length) return { ok: false, error: '问卷至少需要一道题' };
      var created = await DB.createForm({ template: args.template === 'promo' ? 'promo' : '', title: args.title });
      if (!created || !created.ok) return created || { ok: false, error: '创建问卷失败' };
      var result = await DB.updateForm(created.id, {
        title: args.title, note: args.note || '', classes: classIds,
        audience: args.audience === 'enrolled' ? 'enrolled' : 'all',
        fields: fields, status: args.publish ? 'open' : 'draft'
      });
      if (!result || !result.ok) return { ok: false, error: (result && result.error) || '问卷已建为草稿，但配置没有保存成功。请到问卷页检查。', id: created.id };
      if (args.publish && result.publish && !result.publish.ok) return { ok: false, error: '问卷已保存，但发布失败：' + (result.publish.error || '请到问卷页重试发布'), id: created.id };
      return { ok: true, id: created.id, title: args.title, status: args.publish ? 'open' : 'draft', fieldCount: fields.length };
    }
    if (name === 'setStudentStatus') {
      var requestedStatus = String(args.status || '').trim();
      var status = (DB.STATUSES || []).filter(function (item) {
        return String(item.id) === requestedStatus || item.name === requestedStatus || item.short === requestedStatus || item.key === requestedStatus;
      })[0];
      if (!status) return { ok: false, error: '阶段名称无效，请使用工作台当前阶段名称' };
      return await DB.setStatus(args.studentId, status.id, args.reason || '', args.promotedAt || '', args.promotedTerm || '');
    }
    if (name === 'saveFollowUp') {
      return await DB.saveFollowUp({ studentId: args.studentId, nextAction: args.nextAction, nextDate: args.nextDate });
    }
    if (name === 'addFollowLog') return await DB.addFollowLog(args.studentId, { date: args.date, channel: args.channel, content: args.content });
    if (name === 'recordLesson') {
      var lessonClassId = await aiResolveClassId(args);
      if (!lessonClassId) return { ok: false, error: '班级不存在，请先用班级列表确认' };
      var roster = await DB.listStudents(lessonClassId);
      var validIds = {};
      roster.forEach(function (student) { validIds[student.id] = 1; });
      var requestedIds = (args.absentStudentIds || []).concat(args.leaveStudentIds || []);
      if (requestedIds.some(function (id) { return !validIds[id]; })) return { ok: false, error: '缺勤或请假名单包含不属于该班的学生，请重新核对名单' };
      return await DB.saveLesson(lessonClassId, { date: args.date, absent: args.absentStudentIds || [], leave: args.leaveStudentIds || [], note: args.note || '' });
    }
    if (name === 'setClassSchedule') {
      var scheduleClassId = await aiResolveClassId(args);
      if (!scheduleClassId) return { ok: false, error: '班级不存在，请先用班级列表确认' };
      return await DB.setClassSchedule(scheduleClassId, args.rules || []);
    }
    if (name === 'setTaskStatus') return await DB.setTaskStatus(args.id, args.status);
    if (name === 'saveShowRecord') {
      var showClassId = await aiResolveClassId(args);
      if (!showClassId) return { ok: false, error: '班级不存在，请先用班级列表确认' };
      var classStudents = await DB.listStudents(showClassId);
      var studentIds = {};
      classStudents.forEach(function (student) { studentIds[student.id] = 1; });
      if (!(args.members || []).length || args.members.some(function (id) { return !studentIds[id]; })) {
        return { ok: false, error: '评价名单包含不属于该班的学生，请重新核对' };
      }
      return await DB.saveShowRecord({ classId: showClassId, date: args.date || DB.today(), groupName: args.groupName || '',
        lessonTopic: args.lessonTopic || '', members: args.members, scores: args.scores || {}, comments: args.comments || {},
        remarks: args.remarks || {}, rawText: args.rawText || '' });
    }
    if (name === 'updateQuestionnaire') {
      var oldForm = await DB.getForm(args.formId);
      if (!oldForm) return { ok: false, error: '问卷不存在' };
      var patch = {};
      ['title', 'note', 'fields'].forEach(function (key) { if (args[key] !== undefined) patch[key] = args[key]; });
      if (args.classIds !== undefined) {
        var currentClasses = await DB.listClasses();
        var validClasses = (args.classIds || []).filter(function (id, index, ids) {
          return currentClasses.some(function (c) { return c.id === id; }) && ids.indexOf(id) === index;
        });
        if (!validClasses.length) return { ok: false, error: '请至少选择一个有效班级' };
        patch.classes = validClasses;
      }
      if (args.audience !== undefined) patch.audience = args.audience;
      if (args.publish) patch.status = 'open';
      return await DB.updateForm(args.formId, patch);
    }
    if (name === 'createClass') return await DB.createClass({ name: args.name, openDate: args.openDate, level: args.level, termId: args.termId, note: args.note });
    if (name === 'updateClass') {
      var classPatch = {};
      ['name', 'termId', 'openDate', 'level', 'lessonNo', 'todoFrom', 'closed'].forEach(function (key) {
        if (args[key] !== undefined) classPatch[key] = args[key];
      });
      if (!Object.keys(classPatch).length) return { ok: false, error: '没有提供要修改的班级信息' };
      return await DB.updateClass(args.classId, classPatch);
    }
    if (name === 'setStudentFlag') {
      var flag = (DB.FLAGS || []).filter(function (item) { return item.key === args.key; })[0];
      if (!flag) return { ok: false, error: '标记类型无效' };
      return await DB.setFlag(args.studentId, args.key, args.value, args.reason || '');
    }
    if (name === 'deleteTeacherItem') {
      if (args.kind === 'student') return await DB.deleteStudent(args.id);
      if (args.kind === 'class') return await DB.deleteClass(args.id);
      if (args.kind === 'task') return await DB.deleteTask(args.id);
      if (args.kind === 'questionnaire') return await DB.deleteForm(args.id);
      if (args.kind === 'lesson') return await DB.deleteLesson(args.id);
      if (args.kind === 'showRecord') return await DB.deleteShowRecord(args.id);
      return { ok: false, error: '不支持删除这种数据' };
    }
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
    var h = '<div class="ai-card"><h3>操作记录</h3><div class="sub">AI 写入和删除都记在这；删除操作不可撤销</div>';
    if (!arr.length) { h += '<div class="sub">还没有 AI 写入记录</div>'; }
    else {
      var latest = '';
      for (var i = 0; i < arr.length; i++) { if (arr[i].status === 'applied') { latest = arr[i].id; break; } }
      h += '<div class="ai-audit">';
      arr.forEach(function (e) {
        h += '<div class="ai-audit-item' + (e.status === 'undone' ? ' undone' : '') + '">' +
          '<b>' + esc(e.summary || e.tool) + '</b>' +
          '<div class="t">' + esc(aiTime(e.ts)) + (e.status === 'undone' ? ' · 已撤销' : '') + '</div>' +
          (e.status === 'applied' && e.id === latest && e.before ? '<button class="mini ghost" data-ai-undo="' + esc(e.id) + '">撤销</button>' : '') +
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
      '<span class="ph-sub">工作台智能助教 · 查数据、做分析、处理教学事务、生成问卷</span></div>' +
      '<div class="ph-ops"><button class="btn-ghost" data-ai-new="1">新会话</button></div></div>';

    h += '<div class="ai-wrap"><div class="ai-main">' +
      '<div class="ai-head"><b>小星 · 工作台助教</b><span class="sp"></span>' +
      (st.busy ? '<span class="sub">我翻一下记录…</span>' : '<span class="sub">问事实、做分析、出方案</span>') + '</div>';

    h += '<div class="ai-chat" id="aiChat">';
    if (!st.views.length) {
      h += '<div class="ai-welcome"><div class="ai-ava-lg">星</div>' +
        '<h2>' + esc(tname) + '，我在</h2>' +
        '<p>查数据、做分析、处理教学事务，也能生成问卷和表格。</p>' +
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
    if (st.pendingAttachments.length) {
      h += '<div class="ai-attachments" aria-label="待发送附件">';
      st.pendingAttachments.forEach(function (attachment, index) {
        var name = attachment.name || '附件';
        var fileType = String(name.split('.').pop() || 'FILE').slice(0, 5).toUpperCase();
        h += '<div class="ai-attachment' + (attachment.kind === 'image' ? ' ai-attachment-image' : ' ai-attachment-file') + '" title="' + esc(name) + '">';
        if (attachment.kind === 'image' && attachment.previewUrl) {
          h += '<img src="' + esc(attachment.previewUrl) + '" alt="' + esc(name) + '">';
        } else {
          h += '<span class="ai-attachment-type">' + (attachment.kind === 'image' ? '图片' : esc(fileType)) + '</span>';
        }
        h += '<span class="ai-attachment-name">' + esc(name) + '</span>' +
          '<button type="button" data-ai-remove-attachment="' + index + '" aria-label="移除' + esc(name) + '">×</button></div>';
      });
      h += '</div>';
    }
    h += '<textarea id="aiInput" placeholder="输入消息，或添加图片和文件…（Enter 发送，Shift+Enter 换行）">' + esc(st.inputDraft || '') + '</textarea></div>' +
      '<button class="ai-mic" data-ai-mic="1" title="语音输入"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><rect x="6" y="2.4" width="4" height="7" rx="2"/><path d="M3.8 8a4.2 4.2 0 0 0 8.4 0M8 12.2v1.6"/></svg><span id="aiMicTxt"></span></button>' +
      '<button class="ai-mic" data-ai-img="1" title="添加图片，可同时输入要求"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><circle cx="5.5" cy="6" r="1.4"/><path d="M2.5 12l3.5-3.5 2.5 2.5 2-2 3 3"/></svg></button>' +
      '<button class="ai-mic" data-ai-file="1" title="添加 Excel、Word、CSV、TXT 或 Markdown 文件"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2.5h6l4 4v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z"/><path d="M9 2.5v4h4"/></svg></button>' +
      '<button class="btn" data-ai-send="1"' + (st.busy ? ' disabled' : '') + '>发送</button></div>';
    h += '</div>'; /* ai-main */

    h += '<div class="ai-side">' +
      '<div class="ai-card"><h3>小星能做什么</h3><div class="sub">' +
      '<b>查</b>：班级、学生档案、作业、课堂记录、问卷和跟进<br>' +
      '<b>析</b>：交叉看作业 / 出勤 / 展示 / 升学，找原因和风险<br>' +
      '<b>办</b>：填档案、记作业和出勤、更新阶段与跟进、排课、评价课堂展示、管理待办<br>' +
      '<b>产</b>：创建和修改问卷、表格（可导出 CSV）、方案、沟通稿<br>' +
      '<span style="color:var(--ink-3)">写入或发布前会展示内容并等你确认；删除需明确提出，确认后不可撤销。</span>' +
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
    var composerInput = document.getElementById('aiInput');
    if (composerInput) {
      composerInput.addEventListener('input', function () {
        st.inputDraft = composerInput.value;
        aiResizeInput(composerInput);
      });
      composerInput.addEventListener('paste', aiComposerPaste);
      aiResizeInput(composerInput);
    }
    var box = document.getElementById('aiChat');
    if (box) box.scrollTop = box.scrollHeight;
    aiBindDragDrop();
  }

  function aiSetInput(text) {
    var el = document.getElementById('aiInput');
    if (!el) return;
    el.value = text;
    aiState().inputDraft = text;
    aiResizeInput(el);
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
          if (nm === 'createQuestionnaire') {
            try {
              var formClasses = await DB.listClasses();
              args._classNames = (args.classIds || []).map(function (id) {
                var match = formClasses.filter(function (c) { return c.id === id; })[0];
                return match ? match.name : id;
              });
            } catch (e) {}
          }
          if (nm === 'setStudentStatus' || nm === 'saveFollowUp') {
            try { var targetStudent = await DB.getStudent(args.studentId); if (targetStudent) args._studentName = targetStudent.name; } catch (e) {}
            if (nm === 'setStudentStatus') {
              var requested = String(args.status || '').trim();
              var foundStatus = (DB.STATUSES || []).filter(function (item) {
                return String(item.id) === requested || item.name === requested || item.short === requested || item.key === requested;
              })[0];
              if (foundStatus) args._statusName = foundStatus.name;
            }
          }
          if (nm === 'addFollowLog') {
            try { var logStudent = await DB.getStudent(args.studentId); if (logStudent) args._studentName = logStudent.name; } catch (e) {}
          }
          if (nm === 'recordLesson') {
            try {
              var lessonClass = await DB.getClass(args.classId);
              if (lessonClass) args._className = lessonClass.name;
              var lessonRoster = await DB.listStudents(args.classId);
              var rosterNames = {};
              lessonRoster.forEach(function (student) { rosterNames[student.id] = student.name; });
              args._absentNames = (args.absentStudentIds || []).map(function (id) { return rosterNames[id] || ('未匹配：' + id); });
              args._leaveNames = (args.leaveStudentIds || []).map(function (id) { return rosterNames[id] || ('未匹配：' + id); });
              args._overwrite = (await DB.listLessons(args.classId)).some(function (lesson) { return lesson.date === args.date; });
            } catch (e) {}
          }
          if (nm === 'setClassSchedule') {
            try { var scheduleClass = await DB.getClass(args.classId); if (scheduleClass) args._className = scheduleClass.name; } catch (e) {}
          }
          if (nm === 'setTaskStatus') {
            try {
              var taskRows = await DB.listTasks();
              var targetTask = taskRows.filter(function (task) { return task.id === args.id; })[0];
              if (targetTask) args._taskTitle = targetTask.text || targetTask.title || '';
            } catch (e) {}
          }
          if (nm === 'saveShowRecord') {
            try {
              var showClass = await DB.getClass(args.classId);
              if (showClass) args._className = showClass.name;
              var showStudents = await DB.listStudents(args.classId);
              var namesById = {};
              showStudents.forEach(function (student) { namesById[student.id] = student.name; });
              args._studentNamesById = namesById;
              args._memberNames = (args.members || []).map(function (id) { return namesById[id] || ('未匹配：' + id); });
              var groupKey = (args.members || []).join('+');
              var sameRecords = await DB.listShowRecords({ classId: args.classId });
              args._overwrite = sameRecords.some(function (record) { return record.date === (args.date || DB.today()) && record.groupKey === groupKey; });
            } catch (e) {}
          }
          if (nm === 'updateQuestionnaire') {
            try {
              var editingForm = await DB.getForm(args.formId);
              if (editingForm) { args._formTitle = editingForm.form.title; args._wasOpen = editingForm.form.status === 'open'; }
              if (args.classIds) {
                var editingClasses = await DB.listClasses();
                args._classNames = args.classIds.map(function (id) {
                  var cls = editingClasses.filter(function (item) { return item.id === id; })[0];
                  return cls ? cls.name : id;
                });
              }
            } catch (e) {}
          }
          if (nm === 'updateClass') {
            try { var editedClass = await DB.getClass(args.classId); if (editedClass) args._className = editedClass.name; } catch (e) {}
          }
          if (nm === 'setStudentFlag') {
            try { var flaggedStudent = await DB.getStudent(args.studentId); if (flaggedStudent) args._studentName = flaggedStudent.name; } catch (e) {}
            var flagDefinition = (DB.FLAGS || []).filter(function (item) { return item.key === args.key; })[0];
            if (flagDefinition) args._flagName = flagDefinition.name;
          }
          if (nm === 'deleteTeacherItem') {
            try {
              if (args.kind === 'student') {
                var delStudent = await DB.getStudent(args.id);
                var studentStats = await DB.studentImpact(args.id);
                args._deleteLabel = delStudent ? delStudent.name + '（' + (delStudent.className || '') + '）' : args.id;
                args._impact = studentStats;
              } else if (args.kind === 'class') {
                var delClass = await DB.getClass(args.id);
                args._deleteLabel = delClass ? delClass.name : args.id;
                args._impact = await DB.classImpact(args.id);
              } else if (args.kind === 'task') {
                var delTasks = await DB.listTasks();
                var delTask = delTasks.filter(function (task) { return task.id === args.id; })[0];
                args._deleteLabel = delTask ? ((delTask.text || delTask.title || '待办') + ' · ' + (delTask.date || '')) : args.id;
              } else if (args.kind === 'questionnaire') {
                var delForm = await DB.getForm(args.id);
                if (delForm) {
                  args._deleteLabel = delForm.form.title;
                  args._impact = { entries: (delForm.entries || []).length };
                }
              } else if (args.kind === 'lesson') {
                var delClasses = await DB.listClasses();
                for (var ci = 0; ci < delClasses.length; ci++) {
                  var classLessons = await DB.listLessons(delClasses[ci].id);
                  var delLesson = classLessons.filter(function (lesson) { return lesson.id === args.id; })[0];
                  if (delLesson) { args._deleteLabel = delClasses[ci].name + ' · ' + delLesson.date + ' 上课记录'; break; }
                }
              } else if (args.kind === 'showRecord') {
                var delShow = await DB.getShowRecord(args.id);
                if (delShow) args._deleteLabel = (delShow.className || '') + ' · ' + delShow.date + ' · ' + (delShow.groupName || '课堂展示评价');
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
    if (!text && !st.pendingAttachments.length) return;
    var attachments = st.pendingAttachments.slice();
    st.pendingAttachments = [];
    st.inputDraft = '';
    el.value = '';
    el.style.height = '64px';

    if (attachments.length) {
      st.busy = true;
      aiStartProgress('正在读取附件…');
      await renderAi();
      var recognized = [], totalChars = 0, truncated = false;
      var failed = [];
      for (var i = 0; i < attachments.length; i++) {
        var attachment = attachments[i];
        aiStage('正在读取附件 ' + (i + 1) + '/' + attachments.length + '…');
        try {
          var result = attachment.kind === 'image'
            ? { text: await aiReadImage(attachment.file, text), truncated: false }
            : await aiReadDocument(attachment);
          var remaining = Math.max(0, AI_ATTACHMENT_TEXT_LIMIT - totalChars);
          var content = String(result.text || '');
          var included = content.slice(0, remaining);
          recognized.push('【' + attachment.name + '】\n' + included);
          totalChars += included.length;
          if (result.truncated || included.length < content.length) truncated = true;
        } catch (attachmentError) {
          failed.push(attachment.name + '：' + String(attachmentError && attachmentError.message || attachmentError));
        }
      }
      aiStopProgress();
      st.busy = false;
      if (failed.length) {
        st.pendingAttachments = attachments;
        var retryInput = document.getElementById('aiInput');
        if (retryInput) { retryInput.value = text; aiResizeInput(retryInput); }
        st.inputDraft = text;
        st.views.push({ role: 'error', text: '附件没有全部读取成功，内容暂未发送。' + failed.join('；') + '。可以重试，或移除无法读取的附件。' });
        await renderAi();
        return;
      }
      var prompt = text || '请阅读附件内容并概括重点。';
      prompt += '\n\n【附件识别内容】\n' + recognized.join('\n\n');
      if (truncated) prompt += '\n\n（附件内容较长，已截取部分内容。）';
      st.msgs.push({ role: 'user', content: prompt });
      st.views.push({ role: 'user', text: (text ? text + '\n\n' : '') + '已附加：' + attachments.map(function (item) { return item.name; }).join('、') });
      attachments.forEach(aiReleaseAttachment);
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
    var before = AI_NO_UNDO[p.name] ? null : await DB.aiSnapshot();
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
    aiState().pendingAttachments.forEach(aiReleaseAttachment);
    S.aiChat = { msgs: [], views: [], pending: null, pendingAttachments: [], inputDraft: '', busy: false };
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
