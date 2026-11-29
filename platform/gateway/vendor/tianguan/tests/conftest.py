"""一致性测试的公共设施：一个假的身份提供方（代替 Keycloak）和一个可拨动的时钟。"""

from __future__ import annotations

import base64
import datetime as real_datetime
import hashlib
import json
import secrets
import time
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends, FastAPI

from tianguan import Settings, TianguanProfile
from tianguan.fastapi import Principal, TianguanAuth

ISSUER = "https://auth.test/realms/t"
CORE = "https://core.test"
APP = "https://crm.test"


class FakeClock:
    def __init__(self) -> None:
        self.offset = 0.0

    def __call__(self) -> float:
        return time.time() + self.offset

    def advance(self, seconds: float) -> None:
        self.offset += seconds


def _jwk(key: rsa.RSAPrivateKey, kid: str) -> dict[str, Any]:
    data = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    data.update({"kid": kid, "use": "sig", "alg": "RS256"})
    return data


class FakeIdP:
    """假的身份提供方：能签发 Token、处理授权码和刷新，也能模拟故障。"""

    def __init__(self, clock: FakeClock):
        self.clock = clock
        self.keys = {"k1": rsa.generate_private_key(public_exponent=65537, key_size=2048)}
        self.published = ["k1"]
        self.users: dict[str, dict[str, Any]] = {
            "alice": {"roles": ["system:crm"], "enabled": True, "name": "沈知远", "person_type": "full_time"},
            "bob": {"roles": [], "enabled": True, "name": "陆青", "person_type": "part_time"},
        }
        self.codes: dict[str, dict[str, Any]] = {}
        self.refresh_tokens: dict[str, str] = {}
        self.down = False  # 连接失败
        self.failing = False  # 返回 503
        self.core_down = False
        self.core_hook: Any = None
        """让单个测试接管门籍的回答；返回 None 表示交给默认处理。"""
        self.access_since = "2026-11-01T08:00:00+08:00"
        self.jwks_fetches = 0
        self.token_requests = 0
        self.client_secrets = {"crm": "crm-secret", "erp": "erp-secret"}
        # 嵌入登录：开通了的系统、各人的密码、未完成首次登录的人、经后端通道退出的会话
        self.direct_grant_clients = {"crm"}
        self.passwords = {"alice": "alice-pass-1", "bob": "bob-pass-1", "newbie": "newbie-pass-1"}
        self.not_set_up = {"newbie"}
        self.ended_sessions: list[str] = []
        # 微信小程序登录：填了小程序的系统、登录凭证 → openid、手机号凭证 → 人、openid → 绑定的人
        self.wechat_clients = {"crm"}
        self.wechat_codes: dict[str, str] = {}
        self.wechat_phone_codes: dict[str, str] = {}
        self.wechat_bound: dict[str, str] = {}
        self.wechat_identity = False  # 交还未登记的微信身份（天关管理员按系统打开）
        # 长会话：配置了会话时长的系统（多少秒不用退出）、离线会话的 Refresh Token
        self.offline_idle: dict[str, int] = {}
        self.offline_refresh: set[str] = set()
        # 委派：（发起方, subject, audience）→ 拒绝的原因码；签发的次数
        self.delegation_refusals: dict[tuple[str, str, str], str] = {}
        self.delegations_issued = 0

    # 签发
    def sign(
        self, claims: dict[str, Any], kid: str = "k1", key: Any = None, headers: dict | None = None
    ) -> str:
        return jwt.encode(
            claims, key or self.keys[kid], algorithm="RS256", headers={"kid": kid, **(headers or {})}
        )

    def access_token(
        self, sub: str = "alice", *, aud: str = "crm", exp_in: int = 300, **overrides: Any
    ) -> str:
        user = self.users.get(sub, {})
        now = int(self.clock())
        claims: dict[str, Any] = {
            "iss": ISSUER,
            "sub": sub,
            "aud": aud,
            "azp": aud,
            "iat": now,
            "exp": now + exp_in,
            "principal_type": "user",
            "person_type": user.get("person_type", "full_time"),
            "name": user.get("name"),
            "system_access": [r for r in user.get("roles", []) if r == f"system:{aud}"],
        }
        claims.update(overrides)
        return self.sign({k: v for k, v in claims.items() if v is not None})

    def id_token(self, sub: str, aud: str, nonce: str) -> str:
        now = int(self.clock())
        return self.sign(
            {"iss": ISSUER, "sub": sub, "aud": aud, "azp": aud, "iat": now, "exp": now + 300, "nonce": nonce}
        )

    def authorize(self, redirect_url: str, sub: str) -> dict[str, str]:
        """模拟用户在登录页完成登录：返回回调要带的 code 和 state。"""
        query = parse_qs(urlsplit(redirect_url).query)
        code = secrets.token_urlsafe(12)
        self.codes[code] = {
            "sub": sub,
            "client_id": query["client_id"][0],
            "nonce": query["nonce"][0],
            "challenge": query["code_challenge"][0],
            "redirect_uri": query["redirect_uri"][0],
        }
        return {"code": code, "state": query["state"][0]}

    # HTTP
    def handler(self, request: httpx.Request) -> httpx.Response:
        host = request.url.host
        if host == "core.test":
            return self._core(request)
        path = request.url.path
        if path.endswith("/token"):
            self.token_requests += 1
        if self.down:
            raise httpx.ConnectError("connection refused", request=request)
        if self.failing:
            return httpx.Response(503, text="upstream unavailable")
        if path.endswith("/.well-known/openid-configuration"):
            return httpx.Response(
                200,
                json={
                    "issuer": ISSUER,
                    "authorization_endpoint": f"{ISSUER}/auth",
                    "token_endpoint": f"{ISSUER}/token",
                    "jwks_uri": f"{ISSUER}/certs",
                    "end_session_endpoint": f"{ISSUER}/logout",
                },
            )
        if path.endswith("/certs"):
            self.jwks_fetches += 1
            return httpx.Response(200, json={"keys": [_jwk(self.keys[k], k) for k in self.published]})
        if path.endswith("/token"):
            return self._token(request)
        if path.endswith("/logout") and request.method == "POST":
            if self._client(request) is None:
                return httpx.Response(401, json={"error": "invalid_client"})
            form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
            if self.refresh_tokens.pop(form.get("refresh_token", ""), None) is None:
                return httpx.Response(400, json={"error": "invalid_grant"})
            self.ended_sessions.append(form["refresh_token"])
            return httpx.Response(204)
        return httpx.Response(404)

    def _client(self, request: httpx.Request) -> str | None:
        header = request.headers.get("authorization", "")
        if not header.startswith("Basic "):
            return None
        client_id, _, secret = base64.b64decode(header[6:]).decode().partition(":")
        return client_id if self.client_secrets.get(client_id) == secret else None

    def _token(self, request: httpx.Request) -> httpx.Response:
        form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
        client_id = self._client(request)
        if client_id is None:
            return httpx.Response(401, json={"error": "invalid_client"})
        grant = form.get("grant_type")
        if grant == "authorization_code":
            entry = self.codes.pop(form.get("code", ""), None)
            if entry is None or entry["client_id"] != client_id:
                return httpx.Response(400, json={"error": "invalid_grant"})
            digest = hashlib.sha256(form.get("code_verifier", "").encode()).digest()
            if base64.urlsafe_b64encode(digest).rstrip(b"=").decode() != entry["challenge"]:
                return httpx.Response(400, json={"error": "invalid_grant"})
            return self._issue(entry["sub"], client_id, entry["nonce"])
        if grant == "refresh_token":
            sub = self.refresh_tokens.pop(form.get("refresh_token", ""), None)
            if sub is None or not self.users.get(sub, {}).get("enabled"):
                return httpx.Response(
                    400, json={"error": "invalid_grant", "error_description": "Token is not active"}
                )
            if form["refresh_token"] in self.offline_refresh:
                return self._issue_grant(sub, client_id, "openid offline_access")
            return self._issue(sub, client_id, None)
        if grant == "password":
            if client_id not in self.direct_grant_clients:
                return httpx.Response(
                    401,
                    json={
                        "error": "unauthorized_client",
                        "error_description": "Client not allowed for direct access grants",
                    },
                )
            sub = form.get("username", "")
            if self.passwords.get(sub) != form.get("password"):
                return httpx.Response(
                    401, json={"error": "invalid_grant", "error_description": "Invalid user credentials"}
                )
            if sub in self.not_set_up:
                return httpx.Response(
                    400, json={"error": "invalid_grant", "error_description": "Account is not fully set up"}
                )
            return self._issue_grant(sub, client_id, form.get("scope", ""))
        if grant == "urn:tianguan:params:oauth:grant-type:wechat-miniprogram":

            def refuse(code: str, message: str, identity: dict[str, str] | None = None) -> httpx.Response:
                body: dict[str, Any] = {
                    "error": "invalid_grant",
                    "error_description": message,
                    "tianguan_error": code,
                }
                if identity is not None and self.wechat_identity:
                    body["tianguan_identity"] = identity
                return httpx.Response(400, json=body)

            refused = self._refuse_scope(client_id, form.get("scope", ""))
            if refused is not None:
                return refused
            if client_id not in self.wechat_clients:
                return refuse("WECHAT_NOT_CONFIGURED", "本系统还没有开通微信小程序登录，请联系系统负责人。")
            openid = self.wechat_codes.pop(form.get("code", ""), None)
            if openid is None:
                return refuse("WECHAT_CODE_INVALID", "微信登录凭证无效或已用过，请重新进入小程序。")
            sub = self.wechat_bound.get(openid)
            if sub is None:
                if not form.get("phone_code"):
                    return refuse(
                        "WECHAT_PHONE_REQUIRED",
                        "第一次用微信登录，请先验证手机号。",
                        {"openid": openid, "unionid": ""},
                    )
                sub = self.wechat_phone_codes.pop(form["phone_code"], None)
                if sub is None:
                    return refuse(
                        "PHONE_NOT_REGISTERED",
                        "这个手机号还没有天关账号。请联系管理员开通后再登录。",
                        {"openid": openid, "unionid": "u-" + openid, "phone": "13900000000"},
                    )
                self.wechat_bound[openid] = sub
            return self._issue_grant(sub, client_id, form.get("scope", ""))
        if grant == "urn:tianguan:params:oauth:grant-type:delegation":
            subject, audience = form.get("subject", ""), form.get("audience", "")
            refusal = self.delegation_refusals.get((client_id, subject, audience))
            if refusal:
                return httpx.Response(
                    400,
                    json={
                        "error": "invalid_grant",
                        "error_description": "天关拒绝",
                        "tianguan_error": refusal,
                    },
                )
            self.delegations_issued += 1
            token = self.access_token(
                f"{subject}@{audience}",
                aud=audience,
                act={"sub": client_id},
                system_access=[f"system:{audience}"],
            )
            return httpx.Response(
                200, json={"access_token": token, "expires_in": 300, "token_type": "Bearer"}
            )
        if grant == "client_credentials":
            now = int(self.clock())
            token = self.sign(
                {
                    "iss": ISSUER,
                    "sub": f"service-account-{client_id}",
                    "aud": "tianguan",
                    "azp": client_id,
                    "iat": now,
                    "exp": now + 300,
                    "principal_type": "service",
                    "system_access": ["system:tianguan"],
                }
            )
            return httpx.Response(
                200, json={"access_token": token, "expires_in": 300, "token_type": "Bearer"}
            )
        return httpx.Response(400, json={"error": "unsupported_grant_type"})

    def _refuse_scope(self, client_id: str, scope: str) -> httpx.Response | None:
        """模拟天关拒绝长会话：没配置会话时长的系统申请 offline_access 时回 invalid_scope。"""
        if "offline_access" in scope.split() and client_id not in self.offline_idle:
            return httpx.Response(
                400,
                json={"error": "invalid_scope", "error_description": "Invalid scopes: openid offline_access"},
            )
        return None

    def _issue_grant(self, sub: str, client_id: str, scope: str) -> httpx.Response:
        """按申请的范围签发：申请了长会话就签离线会话，带上本系统配置的空闲时限。"""
        refused = self._refuse_scope(client_id, scope)
        if refused is not None:
            return refused
        if "offline_access" not in scope.split():
            return self._issue(sub, client_id, None)
        refresh = secrets.token_urlsafe(16)
        self.refresh_tokens[refresh] = sub
        self.offline_refresh.add(refresh)
        body = {
            "access_token": self.access_token(sub, aud=client_id),
            "refresh_token": refresh,
            "expires_in": 300,
            "refresh_expires_in": self.offline_idle[client_id],
            "scope": "openid offline_access",
            "token_type": "Bearer",
        }
        return httpx.Response(200, json=body)

    def _issue(self, sub: str, client_id: str, nonce: str | None) -> httpx.Response:
        refresh = secrets.token_urlsafe(16)
        self.refresh_tokens[refresh] = sub
        body = {
            "access_token": self.access_token(sub, aud=client_id),
            "refresh_token": refresh,
            "expires_in": 300,
            "token_type": "Bearer",
        }
        if nonce is not None:
            body["id_token"] = self.id_token(sub, client_id, nonce)
        return httpx.Response(200, json=body)

    def _core(self, request: httpx.Request) -> httpx.Response:
        if self.core_down:
            raise httpx.ConnectError("connection refused", request=request)
        if self.core_hook is not None:
            answer = self.core_hook(request)
            if answer is not None:
                return answer
        if request.url.path.startswith("/api/v1/access/"):
            return httpx.Response(200, json={"effective": True, "access_since": self.access_since})
        return httpx.Response(404)


