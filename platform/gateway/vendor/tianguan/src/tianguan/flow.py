"""登录与会话的核心流程（与 Web 框架无关）。

几个动作：
- begin_login：生成去天关登录的地址；
- complete_login：处理登录回调，建立服务端会话；
- password_login：嵌入登录，用登录名和密码直接换取许可，建立服务端会话，返回会话令牌；
- wechat_login：微信小程序登录，用 wx.login 的临时凭证（第一次还要手机号凭证）换取许可，同样返回会话令牌；
- begin_app_login / exchange_app_code：App 跳转登录。App 用系统浏览器走一遍跳转登录，回跳时只带一次性的登录码，
  App 再凭 PKCE 原值换会话令牌（RFC 8252）；
- resolve：每次请求时由会话编号得到主体，必要时刷新 Token。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import inspect
import logging
import re
import secrets
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx

from .config import Settings
from .errors import (
    LoginFailed,
    SystemAccessDenied,
    TianguanError,
    TianguanUnavailable,
    Unauthenticated,
    WechatIdentity,
    WechatLoginRefused,
)
from .principal import Principal
from .provider import Provider
from .service import CoreClient
from .sessions import SessionStore
from .tokens import TokenVerifier
from .users import UserSync

log = logging.getLogger("tianguan")

LOGIN_TTL = 600  # 从跳去登录到回调，最多等 10 分钟
REFRESH_MARGIN = 10  # Token 还剩不到这么多秒时就提前刷新
OUTAGE_RETRY_INTERVAL = 15  # 天关连不上时，同一会话两次重试之间至少间隔这么久

OnLogin = Callable[[Principal], Awaitable[None] | None]

# 登录时可以顺带要求天关执行的动作（Keycloak 的 kc_action）。只开放这几个，其余一律忽略。
LOGIN_ACTIONS = {"update_password": "UPDATE_PASSWORD"}

TOKEN_PREFIX = "tgs_"
"""嵌入登录发给小程序、App 的会话令牌的前缀，用来和天关签发的 JWT 区分。"""
CHANNEL_TOKEN = "token"
"""会话的来路：嵌入登录建立的会话只认 Authorization 头，浏览器建立的只认 Cookie，互不通用。"""

# 长会话（离线会话）：天关管理员为系统配置了会话时长后，用令牌登录的会话（嵌入、微信）可以超过 session_max_age，
# 时长以天关的配置为准：多久不用退出跟着天关每次签发的 refresh_expires_in，最长多久由天关在续期时把关。
OFFLINE_SCOPE = "offline_access"
OFFLINE_CEILING = 366 * 86400  # 离线会话在本地最多保留这么久，天关那边的上限是 365 天
DEFAULT_OFFLINE_IDLE = 30 * 86400  # 天关没给出空闲时限时，本地按这个保留


def _offline(tokens: dict[str, Any]) -> bool:
    return OFFLINE_SCOPE in (tokens.get("scope") or "").split()


def _offline_idle(tokens: dict[str, Any]) -> int:
    return int(tokens.get("refresh_expires_in") or 0) or DEFAULT_OFFLINE_IDLE


# 嵌入登录时天关拒绝的原因（Keycloak 的 error_description）→ 给人看的说明。其余一律按"登录名或密码有误"。
PASSWORD_LOGIN_ERRORS = {
    "Account is not fully set up": "这个账号要先在统一认证网页上登录一次（如修改初始密码），之后才能在这里登录。",
    "Account disabled": "这个账号已停用。",
}
WRONG_PASSWORD = "登录名或密码有误。"

WECHAT_GRANT = "urn:tianguan:params:oauth:grant-type:wechat-miniprogram"

APP_CODE_TTL = 60
"""App 跳转登录回跳时带的登录码多久内有效（秒），只能用一次。"""
APP_CHALLENGE = re.compile(r"^[A-Za-z0-9_-]{43,128}$")
APP_CODE_INVALID = "登录码无效或已过期，请重新登录。"


def with_query(uri: str, params: dict[str, str]) -> str:
    """在地址上追加查询参数，保留原有的。"""
    parts = urlsplit(uri)
    query = parse_qsl(parts.query, keep_blank_values=True) + [(k, v) for k, v in params.items() if v]
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), ""))


def s256(value: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(value.encode()).digest()).rstrip(b"=").decode()


@dataclass(frozen=True)
class LoginStart:
    redirect_url: str
    transaction_id: str


@dataclass(frozen=True)
class LoginResult:
    session_id: str
    principal: Principal
    return_to: str


@dataclass(frozen=True)
class AppRedirect:
    """App 跳转登录结束：浏览器回跳到 App 的地址（带登录码，或带错误码）。"""

    url: str


@dataclass(frozen=True)
class TokenLogin:
    token: str
    """会话令牌。小程序、App 之后每个请求放在 Authorization: Bearer 头里。"""
    principal: Principal
    expires_in: int
    """会话最长还能用多久（秒）。到期或被收回准入后要重新登录。"""
    identity: WechatIdentity | None = None
    """微信小程序登录时，天关管理员为本系统打开"交还微信身份"后才有：本人在这个小程序里的 openid、unionid
    （不含手机号），业务系统发订阅消息用。只留在后端，不要交给小程序。"""


@dataclass(frozen=True)
class UnregisteredWechat:
    """微信身份核验过了，但这次没有用天关账号登录进本系统。

    天关管理员为本系统打开"交还未登记的微信身份"后才会出现；天关不保存这些信息。reason 是天关的原因码：

    - PHONE_NOT_REGISTERED、ACCOUNT_DISABLED：没有本系统能用的天关账号（外部人、已离开的人），
      业务系统按 identity 给他用自己的账号。
    - WECHAT_PHONE_REQUIRED：这个微信还没绑定，这次也没验手机号，identity.phone 为空。业务系统认得这个
      openid 就直接放行，不必再让用户授权手机号；不认得就请他授权手机号再登录一次。
    - WECHAT_BIND_REQUIRED：本系统开了用密码绑定微信，这个微信还没绑定。他多半是还没绑定的内部人，
      不要当外部访客：认得这个 openid 才放行，否则把原因码交给小程序，请他输入天关账号和密码绑定。
    """

    reason: str
    message: str
    identity: WechatIdentity


class _Rejected(Exception):
    """天关明确表示授权已失效。"""


class _Unreachable(Exception):
    """天关连不上，或返回了无法判断的结果。"""


def backchannel_logout_endpoint(token_endpoint: str, end_session_endpoint: str) -> str:
    """经后端通道结束天关登录状态的地址。

    天关给出的 end_session_endpoint 是给浏览器跳转用的公网地址，本系统后端未必连得上；
    登出地址和换取 Token 的地址在同一处（…/protocol/openid-connect/token → …/logout），后端一定连得上。
    """
    if token_endpoint.endswith("/token"):
        return token_endpoint.removesuffix("/token") + "/logout"
    return end_session_endpoint


def safe_return_path(value: str | None) -> str:
    """只允许跳回本站的相对路径，防止被用来跳转到别的网站。"""
    if not value or not value.startswith("/") or value.startswith("//") or "\\" in value:
        return "/"
    return value


class AuthFlow:
    def __init__(
        self,
        settings: Settings,
        *,
        provider: Provider,
        verifier: TokenVerifier,
        store: SessionStore,
        http: httpx.AsyncClient,
        core: CoreClient | None = None,
        on_login: OnLogin | None = None,
        users: UserSync | None = None,
        clock: Callable[[], float] = time.time,
    ):
        self.settings = settings
        self._provider = provider
        self._verifier = verifier
        self._store = store
        self._http = http
        self._core = core
        self._on_login = on_login
        self._users = users
        self._clock = clock

    # ── 登录 ────────────────────────────────────────────────

    async def begin_app_login(
        self, redirect_uri: str | None, code_challenge: str | None, method: str | None, app_state: str | None
    ) -> LoginStart:
        """App 跳转登录的开始。回跳地址必须是本系统登记过的；PKCE 只认 S256。"""
        if not redirect_uri or redirect_uri not in self.settings.app_redirect_uris:
            raise LoginFailed("App 的回跳地址没有在本系统登记（TIANGUAN_APP_REDIRECT_URIS）。")
        if method != "S256" or not APP_CHALLENGE.match(code_challenge or ""):
            raise LoginFailed("缺少 PKCE 挑战值：code_challenge（S256）。")
        if app_state is not None and len(app_state) > 512:
            raise LoginFailed("state 太长。")
        app = {"redirect_uri": redirect_uri, "challenge": code_challenge, "state": app_state or ""}
        return await self.begin_login(app=app)

    async def begin_login(
        self, return_to: str | None = None, action: str | None = None, *, app: dict[str, str] | None = None
    ) -> LoginStart:
        """action 为 "update_password" 时，登录后先让用户修改密码（只对账号密码登录的人有效）。"""
        metadata = await self._provider.metadata()
        transaction_id = secrets.token_urlsafe(24)
        state = secrets.token_urlsafe(24)
        nonce = secrets.token_urlsafe(24)
        code_verifier = secrets.token_urlsafe(48)
        challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(code_verifier.encode()).digest()).rstrip(b"=").decode()
        )
        await self._store.set(
            f"login:{transaction_id}",
            {
                "state": state,
                "nonce": nonce,
                "code_verifier": code_verifier,
                "return_to": safe_return_path(return_to),
                **({"app": app} if app else {}),
            },
            LOGIN_TTL,
        )
        params = {
            "client_id": self.settings.client_id,
            "response_type": "code",
            "scope": "openid",
            "redirect_uri": self.settings.redirect_uri,
            "state": state,
            "nonce": nonce,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
        if action in LOGIN_ACTIONS:
            params["kc_action"] = LOGIN_ACTIONS[action]
        query = urlencode(params)
        return LoginStart(f"{metadata.authorization_endpoint}?{query}", transaction_id)

    async def abort_login(self, transaction_id: str | None) -> AppRedirect | None:
        """天关那边取消或出错（回调带 error）。App 跳转登录时回跳 App 告诉它；网页登录返回 None。"""
        if not transaction_id:
            return None
        key = f"login:{transaction_id}"
        transaction = await self._store.get(key)
        await self._store.delete(key)
        app = (transaction or {}).get("app")
        if not app:
            return None
        return self._app_error(app, Unauthenticated("登录被取消或没有完成。"))

    async def complete_login(
        self, *, transaction_id: str | None, state: str | None, code: str | None
    ) -> LoginResult | AppRedirect:
        """网页登录返回 LoginResult；App 跳转登录返回 AppRedirect（成功、失败都回跳 App）。"""
        if not transaction_id or not state or not code:
            raise LoginFailed()
        key = f"login:{transaction_id}"
        transaction = await self._store.get(key)
        # 登录事务只能用一次：先删再校验，授权码重放时这里已经取不到了。
        await self._store.delete(key)
        if transaction is None or not hmac.compare_digest(transaction["state"], state):
            raise LoginFailed()
        app = transaction.get("app")
        if not app:
            return await self._finish_login(transaction, code)
        try:
            tokens, principal = await self._redeem(transaction, code)
        except TianguanError as exc:
            return self._app_error(app, exc)
        # 会话等 App 凭 PKCE 原值来换时才建立：登录码被别的 App 截走也没用
        app_code = secrets.token_urlsafe(32)
        await self._store.set(
            f"appcode:{app_code}",
            {
                "tokens": tokens,
                "principal": principal.to_dict(),
                "challenge": app["challenge"],
                "redirect_uri": app["redirect_uri"],
                "expires_at": int(self._clock()) + APP_CODE_TTL,
            },
            APP_CODE_TTL,
        )
        return AppRedirect(with_query(app["redirect_uri"], {"code": app_code, "state": app["state"]}))

    def _app_error(self, app: dict[str, str], exc: TianguanError) -> AppRedirect:
        params = {"error": exc.code, "message": exc.message, "state": app["state"]}
        return AppRedirect(with_query(app["redirect_uri"], params))

    async def exchange_app_code(
        self, code: str | None, code_verifier: str | None, redirect_uri: str | None
    ) -> TokenLogin:
        """App 拿回跳带的登录码和 PKCE 原值换会话令牌。登录码只能用一次，不论成败。"""
        if not code or not code_verifier or len(code) > 128 or len(code_verifier) > 128:
            raise LoginFailed(APP_CODE_INVALID)
        key = f"appcode:{code}"
        record = await self._store.get(key)
        await self._store.delete(key)
        if (
            record is None
            or record["expires_at"] < self._clock()  # 存储本身也会过期，这里再查一次
            or redirect_uri != record["redirect_uri"]
            or not hmac.compare_digest(s256(code_verifier), record["challenge"])
        ):
            raise LoginFailed(APP_CODE_INVALID)
        principal = Principal.from_dict(record["principal"])
        return await self._establish_token(principal, record["tokens"])

    async def _finish_login(self, transaction: dict[str, Any], code: str) -> LoginResult:
        tokens, principal = await self._redeem(transaction, code)
        session_id, principal = await self._establish(principal, tokens)
        return LoginResult(session_id, principal, transaction["return_to"])

    async def _redeem(self, transaction: dict[str, Any], code: str) -> tuple[dict[str, Any], Principal]:
        """用授权码换 Token 并校验，没有本系统准入时抛 SystemAccessDenied。"""

        metadata = await self._provider.metadata()
        try:
            response = await self._http.post(
                metadata.token_endpoint,
                data={
                    "grant_type": "authorization_code",
                    "code": code,
                    "redirect_uri": self.settings.redirect_uri,
                    "code_verifier": transaction["code_verifier"],
                },
                auth=(self.settings.client_id, self.settings.client_secret),
            )
        except httpx.HTTPError as exc:
            raise TianguanUnavailable() from exc
        if response.status_code >= 500:
            raise TianguanUnavailable()
        if response.status_code != 200:
            log.warning("换取 Token 失败：HTTP %s", response.status_code)
            raise LoginFailed()
        tokens = response.json()

        await self._verifier.verify_id_token(tokens["id_token"], nonce=transaction["nonce"])
        principal = await self._verifier.verify_access_token(tokens["access_token"])
        return tokens, principal

    async def password_login(self, username: str | None, password: str | None) -> TokenLogin:
        """嵌入登录：把登录名和密码连同本系统的密钥交给天关，换取许可后建立服务端会话。

        天关只在管理台为本系统开通了嵌入登录时才接受。准入照常检查，没有本系统准入的人拿不到会话。
        """
        username = (username or "").strip()
        if not username or not password or len(username) > 254 or len(password) > 256:
            raise LoginFailed("请填写登录名和密码。")
        metadata = await self._provider.metadata()
        try:
            response = await self._token_grant(
                metadata.token_endpoint,
                {"grant_type": "password", "username": username, "password": password},
            )
        except httpx.HTTPError as exc:
            raise TianguanUnavailable() from exc
        if response.status_code >= 500:
            raise TianguanUnavailable()
        if response.status_code != 200:
            raise self._password_rejected(response)
        tokens = response.json()
        principal = await self._verifier.verify_access_token(tokens["access_token"])
        return await self._establish_token(principal, tokens)

    async def wechat_login(
        self,
        code: str | None,
        phone_code: str | None = None,
        *,
        username: str | None = None,
        password: str | None = None,
        new_password: str | None = None,
    ) -> TokenLogin:
        """微信小程序登录：把小程序的临时凭证连同本系统的密钥交给天关，由天关向微信核对身份。

        这个微信第一次登录时天关拒绝并给出 WECHAT_PHONE_REQUIRED：请用户点「手机号快捷登录」，
        把 wx.login 的新凭证和手机号凭证一起再交一次。天关按微信核验的手机号对上已有账号后绑定，不自动建号。
        系统打开了「用密码绑定微信」时给出 WECHAT_BIND_REQUIRED：把新凭证连同天关账号（username）和密码再交一次；
        再给出 WECHAT_PASSWORD_CHANGE_REQUIRED 时加上本人设的新密码（new_password）。
        准入照常检查，没有本系统准入的人拿不到会话。
        """
        code, phone_code = (code or "").strip(), (phone_code or "").strip()
        username, password, new_password = (username or "").strip(), password or "", new_password or ""
        if not code or len(code) > 128 or len(phone_code) > 256:
            raise WechatLoginRefused("WECHAT_CODE_INVALID", "缺少微信登录凭证。")
        if len(username) > 64 or len(password) > 128 or len(new_password) > 128:
            raise WechatLoginRefused("LOGIN_FAILED", "账号或密码有误。")
        metadata = await self._provider.metadata()
        form = {"grant_type": WECHAT_GRANT, "code": code}
        if phone_code:
            form["phone_code"] = phone_code
        if username or password:
            form.update(username=username, password=password)
            if new_password:
                form["new_password"] = new_password
        try:
            response = await self._token_grant(metadata.token_endpoint, form)
        except httpx.HTTPError as exc:
            raise TianguanUnavailable() from exc
        if response.status_code >= 500:
            raise TianguanUnavailable()
        if response.status_code != 200:
            try:
                body = response.json()
            except ValueError:
                body = {}
            if body.get("tianguan_error"):
                raise WechatLoginRefused(
                    body["tianguan_error"], body.get("error_description") or None, _identity(body)
                )
            log.warning(
                "微信小程序登录时统一认证返回异常：HTTP %s %s", response.status_code, body.get("error")
            )
            raise WechatLoginRefused("LOGIN_FAILED")
        tokens = response.json()
        principal = await self._verifier.verify_access_token(tokens["access_token"])
        login = await self._establish_token(principal, tokens)
        identity = _identity(tokens)
        if identity is None:
            return login
        return replace(login, identity=WechatIdentity(identity.openid, identity.unionid))

    async def wechat_authenticate(
        self,
        code: str | None,
        phone_code: str | None = None,
        *,
        username: str | None = None,
        password: str | None = None,
        new_password: str | None = None,
    ) -> TokenLogin | UnregisteredWechat:
        """同 wechat_login；天关交还了未登记的微信身份时返回 UnregisteredWechat，不抛异常。"""
        try:
            return await self.wechat_login(
                code, phone_code, username=username, password=password, new_password=new_password
            )
        except WechatLoginRefused as exc:
            if exc.identity is None:
                raise
            return UnregisteredWechat(exc.code, exc.message, exc.identity)

    async def _token_grant(self, endpoint: str, form: dict[str, str]) -> httpx.Response:
        """向天关申请令牌（嵌入、微信登录）。先申请长会话；天关说本系统没配置会话时长（invalid_scope）时，
        改按普通会话再申请一次。每次都先申请长会话，天关改了配置下一次登录就生效。"""
        auth = (self.settings.client_id, self.settings.client_secret)
        response = await self._http.post(
            endpoint, data={**form, "scope": f"openid {OFFLINE_SCOPE}"}, auth=auth
        )
        if response.status_code != 400:
            return response
        try:
            error = response.json().get("error")
        except ValueError:
            error = None
        if error != "invalid_scope":
            return response
        return await self._http.post(endpoint, data={**form, "scope": "openid"}, auth=auth)

    async def _establish_token(self, principal: Principal, tokens: dict[str, Any]) -> TokenLogin:
        """建立用令牌登录的会话。"""
        session_id, principal, lifetime = await self._establish_with(principal, tokens, channel=CHANNEL_TOKEN)
        return TokenLogin(TOKEN_PREFIX + session_id, principal, lifetime)

    def _password_rejected(self, response: httpx.Response) -> LoginFailed:
        try:
            body = response.json()
        except ValueError:
            body = {}
        error, description = body.get("error"), body.get("error_description") or ""
        if error == "unauthorized_client":
            log.warning("统一认证拒绝了嵌入登录：本系统还没有在统一认证管理台开通嵌入登录")
            return LoginFailed("本系统还没有开通嵌入登录，请联系统一认证管理员。")
        if error != "invalid_grant":
            log.warning("嵌入登录时统一认证返回异常：HTTP %s %s", response.status_code, error)
            return LoginFailed()
        return LoginFailed(PASSWORD_LOGIN_ERRORS.get(description, WRONG_PASSWORD))

    async def _establish(
        self, principal: Principal, tokens: dict[str, Any], *, channel: str | None = None
    ) -> tuple[str, Principal]:
        """登录成功后：补上 access_since，建立服务端会话，调用 on_login。返回会话编号和主体。"""
        session_id, principal, _ = await self._establish_with(principal, tokens, channel=channel)
        return session_id, principal

    async def _establish_with(
        self, principal: Principal, tokens: dict[str, Any], *, channel: str | None = None
    ) -> tuple[str, Principal, int]:
        access_since = None
        if self._core is not None and self._core.enabled:
            access = await self._core.get_access(principal.subject)
            if access:
                access_since = access.get("access_since")
        principal = Principal.from_dict({**principal.to_dict(), "access_since": access_since})

        now = int(self._clock())
        session_id = secrets.token_urlsafe(32)
        record = {
            "principal": principal.to_dict(),
            "access_token": tokens["access_token"],
            "refresh_token": tokens.get("refresh_token"),
            "id_token": tokens.get("id_token") or "",
            "created_at": now,
            "csrf": secrets.token_urlsafe(24),
            "outage": False,
            "last_attempt": 0,
        }
        if channel:
            record["channel"] = channel
        lifetime = self.settings.session_max_age
        if channel == CHANNEL_TOKEN and _offline(tokens):
            record["offline"], record["idle"] = True, _offline_idle(tokens)
            record["idle_until"] = now + record["idle"]
            lifetime = self._lifetime(record)
        await self._store.set(f"session:{session_id}", record, lifetime)

        try:
            if self._users is not None and self._users.enabled and principal.is_user:
                await self._users.login(principal)  # 本系统的用户表：新建或更新这个人
            if self._on_login is not None:
                result = self._on_login(principal)
                if inspect.isawaitable(result):
                    await result
        except BaseException:
            # 业务系统没能接纳这个人（如同步本地用户失败）：不留下半成品会话。
            await self._store.delete(f"session:{session_id}")
            raise
        return session_id, principal, lifetime

    # ── 每次请求 ────────────────────────────────────────────

    async def resolve(self, session_id: str | None, *, channel: str | None = None) -> Principal:
        """由会话编号得到主体。Token 过期时自动刷新。

        channel 为 "token" 表示会话编号来自 Authorization 头（嵌入登录），否则来自 Cookie；来路不符的一律不认。
        """
        if not session_id:
            raise Unauthenticated()
        key = f"session:{session_id}"
        data = await self._store.get(key)
        if data is None or data.get("channel") != channel:
            raise Unauthenticated()
        # 会话有总时长上限。存储本身也会过期，这里再查一次，不把安全性寄托在存储的实现上。
        if self._clock() >= data["created_at"] + self._max_age(data) or (
            data.get("offline") and self._clock() >= data.get("idle_until", 0)
        ):
            await self._store.delete(key)
            raise Unauthenticated()
        if self._fresh(data):
            return Principal.from_dict(data["principal"])

        # Refresh Token 用一次就作废，所以同一会话的刷新必须排队，否则并发请求会互相挤掉。
        async with self._store.lock(key):
            data = await self._store.get(key)
            if data is None:
                raise Unauthenticated()
            if self._fresh(data):
                return Principal.from_dict(data["principal"])
            return await self._refresh(key, data)

    async def csrf_token(self, session_id: str | None) -> str | None:
        if not session_id:
            return None
        data = await self._store.get(f"session:{session_id}")
        return data.get("csrf") if data and not data.get("channel") else None

    def _fresh(self, data: dict[str, Any]) -> bool:
        return self._clock() < data["principal"]["expires_at"] - REFRESH_MARGIN

    async def _refresh(self, key: str, data: dict[str, Any]) -> Principal:
        now = self._clock()
        if data.get("outage") and now - data.get("last_attempt", 0) < OUTAGE_RETRY_INTERVAL:
            return self._within_grace(data)

        try:
            tokens = await self._request_refresh(data.get("refresh_token"))
            principal = await self._verifier.verify_access_token(tokens["access_token"])
        except _Rejected:
            await self._store.delete(key)
            raise Unauthenticated() from None
        except (SystemAccessDenied, Unauthenticated):
            # 刷新成功，但新 Token 里已经没有本系统的准入（或 Token 不合法）：立即清除会话。
            await self._store.delete(key)
            raise
        except (_Unreachable, TianguanUnavailable):
            data["outage"] = True
            data["last_attempt"] = now
            await self._save(key, data)
            return self._within_grace(data)

        if principal.subject != data["principal"]["subject"]:
            await self._store.delete(key)
            raise Unauthenticated()

        data["principal"] = {**principal.to_dict(), "access_since": data["principal"].get("access_since")}
        if data.get("offline") and _offline(tokens):
            data["idle"] = _offline_idle(tokens)  # 天关的配置改了，或快到最长时限时，空闲时限跟着变
        if data.get("offline"):
            data["idle_until"] = now + data.get("idle", DEFAULT_OFFLINE_IDLE)
        data["access_token"] = tokens["access_token"]
        data["refresh_token"] = tokens.get("refresh_token", data.get("refresh_token"))
        if tokens.get("id_token"):
            data["id_token"] = tokens["id_token"]
        data["outage"] = False
        data["last_attempt"] = now
        await self._save(key, data)
        refreshed = Principal.from_dict(data["principal"])
        if self._users is not None and self._users.enabled and refreshed.is_user:
            await self._users.refreshed(refreshed)  # 约 5 分钟一次，记下最近使用时间
        return refreshed

    def _within_grace(self, data: dict[str, Any]) -> Principal:
        """天关连不上：从 Token 过期起，在宽限期内继续按旧 Token 的内容放行。"""
        deadline = data["principal"]["expires_at"] + self.settings.outage_grace
        if self.settings.outage_grace > 0 and self._clock() <= deadline:
            return Principal.from_dict(data["principal"], stale=True)
        raise TianguanUnavailable()

    async def _request_refresh(self, refresh_token: str | None) -> dict[str, Any]:
        if not refresh_token:
            raise _Rejected()
        try:
            metadata = await self._provider.metadata()
            response = await self._http.post(
                metadata.token_endpoint,
                data={"grant_type": "refresh_token", "refresh_token": refresh_token},
                auth=(self.settings.client_id, self.settings.client_secret),
            )
        except (httpx.HTTPError, TianguanUnavailable) as exc:
            raise _Unreachable() from exc
        if response.status_code == 200:
            return response.json()
        # 只有天关明确说"授权已失效"（invalid_grant）才算被拒绝。
        # 其他情况（5xx、网关错误、配置问题）都当作连不上，避免一次故障把所有人踢下线。
        if response.status_code in (400, 401):
            try:
                error = response.json().get("error")
            except ValueError:
                error = None
            if error == "invalid_grant":
                raise _Rejected()
        log.warning("刷新 Token 时统一认证返回异常：HTTP %s", response.status_code)
        raise _Unreachable()

    async def _save(self, key: str, data: dict[str, Any]) -> None:
        await self._store.set(key, data, self._lifetime(data))

    def _max_age(self, data: dict[str, Any]) -> int:
        """会话的总时长上限。长会话的总时长由天关在续期时把关，本地只设一个兜底上限。"""
        return OFFLINE_CEILING if data.get("offline") else self.settings.session_max_age

    def _lifetime(self, data: dict[str, Any]) -> int:
        """会话从现在起在存储里还能保留多久：普通会话到总时长上限为止；长会话不用超过空闲时限就过期。"""
        remaining = round(data["created_at"] + self._max_age(data) - self._clock())
        if data.get("offline") and 0 < data.get("idle", 0) < remaining:
            return int(data["idle"])
        return remaining

    # ── 登出 ────────────────────────────────────────────────

    async def revoke(self, session_id: str | None) -> None:
        """嵌入登录的退出：清除会话，并结束天关那边的登录状态（经后端通道，不用跳转）。"""
        if not session_id:
            return
        key = f"session:{session_id}"
        data = await self._store.get(key)
        if data is None or data.get("channel") != CHANNEL_TOKEN:
            return
        await self._store.delete(key)
        if not data.get("refresh_token"):
            return
        try:
            metadata = await self._provider.metadata()
            endpoint = backchannel_logout_endpoint(metadata.token_endpoint, metadata.end_session_endpoint)
            if endpoint:
                await self._http.post(
                    endpoint,
                    data={"refresh_token": data["refresh_token"]},
                    auth=(self.settings.client_id, self.settings.client_secret),
                )
        except (httpx.HTTPError, TianguanUnavailable):
            # 本地会话已经清除；天关那边的登录状态会在闲置后自然失效。
            log.warning("嵌入登录退出时没能通知统一认证，本地会话已清除")

    async def logout(self, session_id: str | None) -> str:
        """清除本地会话，返回接下来要跳转的地址（天关的登出页，或本站首页）。"""
        fallback = self.settings.post_logout_redirect_uri or "/"
        if not session_id:
            return fallback
        key = f"session:{session_id}"
        data = await self._store.get(key)
        if data is None or data.get("channel"):
            return fallback
        await self._store.delete(key)
        try:
            metadata = await self._provider.metadata()
        except TianguanUnavailable:
            return fallback
        if not metadata.end_session_endpoint:
            return fallback
        params = {"id_token_hint": data["id_token"], "client_id": self.settings.client_id}
        if self.settings.post_logout_redirect_uri:
            params["post_logout_redirect_uri"] = self.settings.post_logout_redirect_uri
        return f"{metadata.end_session_endpoint}?{urlencode(params)}"


def _identity(body: dict[str, Any]) -> WechatIdentity | None:
    raw = body.get("tianguan_identity")
    if not isinstance(raw, dict) or not isinstance(raw.get("openid"), str) or not raw["openid"]:
        return None
    text = lambda key: raw[key] if isinstance(raw.get(key), str) else ""  # noqa: E731
    return WechatIdentity(raw["openid"], text("unionid"), text("phone"))
