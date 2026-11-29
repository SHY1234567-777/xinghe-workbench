/* 腾讯云语音识别（ASR）调用封装
 *
 * 为什么不用官方 SDK：
 *   云函数里少一个依赖就少一份冷启动时间，TC3 签名本身只有二十行。
 *   本文件和云函数里跑的完全是同一份代码，本地能过线上就能过。
 *
 * 只暴露三个函数：createRecTask / describeTaskStatus / waitTask
 * 密钥一律由调用方从环境变量读进来，这个文件里没有任何密钥。
 */
'use strict';

const https = require('https');
const crypto = require('crypto');

const HOST = 'asr.tencentcloudapi.com';
const SERVICE = 'asr';
const VERSION = '2019-06-14';
const DEFAULT_REGION = 'ap-shanghai';   /* 录音文件识别支持上海/北京/广州 */

function sha256hex(s) {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}
function hmac(key, msg, enc) {
  return crypto.createHmac('sha256', key).update(msg, 'utf8').digest(enc);
}

/* TC3-HMAC-SHA256 签名。照着腾讯云「签名方法 v3」实现，别改格式：
 * canonicalHeaders 结尾的 \n 后面还要再加一个 \n，少这一行会一直报 SignatureFailure。 */
function sign(opts) {
  const ts = opts.timestamp || Math.floor(Date.now() / 1000);
  const date = new Date(ts * 1000).toISOString().slice(0, 10);   /* 必须是 UTC 日期 */
  const body = JSON.stringify(opts.payload || {});
  const signedHeaders = 'content-type;host';
  const canonicalHeaders =
    'content-type:application/json; charset=utf-8\nhost:' + HOST + '\n';
  const canonicalRequest =
    'POST\n/\n\n' + canonicalHeaders + '\n' + signedHeaders + '\n' + sha256hex(body);
  const scope = date + '/' + SERVICE + '/tc3_request';
  const stringToSign =
    'TC3-HMAC-SHA256\n' + ts + '\n' + scope + '\n' + sha256hex(canonicalRequest);
  const kDate = hmac('TC3' + opts.secretKey, date);
  const kService = hmac(kDate, SERVICE);
  const kSigning = hmac(kService, 'tc3_request');
  const signature = hmac(kSigning, stringToSign, 'hex');
  return {
    ts: ts,
    body: body,
    authorization:
      'TC3-HMAC-SHA256 Credential=' + opts.secretId + '/' + scope +
      ', SignedHeaders=' + signedHeaders + ', Signature=' + signature
  };
}

/* 发一个请求。超时给足，因为传音频（基码 base64）本身要时间。 */
function request(opts) {
  return new Promise(function (resolve) {
    const s = sign(opts);
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Host': HOST,
      'X-TC-Action': opts.action,
      'X-TC-Version': VERSION,
      'X-TC-Timestamp': String(s.ts),
      'X-TC-Region': opts.region || DEFAULT_REGION,
      'Authorization': s.authorization,
      'Content-Length': Buffer.byteLength(s.body)
    };
    const req = https.request({
      hostname: HOST, method: 'POST', path: '/', headers: headers,
      timeout: opts.timeout || 60000
    }, function (res) {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', function (d) { buf += d; });
      res.on('end', function () {
        let json = null;
        try { json = JSON.parse(buf); } catch (e) { /* 下面统一报 */ }
        if (!json || !json.Response) {
          resolve({ ok: false, code: 'BadResponse', message: buf.slice(0, 300) });
          return;
        }
        const r = json.Response;
        if (r.Error) {
          resolve({
            ok: false,
            code: r.Error.Code || 'Unknown',
            message: r.Error.Message || ''
          });
          return;
        }
        resolve({ ok: true, data: r });
      });
    });
    req.on('timeout', function () {
      req.destroy();
      resolve({ ok: false, code: 'Timeout', message: '请求腾讯云超时' });
    });
    req.on('error', function (e) {
      resolve({ ok: false, code: 'NetworkError', message: String(e && e.message || e) });
    });
    req.write(s.body);
    req.end();
  });
}

/* 提交一个录音识别任务
 * opt.audio : Buffer —— 音频原始字节（本地文件方式，不超 5MB）
 * opt.hotwords : 字符串，临时热词，格式 "词:权重,词:权重"
 * opt.speakers : 是否做说话人分离
 * opt.engine : 引擎，默认 16k_zh（普通话+英文），中文大模型版用 16k_zh_large
 */
