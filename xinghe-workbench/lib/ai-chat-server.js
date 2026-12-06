/* 微信通道的 AI 对话编排
 *
 * 和网页版的分工差异：网页把工具执行放在浏览器，这里必须全部在服务端做完。
 * 所以这一层负责：会话记忆、模型工具循环、写操作的「提案 → 确认」两步。
 *
 * 关键约束：
 *   1) 写工具绝不在第一轮执行，只生成提案；老师回「确认」才交给上层落库。
 *   2) 回复是纯文本（微信不渲染 markdown），并压到 1700 字以内。
 *   3) 会话状态落 data/wechat-chat.json，30 分钟不用就清，避免无限涨。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const ai = require('./ai');
const tools = require('./ai-tools-server');

const DATA_DIR = process.env.REMIND_DATA_DIR || path.join(__dirname, '..', 'data');
const CHAT_FILE = path.join(DATA_DIR, 'wechat-chat.json');

const MSG_TTL = 30 * 60 * 1000;      /* 对话记忆保留 30 分钟 */
const PENDING_TTL = 15 * 60 * 1000;  /* 待确认提案 15 分钟过期 */
const SEEN_TTL = 24 * 60 * 60 * 1000;
const MAX_TURNS = 6;                 /* 只留最近 3 轮，控制 token */
/* 提示词或工具能力一变就把旧对话清掉。
 * 不清的话，模型会照抄自己上一版的回答（比如上一版说过「这个做不了」，
 * 新版本加了工具它还会接着说做不了）。改能力时把这个值一起改。 */
const PROMPT_VER = '20261130c';

const SYSTEM = [
  '你是「小星」，星禾·教师智能工作台的助教。现在通过微信和老师对话。',
  '输出必须适合微信阅读：纯文本，不要 markdown 表格、不要星号井号、不要代码块。',
  '先给结论，再给依据，控制在 300 字以内；内容多时只说最要紧的三点。',
  '规则：',
  '1) 数据只能来自工具结果，不许编造；没有的信息直接说没有。',
  '2) 一次只调用一个工具，拿到结果再决定下一步。',
  '3) 不确定学生是谁时，先调 searchStudents 确认，不要猜。',
  '4) 写工具只用来提出方案。调用后系统会自动让老师确认，你绝不能说「已经改好/已保存」。',
  '5) 你能做的事以工具清单为准：查班级/学生/作业/待办、加学生、改升学状态、记作业、记上课、写跟进、加待办、勾完成待办。',
  '5.1) 只要工具有对应能力，就调用工具去做，绝不说「这个我做不了」。工具清单里没有的才说做不了。',
  '6) 不主动输出手机号、住址等隐私字段；老师明确问了也只说「档案里有，建议在工作台查看」。',
  '7) 用简体中文，语气平实，不要客套。',
  '8) 老师问「你能不能读文件/图片」时，答「能」：老师把文件/图片发给我后，系统会解析成文字交给你处理，不要说「我没有这个能力」。'
].join('\n');

/* 模型不知道今天几号，相对日期（明天/下周一）全靠它猜，会算错。
 * 每次调用都把当天日期和星期写进系统提示。 */
function systemPrompt() {
  const d = new Date();
  const w = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
  return SYSTEM + '\n8) 今天是 ' + tools.todayStr() + '（' + w + '）。' +
    '涉及「明天/后天/下周几」的日期，必须基于今天推算，写进工具参数时用 YYYY-MM-DD。';
}

/* ---------------- 会话存储 ---------------- */

let store = { version: 1, teachers: {} };
let loaded = false;

function load() {
  if (loaded) return;
  loaded = true;
  try {
    const raw = fs.readFileSync(CHAT_FILE, 'utf8');
    const j = JSON.parse(raw);
    if (j && j.teachers && typeof j.teachers === 'object') store = j;
  } catch (e) {
    store = { version: 1, teachers: {} };
  }
}

function save() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = CHAT_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store), 'utf8');
    fs.renameSync(tmp, CHAT_FILE);
  } catch (e) {
    /* 落盘失败不影响本次对话，只是下次没有记忆 */
  }
}

function prune() {
  const now = Date.now();
  Object.keys(store.teachers).forEach(function (tid) {
    const t = store.teachers[tid];
    if (!t) return;
    if (!t.updatedAt || now - t.updatedAt > SEEN_TTL) { delete store.teachers[tid]; return; }
    if (t.pending && now - (t.pending.at || 0) > PENDING_TTL) t.pending = null;
    if (t.seen) {
      Object.keys(t.seen).forEach(function (mid) {
        if (now - t.seen[mid] > SEEN_TTL) delete t.seen[mid];
      });
    }
  });
}

