/* 本地数据通道（替代 WorkBuddy 云 SDK）
 *
 * 为什么有这一层：云端托管已经停服（凭据被吊销），老师的数据改存在我们自己的后端。
 * 上层代码（10-cloud.js、12-api.js）照旧按云 SDK 的形状调用，由这里翻译成自己的 HTTP 接口：
 *
 *   cloud.auth.getSession()              → GET  /api/session
 *   from('workbench_data').select(...)   → GET  /api/data
 *   from('workbench_data').update/insert → PUT  /api/data
 *   from('form_publish' 等).xxx()        → POST /api/db
 *
 * 好处：4100 行的 12-api.js 一行不用改，出问题时删掉这个文件就退回云 SDK。
 */
(function (global) {
  'use strict';

  var WORKBENCH = 'workbench_data';

  /* 刚拉下来的那份数据的序列化结果。用来挡掉「拉下来 → normalize → save() 又推回去」
   * 的死循环：内容没变就不发请求，否则每开一次页面都白写 340KB。 */
  var lastSynced = '';

  /* 最近一次 GET 到的服务端版本号（updated_at）。PUT 时带上它做乐观锁：
   * 服务端校验版本一致才写，不一致返回 409 + conflict，防止两台设备互相覆盖。 */
  var lastRemoteAt = '';

  function request(method, url, body) {
    var opts = { method: method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(url, opts).then(function (r) {
      return r.text().then(function (text) {
        var json = null;
        try { json = JSON.parse(text); } catch (e) { /* 非 JSON 也往下走 */ }
        if (!r.ok) {
          var err = new Error((json && (json.message || json.error)) || ('请求失败 ' + r.status));
          err.status = r.status;
          throw err;
        }
        return json || {};
      });
    });
  }

  function session() {
    return request('GET', '/api/session').then(function (j) {
      if (!j || !j.user) return null;
      return j.user;
    }).catch(function () { return null; });
  }

  /* 比较「内容有没有变」时把 meta 摘掉：meta.localAt 每次 save() 都会刷新，
   * 带着它比，任何一次打开页面都会被判定成「有改动」，白写 220KB。 */
  function stable(payload) {
    try {
      var copy = {};
      for (var k in payload) {
        if (k !== 'meta') copy[k] = payload[k];
      }
      return JSON.stringify(copy);
    } catch (e) {
      return '';
    }
  }

  /* ---- 查询构造器：只实现项目里真正用到的那几个方法 ---- */
  function builder(table) {
    var q = { table: table, op: 'select', filters: [], values: null, columns: null, single: false, limit: 0, orders: [] };

    /* 排序：后端查询接口只吃 filters/limit，没有 order 参数，所以在拿到 rows 之后本地排。
     * 这个方法必须存在 —— 缺了它 from().eq().order() 会在取数前抛 TypeError，
     * 被 async 调用方吞成 unhandled rejection，界面上就是「点按钮没反应」
     * （2026-12-05 学生交接弹层打不开就是这个原因）。 */
    function sortRows(rows) {
      if (!q.orders.length || !rows || rows.length < 2) return rows;
      var out = rows.slice();
      out.sort(function (a, b) {
        for (var i = 0; i < q.orders.length; i++) {
          var col = q.orders[i][0], asc = q.orders[i][1];
          var av = a ? a[col] : null, bv = b ? b[col] : null;
          var cmp;
          if (av === null || av === undefined) cmp = (bv === null || bv === undefined) ? 0 : -1;
          else if (bv === null || bv === undefined) cmp = 1;
          else if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv;
          else cmp = String(av).localeCompare(String(bv), 'zh-Hans-CN');
          if (cmp) return asc ? cmp : -cmp;
        }
        return 0;
      });
      return out;
    }

    function wantsPayload() {
      return !q.columns || q.columns.indexOf('*') >= 0 || q.columns.indexOf('payload') >= 0;
    }

    function run() {
      if (table === WORKBENCH) {
        if (q.op === 'select') {
          return request('GET', '/api/data').then(function (j) {
            if (!j.payload) return { data: null, error: null };
            lastSynced = stable(j.payload);
            lastRemoteAt = j.updated_at || '';
            if (wantsPayload()) return { data: { payload: j.payload, updated_at: j.updated_at }, error: null };
            return { data: { id: 'me', updated_at: j.updated_at }, error: null };
          }).catch(function (e) { return { data: null, error: { message: e.message } }; });
        }
        var body = (q.values && q.values.payload) || null;
        if (!body) return Promise.resolve({ data: null, error: { message: '没有要保存的数据' } });
        var dump = stable(body);
        if (dump && dump === lastSynced) {
          return Promise.resolve({ data: [{ updated_at: new Date().toISOString() }], error: null });
        }
        return request('PUT', '/api/data', { payload: body, expected_updated_at: lastRemoteAt }).then(function (j) {
          if (!j.ok) return { data: null, error: { message: j.error || '保存失败' } };
          lastRemoteAt = j.updated_at || '';
          return { data: [{ updated_at: j.updated_at }], error: null };
        }).catch(function (e) { return { data: null, error: { message: e.message } }; });
      }

      var payload = { op: q.op === 'insert' ? 'upsert' : q.op, table: table, filters: q.filters, values: q.values, limit: q.limit };

      /* 学生填问卷：这个流程没有天关账号，走匿名接口。
       * 只放行「按 id 读一份问卷」和「交一份答案」，其他照样要登录。 */
      if (table === 'form_publish' && q.op === 'select') {
        var fid = '';
        for (var i = 0; i < q.filters.length; i++) {
          if (q.filters[i][0] === 'id') fid = String(q.filters[i][1]);
        }
        return request('GET', '/api/public/form/' + encodeURIComponent(fid)).then(function (j) {
          if (!j.ok) return { data: null, error: { message: j.error || '问卷打不开' } };
          return { data: q.single ? j.data : [j.data], error: null };
        }).catch(function (e) { return { data: null, error: { message: e.message } }; });
      }

      if (table === 'form_submissions' && (q.op === 'insert' || q.op === 'upsert')) {
        return request('POST', '/api/public/submissions', q.values).then(function (j) {
          if (!j.ok) return { data: null, error: { message: j.error || '提交没成功' } };
          return { data: [q.values], error: null };
        }).catch(function (e) { return { data: null, error: { message: e.message } }; });
      }

      return request('POST', '/api/db', payload).then(function (j) {
        if (!j.ok) return { data: null, error: { message: j.error || '操作失败' } };
        var rows = sortRows(j.data || []);
        if (q.op === 'select') return { data: q.single ? (rows[0] || null) : rows, error: null };
        if (q.single) return { data: rows[0] || null, error: null };
        return { data: rows, error: null };
      }).catch(function (e) { return { data: null, error: { message: e.message } }; });
    }

    var api = {
      select: function (cols) {
        if (cols) q.columns = String(cols).split(',').map(function (s) { return s.trim(); });
        return api;
      },
      insert: function (values) { q.op = 'insert'; q.values = values; return api; },
      upsert: function (values) { q.op = 'upsert'; q.values = values; q.single = true; return api; },
      update: function (values) { q.op = 'update'; q.values = values; return api; },
      delete: function () { q.op = 'delete'; return api; },
      eq: function (col, val) { q.filters.push([col, val]); return api; },
      order: function (col, opts) {
        q.orders.push([String(col), !(opts && opts.ascending === false)]);
        return api;
      },
      limit: function (n) { q.limit = n; return api; },
      maybeSingle: function () { q.single = true; return run(); },
      then: function (onOk, onErr) { return run().then(onOk, onErr); }
    };
    return api;
  }

  var api = {
    auth: {
      getSession: function () {
        return session().then(function (u) {
          if (!u) return { data: null, error: null };
          return { data: { user: { id: u.sub, name: u.name || '', phone: u.cloud_phone || '' } }, error: null };
        });
      },
      signInWithPassword: function () {
        return session().then(function (u) {
          if (!u) return { data: null, error: { message: '登录已失效，请刷新页面重新用天关登录' } };
          return { data: { user: { id: u.sub, name: u.name || '' } }, error: null };
        });
      },
      signInWithOAuth: function () {
        return Promise.resolve({ data: null, error: { message: '这个站已经改成天关登录，不需要再跳转' } });
      },
      sendOtp: function () {
        return Promise.resolve({ data: null, error: { message: '已启用天关统一登录，不需要验证码。刷新页面即可。' } });
      },
      verifyOtp: function () {
        return Promise.resolve({ data: null, error: { message: '已启用天关统一登录，不需要验证码。刷新页面即可。' } });
      },
      handleWorkBuddyCallback: function () { return Promise.resolve({ data: null, error: null }); },
      handleWechatWebCallback: function () { return Promise.resolve({ data: null, error: null }); },
      signOut: function () {
        setTimeout(function () { global.location.href = '/auth/logout'; }, 50);
        return Promise.resolve({ error: null });
      }
    },
    database: { from: builder }
  };

  global.LocalCloud = {
    create: function () { return api; }
  };
})(window);
