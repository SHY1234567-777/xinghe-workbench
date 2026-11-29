"""一致性测试（三）：嵌入登录。小程序、App 不跳转天关，把登录名和密码交给本系统后端换取会话令牌。"""

from __future__ import annotations

import pytest
from conftest import Harness


@pytest.fixture
def embedded(idp, clock) -> Harness:
    return Harness(idp, clock, embedded_login=True)


async def token_login(h: Harness, username: str = "alice", password: str = "alice-pass-1"):
    return await h.browser.post("/auth/token", json={"username": username, "password": password})


async def test_password_login_returns_session_token(embedded: Harness) -> None:
    response = await token_login(embedded)
    assert response.status_code == 200
    body = response.json()
    assert body["token"].startswith("tgs_") and body["token_type"] == "Bearer"
    assert body["expires_in"] == 43200
    assert body["principal"]["subject"] == "alice"
    assert body["principal"]["access_since"] == "2026-11-01T08:00:00+08:00"
    assert response.headers["cache-control"] == "no-store"
    assert "set-cookie" not in response.headers  # 不用 Cookie
    assert [p.subject for p in embedded.logins] == ["alice"]

    me = await embedded.browser.get("/api/me", headers={"Authorization": f"Bearer {body['token']}"})
    assert me.status_code == 200 and me.json()["subject"] == "alice"
    # 写操作不需要跨站请求校验：令牌只在头里，浏览器不会自动带上
    created = await embedded.browser.post("/api/orders", headers={"Authorization": f"Bearer {body['token']}"})
    assert created.status_code == 200


async def test_wrong_password_and_unfinished_account(embedded: Harness) -> None:
    wrong = await token_login(embedded, password="nope")
    assert wrong.status_code == 400
    assert wrong.json() == {"error": "LOGIN_FAILED", "message": "登录名或密码有误。"}
    newbie = await token_login(embedded, "newbie", "newbie-pass-1")
    assert newbie.status_code == 400 and "先在天关网页上登录一次" in newbie.json()["message"]
    empty = await embedded.browser.post("/auth/token", json={"username": "alice"})
    assert empty.status_code == 400 and empty.json()["message"] == "请填写登录名和密码。"
    assert embedded.logins == []


async def test_no_system_access_gets_no_session(embedded: Harness) -> None:
    response = await token_login(embedded, "bob", "bob-pass-1")
    assert response.status_code == 403
    assert response.json()["error"] == "SYSTEM_ACCESS_DENIED"
    assert embedded.logins == []


async def test_system_not_enabled_in_tianguan(embedded: Harness, idp) -> None:
    idp.direct_grant_clients.clear()
    response = await token_login(embedded)
    assert response.status_code == 400 and "还没有开通嵌入登录" in response.json()["message"]


async def test_routes_absent_unless_enabled(harness: Harness) -> None:
    assert (
        await harness.browser.post("/auth/token", json={"username": "alice", "password": "x"})
    ).status_code in (
        404,
        405,
    )
    # 没开嵌入登录时，会话令牌一律不认
    response = await harness.browser.get("/api/me", headers={"Authorization": "Bearer tgs_whatever"})
    assert response.status_code == 401


async def test_token_and_cookie_sessions_do_not_mix(embedded: Harness) -> None:
    token = (await token_login(embedded)).json()["token"]
    # 嵌入登录的令牌放进 Cookie 不认
    embedded.browser.cookies.set("tg_session", token.removeprefix("tgs_"))
    assert (await embedded.browser.get("/api/me")).status_code == 401
    embedded.browser.cookies.clear()
    # 浏览器会话的编号当作令牌也不认
    await embedded.login()
    session_id = embedded.browser.cookies.get("tg_session")
    embedded.browser.cookies.clear()
    response = await embedded.browser.get("/api/me", headers={"Authorization": f"Bearer tgs_{session_id}"})
    assert response.status_code == 401


async def test_token_session_refreshes_and_rechecks_access(embedded: Harness, idp, clock) -> None:
    token = (await token_login(embedded)).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    clock.advance(301)
    assert (await embedded.browser.get("/api/me", headers=headers)).status_code == 200
    # 收回准入：下一次刷新后立即失效
    idp.users["alice"]["roles"] = []
    clock.advance(301)
    response = await embedded.browser.get("/api/me", headers=headers)
    assert response.status_code == 403
    assert (await embedded.browser.get("/api/me", headers=headers)).status_code == 401


async def test_revoke_ends_session_here_and_in_tianguan(embedded: Harness, idp) -> None:
    token = (await token_login(embedded)).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    response = await embedded.browser.post("/auth/token/revoke", headers=headers)
    assert response.status_code == 204
    assert len(idp.ended_sessions) == 1
    assert (await embedded.browser.get("/api/me", headers=headers)).status_code == 401
    # 再退一次也不报错
    assert (await embedded.browser.post("/auth/token/revoke", headers=headers)).status_code == 204


async def test_browser_logout_cannot_end_token_session(embedded: Harness) -> None:
    token = (await token_login(embedded)).json()["token"]
    embedded.browser.cookies.set("tg_session", token.removeprefix("tgs_"))
    await embedded.browser.get("/auth/logout")
    embedded.browser.cookies.clear()
    assert (
        await embedded.browser.get("/api/me", headers={"Authorization": f"Bearer {token}"})
    ).status_code == 200


async def test_long_session_follows_tianguan_config(embedded: Harness, idp, clock) -> None:
    idp.offline_idle["crm"] = 30 * 86400
    response = await token_login(embedded)
    assert response.status_code == 200
    assert response.json()["expires_in"] == 30 * 86400  # 长会话的 expires_in 是天关给的空闲时限
    headers = {"Authorization": f"Bearer {response.json()['token']}"}
    # 超过 session_max_age（12 小时）仍然有效：时长以天关为准
    for _ in range(3):
        clock.advance(20 * 86400)
        assert (await embedded.browser.get("/api/me", headers=headers)).status_code == 200
    # 超过空闲时限没用过就退出
    clock.advance(30 * 86400 + 1)
    assert (await embedded.browser.get("/api/me", headers=headers)).status_code == 401


async def test_long_session_ends_when_tianguan_refuses(embedded: Harness, idp, clock) -> None:
    idp.offline_idle["crm"] = 30 * 86400
    token = (await token_login(embedded)).json()["token"]
    # 天关那边到了最长时限（或会话被收回）：续期被拒，会话结束
    idp.refresh_tokens.clear()
    clock.advance(301)
    assert (
        await embedded.browser.get("/api/me", headers={"Authorization": f"Bearer {token}"})
    ).status_code == 401


async def test_without_configured_length_token_session_is_ordinary(embedded: Harness, clock) -> None:
    response = await token_login(embedded)
    assert response.status_code == 200
    assert response.json()["expires_in"] == 43200  # 没配置会话时长时按 session_max_age
    clock.advance(12 * 3600 + 1)
    headers = {"Authorization": f"Bearer {response.json()['token']}"}
    assert (await embedded.browser.get("/api/me", headers=headers)).status_code == 401


async def test_long_session_takes_effect_on_next_login(embedded: Harness, idp) -> None:
    assert (await token_login(embedded)).status_code == 200  # 被拒过一次长会话
    idp.offline_idle["crm"] = 7 * 86400  # 天关配置好后，下一次登录就是长会话
    assert (await token_login(embedded)).json()["expires_in"] == 7 * 86400
