/* 文件解析：把老师发来的文件（Excel/CSV/文本/Markdown/Word）读成纯文本。
 *
 * 为什么放后端而不是前端：前端是单文件构建，发布环境只放行带 sharecode 的根路径，
 * 外链 CDN 会被 403；把解析库塞进前端会让单文件暴涨。后端 Node 加依赖最干净。
 *
 * 输入是 base64（前端读文件后传），这里按扩展名分派：
 *   xlsx/xls → SheetJS 解析成制表符分隔的表格文字（一个 sheet 一张表）
 *   csv/txt/md → 直接按 UTF-8 文本读（GBK 兜底）
 *   docx       → 用 pizzip（项目已有）解 word/document.xml，抽 <w:t> 文本节点
 * 返回 { ok:true, text } 或 { ok:false, message }。
 */
'use strict';

const path = require('path');

/* 惰性 require xlsx：没装也不影响其它功能，只有解析 Excel 时才需要 */
let _xlsx = null;
function xlsx() {
  if (!_xlsx) {
    try { _xlsx = require('xlsx'); } catch (e) { _xlsx = null; }
  }
  return _xlsx;
}

/* 按扩展名归到四类 */
function classify(name) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (ext === 'xlsx' || ext === 'xls') return 'excel';
  if (ext === 'docx') return 'word';
  if (ext === 'csv' || ext === 'txt' || ext === 'md' || ext === 'markdown') return 'text';
  return '';
}

/* 把 Excel 的一个 sheet 转成制表符分隔的表格文字（每行一个学生/一条记录） */
function sheetToText(ws) {
  const range = (ws['!ref'] || 'A1').split(':');
  if (!range.length) return '';
  const lines = [];
  /* 用 sheet_to_json 拿二维数组，header:1 保留原始行列 */
  const rows = _xlsx.utils.sheet_to_json(ws, { header: 1, defval: '' });
  rows.forEach(function (row) {
    if (!Array.isArray(row)) return;
    const cells = row.map(function (c) {
      if (c === null || c === undefined) return '';
      /* 日期/数字转字符串，去掉多余的 .0 */
      return String(c).trim();
    });
    /* 整行空就跳过 */
    if (cells.every(function (c) { return c === ''; })) return;
    lines.push(cells.join('\t'));
  });
  return lines.join('\n');
}

function parseExcel(buf) {
  const XLSX = xlsx();
  if (!XLSX) return { ok: false, message: '服务器没装 Excel 解析库（xlsx），先 npm install xlsx' };
  try {
    const wb = XLSX.read(buf, { type: 'buffer' });
    const names = wb.SheetNames || [];
    if (!names.length) return { ok: false, message: 'Excel 里没有工作表' };
    /* 多 sheet 时都拼上，每个 sheet 前标个名字，别让老师以为丢数据 */
    const parts = names.map(function (n) {
      const t = sheetToText(wb.Sheets[n]);
      if (!t) return '';
      return names.length > 1 ? ('【工作表：' + n + '】\n' + t) : t;
    }).filter(Boolean);
    if (!parts.length) return { ok: false, message: 'Excel 里没有可读的内容' };
    return { ok: true, text: parts.join('\n\n') };
  } catch (e) {
    return { ok: false, message: '解析 Excel 失败：' + String((e && e.message) || e) };
  }
}

/* docx 本质是 zip，word/document.xml 里 <w:t> 是文本节点 */
function parseDocx(buf) {
  let PizZip;
  try { PizZip = require('pizzip'); } catch (e) {
    return { ok: false, message: '服务器没装 pizzip，没法解析 Word' };
  }
  try {
    const zip = new PizZip(buf);
    const doc = zip.file('word/document.xml');
    if (!doc) return { ok: false, message: 'Word 文件里找不到正文（可能不是标准 docx）' };
    const xml = doc.asText();
    /* 段落 <w:p ...> ... </w:p> 之间换行；先给段落起止点插换行符，再剥所有标签 */
    const text = xml
      .replace(/<\/w:p>/g, '\n')
      .replace(/<w:p\b[^>]*>/g, '')
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:br\b[^>]*\/>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!text) return { ok: false, message: 'Word 里没有可读的正文文字' };
    return { ok: true, text: text };
  } catch (e) {
    return { ok: false, message: '解析 Word 失败：' + String((e && e.message) || e) };
  }
}

/* 纯文本：优先 UTF-8，出现乱码再试 GBK（教务的表格常是 Windows 存的 GBK） */
function parseText(buf) {
  let text = buf.toString('utf8');
  /* 检测是否有大量替换字符 U+FFFD，说明不是 UTF-8，改用 GBK */
  const bad = (text.match(/\uFFFD/g) || []).length;
  if (bad > 2) {
    try {
      const { TextDecoder } = require('util');
      text = new TextDecoder('gbk').decode(buf);
    } catch (e) { /* 没有 gbk 解码器就保持 utf8 结果 */ }
  }
  if (!text.trim()) return { ok: false, message: '文件是空的' };
  return { ok: true, text: text.trim() };
}

/* 主入口：base64 → 按扩展名解析成文字 */
function parseFile(base64, filename) {
  const kind = classify(filename);
  if (!kind) {
    return { ok: false, message: '不支持这种文件。支持：Excel(.xlsx/.xls)、Word(.docx)、CSV、TXT、Markdown(.md)' };
  }
  let buf;
  try { buf = Buffer.from(String(base64 || '').replace(/^data:[^;]+;base64,/, ''), 'base64'); }
  catch (e) { return { ok: false, message: '文件内容读不出来' }; }
  if (!buf.length) return { ok: false, message: '文件是空的' };

  if (kind === 'excel') return parseExcel(buf);
  if (kind === 'word') return parseDocx(buf);
  return parseText(buf);
}

module.exports = { parseFile: parseFile, classify: classify };