function session(tid) {
  load();
  prune();
  if (!store.teachers[tid]) store.teachers[tid] = { msgs: [], pending: null, seen: {}, updatedAt: 0 };
  const t = store.teachers[tid];
  if (t.ver !== PROMPT_VER) {
    t.msgs = [];
    t.pending = null;
    t.ver = PROMPT_VER;
  }
  return t;
}

/* 同一条消息重复投递时直接丢弃（微信通道可能重试） */
function seenMessage(tid, messageId) {
  const s = session(tid);
  const mid = String(messageId || '');
  if (!mid) return false;
  if (s.seen[mid]) return true;
  s.seen[mid] = Date.now();
  s.updatedAt = Date.now();
  save();
  return false;
}

function getPending(tid) {
  const s = session(tid);
  if (!s.pending) return null;
  if (Date.now() - (s.pending.at || 0) > PENDING_TTL) {
    s.pending = null;
    save();
    return null;
  }
  return s.pending;
}

function clearPending(tid) {
  const s = session(tid);
  s.pending = null;
  save();
}

/* ---------------- 文本工具 ---------------- */

function plain(text) {
  let t = String(text || '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`{1,3}([^`]*)`{1,3}/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '· ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (t.length > 1700) t = t.slice(0, 1690) + '…';
  return t;
}

function isConfirm(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 10) return false;
  return /^(确认|确定|执行|照做|改吧|就这样|好|好的|可以|行|是|对|ok|okay|yes|1|1\.)$/i.test(t);
}

function isCancel(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 10) return false;
  return /^(取消|算了|不用了?|不改了?|放弃|撤销|no|n)$/i.test(t);
}

function remember(tid, userText, assistantText) {
  const s = session(tid);
  const now = Date.now();
  s.msgs.push({ role: 'user', content: userText, at: now });
  s.msgs.push({ role: 'assistant', content: assistantText, at: now });
  while (s.msgs.length > MAX_TURNS * 2) s.msgs.shift();
  s.updatedAt = now;
  save();
}

function history(tid) {
  const s = session(tid);
  return s.msgs.map(function (m) { return { role: m.role, content: m.content }; });
}

/* ---------------- 一轮对话 ---------------- */

/**
 * @returns {{kind:'text'|'proposal'|'execute'|'cancel'|'error', text:string, name?:string, args?:object, preview?:string}}
 */
