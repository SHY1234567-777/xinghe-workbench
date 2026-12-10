/* 中转服务的配置
 *
 * ⚠️ 这个文件里**不放密钥**。密钥写在同目录的 config.local.js 里，
 *    那个文件不进部署包、不进代码仓库。
 *
 * 想开哪些能力就填哪些，留空时对应功能会自动降级：
 *   ASR 留空       → 录音转写不可用（手动输入文字仍可用）
 *   DeepSeek 留空  → AI 精修不可用（退回规则判档，录音和转写照常）
 *
 * 密钥来源：
 *   ASR       腾讯云 CAM → 用户 asr-bot → API 密钥（权限 QcloudASRFullAccess）
 *   DeepSeek  platform.deepseek.com → API Keys
 */
'use strict';

/* 优先级：环境变量 > config.local.js > 空 */
var local = {};
try { local = require('./config.local.js') || {}; } catch (e) { /* 没有就空着，功能降级 */ }

var pick = function (key, envName, dflt) {
  if (process.env[envName]) return process.env[envName];
  if (local[key]) return local[key];
  return dflt;
};

/* 额外允许的网页来源，逗号分隔。自建域名部署时必填。 */
var extraOrigins = String(process.env.CICI_ALLOWED_ORIGINS || '')
  .split(',')
  .map(function (s) { return s.trim().replace(/\/$/, ''); })
  .filter(Boolean);

module.exports = {
  secretId: pick('asrSecretId', 'ASR_SECRET_ID', ''),
  secretKey: pick('asrSecretKey', 'ASR_SECRET_KEY', ''),

  /* 前端调用时带在 x-asr-token 头里。它不是真正的安全边界（前端代码可见），
   * 但能挡住顺手扫接口的人；真正的边界是下面的来源校验 + 你的账号额度。 */
  token: pick('token', 'ASR_TOKEN', 'cici-local-dev'),

  region: pick('region', 'ASR_REGION', 'ap-shanghai'),

  /* 微信 ClawBot 提醒通道（2026-11-25 起替代 PushPlus）。
   * 空值 = 没配通道，提醒会退回 PushPlus（老师填了 token 的话）。 */
  clawbotBase: pick('clawbotBase', 'CICI_CLAWBOT_BASE', ''),
  clawbotToken: pick('clawbotToken', 'CICI_CLAWBOT_TOKEN', ''),

  /* 星使推送（2026-12-10 起，经网关 /internal/push 转发到星使平台）。
   * 优先于 ClawBot；未开（空值）时退回 ClawBot 直连。 */
  xingshiPush: pick('xingshiPush', 'XINGSHI_PUSH_ENABLED', ''),

  /* 允许哪些网页调用：本地调试 + WorkBuddy 托管的任意站点 + 环境变量里额外声明的域名。
   * 2026-11-29：接入自建域名后，来源变成 https://<域名>，不在原来的两条规则里，
   * 所有 /api/wechat、/ai 这类接口会被当成跨站拒掉。用 CICI_ALLOWED_ORIGINS 补，
   * 逗号分隔，写完整 origin（带协议，不带结尾斜杠）。 */
  originAllowed: function (origin) {
    if (!origin) return false;
    if (origin === 'null') return true;  /* file:// 双击打开的本地页面 */
    if (extraOrigins.indexOf(origin) >= 0) return true;
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return true;
    if (/^https:\/\/[a-z0-9-]+\.app\.workbuddy\.host$/.test(origin)) return true;
    return false;
  },

  /* 单次请求的音频上限（原始字节）。32000 字节/秒 ≈ 2.6 分钟，再大就超过接口限制 */
  maxAudioBytes: 5 * 1024 * 1024,

  deepseek: {
    apiKey: pick('deepseekKey', 'DEEPSEEK_API_KEY', ''),
    baseUrl: pick('deepseekBaseUrl', 'DEEPSEEK_BASE_URL', 'https://api.deepseek.com'),
    model: 'deepseek-v4-pro',
    timeout: 28000
  },

  /* 视觉模型（识别老师发的图片/截图里的表格，例如教务发的「晨讲表」）。
   * 默认走通义千问 VL（OpenAI 兼容接口），和 DeepSeek 完全独立、互不影响：
   *   DeepSeek 继续负责文字理解/分析，视觉模型只在「看图识字」这一个场景被调用。
   * 留空时：发图片功能不可用，粘贴 Excel 内容/文字照常。 */
  vision: {
    apiKey: pick('visionKey', 'VISION_API_KEY', ''),
    baseUrl: pick('visionBaseUrl', 'VISION_BASE_URL', 'https://dashscope.aliyuncs.com/compatible-mode/v1'),
    model: pick('visionModel', 'VISION_MODEL', 'qwen3-vl-plus'),
    timeout: 30000
  },

  /* 等识别结果最多等多久（毫秒）。实测 1 分钟音频 3 秒左右回来 */
  maxWait: 75000
};
