/* 2026-12-06 起：这个文件只做一件事 —— 把自己注销掉。
 *
 * 为什么：旧版 SW 拦截顶层导航 /，而服务器对未登录访问是 302 到天关（跨域）。
 * respondWith(fetch(req)) 拿到跨域重定向后导航失败，catch 回退到
 * caches.match('./index.html')，于是浏览器永远显示缓存里的旧页面。
 * 旧页面的手机号/密码登录入口早已被天关 SSO 取代，全是死路 ——
 * 老师就永久卡在「云端认证这会儿不稳定」上，连天关登录页都到不了。
 * 症状：12-05 15:01 之后服务端一次成功会话都没有。
 *
 * 所以这里不再缓存、不再拦截任何请求，安装即接管、接管即注销并清缓存。
 * 浏览器会在下次导航时重新拉本文件（nginx 已对 /sw.js 设 no-store），
 * 生效后页面刷新一次就恢复正常。
 */

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (e) {
  e.waitUntil((async function () {
    /* 1) 清掉所有缓存，包括那份害人的旧 index.html */
    try {
      var keys = await caches.keys();
      await Promise.all(keys.map(function (k) { return caches.delete(k); }));
    } catch (err) { /* 清不掉也继续 */ }

    /* 2) 注销自己，之后不再控制任何请求 */
    try { await self.registration.unregister(); } catch (err) {}

    /* 3) 让已经打开的页面重新加载一次，立刻脱离旧 SW 的控制。
     *    页面里已经删掉注册代码，重载后不会再装回来，不会循环。 */
    try {
      var cs = await self.clients.matchAll({ type: 'window' });
      cs.forEach(function (c) {
        try { c.navigate(c.url); } catch (err) {}
      });
    } catch (err) {}
  })());
});

/* 不注册 fetch 监听：所有请求直连网络。 */
