"""一致性测试（二）：登录、会话、刷新、故障宽限。对应设计规范第 10.4、10.6 节。"""

from __future__ import annotations

import logging

import pytest
from conftest import APP, Harness


async def test_login_creates_session(harness: Harness) -> None:
    response = await harness.login(return_to="/orders?page=2")
    assert response.status_code == 302
    assert response.headers["location"] == "/orders?page=2"
    cookie = response.headers["set-cookie"]
    assert "HttpOnly" in cookie and "Secure" in cookie and "SameSite=lax" in cookie

    me = await harness.browser.get("/api/me")
    assert me.status_code == 200
    assert me.json()["subject"] == "alice"
    assert me.json()["access_since"] == "2026-11-01T08:00:00+08:00"
    assert [p.subject for p in harness.logins] == ["alice"]


async def test_return_to_cannot_leave_site(harness: Harness) -> None:
    response = await harness.login(return_to="https://evil.test/phish")
    assert response.headers["location"] == "/"
    harness.browser.cookies.clear()
    response = await harness.login(return_to="//evil.test/phish")
    assert response.headers["location"] == "/"


async def test_login_action_is_allowlisted(harness: Harness) -> None:
    response = await harness.browser.get("/auth/login", params={"action": "update_password"})
    assert "kc_action=UPDATE_PASSWORD" in response.headers["location"]
    response = await harness.browser.get("/auth/login", params={"action": "delete_account"})
    assert "kc_action" not in response.headers["location"]


async def test_no_session_is_unauthenticated(harness: Harness) -> None:
    response = await harness.browser.get("/api/me")
    assert response.status_code == 401
    assert response.json()["error"] == "UNAUTHENTICATED"


async def test_browser_navigation_redirects_to_login(harness: Harness) -> None:
    @harness.app.get("/orders")
    async def orders(principal=__import__("fastapi").Depends(harness.auth.require_access())):  # noqa: B008
        return {}

    response = await harness.browser.get("/orders?page=2", headers={"Accept": "text/html"})
    assert response.status_code == 302
    assert response.headers["location"] == "/auth/login?return_to=%2Forders%3Fpage%3D2"


async def test_state_mismatch_rejected(harness: Harness) -> None:
    start = await harness.browser.get("/auth/login")
    callback = harness.idp.authorize(start.headers["location"], "alice")
    response = await harness.browser.get("/auth/callback", params={**callback, "state": "forged"})
    assert response.status_code == 400
    assert response.json()["error"] == "LOGIN_FAILED"
    assert (await harness.browser.get("/api/me")).status_code == 401


async def test_callback_without_login_cookie_rejected(harness: Harness) -> None:
    """别人浏览器里发起的登录，回调不能落到我的浏览器上。"""
    start = await harness.browser.get("/auth/login")
    callback = harness.idp.authorize(start.headers["location"], "alice")
    harness.browser.cookies.clear()
    response = await harness.browser.get("/auth/callback", params=callback)
    assert response.status_code == 400


async def test_code_replay_rejected(harness: Harness) -> None:
    start = await harness.browser.get("/auth/login")
    callback = harness.idp.authorize(start.headers["location"], "alice")
    login_cookie = harness.browser.cookies.get("tg_login")
    assert (await harness.browser.get("/auth/callback", params=callback)).status_code == 302

    harness.browser.cookies.clear()
    harness.browser.cookies.set("tg_login", login_cookie, domain="crm.test", path="/auth")
    replay = await harness.browser.get("/auth/callback", params=callback)
    assert replay.status_code == 400
    assert (await harness.browser.get("/api/me")).status_code == 401


async def test_login_without_system_access_denied(harness: Harness) -> None:
    harness.idp.users["bob"] = {"roles": [], "enabled": True, "name": "陆青禾"}
    response = await harness.login("bob")
    assert response.status_code == 403
    assert response.json()["error"] == "SYSTEM_ACCESS_DENIED"
    assert harness.logins == []


