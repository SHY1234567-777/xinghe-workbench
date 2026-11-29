  /* ============================================================
   * 课堂展示（星一 · 等级版）
   * 真实场景：两人一组，老师一口气点评全班，不分组录。
   * 流程：贴一整段点评（或录音转写）→ 自动拆到每个人 → 逐组核对档位 → 保存
   * 评分表：四维 × 四档（A 优 / B 良 / C 合格 / F 不合格），综合评定按老师给的标准算。
   * ============================================================ */

  function tierCls(t) {
    return t === 'A' ? 'tier-a' : t === 'B' ? 'tier-b' : t === 'C' ? 'tier-c' : t === 'F' ? 'tier-f' : '';
  }
  function tierName(rubric, t) {
    var hit = (rubric.tiers || []).filter(function (x) { return x.key === t; })[0];
    return hit ? hit.name : (t || '—');
  }

  /* ============================================================
   * 录音转写（腾讯云 ASR，经中转服务）
   *
   * 链路：麦克风 → MediaRecorder(webm) → 解码重采样成 16k 单声道 WAV
   *       → 中转服务签名转发腾讯云 → 文字 → 回填输入框 → 自动判档
   *
   * 为什么要在浏览器里转成 WAV：
   *   腾讯云录音文件识别收 wav/mp3/m4a/aac 等，但不收浏览器默认的 webm。
   *   16k 单声道 16bit = 32KB/秒，接口单次上限 5MB，所以一段最多约 2 分半。
   * ============================================================ */

  /* 中转服务地址：本地开发走本机，线上走部署好的服务 */
  var ASR_ENDPOINT = (function () {
    var h = location.hostname;
    /* 本地调试：页面跑在 8830，转写服务单独跑在 8848 */
    if (h === '127.0.0.1' || h === 'localhost') return 'http://127.0.0.1:8848/asr';
    /* 线上：页面和接口在同一个服务里，同源调用，连跨域都不用 */
    return 'asr';
  })();
  var AI_ENDPOINT = (function () {
    var h = location.hostname;
    if (h === '127.0.0.1' || h === 'localhost') return 'http://127.0.0.1:8848/analyze';
    return 'analyze';
  })();
  var ASR_TOKEN = 'tk_cfa84e25526639c20c93e5cb7f472af4';
  /* 平台要求所有请求带分享码，取当前页面的那个拼给接口。
   * 首次拿到就存一份到 sessionStorage —— 页面里导航会把地址栏的 query 抹掉，
   * 老师刷新/收藏/从微信二次打开后 location.search 是空的，
   * 没有这份兜底所有接口请求都会被网关挡成 403。 */
  var ASR_SHARE = (function () {
    var m = /[?&]sharecode=([^&]+)/.exec(location.search);
    var v = m ? m[1] : '';
    if (v) { try { sessionStorage.setItem('cici_share', v); } catch (e) {} }
    return v;
  })();
  function shareCode() {
    if (ASR_SHARE) return ASR_SHARE;
    try { return sessionStorage.getItem('cici_share') || ''; } catch (e) { return ''; }
  }
  var REC_MAX_SEC = 1800;         /* 录到 30 分钟自动停（再长就在浏览器里占内存了） */
  var SEG_SEC = 100;              /* 长音频切段：每段 100 秒，WAV 约 3.2MB，稳稳低于 5MB */
  var SEG_CONCURRENCY = 3;        /* 同时识别 3 段，10 分钟的点评约 8 秒出完 */
  var MAX_MIN = 40;               /* 单次最多处理 40 分钟音频 */

  /* 录音对象放模块级：重渲染页面时不能丢，否则录到一半会断 */
  var REC = { mr: null, chunks: [], t0: 0, timer: null, stream: null };

  /* 从一段话里认出「第几组」。老师面对面点评常说「你们第一组」而不是名字。 */
  function detectGroupNo(t) {
    var m = /第\s*([一二三四五六七八九十]{1,3}|\d{1,2})\s*组/.exec(String(t || ''));
    if (!m) return 0;
    var x = m[1];
    if (/^\d+$/.test(x)) return parseInt(x, 10);
    var d = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
    if (x === '十') return 10;
    if (x.length === 1) return d[x] || 0;
    if (x.length === 3 && x[1] === '十') return (d[x[0]] || 0) * 10 + (d[x[2]] || 0);
    if (x.length === 2) {
      if (x[0] === '十') return 10 + (d[x[1]] || 0);
      if (x[1] === '十') return (d[x[0]] || 0) * 10;
    }
    return 0;
  }

  function fmtSec(n) {
    n = Math.max(0, Math.floor(n));
    var m = Math.floor(n / 60), s = n % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  /* 把任意采样率的音频降混成 16k 单声道 Float32 */
  function downmix16k(audioBuf) {
    var ch = audioBuf.numberOfChannels;
    var srcRate = audioBuf.sampleRate;
    var ratio = srcRate / 16000;
    var len = Math.floor(audioBuf.length / ratio);
    var out = new Float32Array(len);
    var chans = [];
    for (var c = 0; c < ch; c++) chans.push(audioBuf.getChannelData(c));
    for (var i = 0; i < len; i++) {
      var pos = i * ratio;
      var i0 = Math.floor(pos);
      var i1 = Math.min(i0 + 1, audioBuf.length - 1);
      var frac = pos - i0;
      var sum = 0;
      for (var k = 0; k < ch; k++) sum += chans[k][i0] * (1 - frac) + chans[k][i1] * frac;
      out[i] = sum / ch;
    }
    return out;
  }

  /* Float32 → 16bit 单声道 WAV */
  function encodeWav(pcm, rate) {
    var buf = new ArrayBuffer(44 + pcm.length * 2);
    var v = new DataView(buf);
    function str(off, s) { for (var i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); }
    str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
    var o = 44;
    for (var i = 0; i < pcm.length; i++) {
      var s = Math.max(-1, Math.min(1, pcm[i]));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      o += 2;
    }
    return buf;
  }

  async function blobToWav16k(blob) {
    var ab = await blob.arrayBuffer();
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('这个浏览器不支持音频处理');
    var ctx = new Ctx();
    var audioBuf = null;
    try {
      audioBuf = await new Promise(function (res, rej) {
        var p = ctx.decodeAudioData(ab, res, rej);
        if (p && p.then) p.then(res, rej);
      });
    } finally {
      try { ctx.close(); } catch (e) { /* 关不掉不影响结果 */ }
    }
    return encodeWav(downmix16k(audioBuf), 16000);
  }

  /* 大 buffer 直接 btoa 会爆栈，分块转 */
  function bufToBase64(ab) {
    var bytes = new Uint8Array(ab);
    var binary = '';
    var CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(binary);
  }

  /* 热词：学生中英文名 + 评分表里的说法。
   * 老师说点评时一定会念到这些词，喂给识别能明显减少错字（英文名尤其明显）。 */
  async function buildHotwords() {
    /* 姓名是最容易错的地方，权重给满（10）。
     * 但热词不是越多越好：27 个人 × 2 个名字塞进去会互相干扰，
     * 所以当前选中那一组的人排最前，其余人往后放、限量。 */
    var inScope = [], others = [];
    try {
      var st = await DB.listStudents(S.showClassId);
      /* unassigned = 没进任何组的学生（分组由老师决定后出现的新 scope） */
      var ids = null;
      if (S.showScope === 'unassigned') {
        var gs = await DB.getShowGrouping(S.showClassId);
        var inG = {};
        gs.forEach(function (g) { g.members.forEach(function (m) { inG[m.id] = 1; }); });
        ids = st.filter(function (s) { return !inG[s.id]; }).map(function (s) { return s.id; });
      } else if (S.showScope && S.showScope !== 'all') {
        ids = String(S.showScope).split('+');
      }
      st.forEach(function (s) {
        var pair = [];
        if (s.name) pair.push(String(s.name).trim() + ':10');
        if (s.enName) pair.push(String(s.enName).trim() + ':10');
        if (ids && ids.indexOf(s.id) >= 0) inScope = inScope.concat(pair);
        else others = others.concat(pair);
      });
    } catch (e) { /* 拿不到名单就不带，不影响识别 */ }

    var terms = ['剧本内容:8', '逻辑性:8', '台词:8', '熟练度:8', '流利度:8', '英文表现:8',
                 '发音:8', '语音现象:8', '连读:8', '爆破:8', '浊化:8', '语调:8',
                 '舞台表现力:8', '脱稿:8', '卡壳:8', '综合评定:8'];
    var seen = {}, out = [];
    function push(p) {
      var w = p.split(':')[0];
      if (!w || seen[w]) return;
      seen[w] = 1;
      out.push(p);
    }
    inScope.forEach(push);
    terms.forEach(push);
    /* 剩下的学生名也全部带上 —— 老师加进名单就该自动生效，不能只带前 28 个 */
    others.forEach(push);
    return out.slice(0, 60).join(',');
  }

  async function postAsr(wavBuf) {
    var body = JSON.stringify({
      audio: bufToBase64(wavBuf),
      /* 中英混说引擎：老师说的是中文、里面夹着学生英文名，实测比 16k_zh 准得多
       * （同一段音频，16k_zh 把 Mrs Smith 听成 mrniff，这个引擎完全正确）。
       * 更大的 16k_zh_large 要单独买资源包，当前账户没有额度，先不用。 */
      engine: '16k_zh-PY',
      hotwords: await buildHotwords()
    });
    var url = ASR_ENDPOINT + (shareCode() ? ((ASR_ENDPOINT.indexOf('?') >= 0 ? '&' : '?') +
              'sharecode=' + encodeURIComponent(shareCode())) : '');
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-asr-token': ASR_TOKEN },
      body: body
    });
    var j = null;
    try { j = await res.json(); } catch (e) { j = null; }
    if (!j) return { ok: false, message: '转写服务没返回内容（' + res.status + '）' };
    return j;
  }

  /* 把原话交给服务端的大模型，让它读出档位和细节 */
  async function postAnalyze(text, students, rubric, groupName) {
    var base = AI_ENDPOINT;
    var url = base + (shareCode() ? ((base.indexOf('?') >= 0 ? '&' : '?') +
              'sharecode=' + encodeURIComponent(shareCode())) : '');
    try {
      var res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-asr-token': ASR_TOKEN },
        body: JSON.stringify({ text: text, students: students, rubric: rubric, groupName: groupName })
      });
      return await res.json();
    } catch (e) {
      return { ok: false, code: 'Network', message: String(e && e.message || e) };
    }
  }

  /* 规则先给一个保底结果，再让模型精修一遍：模型读得细就覆盖，失败也不影响已填的 */
  async function refineWithAI(text, group) {
    /* 测试页会打开这个开关：AI 是异步的，跑断言时它可能中途覆盖档位，
     * 让回归结果变得看时序。AI 自己那条路另有 .vc/ai.js 专门测。 */
    if (window.__CICI_NO_AI) return;
    if (!group || !group.members || !group.members.length) return;
    S.aiState = 'busy';
    S.aiMsg = '';
    await renderShow();

    var students = group.members.map(function (m) {
      return { id: m.id, name: m.name, enName: m.enName || '' };
    });
    var rb = null;
    try { rb = await DB.getShowRubric(); } catch (e) { rb = {}; }
    var r = await postAnalyze(text, students, rb, group.name);

    S.aiState = '';
    if (!r || !r.ok) {
      /* 没配密钥是正常状态，不用打扰老师；真出错才提示 */
      S.aiMsg = (!r || r.code === 'NoKey') ? '' : ('AI 没成：' + (r.message || '未知原因'));
      await renderShow();
      return;
    }

    var d = S.showDrafts && S.showDrafts[group.key];
    if (!d) { S.aiMsg = ''; await renderShow(); return; }

    /* 模型有时用名字当 key，这里做一次容错映射 */
    function sidOf(k) {
      for (var i = 0; i < students.length; i++) {
        if (students[i].id === k) return k;
        if (students[i].name === k || students[i].enName === k) return students[i].id;
      }
      return '';
    }
    var changed = 0;
    var data = r.data || {};
    Object.keys(data.scores || {}).forEach(function (k) {
      var sid = sidOf(k);
      if (!sid) return;
      var one = data.scores[k] || {};
      d.scores[sid] = d.scores[sid] || {};
      Object.keys(one).forEach(function (dim) {
        var v = String(one[dim] || '').toUpperCase();
        if (!v || 'ABCF'.indexOf(v) < 0) return;
        if (d.scores[sid][dim] !== v) { d.scores[sid][dim] = v; changed += 1; }
      });
    });
    Object.keys(data.details || {}).forEach(function (k) {
      var sid = sidOf(k);
      if (!sid) return;
      var one = data.details[k] || {};
      d.details[sid] = d.details[sid] || {};
      Object.keys(one).forEach(function (dim) {
        var v = String(one[dim] || '').trim();
        if (!v) return;
        if (d.details[sid][dim] !== v) { d.details[sid][dim] = v.slice(0, 60); changed += 1; }
      });
    });
    /* 寄语和整组评价：只填空位，不覆盖老师手写的。
     * 档位和细节模型判得比规则准，所以覆盖；但老师亲自打的字比模型珍贵。 */
    var filled = 0;
    Object.keys(data.comments || {}).forEach(function (k) {
      var sid = sidOf(k);
      var v = String((data.comments || {})[k] || '').trim();
      if (!sid || !v) return;
      if (String(d.comments[sid] || '').trim()) return;   /* 老师写过就留着 */
      d.comments[sid] = v.slice(0, 200);
      filled += 1;
    });
    Object.keys(data.group || {}).forEach(function (k) {
      var v = String((data.group || {})[k] || '').trim();
      if (!v) return;
      if (String(d.groupEval[k] || '').trim()) return;
      d.groupEval[k] = v.slice(0, 200);
      filled += 1;
    });

    var bits = [];
    if (changed) bits.push('改了 ' + changed + ' 处档位/细节');
    if (filled) bits.push('填了 ' + filled + ' 条寄语和整组评价');
    S.aiMsg = bits.length ? ('AI ' + bits.join('，')) : 'AI 看过了，跟现在一致';
    await renderShow();
  }

  function stopRecTracks() {
    if (REC.stream) {
      try { REC.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* 忽略 */ }
      REC.stream = null;
    }
    if (REC.timer) { clearInterval(REC.timer); REC.timer = null; }
  }

  function tickRec() {
    S.recSec = Math.floor((Date.now() - REC.t0) / 1000);
    var btn = document.querySelector('[data-showasr]');
    if (btn) btn.textContent = '■ 停止 ' + fmtSec(S.recSec);
    if (S.recSec >= REC_MAX_SEC) {
      toast('录到 30 分钟了，先停下');
      stopRec();
    } else if (S.recSec === 300) {
      toast('已经录了 5 分钟，说完随时可以停');
    }
  }

  async function startRec() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('这个浏览器不能录音，用 Edge 或 Chrome'); return;
    }
    if (!window.MediaRecorder) { toast('这个浏览器不支持录音'); return; }
    try {
      REC.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
    } catch (e) {
      toast('没拿到麦克风权限，在地址栏左边的图标里允许一下'); return;
    }
    var mime = '';
    if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
      mime = 'audio/webm;codecs=opus';
    }
    REC.chunks = [];
    try {
      REC.mr = mime ? new MediaRecorder(REC.stream, { mimeType: mime }) : new MediaRecorder(REC.stream);
    } catch (e) {
      stopRecTracks();
      toast('录音器起不来，换个浏览器试试'); return;
    }
    REC.mr.ondataavailable = function (e) { if (e.data && e.data.size) REC.chunks.push(e.data); };
    REC.mr.onstop = function () { onRecStop(); };
    /* 新的一段：把上一段的文字清掉，否则两段会粘在一起 */
    if (String(S.showRaw || '').trim()) { S.showRaw = ''; S.showParsed = ''; }
    REC.mr.start();
    REC.t0 = Date.now();
    S.recState = 'rec';
    S.recSec = 0;
    await renderShow();
    REC.timer = setInterval(tickRec, 250);
  }

  function stopRec() {
    stopRecTracks();
    if (REC.mr && REC.mr.state !== 'inactive') {
      try { REC.mr.stop(); } catch (e) { S.recState = 'idle'; renderShow(); }
    } else {
      S.recState = 'idle';
      renderShow();
    }
  }

  /* ---- 长音频：先解码成 PCM，再按停顿切段，最后把文字拼起来 ----
   * 单段 5MB 的限制是「一次请求只能塞这么多音频」，不是「一次点评只能这么久」。
   * 切段后每段 100 秒（WAV 约 3.2MB），并发送给中转服务，时长就基本不受限了。 */
  async function decodeToPcm(blob) {
    var ab = await blob.arrayBuffer();
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('这个浏览器不支持音频处理');
    var ctx = new Ctx();
    var buf = null;
    try {
      buf = await new Promise(function (res, rej) {
        var p = ctx.decodeAudioData(ab, res, rej);
        if (p && p.then) p.then(res, rej);
      });
    } finally {
      try { ctx.close(); } catch (e) { /* 关不掉不影响结果 */ }
    }
    return downmix16k(buf);
  }

  /* 切段要切在停顿处：硬切会把一个词劈成两半，识别出来就是两个错字。
   * 做法是在目标切点前 2 秒内滑动 20ms 窗口，挑能量最低的位置下刀。 */
  function splitPcm(pcm, rate, maxSec) {
    var maxLen = Math.floor(maxSec * rate);
    if (pcm.length <= maxLen) return [pcm];
    var win = Math.floor(0.02 * rate);
    var segs = [];
    var start = 0;
    while (start < pcm.length) {
      var end = Math.min(start + maxLen, pcm.length);
      if (end < pcm.length) {
        var from = Math.max(start + Math.floor(maxLen * 0.55), end - 2 * rate);
        var best = end, bestE = Infinity;
        for (var p = from; p + win < end; p += win) {
          var e = 0;
          for (var i = p; i < p + win; i++) e += pcm[i] * pcm[i];
          if (e < bestE) { bestE = e; best = p; }
        }
        if (best > start) end = best;
      }
      if (end <= start) end = Math.min(start + maxLen, pcm.length);
      segs.push(pcm.subarray(start, end));
      start = end;
    }
    return segs;
  }

  async function transcribePcm(pcm, rate, onProgress) {
    var segs = splitPcm(pcm, rate, SEG_SEC);
    var results = new Array(segs.length);
    var idx = 0, done = 0;
    async function worker() {
      for (;;) {
        var i = idx++;
        if (i >= segs.length) return;
        var r = await postAsr(encodeWav(segs[i], rate));
        results[i] = r;
        done++;
        if (onProgress) onProgress(done, segs.length);
      }
    }
    var pool = [];
    for (var k = 0; k < Math.min(SEG_CONCURRENCY, segs.length); k++) pool.push(worker());
    await Promise.all(pool);
    var texts = [], failN = 0, firstErr = '';
    results.forEach(function (r) {
      if (!r) { failN++; return; }
      if (r.ok) {
        var t = String(r.text || '').trim();
        if (t) texts.push(t);
      } else {
        failN++;
        if (!firstErr) firstErr = r.message || '识别失败';
      }
    });
    return { text: texts.join(' '), segCount: segs.length, failN: failN, error: firstErr };
  }

  function fmtDur(sec) {
    sec = Math.max(0, Math.round(sec));
    var m = Math.floor(sec / 60), ss = sec % 60;
    return m ? (m + ' 分 ' + ss + ' 秒') : (ss + ' 秒');
  }

  /* 录音和上传文件共用的入口 */
  async function transcribeBlob(blob) {
    if (!blob || !blob.size) { toast('这个音频是空的'); return; }
    S.recState = 'busy';
    S.recMsg = '正在处理音频…';
    await renderShow();

    var pcm = null;
    try {
      pcm = await decodeToPcm(blob);
    } catch (e) {
      /* 浏览器解不了的格式（amr、部分 flac…），文件够小就原样丢给腾讯云，
       * 它本身是认 amr/flac 的，只是浏览器不认。 */
      if (blob.size <= 5 * 1024 * 1024) {
        var ab = await blob.arrayBuffer();
        var r0 = await postAsr(ab);
        S.recState = 'idle';
        if (r0.ok && String(r0.text || '').trim()) {
          await fillTranscript(String(r0.text).trim(), fmtDur(r0.durationSec || 0), 1, 0, '');
        } else {
          S.recMsg = '';
          await renderShow();
          toast(r0.message || '这个格式读不了，转成 mp3 再试');
        }
        return;
      }
      S.recState = 'idle'; S.recMsg = '';
      await renderShow();
      toast('这个格式浏览器读不了，转成 mp3 再试');
      return;
    }

    var secs = pcm.length / 16000;
    if (secs > MAX_MIN * 60) {
      S.recState = 'idle'; S.recMsg = '';
      await renderShow();
      toast('这段有 ' + Math.round(secs / 60) + ' 分钟，一次最多 ' + MAX_MIN + ' 分钟，分两次吧');
      return;
    }

    var r = await transcribePcm(pcm, 16000, function (d, n) {
      S.recMsg = '识别中 ' + d + '/' + n + ' 段…';
      var el = document.querySelector('.sf-ok');
      if (el) el.textContent = S.recMsg;
    });

    S.recState = 'idle';
    if (!r.text) {
      S.recMsg = '';
      await renderShow();
      toast(r.error || '没听出内容，可能是声音太小');
      return;
    }
    await fillTranscript(r.text, fmtDur(secs), r.segCount, r.failN, r.error);
  }

  /* 给录音信息表的「上传录音」用：只把音频换成文字，不动课堂展示页的任何状态。
   * 走的是同一套 decodeToPcm / transcribePcm（同样 40 分钟上限、同样并发分片）。
   * 返回 { ok, text, msg }。 */
  async function transcribeFileToText(file, onProgress) {
    if (!file || !file.size) return { ok: false, msg: '这个音频是空的' };
    var pcm = null;
    try {
      pcm = await decodeToPcm(file);
    } catch (e) {
      /* 浏览器解不了的格式（amr / 部分 flac），文件够小就原样丢给腾讯云 */
      if (file.size <= 5 * 1024 * 1024) {
        var ab = await file.arrayBuffer();
        var r0 = await postAsr(ab);
        var t0 = String((r0 && r0.text) || '').trim();
        if (r0 && r0.ok && t0) return { ok: true, text: t0, msg: '转写 ' + t0.length + ' 字' };
        return { ok: false, msg: (r0 && r0.message) || '这个格式读不了，转成 mp3 再试' };
      }
      return { ok: false, msg: '这个格式浏览器读不了，转成 mp3 再试' };
    }
    var secs = pcm.length / 16000;
    if (secs > MAX_MIN * 60) {
      return { ok: false, msg: '这段有 ' + Math.round(secs / 60) + ' 分钟，一次最多 ' + MAX_MIN + ' 分钟，分两次上传' };
    }
    var r = await transcribePcm(pcm, 16000, onProgress);
    var txt = String(r.text || '').trim();
    if (!txt) return { ok: false, msg: r.error || '没听出内容，可能是声音太小' };
    return {
      ok: true,
      text: txt,
      msg: '转写 ' + fmtDur(secs) + (r.segCount > 1 ? '（' + r.segCount + ' 段）' : '') +
           '，' + txt.length + ' 字' + (r.failN ? '，' + r.failN + ' 段没识别出来' : '')
    };
  }

  /* 填进输入框，并自动拆一次档位 */
  async function fillTranscript(text, durLabel, segCount, failN, errMsg) {
    var old = String(S.showRaw || '').trim();
    S.showRaw = old ? (old + ' ' + text) : text;
    S.recMsg = '转写 ' + durLabel + (segCount > 1 ? '（' + segCount + ' 段）' : '') +
               '，' + text.length + ' 字' + (failN ? '，' + failN + ' 段没识别出来' : '');
    await renderShow();
    if (failN) toast(errMsg || ('有 ' + failN + ' 段没识别出来，核对一下'));
    S.keepRawOnce = true;
    var btn = document.querySelector('[data-showparse]');
    if (btn) btn.click();
  }

  async function onRecStop() {
    var blob = new Blob(REC.chunks, { type: 'audio/webm' });
    REC.chunks = [];
    if (!blob.size) {
      S.recState = 'idle';
      await renderShow();
      toast('没录到声音，检查一下麦克风');
      return;
    }
    await transcribeBlob(blob);
  }

  /* 把页面上所有输入收回草稿。重渲染前必须先调，否则刚写的字会被冲掉。 */
  function syncShowForm() {
    var wrap = document.getElementById('showWrap');
    if (wrap && S.showDrafts) {
      wrap.querySelectorAll('[data-showf]').forEach(function (el) {
        var p = el.getAttribute('data-showf').split('|');   /* kind|sid|key */
        var d = S.showDrafts[el.getAttribute('data-gk')];
        if (!d) return;
        var kind = p[0], sid = p[1], key = p[2];
        if (kind === 'detail') {
          d.details[sid] = d.details[sid] || {};
          d.details[sid][key] = el.value;
        } else if (kind === 'comment') d.comments[sid] = el.value;
        else if (kind === 'remark') d.remarks[sid] = el.value;
        else if (kind === 'group') d.groupEval[key] = el.value;
      });
    }
    var raw = document.getElementById('showRaw');
    if (raw) S.showRaw = raw.value;
    var topic = document.querySelector('[data-showtopic]');
    if (topic) S.showLessonTopic = String(topic.value || '').trim().slice(0, 120);
    /* 每组「第几次考核」：空/非法就删掉，让保存时按未填处理 */
    document.querySelectorAll('[data-showattempt]').forEach(function (el) {
      var k = el.getAttribute('data-showattempt');
      if (!S.showAssessmentNos) S.showAssessmentNos = {};
      var n = parseInt(el.value, 10);
      if (n >= 1 && n <= 999) S.showAssessmentNos[k] = n;
      else delete S.showAssessmentNos[k];
    });
  }

  /* 展示墙导出反馈单：把一条考核记录交给服务端，按模板渲染出 docx 下载。
   * 数据按记录 id 从库里取，不从 DOM 反读 —— DOM 里那点字不够填反馈单。 */
  function showExportUrl() {
    var base = (location.hostname === '127.0.0.1' || location.hostname === 'localhost')
      ? 'http://127.0.0.1:8848/export/feedback' : 'export/feedback';
    var sc = shareCode();
    return sc ? (base + (base.indexOf('?') >= 0 ? '&' : '?') + 'sharecode=' + encodeURIComponent(sc)) : base;
  }
  /* 页面整体包在 IIFE 里，测试脚本够不着上面的函数，
   * 只在测试页（mk.js 注入 __CICI_TEST）暴露一个出口给它验证 URL。 */
  if (window.__CICI_TEST) { window.__ciciExportUrl = showExportUrl; }

  function feedbackPayload(rec) {
    return {
      className: rec.className || '',
      lessonTopic: rec.lessonTopic || '',
      assessmentNo: rec.assessmentNo || null,
      date: rec.date || '',
      teacherName: S.teacherName || '',
      groupName: rec.groupName || '',
      groupEval: rec.groupEval || {},
      members: (rec.members || []).map(function (m) {
        return {
          name: m.name,
          scores: (rec.scores || {})[m.id] || {},
          details: (rec.details || {})[m.id] || {},
          remarks: (rec.remarks || {})[m.id] || ''
        };
      })
    };
  }

  async function downloadFeedback(rec) {
    if (window.__CICI_NO_AI) return;   /* 测试页不真下载 */
    if ((rec.members || []).length > 5) { toast('这一组超过 5 人，先拆组再导出'); return; }
    var res = await fetch(showExportUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-asr-token': ASR_TOKEN },
      body: JSON.stringify(feedbackPayload(rec))
    });
    if (!res.ok) {
      var msg = '导出失败（' + res.status + '）';
      try {
        var j = await res.json();
        if (j && j.message) msg = j.message;
      } catch (e) {
        /* 网关拦下来时返回的是 403 HTML，json() 必然失败。
         * 以前这里一声不吭，老师只看到「导出失败（403）」不知道该怎么办，
         * 现在退一步把页面文字抓出来贴在后面。 */
        try {
          var t = String(await res.text() || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
          if (t) msg += ' · ' + t.slice(0, 120);
        } catch (e2) {}
      }
      if (res.status === 403) msg = '链接已失效，请用原始分享链接重新打开';
      throw new Error(msg);
    }
    var blob = await res.blob();
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '星一课堂展示反馈单_' + (rec.className || '') + '_' + (rec.groupName || '') + '_' + (rec.date || '') + '.docx';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }

  /* 单组导出 */
  async function exportFeedbackOne(recordId) {
    var rec = await DB.getShowRecord(recordId);
    if (!rec) { toast('这条记录找不到了'); return; }
    try {
      await downloadFeedback(rec);
      toast('反馈单已生成，看看下载列表');
    } catch (e) { toast(String(e && e.message || e)); }
  }

  /* 全部导出：按展示墙当前的顺序一组一份，某组失败不影响后面的 */
  async function exportFeedbackAll() {
    if (S.showExportBusy) return;
    var wrap = document.getElementById('showWall');
    if (!wrap) { toast('先切到「展示墙」再导出'); return; }
    if (!wrap.querySelectorAll('[data-showexportone]').length) { toast('这个时间段还没有记录'); return; }
    S.showExportBusy = true;
    var okN = 0, failN = 0;
    try {
      await renderShow();   /* 按钮变成「导出中…」，期间点击无效 */
      var btns = Array.prototype.slice.call(document.querySelectorAll('#showWall [data-showexportone]'));
      for (var i = 0; i < btns.length; i++) {
        var rid = btns[i].getAttribute('data-showexportone');
        try {
          var rec = await DB.getShowRecord(rid);
          if (!rec) throw new Error('记录不存在');
          await downloadFeedback(rec);
          okN += 1;
        } catch (e) {
          failN += 1;
          /* 每组失败原因太琐碎，攒到最后一条提示里说清几组没成 */
        }
      }
    } finally {
      /* 中途抛错也必须解锁 —— 否则按钮永远停在「导出中…」，
       * 老师说「导出失败、点了没反应」，其实只是锁死了。 */
      S.showExportBusy = false;
      try { await renderShow(); } catch (e) {}
    }
    toast('导出完成：成功 ' + okN + ' 组' + (failN ? '，失败 ' + failN + ' 组' : '') +
          '（浏览器问是否允许多个下载时，选「允许」）');
  }

  /* 周报复制成文字，直接粘微信/飞书 */
  function copyReportText() {
    var rep = S.reportData;
    if (!rep) { toast('还没生成周报'); return; }
    var k = rep.kpi;
    var L = [];
    L.push('教学周报 ' + rep.from + ' 至 ' + rep.to);
    L.push('授课 ' + k.lessons + ' 节 · 出勤 ' + (k.attendance == null ? '—' : k.attendance + '%') +
           ' · 作业完成 ' + (k.hwRate == null ? '—' : k.hwRate + '%') +
           ' · 课堂展示均分 ' + (k.showAvg == null ? '—' : k.showAvg));
    L.push('');
    L.push('【需要跟进 ' + rep.needFollow.length + ' 人】');
    if (rep.needFollow.length) {
      rep.needFollow.forEach(function (s) { L.push('· ' + s.name + '：' + s.reasons.join('；')); });
    } else L.push('· 无');
    L.push('');
    L.push('【表现优秀 ' + rep.excellent.length + ' 人】');
    if (rep.excellent.length) {
      rep.excellent.forEach(function (s) { L.push('· ' + s.name + '：' + s.reasons.join('；')); });
    } else L.push('· 无');
    L.push('');
    L.push('下周要做：跟进升学 ' + rep.next.followCount + ' 人 · 补作业 ' + rep.next.hwCount +
           ' 人 · 课堂展示还差 ' + rep.next.showPending + ' 人次');
    var txt = L.join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () {
        toast('已复制，可以直接粘到微信');
      }, function () { fallbackCopy(txt); });
    } else fallbackCopy(txt);
  }

  function fallbackCopy(txt) {
    var ta = document.createElement('textarea');
    ta.value = txt;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('已复制'); }
    catch (e) { toast('复制失败，手动选一下文字'); }
    document.body.removeChild(ta);
  }

  /* 侧边栏提醒未读数 */
  async function updateRemindBadge() {
    var el = document.getElementById('navRemindDot');
    if (!el) return;
    try {
      /* 首页刚算过就直接复用。一个角标没必要再跑一遍全量规则，
       * 也保证角标数字和首页「需要处理」里的数字是同一份。 */
      var fresh = S.remindData && S.remindDataAt && (Date.now() - S.remindDataAt < 5000);
      var res = fresh ? S.remindData : await DB.attention();
      var n = res.counts.total;
      if (n > 0) { el.hidden = false; el.textContent = n > 99 ? '99+' : String(n); }
      else el.hidden = true;
    } catch (e) { el.hidden = true; }
  }

  /* 某个学生的档位区块：四个维度 × 四个档位按钮 + 综合评定 */
  function showMemberBlock(g, m, d, rubric) {
    var sc = d.scores[m.id] || {};
    var vals = rubric.dimensions.map(function (dim) { return sc[dim.key] || ''; }).filter(Boolean);
    var full = vals.length === rubric.dimensions.length;
    /* 缺维度不硬算综合，标「待补」—— 少一维就给档会偏高，老师会误信 */
    var overall = full ? DB.overallTier(vals) : '';
    var ovText = full ? ('综合 ' + (overall || '—')) : ('待补 ' + vals.length + '/' + rubric.dimensions.length);
    var h = '<div class="showmb" data-mb="' + m.id + '">' +
            '<div class="smb-h"><b>' + esc(m.name) + '</b>' +
            (m.enName ? '<em>' + esc(m.enName) + '</em>' : '') +
            '<span class="smb-ov ' + tierCls(overall) + '">' + ovText + '</span></div>';

    rubric.dimensions.forEach(function (dim) {
      h += '<div class="tierrow"><span class="tr-n">' + esc(dim.short || dim.name) + '</span><span class="tr-b">';
      rubric.tiers.forEach(function (t) {
        var on = sc[dim.key] === t.key;
        var tip = rubric.criteria && rubric.criteria[dim.key] ? (rubric.criteria[dim.key][t.key] || '') : '';
        h += '<button class="tierbtn ' + tierCls(t.key) + (on ? ' on' : '') + '"' +
             ' data-showtier="' + m.id + '|' + dim.key + '|' + t.key + '"' +
             ' data-gk="' + g.key + '" title="' + esc(tip) + '">' + t.key + '</button>';
      });
      h += '</span></div>';
    });

    h += '<label class="sf-lab">备注</label>' +
         '<input class="sel" style="width:100%" data-gk="' + g.key + '" data-showf="remark|' + m.id + '|" ' +
         'value="' + esc(d.remarks[m.id] || '') + '" placeholder="一句话补充">';

    h += '<div class="sdt"><div class="sdt-h">细节问题（对照反馈单第二节）</div>';
    (rubric.details || []).forEach(function (ft) {
      h += '<div class="sdt-row"><span>' + esc(ft.name) + '</span>' +
           '<input class="sel" data-gk="' + g.key + '" data-showf="detail|' + m.id + '|' + ft.key + '" ' +
           'value="' + esc((d.details[m.id] || {})[ft.key] || '') + '"></div>';
    });
    h += '</div>';

    h += '<label class="sf-lab">寄语（写给 ' + esc(m.name) + ' 本人）</label>' +
         '<textarea class="sf-txt" rows="2" data-gk="' + g.key + '" data-showf="comment|' + m.id + '|">' +
         esc(d.comments[m.id] || '') + '</textarea>';
    h += '</div>';
    return h;
  }

  /* 把「学生→组号」的临时编辑收成真正的分组 */
  async function saveGroupingFromHold() {
    var hold = S.grpHold || {};
    var byNo = {};
    (await DB.listStudents(S.showClassId)).forEach(function (s) {
      var no = hold[s.id] || 0;
      if (!no) return;
      (byNo[no] = byNo[no] || []).push(s.id);
    });
    var list = Object.keys(byNo).sort(function (a, b) { return a - b; })
      .map(function (k) { return byNo[k]; });
    if (!list.length) { toast('还没有学生分到组里'); return; }
    await DB.setShowGrouping(S.showClassId, list);
    S.showGroupEdit = false;
    S.grpHold = null; S.grpMsg = '';
    S.showDrafts = {};     /* 分组变了，草稿重新按新组来 */
    S.showAssessmentNos = {};  /* 组号变了，"第几次"按新组的记录重新算 */
    toast('分组存好了，共 ' + list.length + ' 组');
    await renderShow();
  }

  /* 存一个组。skipEmpty=true 时"一个档位都没打"的直接跳过（全部保存用） */
  async function saveOneGroup(groupKey, skipEmpty) {
    /* 未分组是暂存卡：没有正式组号，不能落成绩 —— 提示老师先分组 */
    if (groupKey === 'unassigned') return { ok: false, error: '这几个人还没分组，先在「调整分组」里把他们划进组' };
    var d = S.showDrafts && S.showDrafts[groupKey];
    if (!d) return { ok: false, error: '这组没有草稿' };
    var members = groupKey.split('+');
    var any = members.some(function (sid) {
      var s = d.scores[sid] || {};
      return Object.keys(s).some(function (k) { return s[k]; });
    });
    if (!any) return { ok: false, error: skipEmpty ? '还没打分' : '先点一下四个维度的档位' };
    var nmEl = document.querySelector('[data-showgrp="' + groupKey + '"] b');
    return await DB.saveShowRecord({
      classId: S.showClassId, date: S.showDate,
      groupKey: groupKey,
      groupName: nmEl ? nmEl.textContent : '',
      members: members,
      scores: d.scores, details: d.details,
      comments: d.comments, remarks: d.remarks,
      groupEval: d.groupEval,
      lessonTopic: S.showLessonTopic || '',
      assessmentNo: (S.showAssessmentNos || {})[groupKey] || null,
      rawText: S.showRaw || ''
    });
  }

  async function renderShow() {
    var classes = await DB.listClasses();
    var view = document.getElementById('view');
    if (!classes.length) {
      view.innerHTML = emptyState({
        icon: '◎', title: '还没有班级',
        desc: '课堂展示按班考。先建一个班，把学生加进来。',
        btns: '<button class="btn-primary" data-newclass="1">新建班级</button>'
      });
      renderAllModals(); return;
    }
    if (!S.showClassId || !classes.some(function (c) { return c.id === S.showClassId; })) {
      S.showClassId = classes[0].id;
    }
    if (!S.showDate) S.showDate = DB.today();

    var rubric = await DB.getShowRubric();
    var students = await DB.listStudents(S.showClassId);
    var groups = await DB.getShowGrouping(S.showClassId);
    /* 不再自动补组后，没进任何组的学生走「未分组」引导 —— 不能悄悄丢掉 */
    var groupedIds = {};
    groups.forEach(function (g) { g.members.forEach(function (m) { groupedIds[m.id] = 1; }); });
    var unassigned = students.filter(function (s) { return !groupedIds[s.id]; });
    var weekFrom = DB.weekStart(S.showDate);
    var weekTo = DB.addDays(weekFrom, 6);
    var weekRecs = await DB.listShowRecords({ classId: S.showClassId, from: weekFrom, to: weekTo });
    /* 当天已录的点评段落（分批录入：一段可能只讲一个组） */
    var batches = await DB.listShowAudios({ classId: S.showClassId, date: S.showDate });
    var dayRec = {};
    weekRecs.forEach(function (r) { if (r.date === S.showDate) dayRec[r.groupKey] = r; });

    /* 草稿：每个组一份。第一次见到某组时，如果库里已有当天记录就带出来 */
    S.showDrafts = S.showDrafts || {};
    groups.forEach(function (g) {
      var d = S.showDrafts[g.key];
      if (!d) {
        d = S.showDrafts[g.key] = {
          scores: {}, details: {}, comments: {}, remarks: {}, groupEval: {}, fromDb: false
        };
      }
      if (!d.fromDb && dayRec[g.key]) {
        var r = dayRec[g.key];
        d.scores = JSON.parse(JSON.stringify(r.scores || {}));
        d.details = JSON.parse(JSON.stringify(r.details || {}));
        d.comments = JSON.parse(JSON.stringify(r.comments || {}));
        d.remarks = JSON.parse(JSON.stringify(r.remarks || {}));
        d.groupEval = JSON.parse(JSON.stringify(r.groupEval || {}));
        d.fromDb = true;
      }
    });
    /* 未分组的人也有一份暂存草稿：整批点评时档位先落这里，
     * 等老师划好组再正式保存（未分组不能直接存成绩）。 */
    if (unassigned.length && !S.showDrafts['unassigned']) {
      S.showDrafts['unassigned'] = { scores: {}, details: {}, comments: {}, remarks: {}, groupEval: {}, fromDb: false };
    }
    /* 丢掉已经不存在的组（学生被删/换班）；未分组暂存草稿只在没人未分组时清掉 */
    Object.keys(S.showDrafts).forEach(function (k) {
      if (k === 'unassigned') { if (!unassigned.length) delete S.showDrafts[k]; return; }
      if (!groups.some(function (g) { return g.key === k; })) delete S.showDrafts[k];
    });

    /* 课次/主题 + 每组第几次考核：换班或换日期就重新取，不沿用上一个的值。
     * 主题优先读当天已录记录；次数：已存的读已存值，没存的按"此前记录数+1"建议。 */
    var metaKey = S.showClassId + '|' + S.showDate;
    if (S.showMetaKey !== metaKey) {
      S.showMetaKey = metaKey;
      S.showAssessmentNos = {};
      var todayRecs = groups.map(function (g) { return dayRec[g.key]; }).filter(Boolean);
      S.showLessonTopic = (todayRecs.filter(function (r) { return r.lessonTopic; })[0] || {}).lessonTopic || '';
    }
    for (var _gi = 0; _gi < groups.length; _gi++) {
      var _g = groups[_gi], _rec = dayRec[_g.key];
      if (S.showAssessmentNos[_g.key] != null) continue;   /* 老师这轮已经填过/改过 */
      if (_rec && _rec.assessmentNo != null) { S.showAssessmentNos[_g.key] = _rec.assessmentNo; continue; }
      try {
        var _ord = await DB.getShowAssessmentOrdinal({ classId: S.showClassId, groupKey: _g.key, date: S.showDate });
        S.showAssessmentNos[_g.key] = _ord && _ord.value ? _ord.value : 1;
      } catch (e) { S.showAssessmentNos[_g.key] = 1; }
    }

    var doneN = groups.filter(function (g) { return dayRec[g.key]; }).length;
    /* unassigned 是暂存卡不在 groups 里，校验时要放行，否则它永远展不开 */
    if (!S.showOpenGroup || (S.showOpenGroup !== 'unassigned' &&
        !groups.some(function (g) { return g.key === S.showOpenGroup; }))) {
      var firstTodo = groups.filter(function (g) { return !dayRec[g.key]; })[0] || groups[0];
      S.showOpenGroup = firstTodo ? firstTodo.key : (unassigned.length ? 'unassigned' : null);
    }

    var h = '';
    /* 标题交给顶上的二级 tab，这里只留一行统计，首屏能多放一组点评 */
    h += '<div class="pagehead"><div class="ph-txt">' +
         '<span class="ph-sub" style="margin-top:0">' + classes.length + ' 个班 · 今天已考 ' + doneN + ' / ' + groups.length +
         ' 组 · ' + esc(rubric.name) + '</span></div>' +
         '<div class="ph-ops"><div class="segctrl">' +
         '<button class="' + (S.showTab === 'entry' ? 'on' : '') + '" data-showtab="entry">录入</button>' +
         '<button class="' + (S.showTab === 'wall' ? 'on' : '') + '" data-showtab="wall">展示墙</button>' +
         '</div></div></div>';

    h += '<div class="showbar">' +
         '<select class="sel" data-showcls="1">' + classes.map(function (c) {
           return '<option value="' + c.id + '"' + (c.id === S.showClassId ? ' selected' : '') + '>' + esc(c.name) + '</option>';
         }).join('') + '</select>' +
         '<input type="date" class="sel" id="showDate" data-showdate="1" value="' + S.showDate + '">' +
         '<input class="sel show-topic" data-showtopic="1" maxlength="120" ' +
         'placeholder="课次 / 展示主题（选填）" value="' + esc(S.showLessonTopic || '') + '">' +
         '<span class="showbar-t">' + students.length + ' 人 · ' + groups.length + ' 组</span>' +
         '<button class="mini" data-grpedit="1" style="margin-left:auto">' +
         (S.showGroupEdit ? '收起分组设置' : '调整分组') + '</button>' +
         '</div>';

    if (!students.length) {
      h += '<div class="card" style="padding:26px;text-align:center">' +
           '<p style="color:var(--ink-2);font-size:16px;margin:0 0 12px">这个班还没有学生</p>' +
           '<button class="btn-primary" data-newstu="' + S.showClassId + '">加学生</button></div>';
      view.innerHTML = h; renderAllModals(); return;
    }

    /* ---------- 展示墙 ---------- */
    if (S.showTab === 'wall') {
      var wFrom = S.showWall === 'all' ? '' : weekFrom;
      var wTo = S.showWall === 'all' ? '' : weekTo;
      var wall = await DB.listShowRecords({ classId: S.showClassId, from: wFrom, to: wTo });
      h += '<div class="showbar">' +
           '<div class="segctrl">' +
           '<button class="' + (S.showWall === 'week' ? 'on' : '') + '" data-showwall="week">本周</button>' +
           '<button class="' + (S.showWall === 'all' ? 'on' : '') + '" data-showwall="all">全部</button>' +
           '</div>' +
           '<span class="showbar-t">' + (S.showWall === 'all' ? '全部记录' : weekFrom + ' 至 ' + weekTo) +
           ' · ' + wall.length + ' 组</span>' +
           '<button class="btn-ghost" data-showexportall="1" style="margin-left:auto"' +
           (S.showExportBusy ? ' disabled' : '') + '>' +
           (S.showExportBusy ? '导出中…' : '导出反馈单') + '</button>' +
           '</div>';

      if (!wall.length) {
        h += '<div class="sres-none" style="padding:30px;text-align:center">这个时间段还没有考核记录<br>' +
             '<span class="small">切到「录入」贴一段点评，这里就会有卡片</span></div>';
      } else {
        h += '<div class="showwall" id="showWall">';
        wall.forEach(function (r) {
          h += '<div class="wcard">' +
               '<div class="wc-h"><b>' + esc(r.groupName || '—') + '</b>' +
               '<span class="wc-date">' + esc(r.date) + '</span></div>' +
               '<div class="wc-names">' + r.members.map(function (m) { return esc(m.name); }).join(' · ') + '</div>';
          r.members.forEach(function (m) {
            var sc = r.scores[m.id] || {};
            var vals = rubric.dimensions.map(function (dim) { return sc[dim.key]; }).filter(Boolean);
            var ov = sc.overall || (vals.length === rubric.dimensions.length ? DB.overallTier(vals) : '');
            var line = rubric.dimensions.map(function (dim) {
              return (dim.short || dim.name) + ' ' + (sc[dim.key] || '—');
            }).join('  ');
            h += '<div class="wc-row" data-tiers="' + esc(line) + '">' +
                 '<b>' + esc(m.name) + '</b>' +
                 '<span class="wc-tiers">' + esc(line) + '</span>' +
                 '<span class="smb-ov ' + tierCls(ov) + '">' + (ov || '—') + '</span></div>';
          });
          var cm = r.comments[r.members[0] && r.members[0].id] || '';
          if (cm) h += '<div class="wc-c">' + esc(cm) + '</div>';
          h += '<div class="wc-f"><button class="mini" data-showedit="' + esc(r.groupKey) + '">去改</button>' +
               '<button class="mini" data-showexportone="' + esc(r.id) + '">导出</button>' +
               '<button class="mini ghost" data-showdelrec="' + r.id + '">删</button></div>';
          h += '</div>';
        });
        h += '</div>';
      }
      view.innerHTML = h; renderAllModals(); return;
    }

    /* ---------- 录入 ---------- */
    /* 分组设置：先贴接龙表 / 改组号，再来录入 */
    if (S.showGroupEdit) {
      if (!S.grpHold) {
        S.grpHold = {};
        groups.forEach(function (g, gi3) {
          g.members.forEach(function (m) { S.grpHold[m.id] = gi3 + 1; });
        });
      }
      var maxGroup = Math.max(5, students.length);
      h += '<div class="showform" style="margin-bottom:14px">' +
           '<div class="sf-head"><b>先确认分组</b><span class="sf-date">一行一组；每组 1~5 人，保存后下次接着用</span></div>' +
           '<textarea id="grpRaw" class="sf-raw" rows="3" placeholder="粘接龙表，一行一组（1~5 人都行），例如：&#10;Lucy Amy Tom&#10;Ben"></textarea>' +
           '<div class="sf-row">' +
           '<button class="btn-ghost" data-grpparse="1">按文字分组</button>' +
           (S.grpMsg ? '<span class="sf-ok">' + esc(S.grpMsg) + '</span>' : '') +
           '</div><div class="grpgrid">';
      students.forEach(function (s) {
        var no = (S.grpHold && S.grpHold[s.id]) || 0;
        h += '<div class="grprow"><span class="gr-n">' + esc(s.name) +
             (s.enName ? '<em>' + esc(s.enName) + '</em>' : '') + '</span>' +
             '<select class="sel" data-grpno="' + s.id + '"><option value="0"' +
             (no === 0 ? ' selected' : '') + '>未分组</option>';
        for (var gi2 = 1; gi2 <= maxGroup; gi2++) {
          h += '<option value="' + gi2 + '"' + (no === gi2 ? ' selected' : '') + '>第 ' + gi2 + ' 组</option>';
        }
        h += '</select></div>';
      });
      h += '</div><div class="sf-foot"><button class="btn-primary" data-grpsave="1">保存分组</button>' +
           '<span class="sf-hint">改完组号点保存，下面的录入区就按新分组排</span></div></div>';
    }

    h += '<div id="showWrap">';

    /* 未分组引导：只说要紧的，名单下面那张「未分组（暂存）」卡里已经有了 */
    if (unassigned.length && !S.showGroupEdit) {
      h += '<div class="showform showwarn" style="margin-bottom:12px">' +
           '<b>' + unassigned.length + ' 人还没进组</b>' +
           '<span class="muted small">评了档也存不了，先划组</span>' +
           '<button class="mini" data-grpedit="1" style="margin-left:auto">去分组</button>' +
           '</div>';
    }

    /* ---------- ① 点评录入（支持分批） ---------- */
    var scNow = S.showScope || 'all';
    if (scNow !== 'all' && scNow !== 'unassigned' && !groups.some(function (g) { return g.key === scNow; })) scNow = 'all';
    var coveredGroups = {};
    batches.forEach(function (b) {
      if (b.scope && b.scope !== 'all') coveredGroups[b.scope] = 1;
      else groups.forEach(function (g) { coveredGroups[g.key] = 1; });
    });
    h += '<div class="showform" style="margin-bottom:12px">' +
         '<div class="sf-head"><b>① 点评录入</b>' +
         '<span class="sf-date">整班一起说就整班贴；一组一组说，就选组再贴</span></div>' +
         '<div class="sf-row sf-scope-row">' +
         '<span class="sf-lab" style="margin:0">这段说的是</span>' +
         '<select class="sel" data-showscope="1">' +
         '<option value="all"' + (scNow === 'all' ? ' selected' : '') + '>整班（' + students.length + ' 人）</option>' +
         groups.map(function (g) {
           return '<option value="' + g.key + '"' + (scNow === g.key ? ' selected' : '') + '>' +
                  esc(g.name) + ' · ' + g.members.map(function (m) { return esc(m.name); }).join(' ') + '</option>';
         }).join('') +
         (unassigned.length
           ? '<option value="unassigned"' + (scNow === 'unassigned' ? ' selected' : '') + '>未分组（' + unassigned.length + ' 人）：' +
             unassigned.slice(0, 6).map(function (s) { return esc(s.name); }).join(' ') + (unassigned.length > 6 ? '…' : '') + '</option>'
           : '') +
         '</select>' +
         '<button class="btn-rec' + (S.recState === 'rec' ? ' on' : '') + '" data-showasr="1" style="margin-left:auto"' +
         (S.recState === 'busy' ? ' disabled' : '') + '>' +
         (S.recState === 'rec' ? '■ 停止 ' + fmtSec(S.recSec)
           : (S.recState === 'busy' ? '识别中…' : '● 录音')) +
         '</button>' +
         (S.recState === 'busy' ? '' :
           '<label class="btn-rec" style="cursor:pointer" title="手机录的、腾讯会议录的都能传：mp3 / m4a / wav / aac">' +
           '<input type="file" id="asrFile" accept="audio/*,.m4a,.mp3,.wav,.aac,.ogg,.amr,.flac" style="display:none">' +
           '上传录音</label>' +
           '<label class="btn-rec" style="cursor:pointer" title="用别的软件转好的文字：txt / md / csv">' +
           '<input type="file" id="asrTxt" accept=".txt,.md,.csv,.log,text/plain" style="display:none">' +
           '导入文字</label>') +
         '</div>' +
         '<textarea id="showRaw" class="sf-raw" rows="4" placeholder="例：剧本内容全组都给 A；Lucy 熟练度 B，卡了几次，Amy 熟练度 C，卡得比较多；英文表现 Lucy 发音还行给 B，Amy 连读和爆破不太行给 C；舞台表现大家都看稿，Lucy 给 B，Amy 给 C。">' + esc(S.showRaw || '') + '</textarea>' +
         '<div class="sf-row">' +
         '<button class="btn-primary" data-showparse="1">分析这一段，填到表里</button>' +
         (S.recMsg ? '<span class="sf-ok">' + esc(S.recMsg) + '</span>' : '') +
         (S.showParsed ? '<span class="sf-ok">' + S.showParsed + '</span>' : '') +
         (S.aiState === 'busy' ? '<span class="sf-ai">AI 精修中…</span>' : '') +
         (S.aiMsg ? '<span class="sf-ai">' + esc(S.aiMsg) + '</span>' : '') +
         '</div>';
    /* 上面那句「按评定标准的措辞判档…」原来占两行，信息在 placeholder
     * 和按钮 title 里都有，挪进 title 不占版面。 */

    /* 已录段落：默认收起。它不是每次都要看，但一展开就是一大片 */
    if (batches.length) {
      var covN = Object.keys(coveredGroups).length;
      h += '<div class="batlist">' +
           '<div class="bat-h bat-toggle" data-batopen="1" title="默认收起，点开看每段原文">已录 <b>' + batches.length + '</b> 段' +
           (covN ? ' · 覆盖 ' + covN + ' / ' + groups.length + ' 组' : '') +
           '<span class="bat-arrow">' + (S.showBatOpen ? '收起' : '展开') + '</span>' +
           '</div>';
      if (S.showBatOpen) batches.forEach(function (b) {
        var scName = (b.scope && b.scope !== 'all') ? (b.scopeName || '某一组') : '整班';
        var brief = String(b.text || '').replace(/\s+/g, ' ');
        if (brief.length > 46) brief = brief.slice(0, 46) + '…';
        h += '<div class="batrow">' +
             '<span class="bat-sc' + (b.scope === 'all' ? ' all' : '') + '">' + esc(scName) + '</span>' +
             '<span class="bat-txt" title="' + esc(b.text || '') + '">' + esc(brief) + '</span>' +
             '<span class="bat-meta">' + (b.parsedCount ? ('拆到 ' + b.parsedCount + ' 人') : '没拆') + '</span>' +
             '<button class="mini" data-batchuse="' + b.id + '">拿来重拆</button>' +
             '<button class="mini ghost" data-batchdel="' + b.id + '">删</button>' +
             '</div>';
      });
      h += '</div>';
    }
    h += '</div>';

    /* 渲染列表 = 真实组 + 未分组暂存卡（未分组的人解析出来的档位先落在这，
     * 划好组后随正式组保存；未分组卡本身不能存成绩）。 */
    var renderGroups = groups.slice();
    if (unassigned.length) {
      renderGroups.push({
        key: 'unassigned', name: '未分组（暂存）', pseudo: true,
        members: unassigned.map(function (s) { return { id: s.id, name: s.name, enName: s.enName || '' }; })
      });
    }
    renderGroups.forEach(function (g) {
      var d = S.showDrafts[g.key];
      var isOpen = S.showOpenGroup === g.key;
      var rec = dayRec[g.key];
      /* 人名最多列 3 个：字号放大后 6 个名字连在一起会把标题挤成一团 */
      var nameBrief = g.members.slice(0, 3).map(function (m) { return esc(m.name); }).join(' · ') +
                      (g.members.length > 3 ? ' 等 ' + g.members.length + ' 人' : '');
      h += '<div class="showgrp' + (isOpen ? ' open' : '') + '">' +
           '<div class="sg-h" data-showgrp="' + g.key + '">' +
           '<b>' + esc(g.name) + '</b>' +
           '<span class="sg-names">' + nameBrief + '</span>' +
           (g.pseudo ? '<span class="sg-todo">先分组才能存</span>'
             : (rec ? '<span class="sg-done">已考核</span>' : '<span class="sg-todo">待考核</span>')) +
           '<span class="sg-arrow">' + (isOpen ? '收起' : '展开') + '</span>' +
           '</div>';
      if (isOpen) {
        h += '<div class="sg-b" data-gk="' + g.key + '">';
        h += '<div class="sg-meta">' +
             '<label class="sg-attempt">本学期第 ' +
             '<input type="number" class="sel" min="1" max="999" step="1" ' +
             'data-showattempt="' + g.key + '" ' +
             'value="' + (S.showAssessmentNos[g.key] || 1) + '"> 次考核</label>' +
             '<span class="sf-hint">按这个组之前的考核记录自动算的，可以直接改</span>' +
             '</div>';
        h += '<div class="sg-pair">';
        g.members.forEach(function (m) {
          h += '<div class="sg-col">' + showMemberBlock(g, m, d, rubric) + '</div>';
        });
        if (g.members.length === 1) h += '<div class="sg-col sg-col-empty">' +
          (g.pseudo ? '这个人还没进组' : '这组只有 1 个人（可回去补一个）') + '</div>';
        h += '</div>';
        h += '<div class="sg-group">';
        (rubric.groupFields || []).forEach(function (f) {
          h += '<label class="sf-lab">' + esc(f.name) + '</label>' +
               '<input class="sel" style="width:100%" data-gk="' + g.key + '" data-showf="group||' + f.key + '" ' +
               'value="' + esc(d.groupEval[f.key] || '') + '">';
        });
        h += '</div>';
        h += '<div class="sg-foot">' +
             '<button class="btn-primary" data-showsavegrp="' + g.key + '">' +
             (g.pseudo ? '先去分组（暂存不能直接存）' : '保存这一组') + '</button>' +
             (rec ? '<span class="sf-hint">这组今天已存过，再存会覆盖</span>' : '') +
             '</div>';
        h += '</div>';
      }
      h += '</div>';
    });

    h += '<div class="sg-foot" style="justify-content:flex-end;border-top:none">' +
         '<button class="btn-ghost" data-showsaveall="1">全部保存</button></div>';
    h += '</div>';

    view.innerHTML = h;
    renderAllModals();
  }