class MemoryUsers:
    """测试用的"本系统用户表"：实现 UserDirectory，记下每次调用。"""

    def __init__(self) -> None:
        self.rows: dict[tuple[str, str], dict[str, Any]] = {}
        self.calls: list[tuple[str, str]] = []
        self.fail_create = 0

    def find(self, issuer: str, subject: str) -> dict[str, Any] | None:
        return self.rows.get((issuer, subject))

    def create(self, profile: TianguanProfile) -> dict[str, Any]:
        self.calls.append(("create", profile.subject))
        if self.fail_create:
            self.fail_create -= 1
            raise RuntimeError("本系统的数据库暂时写不进去")
        key = (profile.issuer, profile.subject)
        if key in self.rows:
            raise RuntimeError("UNIQUE constraint failed")
        row = {"profile": profile, "role": "viewer", "last_seen_at": None}
        self.rows[key] = row
        return row

    def update(self, user: dict[str, Any], profile: TianguanProfile, *, access_restarted: bool) -> None:
        self.calls.append(("update", profile.subject))
        user["profile"] = profile
        if access_restarted:
            user["role"] = "viewer"

    def touch(self, user: dict[str, Any], seen_at: Any) -> None:
        user["last_seen_at"] = seen_at

    def last_seen_at(self, user: dict[str, Any]) -> Any:
        return user["last_seen_at"]


