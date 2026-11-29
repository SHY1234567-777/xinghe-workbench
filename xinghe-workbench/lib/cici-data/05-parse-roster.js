  /* ================= 批量加学生：名单解析 =================
   * 老师粘的东西有两种：
   *   ① 纯名单，一行可能两三个人名（从接龙表里挑出来的）
   *        曲措 心茹
   *        建豪  唐博
   *   ② 姓名 + 英文名
   *        张欣怡 Echo
   *   不能一律按「第 1 个是姓名、第 2 个是英文名」切——那样 ① 会把心茹当曲措的英文名。
   * 规则：**纯中文相邻算两个人；只有拉丁字母才当成前面那个中文名的英文名。 */
  function isPureCn(tk) { return /^[\u4e00-\u9fa5·]+$/.test(tk); }
  function isPureLatin(tk) { return /^[A-Za-z][A-Za-z .'\-]*$/.test(tk); }

  function parseStudentLine(line) {
    var tokens = String(line || '').split(/[\s\u3000,，、/|]+/).filter(Boolean);
    if (!tokens.length) return [];
    var out = [], pending = null;

    function flush() { if (pending) { out.push({ name: pending, enName: '' }); pending = null; } }

    tokens.forEach(function (tk) {
      /* 中英连写：张欣怡Echo */
      var mixed = tk.match(/^([\u4e00-\u9fa5·]{2,6})([A-Za-z][A-Za-z .'\-]*)$/);
      if (mixed) { flush(); out.push({ name: mixed[1], enName: mixed[2].trim() }); return; }

      if (isPureCn(tk)) { flush(); pending = tk; return; }

      if (isPureLatin(tk)) {
        if (pending) { out.push({ name: pending, enName: tk }); pending = null; }
        /* 没有待配的中文名：单独一个英文名，先丢着当人名用 */
        else { out.push({ name: tk, enName: '' }); }
        return;
      }

      /* 其它（带数字、符号）：当人名收下 */
      flush(); out.push({ name: tk, enName: '' });
    });
    flush();
    return out;
  }

  /* 整段解析：能认出是接龙表就先走接龙表那套（去掉表情、任务行） */
  function parseStudentBatch(text) {
    var raw = String(text || '');
    if (/收到回复/.test(raw) || /\[[^\]\n]{1,10}\]/.test(raw)) {
      var parsed = parseHomeworkText(raw);
      if (parsed.entries.length >= 2) {
        var seen2 = {}, uniq2 = [], dups2 = {};
        parsed.entries.forEach(function (e) {
          if (seen2[e.name]) { dups2[e.name] = (dups2[e.name] || 1) + 1; return; }
          seen2[e.name] = 1;
          uniq2.push({ name: e.name, enName: '' });
        });
        return {
          rows: uniq2,
          fromTable: true,
          dups: dups2,
          rawCount: parsed.entries.length
        };
      }
    }
    var rows = [];
    raw.split(/\r?\n/).forEach(function (ln) {
      rows = rows.concat(parseStudentLine(ln));
    });
    /* 同名去重：同一份表里重复粘贴的只留一个，但要把重复的名字报出来，
     * 否则老师会以为漏了一个人（接龙表里真有两个同名学生的除外，那种只能自己拆） */
    var seen = {}, uniq = [], dups = {};
    rows.forEach(function (r) {
      var k = r.name;
      if (seen[k]) { dups[k] = (dups[k] || 1) + 1; return; }
      seen[k] = 1;
      uniq.push(r);
    });
    return { rows: uniq, fromTable: false, dups: dups, rawCount: rows.length };
  }
