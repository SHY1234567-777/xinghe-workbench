  /* ============================================================
   * 升学待办 · 照片（2026-11-28）
   *
   * 硬规则：照片字节绝不进主数据。
   *   整份工作台是 workbench_data 里的一行 JSON，100 人 × 20 任务 ×
   *   200KB base64 ≈ 400MB —— 云端存不下，手机拉一次就卡死。
   *
   * 所以：压缩 → 直传云存储 users/{uid}/todo/... → 主库里只留路径 + 哈希。
   * 路径落在用户私有域，老师之间天然隔离，不用另配权限。
   *
   * 传不上去不许假装成功：先试两次，还不行就进本地队列，
   * 页面上明说「N 张待上传」，联网后自动补。
   * ============================================================ */

  var TODO_BUCKET = 'runtime';
  var TODO_PHOTO_MAX = 1600;   /* 长边 1600 够看清截图上的字，单张 150–250KB */
  var TODO_THUMB_MAX = 320;
  var TODO_QUEUE_DB = 'todoPhotoQueue';

  function todoStorage() {
    if (!initCloud() || !cloud || !cloud.storage) return null;
    try { return cloud.storage.from(TODO_BUCKET); } catch (e) { return null; }
  }

  /* ---------- 哈希 ----------
   * 用途只有一个：抓「一张截图交三个任务」。
   * https 下用 SHA-256；http 局域网没有 crypto.subtle，退化成抽样指纹，
   * 查重够用（不是密码学用途）。 */
  async function todoShaOfBlob(blob) {
    try {
      var buf = await blob.arrayBuffer();
      if (global.crypto && global.crypto.subtle && global.crypto.subtle.digest) {
        var h = await global.crypto.subtle.digest('SHA-256', buf);
        return Array.prototype.map.call(new Uint8Array(h), function (b) {
          return ('0' + b.toString(16)).slice(-2);
        }).join('').slice(0, 32);
      }
      var u8 = new Uint8Array(buf);
      var acc = u8.length;
      for (var i = 0; i < u8.length; i += Math.max(1, Math.floor(u8.length / 64))) {
        acc = (acc * 31 + u8[i]) >>> 0;
      }
      return 'f' + acc.toString(16) + '_' + u8.length.toString(16);
    } catch (e) {
      return 'x' + Date.now().toString(16) + Math.random().toString(16).slice(2, 10);
    }
  }

  /* ---------- 压缩 ---------- */
  function todoCompress(file, maxEdge) {
    return new Promise(function (resolve) {
      var m = maxEdge || TODO_PHOTO_MAX;
      var url = null;
      try { url = URL.createObjectURL(file); } catch (e) { resolve({ ok: false, error: '这张图打不开' }); return; }
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth, h = img.naturalHeight;
          if (!w || !h) { URL.revokeObjectURL(url); resolve({ ok: false, error: '这张图是空的' }); return; }
          if (Math.max(w, h) > m) {
            var k = m / Math.max(w, h);
            w = Math.round(w * k); h = Math.round(h * k);
          }
          var cv = document.createElement('canvas');
          cv.width = w; cv.height = h;
          var ctx = cv.getContext('2d');
          ctx.fillStyle = '#fff';          /* 透明 PNG 转 JPEG 会变黑，先铺白 */
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          cv.toBlob(function (blob) {
            URL.revokeObjectURL(url);
            if (!blob) { resolve({ ok: false, error: '压缩失败' }); return; }
            todoShaOfBlob(blob).then(function (sha) {
              resolve({ ok: true, blob: blob, w: w, h: h, sha: sha, size: blob.size });
            });
          }, 'image/jpeg', 0.82);
        } catch (e) {
          try { URL.revokeObjectURL(url); } catch (e2) {}
          resolve({ ok: false, error: '处理图片出错' });
        }
      };
      img.onerror = function () {
        try { URL.revokeObjectURL(url); } catch (e) {}
        resolve({ ok: false, error: '这张图读不出来，换一张试试' });
      };
      img.src = url;
    });
  }

  /* 缩略图：列表里用小图，别让浏览器去解 1600px 的原图 */
  function todoThumbOf(blob) {
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth, h = img.naturalHeight;
        var k = TODO_THUMB_MAX / Math.max(w, h);
        if (k > 1) k = 1;
        var cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(w * k));
        cv.height = Math.max(1, Math.round(h * k));
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        cv.toBlob(function (b) { URL.revokeObjectURL(url); resolve(b || blob); }, 'image/jpeg', 0.72);
      };
      img.onerror = function () { URL.revokeObjectURL(url); resolve(blob); };
      img.src = url;
    });
  }

  /* ---------- 上传 ---------- */
  async function todoUploadBlob(blob, path) {
    var bucket = todoStorage();
    if (!bucket) return { ok: false, error: '云存储没接上，检查网络' };
    try {
      var res = await bucket.upload(path, blob, { contentType: 'image/jpeg', upsert: true, cacheControl: '3600' });
      if (res && res.error) return { ok: false, error: res.error.message || '上传失败' };
      return { ok: true, path: path };
    } catch (e) {
      return { ok: false, error: (e && e.message) || '上传出错' };
    }
  }

  /* 上传一张原图 + 一张缩略图，返回可存进主库的引用 */
  async function todoUploadPhoto(file, ctx) {
    var c = ctx || {};
    var uid = c.uid || '';
    if (!uid) return { ok: false, error: '登录状态失效，刷新页面再试' };
    var zip = await todoCompress(file, TODO_PHOTO_MAX);
    if (!zip.ok) return zip;
    var thumb = await todoThumbOf(zip.blob);
    var stamp = Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    var base = 'users/' + uid + '/todo/' + (c.classId || 'c') + '/' + (c.studentId || 's') + '/' + stamp;
    var mainPath = base + '.jpg';
    var thumbPath = base + '_t.jpg';

    var r1 = await todoUploadBlob(zip.blob, mainPath);
    if (!r1.ok) return { ok: false, error: r1.error, zip: zip, mainPath: mainPath, thumb: thumb, thumbPath: thumbPath };
    /* 缩略图传不上不影响主图，列表回退到主图即可 */
    var r2 = await todoUploadBlob(thumb, thumbPath);

    return {
      ok: true,
      photo: {
        path: mainPath,
        thumb: r2.ok ? thumbPath : '',
        w: zip.w, h: zip.h, sha: zip.sha,
        size: zip.size || 0, at: Date.now()
      }
    };
  }

  /* ---------- 读图：时效链接 ---------- */
  var todoUrlCache = {};
  async function todoPhotoUrl(path, thumb) {
    var p = String(path || '');
    if (!p) return '';
    var key = p;
    var hit = todoUrlCache[key];
    if (hit && hit.exp > Date.now() + 60000) return hit.url;
    var bucket = todoStorage();
    if (!bucket) return '';
    try {
      var res = await bucket.createSignedUrl(p, 600);
      var url = (res && (res.signedUrl || (res.data && res.data.signedUrl))) || '';
      if (url) todoUrlCache[key] = { url: url, exp: Date.now() + 540000 };
      return url;
    } catch (e) {
      return '';
    }
  }

  /* 批量取签名链接：矩阵里几十张缩略图，一个格子发一次请求会卡死。
   * 走 createSignedUrls 一次拿一批（每批 40 个），带本地缓存。 */
  async function todoPhotoUrls(paths) {
    var out = {};
    var need = [];
    var now = Date.now();
    (paths || []).forEach(function (p) {
      var k = String(p || '');
      if (!k) return;
      var c = todoUrlCache[k];
      if (c && c.exp > now + 60000) out[k] = c.url;
      else need.push(k);
    });
    if (!need.length) return out;
    var bucket = todoStorage();
    if (!bucket) return out;
    for (var i = 0; i < need.length; i += 40) {
      var chunk = need.slice(i, i + 40);
      try {
        var res = await bucket.createSignedUrls(chunk, 600);
        var arr = res && (res.data || res);
        if (Array.isArray(arr)) {
          arr.forEach(function (x) {
            if (!x) return;
            var k = x.path || x.Path;
            var u = x.signedUrl || x.signedURL || x.url;
            if (k && u) {
              out[k] = u;
              todoUrlCache[k] = { url: u, exp: Date.now() + 540000 };
            }
          });
        }
      } catch (e) { /* 一批失败不影响别的 */ }
    }
    return out;
  }

  /* ---------- 离线队列 ----------
   * 老师在学校信号差是常态。传不上去的先进 IndexedDB，页面显示待上传数，
   * 下次进页面 / 网络恢复时自动补。不占主库体积（只存队列键，不存图）。 */
  function todoQueueOpen() {
    return new Promise(function (resolve) {
      if (!global.indexedDB) { resolve(null); return; }
      try {
        var req = global.indexedDB.open(TODO_QUEUE_DB, 1);
        req.onupgradeneeded = function (e) {
          var d = e.target.result;
          if (!d.objectStoreNames.contains('items')) d.createObjectStore('items', { keyPath: 'key' });
        };
        req.onsuccess = function (e) { resolve(e.target.result); };
        req.onerror = function () { resolve(null); };
      } catch (e) { resolve(null); }
    });
  }

  async function todoQueuePut(item) {
    var d = await todoQueueOpen();
    if (!d) return false;
    return new Promise(function (resolve) {
      try {
        var tx = d.transaction('items', 'readwrite');
        tx.objectStore('items').put(item);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
      } catch (e) { resolve(false); }
    });
  }

  async function todoQueueAll() {
    var d = await todoQueueOpen();
    if (!d) return [];
    return new Promise(function (resolve) {
      try {
        var tx = d.transaction('items', 'readonly');
        var r = tx.objectStore('items').getAll();
        r.onsuccess = function () { resolve(r.result || []); };
        r.onerror = function () { resolve([]); };
      } catch (e) { resolve([]); }
    });
  }

  async function todoQueueDel(key) {
    var d = await todoQueueOpen();
    if (!d) return false;
    return new Promise(function (resolve) {
      try {
        var tx = d.transaction('items', 'readwrite');
        tx.objectStore('items').delete(key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
      } catch (e) { resolve(false); }
    });
  }

  async function todoQueueCount() {
    var all = await todoQueueAll();
    return all.length;
  }

  /* 补传：把队列里属于当前 uid 的都试一遍。
   * 成功一条就从记录里的 pending 换成真实路径。 */
  async function todoFlushQueue(onOne) {
    var all = await todoQueueAll();
    if (!all.length) return { ok: true, sent: 0, left: 0 };
    var sent = 0;
    for (var i = 0; i < all.length; i++) {
      var it = all[i];
      var r1 = await todoUploadBlob(it.blob, it.mainPath);
      if (!r1.ok) continue;
      var thumbOk = false;
      if (it.thumb) {
        thumbOk = (await todoUploadBlob(it.thumb, it.thumbPath)).ok;
      }
      /* 找到那条挂着的记录，把 pending 项换成真路径 */
      var rec = (db.todoLog || []).filter(function (x) { return x.id === it.recordId; })[0];
      if (rec && Array.isArray(rec.photos)) {
        rec.photos.forEach(function (p) {
          if (p && p.qkey === it.key) {
            delete p.pending;
            delete p.qkey;
            p.path = it.mainPath;
            p.thumb = thumbOk ? it.thumbPath : '';
          }
        });
        rec.updated_at = Date.now();
      }
      await todoQueueDel(it.key);
      sent += 1;
      if (onOne) { try { onOne(it); } catch (e) {} }
    }
    if (sent) save();
    return { ok: true, sent: sent, left: all.length - sent };
  }
