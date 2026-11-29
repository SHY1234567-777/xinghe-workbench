"""一致性测试（五）：微信小程序登录。小程序把 wx.login 的临时凭证交给本系统后端，换回会话令牌。"""

from __future__ import annotations

import pytest
from conftest import Harness

from tianguan import WechatLoginRefused


@pytest.fixture
def wechat(idp, clock) -> Harness:
    return Harness(idp, clock, wechat_login=True)


async def test_first_login_asks_for_phone_then_issues_session_token(wechat: Harness, idp) -> None:
    idp.wechat_codes["c1"] = "open-alice"
    first = await wechat.browser.post("/auth/wechat", json={"code": "c1"})
    assert first.status_code == 400
    assert first.json() == {"error": "WECHAT_PHONE_REQUIRED", "message": "第一次用微信登录，请先验证手机号。"}
    assert first.headers["cache-control"] == "no-store"

    idp.wechat_codes["c2"], idp.wechat_phone_codes["p1"] = "open-alice", "alice"
    second = await wechat.browser.post("/auth/wechat", json={"code": "c2", "phone_code": "p1"})
    assert second.status_code == 200
    body = second.json()
    assert body["token"].startswith("tgs_") and body["principal"]["subject"] == "alice"
    assert "set-cookie" not in second.headers
    me = await wechat.browser.get("/api/me", headers={"Authorization": f"Bearer {body['token']}"})
    assert me.status_code == 200 and me.json()["subject"] == "alice"

    idp.wechat_codes["c3"] = "open-alice"  # 绑定之后直接进
    again = await wechat.browser.post("/auth/wechat", json={"code": "c3"})
    assert again.status_code == 200
    # 退出
    revoked = await wechat.browser.post(
        "/auth/token/revoke", headers={"Authorization": f"Bearer {body['token']}"}
    )
    assert revoked.status_code == 204
    me = await wechat.browser.get("/api/me", headers={"Authorization": f"Bearer {body['token']}"})
    assert me.status_code == 401


async def test_refusals_carry_tianguan_codes(wechat: Harness, idp) -> None:
    unknown = await wechat.browser.post("/auth/wechat", json={"code": "nope"})
    assert unknown.status_code == 400 and unknown.json()["error"] == "WECHAT_CODE_INVALID"
    idp.wechat_codes["c1"] = "open-x"
    stranger = await wechat.browser.post("/auth/wechat", json={"code": "c1", "phone_code": "unknown"})
    assert stranger.json()["error"] == "PHONE_NOT_REGISTERED"
    bad = await wechat.browser.post("/auth/wechat", json={"phone_code": "p"})
    assert bad.status_code == 400 and bad.json()["error"] == "WECHAT_CODE_INVALID"
    idp.wechat_clients.clear()
    idp.wechat_codes["c2"] = "open-x"
    off = await wechat.browser.post("/auth/wechat", json={"code": "c2"})
    assert off.json()["error"] == "WECHAT_NOT_CONFIGURED"
    assert wechat.logins == []


async def test_no_system_access_gets_no_session(wechat: Harness, idp) -> None:
    idp.wechat_codes["c1"], idp.wechat_bound["open-bob"] = "open-bob", "bob"
    response = await wechat.browser.post("/auth/wechat", json={"code": "c1"})
    assert response.status_code == 403 and response.json()["error"] == "SYSTEM_ACCESS_DENIED"


async def test_routes_only_when_turned_on(harness: Harness, idp) -> None:
    idp.wechat_codes["c1"] = "open-alice"
    assert (await harness.browser.post("/auth/wechat", json={"code": "c1"})).status_code == 404
    assert (await harness.browser.post("/auth/token/revoke")).status_code == 404


async def test_wechat_alone_does_not_open_password_login(wechat: Harness) -> None:
    response = await wechat.browser.post(
        "/auth/token", json={"username": "alice", "password": "alice-pass-1"}
    )
    assert response.status_code == 404


async def test_unregistered_identity_stays_in_the_backend(wechat: Harness, idp) -> None:
    """打开了交还未登记的微信身份：自带的 /auth/wechat 照旧只给原因码，身份只给后端的 wechat_authenticate。"""
    from tianguan import TokenLogin, UnregisteredWechat, WechatIdentity

    idp.wechat_identity = True
    idp.wechat_codes["c1"] = "open-guest"
    route = await wechat.browser.post("/auth/wechat", json={"code": "c1", "phone_code": "nobody"})
    assert route.json() == {
        "error": "PHONE_NOT_REGISTERED",
        "message": "这个手机号还没有天关账号。请联系管理员开通后再登录。",
    }
    assert "13900000000" not in route.text and "open-guest" not in route.text

    idp.wechat_codes["c2"] = "open-guest"
    first = await wechat.auth.wechat_authenticate("c2")
    assert first == UnregisteredWechat(
        "WECHAT_PHONE_REQUIRED", "第一次用微信登录，请先验证手机号。", WechatIdentity("open-guest")
    )
    idp.wechat_codes["c3"] = "open-guest"
    guest = await wechat.auth.wechat_authenticate("c3", "nobody")
    assert isinstance(guest, UnregisteredWechat) and guest.reason == "PHONE_NOT_REGISTERED"
    assert guest.identity == WechatIdentity("open-guest", "u-open-guest", "13900000000")

    idp.wechat_codes["c4"], idp.wechat_phone_codes["p1"] = "open-alice", "alice"
    staff = await wechat.auth.wechat_authenticate("c4", "p1")
    assert isinstance(staff, TokenLogin) and staff.principal.subject == "alice"
    assert wechat.auth.token_response(staff).headers["cache-control"] == "no-store"

    idp.wechat_identity = False  # 没打开时和 /auth/wechat 一样抛异常
    idp.wechat_codes["c5"] = "open-guest"
    with pytest.raises(WechatLoginRefused) as refused:
        await wechat.auth.wechat_authenticate("c5")
    assert refused.value.code == "WECHAT_PHONE_REQUIRED" and refused.value.identity is None
