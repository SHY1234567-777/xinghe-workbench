"""一致性测试（六）：App 跳转登录（RFC 8252）。App 用系统浏览器走跳转登录，回跳只带一次性登录码，再凭 PKCE 原值换会话令牌。"""

from __future__ import annotations

import base64
import hashlib
from urllib.parse import parse_qs, urlsplit

import pytest
from conftest import Harness

from tianguan import Settings

APP_URI = "com.example.crm:/auth"
VERIFIER = "v" * 43 + "-app-verifier"
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).rstrip(b"=").decode()


@pytest.fixture
def app(idp, clock) -> Harness:
    return Harness(idp, clock, app_redirect_uris=(APP_URI, "https://crm.example.com/app/callback"))


async def start(h: Harness, **overrides: str):
    params = {
        "redirect_uri": APP_URI,
        "code_challenge": CHALLENGE,
        "code_challenge_method": "S256",
        "state": "app-state-1",
        **overrides,
    }
    return await h.browser.get("/auth/app/login", params=params)


async def browser_login(h: Harness, sub: str = "alice") -> dict[str, list[str]]:
    """系统浏览器走完登录，返回回跳 App 时带的参数。"""
    begin = await start(h)
    assert begin.status_code == 302, begin.text
    back = await h.browser.get("/auth/callback", params=h.idp.authorize(begin.headers["location"], sub))
    assert back.status_code == 302
    target = urlsplit(back.headers["location"])
    assert f"{target.scheme}:{target.path}" == APP_URI
    assert no_session_cookie(back)  # 浏览器里不留会话
    return parse_qs(target.query)


def no_session_cookie(response) -> bool:
    return not any("tg_session=" in c for c in response.headers.get_list("set-cookie"))


async def exchange(h: Harness, code: str, verifier: str = VERIFIER, redirect_uri: str = APP_URI):
    body = {"code": code, "code_verifier": verifier, "redirect_uri": redirect_uri}
    return await h.browser.post("/auth/app/token", json=body)


async def test_browser_login_then_code_exchange(app: Harness) -> None:
    back = await browser_login(app)
    assert back["state"] == ["app-state-1"] and "error" not in back
    assert app.logins == []  # 换到令牌之前不建会话
    response = await exchange(app, back["code"][0])
    assert response.status_code == 200
    body = response.json()
    assert body["token"].startswith("tgs_") and body["principal"]["subject"] == "alice"
    assert body["principal"]["access_since"] == "2026-11-01T08:00:00+08:00"
    assert response.headers["cache-control"] == "no-store"
    assert [p.subject for p in app.logins] == ["alice"]
    me = await app.browser.get("/api/me", headers={"Authorization": f"Bearer {body['token']}"})
    assert me.status_code == 200
    # 登录码只能用一次
    again = await exchange(app, back["code"][0])
    assert again.status_code == 400 and again.json()["message"] == "登录码无效或已过期，请重新登录。"


async def test_code_is_useless_without_the_verifier(app: Harness) -> None:
    back = await browser_login(app)
    stolen = await exchange(app, back["code"][0], verifier="x" * 43)
    assert stolen.status_code == 400
    # 试错一次登录码就作废，真正的 App 也要重新登录
    assert (await exchange(app, back["code"][0])).status_code == 400
    back = await browser_login(app)
    other_uri = await exchange(app, back["code"][0], redirect_uri="https://crm.example.com/app/callback")
    assert other_uri.status_code == 400
    assert app.logins == []


async def test_login_code_expires(app: Harness) -> None:
    back = await browser_login(app)
    app.clock.advance(61)
    assert (await exchange(app, back["code"][0])).status_code == 400


async def test_only_registered_redirects_and_s256(app: Harness) -> None:
    for overrides in (
        {"redirect_uri": "com.evil.app:/auth"},
        {"redirect_uri": "com.example.crm:/auth/other"},
        {"code_challenge_method": "plain"},
        {"code_challenge": "short"},
    ):
        response = await start(app, **overrides)
        assert response.status_code == 400, overrides
        assert "location" not in response.headers  # 不往没登记的地址跳


async def test_no_system_access_goes_back_to_app_with_error(app: Harness) -> None:
    back = await browser_login(app, "bob")
    assert back["error"] == ["SYSTEM_ACCESS_DENIED"] and back["state"] == ["app-state-1"]
    assert "code" not in back and back["message"]


async def test_cancelled_login_goes_back_to_app(app: Harness) -> None:
    begin = await start(app)
    assert begin.status_code == 302
    back = await app.browser.get("/auth/callback", params={"error": "access_denied", "state": "x"})
    assert back.status_code == 302
    query = parse_qs(urlsplit(back.headers["location"]).query)
    assert query["error"] == ["UNAUTHENTICATED"] and query["state"] == ["app-state-1"]


async def test_web_login_unchanged_when_app_login_is_on(app: Harness) -> None:
    response = await app.login()
    assert response.status_code == 302 and response.headers["location"] == "/"
    assert "tg_session=" in response.headers["set-cookie"]


async def test_routes_only_when_configured(harness: Harness) -> None:
    assert (await start(harness)).status_code == 404
    assert (await exchange(harness, "x")).status_code == 404


def test_redirect_uri_rules() -> None:
    base = {"issuer": "https://auth.test/realms/t", "client_id": "crm", "client_secret": "s"}
    for bad in (
        "http://crm.example.com/cb",
        "crm:/auth",
        "javascript:alert(1)",
        "https://x.test/cb#frag",
        "https:///cb",
    ):
        with pytest.raises(ValueError):
            Settings(**base, app_redirect_uris=(bad,))
    ok = Settings.from_env(
        {
            "TIANGUAN_ISSUER": base["issuer"],
            "TIANGUAN_CLIENT_ID": "crm",
            "TIANGUAN_CLIENT_SECRET": "s",
            "TIANGUAN_APP_REDIRECT_URIS": "com.example.crm:/auth, https://crm.example.com/app/callback",
        }
    )
    assert ok.app_redirect_uris == ("com.example.crm:/auth", "https://crm.example.com/app/callback")
    assert ok.app_login and ok.token_sessions
