  /* ==================== 粘贴识别弹层 ==================== */
  function renderPasteModal(d) {
    var root = document.getElementById('modalRoot');
    if (!S.pasteOpen) { root.innerHTML = ''; return; }
    var r = S.pasteResult;
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="pmodal">';
    var isWkMode = S.pasteMode === 'weekly';
    h += '<div class="pm-head"><b>粘贴识别 · ' + (isWkMode ? '周次评 9 项' : '信息表 20 字段') + '</b>' +
         '<span class="muted small">整段粘学生发来的原文，自动对号入座</span>' +
         '<span class="sp"></span><button class="x" data-closepaste="1">×</button></div>';

    h += '<div class="pm-body">';
    h += '<div class="pm-left">';
    h += '<textarea id="pasteInput" placeholder="把微信原文整段粘进来…&#10;&#10;支持 1.学校：xxx 这种带序号的写法&#10;也支持「学校 武汉大学」空格分隔&#10;标签和值分两行也认">' + esc(S.pasteText) + '</textarea>';
    h += '<div class="pm-lbar"><button class="pm-do" data-dorec="1"' + (S.pasteText.trim() ? '' : ' disabled') + '>识别</button>' +
         '<span class="pm-count" id="pmCount">已粘贴 ' + S.pasteText.length + ' 字</span></div>';
    h += '</div>';

    h += '<div class="pm-right">';
    if (!r) {
      h += '<div class="pm-empty">左边粘好原文，点「识别」<br>结果按三色分级：<br>' +
           '<span style="color:var(--ok)">● 绿色 已识别</span> · ' +
           '<span style="color:var(--warn)">● 黄色 请确认</span> · ' +
           '<span style="color:#b6bdc9">● 灰色 请核对</span></div>';
    } else {
      h += '<div class="pm-stats"><b>命中 ' + r.stats.hit + ' / ' + r.stats.total + '</b>' +
           '<span>绿 ' + r.stats.high + '</span><span>黄 ' + r.stats.medium + '</span><span>灰 ' + r.stats.low + '</span>' +
           '<span class="lg">未识别 ' + r.unmatched.length + ' 行</span></div>';
      /* 全都有值时明确告诉她要做什么，否则"确认写入"点了没反应会困惑 */
      var allHas = r.items.length > 0 && r.items.every(function (it) {
        var cv = d.profile[it.key];
        return cv !== undefined && cv !== null && String(cv).trim() !== '';
      });
      if (allHas && !S.pasteOverwrite && !isWkMode) {
        h += '<div class="pm-tip">这 ' + r.items.length + ' 个字段都已经有内容了，所以默认一个都没勾。' +
             '要用识别结果覆盖，勾选底部「覆盖已有内容」。</div>';
      }
      r.items.forEach(function (it) {
        var cur = d.profile[it.key];
        var has = cur !== undefined && cur !== null && String(cur).trim() !== '';
        var on = !!S.pasteChecked[it.key];
        h += '<label class="pm-item ' + it.confidence + (on ? '' : ' off') + '">' +
             '<input type="checkbox" data-pmcheck="' + it.key + '"' + (on ? ' checked' : '') + '>' +
             '<span class="pm-dot"></span>' +
             '<span class="pm-name">' + esc(it.label) + (has ? '<span class="has">已有</span>' : '') + '</span>' +
             '<span class="pm-val" title="' + esc(it.value) + '">' + esc(it.value) + '</span>' +
             '<span class="pm-tag">' + (it.confidence === 'high' ? '已识别' : it.confidence === 'medium' ? '请确认' : '请核对') + '</span>' +
             '</label>';
      });
      if (r.unmatched.length) {
        h += '<div class="pm-un"><div class="pm-un-h">未识别内容 · 已随原文留档，不丢字</div>' +
             '<div class="pm-un-b">' + r.unmatched.map(function (u) { return esc(u); }).join('\n') + '</div></div>';
      }
    }
    h += '</div></div>';

    h += '<div class="pm-foot">' +
         '<label><input type="checkbox" data-pmover="1"' + (S.pasteOverwrite ? ' checked' : '') + '> 覆盖已有内容</label>' +
         '<span class="note">默认只写空白字段，已有值的跳过</span><span class="sp"></span>' +
         '<button class="btn-ghost" data-closepaste="1">取消</button>' +
         '<button class="btn-primary" data-applyrec="1"' + (r ? '' : ' disabled style="opacity:.4"') + '>确认写入</button>' +
         '</div>';
    h += '</div></div>';
    root.innerHTML = h;
  }

  /* ==================== 升学情况 ==================== */
  /* 全班升学总览：学期汇总 + 每班一张卡；点卡片进班级升学详情（#/class/:id） */
  /* 重渲染前把三个文本框收回 draft，否则点一下星号就把刚写的字冲掉 */