async function runTurn(opts) {
  const cfg = opts.cfg;
  const payload = opts.payload;
  const text = String(opts.text || '').trim().slice(0, 1000);
  const tid = opts.teacherId;

  if (!text) return { kind: 'text', text: '没看到内容，再说一次？' };

  const pending = getPending(tid);
  if (pending) {
    if (isConfirm(text)) {
      clearPending(tid);
      const pv = tools.preview(pending.name, pending.args, payload);
      remember(tid, text, '（执行）' + pv);
      return { kind: 'execute', text: pv, name: pending.name, args: pending.args, preview: pv };
    }
    if (isCancel(text)) {
      clearPending(tid);
      const msg = '已取消，没有改动任何数据。';
      remember(tid, text, msg);
      return { kind: 'cancel', text: msg };
    }
    /* 说了别的：把旧提案丢掉，按新问题处理，避免上下文互相干扰 */
    clearPending(tid);
  }

  /* 老提醒习惯里的「1」：现在提醒关掉了，不值得为它调一次模型 */
  if (/^[1１]$/.test(text)) {
    const ack = '收到。要查学生、改升学状态或加待办，直接说就行。';
    remember(tid, text, ack);
    return { kind: 'text', text: ack };
  }

  const msgs = history(tid);
  msgs.push({ role: 'user', content: text });

  let lastError = '';
  for (let round = 0; round < 4; round++) {
    const r = await ai.chat(cfg, msgs, tools.TOOLS, { system: systemPrompt(), maxTokens: 900 });
    if (!r.ok) {
      lastError = r.message || 'AI 调用失败';
      break;
    }
    const msg = r.message || {};
    const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const content = String(msg.content || '').trim();

    if (!calls.length) {
      const out = plain(content || '这次没查到可用信息，换个说法再试一次。');
      remember(tid, text, out);
      return { kind: 'text', text: out };
    }

    const c = calls[0];
    const name = (c.function && c.function.name) || '';
    let args = {};
    try { args = JSON.parse((c.function && c.function.arguments) || '{}'); } catch (e) { args = {}; }

    if (tools.isWrite(name)) {
      /* 提案前先做一次本地校验：学生找不到、状态名不对、待办为空，
       * 都不要发「回复确认」——老师确认了也会失败，白折腾一轮。 */
      if (name === 'markHomework' || name === 'saveLesson') {
        const cls = tools.findClass(payload, args);
        if (!cls) {
          const m = '是哪个班？说下班名。';
          remember(tid, text, m);
          return { kind: 'text', text: m };
        }
        const got = tools.namesToIds(payload, cls.id, args.absent || args.absentNames || []);
        if (got.unmatched.length) {
          const m = '这些名字不在「' + cls.name + '」班里：' + got.unmatched.join('、') + '。确认一下再说。';
          remember(tid, text, m);
          return { kind: 'text', text: m };
        }
      }
      if (name === 'saveFollowUp') {
        if (!tools.findStudent(payload, args)) {
          const m = '是哪个学生？说下名字。';
          remember(tid, text, m);
          return { kind: 'text', text: m };
        }
        if (!String(args.content || '').trim() &&
          args.nextAction === undefined && args.nextDate === undefined) {
          const m = '要记什么？说下沟通内容，或者下次要做什么、什么时候。';
          remember(tid, text, m);
          return { kind: 'text', text: m };
        }
      }
      if (name === 'createStudent') {
        if (!String(args.name || '').trim()) {
          const m = '学生叫什么名字？说一下名字和班级，我来建。';
          remember(tid, text, m);
          return { kind: 'text', text: m };
        }
        if (!tools.findClass(payload, args)) {
          const m = '要加在哪个班？说下班名（先说「有哪些班」我也能列给你）。';
          remember(tid, text, m);
          return { kind: 'text', text: m };
        }
        if (args.status && !tools.statusId(args.status)) {
          const m = '状态名不认识。可用的有：' + tools.STATUSES.map(function (x) { return x.name; }).join('、') + '。';
          remember(tid, text, m);
          return { kind: 'text', text: m };
        }
      }
      if (name === 'updateStudentStatus') {
        const s = tools.findStudent(payload, args);
        if (!s) {
          const m = '没找到这个学生。说全名或带上班级再说一次？';
          remember(tid, text, m);
          return { kind: 'text', text: m };
        }
        if (!tools.statusId(args.status)) {
          const m = '状态名不认识。可用的有：' + tools.STATUSES.map(function (x) { return x.name; }).join('、') + '。';
          remember(tid, text, m);
          return { kind: 'text', text: m };
        }
      }
      if (name === 'createTask') {
        if (!String(args.text || '').trim()) {
          const m = '待办内容没说清楚，再说一次要做什么？';
          remember(tid, text, m);
          return { kind: 'text', text: m };
        }
        const md = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(args.date || ''));
        if (md) {
          const iso = md[1] + '-' + ('0' + md[2]).slice(-2) + '-' + ('0' + md[3]).slice(-2);
          if (iso < tools.todayStr()) {
            const m = '算出来的日期是 ' + iso + '，已经过去了（今天 ' + tools.todayStr() + '）。要哪一天？';
            remember(tid, text, m);
            return { kind: 'text', text: m };
          }
        }
      }

      const pv = tools.preview(name, args, payload);
      const out = '准备' + pv + '。\n回复「确认」执行，回复「取消」放弃。';
      msgs.push({ role: 'assistant', content: content || '', tool_calls: [c] });
      const s = session(tid);
      s.pending = { name: name, args: args, at: Date.now(), preview: pv };
      s.updatedAt = Date.now();
      /* 提案不写进对话记忆：写进去以后，模型下一轮会把这段文字当成范例照抄，
       * 于是不再调工具、只重复一句「准备…回复确认」。确认/取消是确定性分支，
       * 本来也不需要历史。 */
      save();
      return { kind: 'proposal', text: plain(out), name: name, args: args, preview: pv };
    }

    const out = tools.runRead(name, args, payload);
    msgs.push({ role: 'assistant', content: content || '', tool_calls: [c] });
    msgs.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(out) });
  }

  const err = '这次没处理好（' + String(lastError || '工具循环超限').slice(0, 120) + '），换个说法再试一次。';
  remember(tid, text, err);
  return { kind: 'error', text: err };
}

module.exports = {
  runTurn: runTurn,
  seenMessage: seenMessage,
  getPending: getPending,
  clearPending: clearPending,
  _session: session
};