async def test_refresh_keeps_session(harness: Harness) -> None:
    await harness.login()
    before = harness.idp.token_requests
    harness.clock.advance(301)
    me = await harness.browser.get("/api/me")
    assert me.status_code == 200
    assert me.json()["stale"] is False
    assert harness.idp.token_requests == before + 1
    assert me.json()["access_since"] == "2026-11-01T08:00:00+08:00"


async def test_concurrent_requests_refresh_once(harness: Harness) -> None:
    """Refresh Token 只能用一次：并发请求必须只刷新一次，否则会把自己挤下线。"""
    import asyncio

    await harness.login()
    before = harness.idp.token_requests
    harness.clock.advance(301)
    responses = await asyncio.gather(*[harness.browser.get("/api/me") for _ in range(8)])
    assert [r.status_code for r in responses] == [200] * 8
    assert harness.idp.token_requests == before + 1


async def test_role_removed_ends_session_on_refresh(harness: Harness) -> None:
    await harness.login()
    harness.idp.users["alice"]["roles"] = []
    assert (await harness.browser.get("/api/me")).status_code == 200  # 旧 Token 未过期，最长 5 分钟
    harness.clock.advance(301)
    denied = await harness.browser.get("/api/me")
    assert denied.status_code == 403
    assert denied.json()["error"] == "SYSTEM_ACCESS_DENIED"
    assert (await harness.browser.get("/api/me")).status_code == 401  # 会话已清除


async def test_disabled_user_refresh_rejected(harness: Harness) -> None:
    await harness.login()
    harness.idp.users["alice"]["enabled"] = False
    harness.clock.advance(301)
    response = await harness.browser.get("/api/me")
    assert response.status_code == 401
    assert (await harness.browser.get("/api/me")).status_code == 401


@pytest.mark.parametrize("failure", ["down", "failing"])
async def test_outage_grace_then_unavailable_then_recovery(harness: Harness, failure: str) -> None:
    """天关连不上：宽限期内继续可用；超过后返回 503；恢复后正常刷新，会话不丢。"""
    await harness.login()
    setattr(harness.idp, failure, True)

    harness.clock.advance(301)  # Token 刚过期
    me = await harness.browser.get("/api/me")
    assert me.status_code == 200
    assert me.json()["stale"] is True

    harness.clock.advance(1700)  # 过期后约 28 分钟，仍在 30 分钟宽限内
    assert (await harness.browser.get("/api/me")).status_code == 200

    harness.clock.advance(200)  # 超过宽限
    late = await harness.browser.get("/api/me")
    assert late.status_code == 503
    assert late.json()["error"] == "TIANGUAN_UNAVAILABLE"

    setattr(harness.idp, failure, False)
    harness.clock.advance(20)
    recovered = await harness.browser.get("/api/me")
    assert recovered.status_code == 200
    assert recovered.json()["stale"] is False


async def test_outage_does_not_hammer_provider(harness: Harness) -> None:
    await harness.login()
    harness.idp.failing = True
    harness.clock.advance(301)
    before = harness.idp.token_requests
    for _ in range(5):
        assert (await harness.browser.get("/api/me")).status_code == 200
    assert harness.idp.token_requests == before + 1


async def test_zero_grace_means_no_tolerance(idp, clock) -> None:
    harness = Harness(idp, clock, outage_grace=0)
    await harness.login()
    idp.down = True
    clock.advance(301)
    assert (await harness.browser.get("/api/me")).status_code == 503


async def test_login_completes_when_core_down(harness: Harness) -> None:
    """门籍不可用时登录照常完成，access_since 为空，业务系统应按最小权限处理。"""
    harness.idp.core_down = True
    assert (await harness.login()).status_code == 302
    me = await harness.browser.get("/api/me")
    assert me.status_code == 200
    assert me.json()["access_since"] is None
    assert harness.logins[0].access_since is None


