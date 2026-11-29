  /* ---------- 课堂展示的评分表 ----------
   * 不写死在页面里：老师以后换了正式的表，只改这份配置（或页面里改），
   * 页面渲染、展示墙、周报、阶段报告全从这儿读，代码不用动。
   * 维度用 key 做数据键，加维度 = 加一项，老记录缺的维度显示「—」。 */
  function defaultRubric() {
    return {
      id: 'rubric_default',
      name: '课堂展示评分表',
      dims: [
        { key: 'pron', name: '发音', max: 5 },
        { key: 'flu', name: '流利度', max: 5 },
        { key: 'voc', name: '词汇', max: 5 },
        { key: 'gra', name: '语法', max: 5 },
        { key: 'int', name: '互动', max: 5 }
      ],
      /* 等级映射：min~max 总分 → 等级名 */
      levelMap: [
        { min: 0, max: 9, level: 'Pre-A1' },
        { min: 10, max: 13, level: 'A1' },
        { min: 14, max: 17, level: 'A2' },
        { min: 18, max: 21, level: 'B1' },
        { min: 22, max: 25, level: 'B2' }
      ],
      /* 文字字段：优点 / 待改进 / 寄语 */
      textFields: [
        { key: 'good', name: '优点' },
        { key: 'improve', name: '待改进' },
        { key: 'comment', name: '寄语' }
      ]
    };
  }

  /* ---------- 提醒 / 周报的判定阈值 ----------
   * 都放设置里，老师能改，不埋在代码里。 */
  function defaultAttention() {
    return {
      hwRateMin: 60,        /* 本周作业完成率低于 60% 算欠交 */
      hwMinDays: 2,         /* 本周已录天数不足 2 天不判定（防止周一误判全员） */
      statusStaleDays: 30,  /* 升学状态超过 30 天没变 → 停滞 */
      profileStaleDays: 14, /* 非已报名学生信息超过 2 周没变化 → 提醒 */
      classSoonMin: 1440    /* 距上课 24 小时内提醒（提前 1 天） */
    };
  }

  /* 按扩展名猜文件类型，只用来挑图标；猜错不影响任何功能 */
  function fileKind(name) {
    var m = /\.([a-z0-9]+)\s*$/i.exec(String(name || ''));
    var ext = m ? m[1].toLowerCase() : '';
    if (/^(ppt|pptx|key|pps)$/.test(ext)) return 'ppt';
    if (ext === 'pdf') return 'pdf';
    if (/^(mp3|wav|m4a|aac|ogg|flac|wma)$/.test(ext)) return 'audio';
    if (/^(mp4|mov|webm|mkv|avi|m4v)$/.test(ext)) return 'video';
    if (/^(jpg|jpeg|png|gif|webp|svg|bmp)$/.test(ext)) return 'image';
    if (/^(doc|docx|txt|md|xls|xlsx|csv)$/.test(ext)) return 'doc';
    return 'other';
  }
