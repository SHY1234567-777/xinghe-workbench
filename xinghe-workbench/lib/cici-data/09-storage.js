  /* ================= 存取 ================= */
  var db = null;
  var lastSaveOk = true;      /* 存不进去（隐私模式 / 配额满）时置 false */
  var lastSaveError = '';

  function load() {
    try {
      var raw = global.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.version === SCHEMA_VERSION) return parsed;
      }
    } catch (e) { /* 数据损坏就重建 */ }
    return null;
  }