async def test_write_requires_same_origin_or_csrf_token(harness: Harness) -> None:
    await harness.login()
    assert (await harness.browser.post("/api/orders")).status_code == 403
    cross = await harness.browser.post("/api/orders", headers={"Origin": "https://evil.test"})
    assert cross.status_code == 403
    assert cross.json()["error"] == "CSRF_REJECTED"
    assert (await harness.browser.post("/api/orders", headers={"Origin": APP})).status_code == 200

    session_id = harness.browser.cookies.get("tg_session")
    token = await harness.auth.flow.csrf_token(session_id)
    assert (await harness.browser.post("/api/orders", headers={"X-CSRF-Token": token})).status_code == 200
    assert (await harness.browser.post("/api/orders", headers={"X-CSRF-Token": "wrong"})).status_code == 403


async def test_bearer_write_needs_no_csrf(harness: Harness) -> None:
    token = harness.idp.access_token()
    response = await harness.browser.post("/api/orders", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200


async def test_logout_clears_session(harness: Harness) -> None:
    await harness.login()
    response = await harness.browser.post("/auth/logout")
    assert response.status_code == 303
    location = response.headers["location"]
    assert location.startswith("https://auth.test/realms/t/logout?")
    assert "id_token_hint=" in location and "post_logout_redirect_uri=" in location
    assert (await harness.browser.get("/api/me")).status_code == 401


async def test_session_expires_after_max_age(idp, clock) -> None:
    harness = Harness(idp, clock, session_max_age=3600)
    await harness.login()
    clock.advance(3601)
    assert (await harness.browser.get("/api/me")).status_code == 401


async def test_logs_contain_no_secrets(harness: Harness, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    await harness.login()
    session_id = harness.browser.cookies.get("tg_session")
    session = await harness.auth.store.get(f"session:{session_id}")
    harness.clock.advance(301)
    await harness.browser.get("/api/me")
    harness.idp.failing = True
    harness.clock.advance(301)
    await harness.browser.get("/api/me")
    harness.idp.failing = False
    harness.idp.users["alice"]["enabled"] = False
    harness.clock.advance(20)
    await harness.browser.get("/api/me")
    await harness.browser.get("/api/me", headers={"Authorization": "Bearer not-a-token"})

    text = "\n".join(record.getMessage() for record in caplog.records)
    for secret in (
        session_id,
        session["access_token"],
        session["refresh_token"],
        session["id_token"],
        "crm-secret",
    ):
        assert secret not in text


async def test_mounted_under_sub_path(idp, clock) -> None:
    """回调地址 …/crm/auth/callback（反向代理按 /crm 前缀转发）：登录 Cookie、未登录跳转和错误页链接都带前缀。"""
    import fastapi

    harness = Harness(idp, clock, redirect_uri=f"{APP}/crm/auth/callback")
    assert harness.auth.settings.base_path == "/crm"

    @harness.app.get("/orders")
    async def orders(principal=fastapi.Depends(harness.auth.require_access())):  # noqa: B008
        return {}

    start = await harness.browser.get("/auth/login")  # 代理去掉了前缀
    assert start.status_code == 302
    login = next(c for c in harness.browser.cookies.jar if c.name == "tg_login")
    assert login.path == "/crm/auth"
    redirect = await harness.browser.get("/orders?page=2", headers={"Accept": "text/html"})
    assert redirect.headers["location"] == "/crm/auth/login?return_to=%2Fcrm%2Forders%3Fpage%3D2"

    idp.users["alice"]["roles"] = []
    callback = idp.authorize(start.headers["location"], "alice")
    harness.browser.cookies.clear()
    harness.browser.cookies.set("tg_login", login.value, path="/auth")  # 代理转发后应用看到的是 /auth
    page = await harness.browser.get("/auth/callback", params=callback, headers={"Accept": "text/html"})
    assert page.status_code == 403
    assert 'href="/crm/auth/login"' in page.text and 'href="/crm/auth/logout"' in page.text
