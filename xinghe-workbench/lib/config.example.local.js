/* 密钥模板 —— 需要录音转写 / AI 精修时，把本文件复制成 config.local.js 再填
 *
 * 两个都留空也能用：录音按钮会提示没配密钥，手动打字录入完全正常。
 *
 * 填法：
 *   1. 把本文件复制一份，改名为 config.local.js（同一目录 lib/ 下）
 *   2. 把引号里的空字符串换成你自己的密钥
 *   3. 保存，重启「启动工作台.bat」
 */
'use strict';

module.exports = {
  /* 腾讯云语音识别（录音转文字）
   * 申请：腾讯云控制台 → 访问管理 CAM → API 密钥管理 → 新建密钥
   * 还要在该账号开通「语音识别 ASR」服务（有每月免费额度）
   * 格式：secretId 形如 AKIDxxxxxxxx，secretKey 是 32 位随机串 */
  asrSecretId: '',
  asrSecretKey: '',
  region: 'ap-shanghai',

  /* 调用口令：随便写一串英文数字，前后端会自动对上，不用管 */
  token: 'cici-local-dev',

  /* DeepSeek（课堂展示的 AI 精修、周自评识别）
   * 申请：platform.deepseek.com → 注册 → 充值 → API Keys → 新建
   * 格式：sk-xxxxxxxxxxxxxxxx
   * 留空时：AI 精修不可用，系统自动退回「规则判档」，照样能打分 */
  deepseekKey: '',

  /* 视觉模型（识别老师发的图片/截图里的表格，比如教务发的「晨讲表」）
   * 默认用通义千问 VL，申请：阿里云百炼 bailian.console.aliyun.com → API-KEY
   * 格式：sk-xxxxxxxxxxxxxxxx
   * 和 DeepSeek 完全独立，不冲突；留空时「发图片」不可用，粘贴文字照常 */
  visionKey: ''
};