class Harness:
    def __init__(
        self, idp: FakeIdP, clock: FakeClock, users: Any = None, on_login: Any = None, **overrides: Any
    ):
        self.idp = idp
        self.clock = clock
        self.logins: list[Principal] = []
        settings = Settings(
            **{
                "issuer": ISSUER,
                "client_id": "crm",
                "client_secret": "crm-secret",
                "redirect_uri": f"{APP}/auth/callback",
                "post_logout_redirect_uri": f"{APP}/",
                "core_api": CORE,
                **overrides,
            }
        )
        self.http = httpx.AsyncClient(transport=httpx.MockTransport(idp.handler))
        self.users = users if users is not None else MemoryUsers()
        self.auth = TianguanAuth(
            settings, users=self.users, on_login=on_login or self.logins.append, http=self.http, clock=clock
        )
        app = FastAPI()
        self.auth.install(app)

        @app.get("/api/me")
        async def me(principal: Principal = Depends(self.auth.require_access())) -> dict[str, Any]:
            return {**principal.to_dict(), "stale": principal.stale}

        @app.post("/api/orders")
        async def create_order(principal: Principal = Depends(self.auth.require_access())) -> dict[str, str]:
            return {"created_by": principal.subject}

        @app.get("/api/delegated")
        async def delegated(
            principal: Principal = Depends(self.auth.require_access(allow_delegated=True)),
        ) -> dict[str, Any]:
            return {"subject": principal.subject, "actor": principal.actor}

        @app.get("/api/delegated/assistant-only")
        async def delegated_assistant(
            principal: Principal = Depends(self.auth.require_access(allow_delegated=("ai-assistant",))),
        ) -> dict[str, Any]:
            return {"subject": principal.subject, "actor": principal.actor}

        @app.get("/api/internal")
        async def internal(
            principal: Principal = Depends(self.auth.require_access(principal_types=("SERVICE",))),
        ) -> dict:
            return {"caller": principal.client_id}

        self.app = app
        self.browser = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=APP)

    async def login(self, sub: str = "alice", return_to: str | None = None) -> httpx.Response:
        params = {"return_to": return_to} if return_to else None
        response = await self.browser.get("/auth/login", params=params)
        assert response.status_code == 302, response.text
        callback = self.idp.authorize(response.headers["location"], sub)
        return await self.browser.get("/auth/callback", params=callback)


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> FakeClock:
    """可拨动的时钟。PyJWT 校验有效期时读的是系统时间，这里让它也跟着拨动。"""
    fake = FakeClock()

    class ShiftedDatetime(real_datetime.datetime):
        @classmethod
        def now(cls, tz: Any = None) -> ShiftedDatetime:  # type: ignore[override]
            return cls.fromtimestamp(fake(), tz)

    monkeypatch.setattr(jwt.api_jwt, "datetime", ShiftedDatetime)
    return fake


@pytest.fixture
def idp(clock: FakeClock) -> FakeIdP:
    return FakeIdP(clock)


@pytest.fixture
def harness(idp: FakeIdP, clock: FakeClock) -> Harness:
    return Harness(idp, clock)
