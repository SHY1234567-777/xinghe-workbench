  /* 弹层容器 modalRoot 是 15 个弹层共用的。以前这里写的是无条件
   * root.innerHTML = ''，只要「粘贴识别 / 晨讲表」没开着，就会把同一帧里
   * 其它弹层刚画进去的内容全抹掉 —— 表现就是老师点「设置与数据」「交接学生」
   * 「新建班级」这类按钮，弹层一闪都没有，控制台还没报错（2026-12-07 事故）。
   * 统一改成：只有在所有弹层都关着的时候才清空。 */
  function clearModalIfAllClosed() {
    var root = document.getElementById('modalRoot');
    if (root && typeof anyModalOpen === 'function' && !anyModalOpen()) root.innerHTML = '';
  }

  /* ==================== 粘贴识别弹层 ==================== */
  function renderPasteModal(d) {
    var root = document.getElementById('modalRoot');
    if (!S.pasteOpen) { clearModalIfAllClosed(); return; }
    var r = S.pasteResult;
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="pmodal">';
    var isWkMode = S.pasteMode === 'weekly';
    h += '<div class="pm-head"><b>粘贴识别 · ' + (isWkMode ? '周自评 9 项' : '信息表 20 字段') + '</b>' +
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

  /* ==================== 晨讲表导入弹层 ====================
   * 教务发的晨讲表（Excel 复制 / 截图 OCR），粘贴后按「姓名+学校/专业」双重校验对应学生，
   * 预览里绿色=匹配、黄色=仅姓名对、灰色=对不上，确认后批量写「晨讲」字段。 */
  function renderChengjiangModal() {
    var root = document.getElementById('modalRoot');
    if (!S.cjOpen) { clearModalIfAllClosed(); return; }
    var r = S.cjResult;
    var h = '';
    h += '<div class="pmask" data-mask="1"><div class="pmodal">';
    h += '<div class="pm-head"><b>导入晨讲表</b>' +
         '<span class="muted small">把教务发的晨讲表整段粘进来（从 Excel 复制，或图片已识别出的文字）</span>' +
         '<span class="sp"></span><button class="x" data-cjclose="1">×</button></div>';
    h += '<div class="pm-body"><div class="pm-left">';
    h += '<textarea id="cjInput" placeholder="每行一个学生，格式：&#10;姓名  学校  专业  晨讲讲师名&#10;&#10;例如：&#10;章靖纯  中国地质大学（武汉）  人工智能  千仪&#10;王柏鸿  武汉理工大学  机械车辆  子艳&#10;&#10;表头（序号/姓名/学校…）会自动跳过">' + esc(S.cjText) + '</textarea>';
    h += '<div class="pm-lbar"><button class="pm-do" data-cjdo="1"' + (S.cjText.trim() ? '' : ' disabled') + '>识别</button>' +
         '<span class="pm-count" id="cjCount">已粘贴 ' + S.cjText.length + ' 字</span></div>';
    h += '</div><div class="pm-right">';
    if (!r) {
      h += '<div class="pm-empty">粘好表格，点「识别」<br>会按 <b>姓名 + 学校/专业</b> 对应到学生：<br>' +
           '<span style="color:var(--ok)">● 绿色 已对应</span> · ' +
           '<span style="color:var(--warn)">● 黄色 仅姓名对</span> · ' +
           '<span style="color:#b6bdc9">● 灰色 对不上</span></div>';
    } else {
      var matched = r.rows.filter(function (x) { return x.confidence !== 'none'; }).length;
      h += '<div class="pm-stats"><b>' + matched + ' / ' + r.total + ' 人对应上</b>' +
           '<span>对不上 ' + (r.total - matched) + ' 人</span></div>';
      r.rows.forEach(function (row) {
        var on = !!S.cjChecked[row.name];
        var hasVal = row.chenjiang && String(row.chenjiang).trim();
        h += '<label class="pm-item ' + row.confidence + (on ? '' : ' off') + '">' +
             '<input type="checkbox" data-cjcheck="' + esc(row.name) + '"' + (on ? ' checked' : '') + '>' +
             '<span class="pm-dot"></span>' +
             '<span class="pm-name">' + esc(row.name) + (row.note ? '<span class="has">' + esc(row.note) + '</span>' : '') + '</span>' +
             '<span class="pm-val" title="' + esc(row.chenjiang) + '">' + (hasVal ? esc(row.chenjiang) : '<span class="muted">（晨讲列空）</span>') + '</span>' +
             '<span class="pm-tag">' + (row.confidence === 'exact' ? '已对应' : row.confidence === 'name' ? '仅姓名对' : '对不上') + '</span>' +
             '</label>';
      });
      if (!matched) {
        h += '<div class="pm-tip">一个都没对应上。检查一下姓名是不是和系统里完全一致（比如「武汉理工」和「武汉理工大学」），或先在「添加学生」里把人建好。</div>';
      }
    }
    h += '</div></div>';
    h += '<div class="pm-foot">' +
         '<span class="note">写入的是「晨讲」字段，已有的会覆盖成新值</span><span class="sp"></span>' +
         '<button class="btn-ghost" data-cjclose="1">取消</button>' +
         '<button class="btn-primary" data-cjapply="1"' + (r && matched ? '' : ' disabled style="opacity:.4"') + '>确认写入</button>' +
         '</div>';
    h += '</div></div>';
    root.innerHTML = h;
    /* 文本框实时回写 S.cjText + 联动识别按钮，避免重渲染丢字 */
    var ci = document.getElementById('cjInput');
    if (ci) {
      ci.addEventListener('input', function (e) {
        S.cjText = e.target.value;
        var c = document.getElementById('cjCount');
        if (c) c.textContent = '已粘贴 ' + S.cjText.length + ' 字';
        var btn = document.querySelector('[data-cjdo]');
        if (btn) btn.disabled = !S.cjText.trim();
      });
    }
  }