async function createRecTask(opt) {
  const payload = {
    EngineModelType: opt.engine || '16k_zh',
    ChannelNum: 1,
    ResTextFormat: 0,                  /* 只要整段文本，不要词级时间戳，省流量 */
    SourceType: 1,                     /* 1 = 直接传音频数据（不用先传对象存储） */
    Data: opt.audio.toString('base64'),
    DataLen: opt.audio.length
  };
  if (opt.speakers) {
    payload.SpeakerDiarization = 1;
    payload.SpeakerNumber = opt.speakerNumber || 0;   /* 0 = 自动判断人数 */
  }
  if (opt.hotwords) payload.HotwordList = opt.hotwords;
  if (opt.filterPunc != null) payload.FilterPunc = opt.filterPunc;

  const r = await request({
    secretId: opt.secretId, secretKey: opt.secretKey, region: opt.region,
    action: 'CreateRecTask', payload: payload, timeout: 90000
  });
  if (!r.ok) return r;
  const taskId = r.data.Data && r.data.Data.TaskId;
  if (!taskId) return { ok: false, code: 'NoTaskId', message: '腾讯云没返回任务号' };
  return { ok: true, taskId: taskId, raw: r.data };
}

async function describeTaskStatus(opt) {
  const r = await request({
    secretId: opt.secretId, secretKey: opt.secretKey, region: opt.region,
    action: 'DescribeTaskStatus', payload: { TaskId: opt.taskId }, timeout: 30000
  });
  if (!r.ok) return r;
  /* 这个接口的返回体也包了一层 Data —— 直接读 d.Status 会永远拿到 undefined，
   * 表现就是"一直查不到状态"。 */
  const d = (r.data && r.data.Data) || r.data || {};
  return {
    ok: true,
    status: d.Status,          /* 0 等待 1 执行中 2 成功 3 失败 */
    statusStr: d.StatusStr || '',
    text: d.Result || '',
    cleanText: cleanResult(d.Result || ''),
    errorMsg: d.ErrorMsg || '',
    resultDetail: d.ResultDetail || null,
    audioDuration: d.AudioDuration || 0
  };
}

/* 识别结果是「[起,止] 句子」一行一句，直接喂给判档会把时间戳当成正文。
 * 剥掉时间戳、按句接起来；保留换行，句与句之间用空格。 */
function cleanResult(raw) {
  let t = String(raw || '');
  if (!t) return '';
  t = t.replace(/\[\d+:\d+(?:\.\d+)?,\d+:\d+(?:\.\d+)?\]\s*/g, '\n');
  return t.split(/\n+/).map(function (x) { return x.trim(); })
    .filter(Boolean).join(' ');
}

/* 提交并等结果。老师说了几十秒的话，一般 2-6 秒就回来。
 * 超过 maxWait 还没好，就不等了，返回带有 taskId 的“超时”，前端可以再查。 */
async function waitTask(opt) {
  const sub = await createRecTask(opt);
  if (!sub.ok) return sub;
  const maxWait = opt.maxWait || 90000;
  const interval = opt.interval || 1200;
  const t0 = Date.now();
  while (Date.now() - t0 < maxWait) {
    await new Promise(function (r) { setTimeout(r, interval); });
    const st = await describeTaskStatus({
      secretId: opt.secretId, secretKey: opt.secretKey, region: opt.region,
      taskId: sub.taskId
    });
    if (!st.ok) return st;
    if (st.status === 2) {
      return {
        ok: true, taskId: sub.taskId, text: st.cleanText,
        rawText: st.text, durationSec: st.audioDuration, resultDetail: st.resultDetail
      };
    }
    if (st.status === 3) {
      return { ok: false, code: 'TaskFailed', message: st.errorMsg || '识别失败', taskId: sub.taskId };
    }
  }
  return {
    ok: false, code: 'StillRunning', message: '识别还没完成，稍等一下再查',
    taskId: sub.taskId
  };
}

module.exports = {
  createRecTask: createRecTask,
  describeTaskStatus: describeTaskStatus,
  waitTask: waitTask,
  sign: sign,
  request: request,          /* 调试时看原始返回用 */
  DEFAULT_REGION: DEFAULT_REGION
};
