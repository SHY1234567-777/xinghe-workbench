"""FastAPI 接入。

最小用法：

    auth = TianguanAuth.from_env(users=LocalUsers())   # 本系统的用户表接口（UserDirectory），必须接
    auth.install(app)   # 注册 /auth/login、/auth/callback、/auth/logout、登录按钮和统一的错误处理
                        # 开了嵌入登录（TIANGUAN_EMBEDDED_LOGIN=true）时再注册 /auth/token、/auth/token/revoke

    @app.get("/api/orders")
    async def list_orders(principal: Principal = Depends(auth.require_access())):
        ...
"""

from __future__ import annotations

import functools
import html
import time
from collections.abc import Callable, Iterable
from importlib import resources
from typing import Any
from urllib.parse import quote, urlsplit

import httpx
from fastapi import APIRouter, FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response

from .config import Settings
from .errors import CsrfRejected, LoginFailed, TianguanError, Unauthenticated, WechatLoginRefused
from .flow import (
    APP_CODE_INVALID,
    TOKEN_PREFIX,
    AppRedirect,
    AuthFlow,
    LoginResult,
    OnLogin,
    TokenLogin,
    UnregisteredWechat,
    safe_return_path,
)
from .principal import Principal
from .provider import Provider
from .service import CoreClient, DelegationClient, ServiceClient
from .sessions import SessionStore, create_session_store
from .tokens import TokenVerifier
from .users import INTERNAL_NO_USER_TABLE, UserDirectory, UserSync

__all__ = ["Principal", "TianguanAuth", "TianguanHTTPException"]

LOGIN_COOKIE = "tg_login"
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


@functools.cache
def _button_script() -> bytes:
    return resources.files("tianguan").joinpath("assets/tianguan-button.js").read_bytes()


async def serve_button() -> Response:
    """天关登录按钮 <tianguan-button>。公开的静态文件：允许别的域名引用（前后端分开部署时用得上）。"""
    return Response(
        _button_script(),
        media_type="text/javascript; charset=utf-8",
        headers={
            "Cache-Control": "public, max-age=3600",
            "X-Content-Type-Options": "nosniff",
            "Access-Control-Allow-Origin": "*",
            "Cross-Origin-Resource-Policy": "cross-origin",
        },
    )


class TianguanHTTPException(HTTPException):
    def __init__(self, error: TianguanError):
        super().__init__(
            status_code=error.status_code, detail={"error": error.code, "message": error.message}
        )
        self.code = error.code
        self.message = error.message


class TianguanAuth:
    def __init__(
        self,
        settings: Settings,
        *,
        on_login: OnLogin | None = None,
        store: SessionStore | None = None,
        http: httpx.AsyncClient | None = None,
        clock: Callable[[], float] = time.time,
        users: UserDirectory | None = None,
    ):
        """users：本系统在自己的用户表上实现的接口（见 tianguan.users.UserDirectory）。
        打开了人员登录（配置了 TIANGUAN_REDIRECT_URI，或嵌入、微信、App 登录）的系统必须接。
        on_login：每次登录、用户表处理完之后调用，做其他的事。"""
        if users is INTERNAL_NO_USER_TABLE:
            users = None
        elif users is None and (settings.redirect_uri or settings.token_sessions):
            raise ValueError(
                "接入统一认证必须接上本系统的用户表：TianguanAuth(..., users=本系统的 UserDirectory)，见接入说明书第 8 节"
            )

        self.settings = settings
        self._http = http or httpx.AsyncClient(timeout=settings.http_timeout)
        self.provider = Provider(settings, self._http, clock)
        self.verifier = TokenVerifier(settings, self.provider)
        self.service = ServiceClient(settings, self.provider, self._http, clock)
        self.core = CoreClient(settings, self.service, self._http)
        self.delegation = DelegationClient(settings, self.provider, self._http, clock)
        """代用户访问别的系统：auth.delegation.token(此人在本系统的 sub, 目标系统代码)。"""
        self.store = store or create_session_store(settings.session_store)
        self.users = UserSync(settings.issuer, users, self.core, clock)
        """本系统用户表的同步：auth.users.sync(subject)、auth.users.sync_all()。"""
        self.flow = AuthFlow(
            settings,
            provider=self.provider,
            verifier=self.verifier,
            store=self.store,
            http=self._http,
            core=self.core,
            on_login=on_login,
            users=self.users,
            clock=clock,
        )
        self.router = self._build_router()

    @classmethod
    def from_env(
        cls, *, users: UserDirectory | None = None, on_login: OnLogin | None = None, **kwargs: Any
    ) -> TianguanAuth:
        return cls(Settings.from_env(), users=users, on_login=on_login, **kwargs)

    def install(self, app: FastAPI) -> None:
        """注册登录相关的路由和统一的错误处理。"""
        app.include_router(self.router)
        app.add_exception_handler(TianguanHTTPException, self._handle_error)

    # ── 依赖 ────────────────────────────────────────────────

    def require_access(
        self,
        *,
        principal_types: Iterable[str] | None = None,
        allow_bearer: bool = True,
        allow_delegated: bool | Iterable[str] = False,
    ) -> Callable[[Request], Any]:
        """要求来人已登录且有本系统准入，返回主体。

        principal_types 可限定主体类型，如 ("SERVICE",) 表示只允许服务账号调用。
        allow_delegated 接受别的系统代用户发来的令牌（带 act），默认拒绝。True 接受任何代办方；
        给一组系统代码（如 ("ai-assistant",)）则只接受这些。接受后用 principal.actor 区分是不是本人。
        带 Authorization: Bearer 的请求按接口模式校验；否则按浏览器会话校验，写操作同时做跨站请求校验。
        嵌入登录的会话令牌（Bearer tgs_…）不受 allow_bearer 限制，与浏览器会话同等对待，只是不用跨站校验。
        """
        allowed = {t.upper() for t in principal_types} if principal_types else None
        delegated = allow_delegated if isinstance(allow_delegated, bool) else frozenset(allow_delegated)

        async def dependency(request: Request) -> Principal:
            try:
                principal = await self._authenticate(
                    request, allow_bearer=allow_bearer, allow_delegated=delegated
                )
                if allowed is not None and principal.principal_type not in allowed:
                    raise Unauthenticated("这个接口不接受当前类型的调用方。")
            except TianguanError as exc:
                raise TianguanHTTPException(exc) from None
            request.state.tianguan_principal = principal
            return principal

        return dependency

    async def wechat_authenticate(
        self,
        code: str | None,
        phone_code: str | None = None,
        *,
        username: str | None = None,
        password: str | None = None,
        new_password: str | None = None,
    ) -> TokenLogin | UnregisteredWechat:
        """微信小程序登录，给自己写登录接口的后端用（同时服务内部人和外部访客的小程序）。

        天关账号对上、有本系统准入时返回 TokenLogin，用 token_response 交给小程序；天关管理员为本系统打开了
        "交还未登记的微信身份"、而这个人没有能用的天关账号时返回 UnregisteredWechat，由本系统自己给他账号。
        其他情况照 /auth/wechat 抛 WechatLoginRefused、SystemAccessDenied、TianguanUnavailable。
        UnregisteredWechat 里的手机号、openid 不要原样交给小程序。
        用密码绑定微信时把小程序交来的 username、password、new_password 原样传进来，不要记进日志。
        """
        return await self.flow.wechat_authenticate(
            code, phone_code, username=username, password=password, new_password=new_password
        )

    def token_response(self, login: TokenLogin) -> JSONResponse:
        """把 TokenLogin 写成和 /auth/token、/auth/wechat 相同的回答。"""
        return JSONResponse(
            {
                "token": login.token,
                "token_type": "Bearer",
                "expires_in": login.expires_in,
                "principal": login.principal.to_dict(),
            },
            headers={"Cache-Control": "no-store"},
        )

    async def current_principal(self, request: Request) -> Principal | None:
        """已登录则返回主体，否则返回 None。用于"登录与否都能看"的页面。"""
        try:
            return await self._authenticate(request, allow_bearer=False, check_csrf=False)
        except TianguanError:
            return None

    async def csrf_token(self, request: Request) -> str:
        """当前会话的防跨站令牌。前端发写请求时放在 X-CSRF-Token 头里。"""
        return await self.flow.csrf_token(request.cookies.get(self.settings.cookie_name)) or ""

    async def _authenticate(
        self,
        request: Request,
        *,
        allow_bearer: bool,
        check_csrf: bool = True,
        allow_delegated: bool | Iterable[str] = False,
    ) -> Principal:
        authorization = request.headers.get("authorization", "")
        bearer = authorization[7:].strip() if authorization[:7].lower() == "bearer " else ""
        if bearer.startswith(TOKEN_PREFIX):
            # 嵌入登录的会话令牌：只在头里，浏览器不会自动带上，所以不需要跨站请求校验。
            if not self.settings.token_sessions:
                raise Unauthenticated()
            return await self.flow.resolve(bearer.removeprefix(TOKEN_PREFIX), channel="token")
        if allow_bearer and bearer:
            return await self.verifier.verify_access_token(bearer, allow_delegated=allow_delegated)

        session_id = request.cookies.get(self.settings.cookie_name)
        principal = await self.flow.resolve(session_id)
        if check_csrf and request.method not in SAFE_METHODS:
            await self._check_csrf(request, session_id)
        return principal

    async def _check_csrf(self, request: Request, session_id: str | None) -> None:
        """写操作的跨站请求校验：带正确的 X-CSRF-Token，或请求来源就是本站，二者满足其一。"""
        header_token = request.headers.get("x-csrf-token")
        if header_token:
            expected = await self.flow.csrf_token(session_id)
            if expected and header_token == expected:
                return
            raise CsrfRejected()
        source = request.headers.get("origin") or request.headers.get("referer")
        if source and self._same_origin(source, request):
            return
        raise CsrfRejected()

    def _same_origin(self, source: str, request: Request) -> bool:
        parsed = urlsplit(source)
        origin = f"{parsed.scheme}://{parsed.netloc}"
        allowed = set()
        if self.settings.redirect_uri:
            own = urlsplit(self.settings.redirect_uri)
            allowed.add(f"{own.scheme}://{own.netloc}")
        else:
            allowed.add(f"{request.url.scheme}://{request.headers.get('host', '')}")
        return origin in allowed

    # ── 路由 ────────────────────────────────────────────────

    def _build_router(self) -> APIRouter:
        router = APIRouter(prefix="/auth", include_in_schema=False)
        settings = self.settings

        @router.get("/login")
        async def login(
            request: Request, return_to: str | None = None, action: str | None = None
        ) -> Response:
            try:
                start = await self.flow.begin_login(return_to, action)
            except TianguanError as exc:
                raise TianguanHTTPException(exc) from None
            response = RedirectResponse(start.redirect_url, status_code=302)
            response.set_cookie(
                LOGIN_COOKIE,
                start.transaction_id,
                max_age=600,
                httponly=True,
                secure=settings.cookie_secure,
                samesite="lax",
                path=settings.base_path + "/auth",
            )
            return response

        @router.get("/callback")
        async def callback(
            request: Request,
            code: str | None = None,
            state: str | None = None,
            error: str | None = None,
        ) -> Response:
            transaction_id = request.cookies.get(LOGIN_COOKIE)
            try:
                if error:
                    aborted = await self.flow.abort_login(transaction_id)
                    if aborted is None:
                        raise Unauthenticated("登录被取消或没有完成。")
                    result: LoginResult | AppRedirect = aborted
                else:
                    result = await self.flow.complete_login(
                        transaction_id=transaction_id, state=state, code=code
                    )
            except TianguanError as exc:
                raise TianguanHTTPException(exc) from None
            if isinstance(result, AppRedirect):
                # App 跳转登录：回跳 App，浏览器里不留会话
                response = RedirectResponse(result.url, status_code=302)
                response.delete_cookie(LOGIN_COOKIE, path=settings.base_path + "/auth")
                response.headers["Cache-Control"] = "no-store"
                return response
            response = RedirectResponse(result.return_to, status_code=302)
            response.delete_cookie(LOGIN_COOKIE, path=settings.base_path + "/auth")
            response.set_cookie(
                settings.cookie_name,
                result.session_id,
                max_age=settings.session_max_age,
                httponly=True,
                secure=settings.cookie_secure,
                samesite="lax",
                path="/",
            )
            return response

        async def do_logout(request: Request) -> Response:
            target = await self.flow.logout(request.cookies.get(settings.cookie_name))
            response = RedirectResponse(target, status_code=303)
            response.delete_cookie(settings.cookie_name, path="/")
            return response

        router.add_api_route("/logout", do_logout, methods=["GET", "POST"])
        router.add_api_route("/assets/tianguan-button.js", serve_button, methods=["GET", "HEAD"])
        if settings.app_login:
            self._add_app_routes(router)
        if settings.token_sessions:
            self._add_token_routes(router)
        return router

    def _add_app_routes(self, router: APIRouter) -> None:
        """App 跳转登录（RFC 8252）：App 用系统浏览器打开 /auth/app/login，登录完回跳 App，再凭 PKCE 原值换会话令牌。"""
        settings = self.settings

        @router.get("/app/login")
        async def app_login(
            redirect_uri: str | None = None,
            code_challenge: str | None = None,
            code_challenge_method: str | None = None,
            state: str | None = None,
        ) -> Response:
            try:
                start = await self.flow.begin_app_login(
                    redirect_uri, code_challenge, code_challenge_method, state
                )
            except TianguanError as exc:
                raise TianguanHTTPException(exc) from None
            response = RedirectResponse(start.redirect_url, status_code=302)
            response.set_cookie(
                LOGIN_COOKIE,
                start.transaction_id,
                max_age=600,
                httponly=True,
                secure=settings.cookie_secure,
                samesite="lax",
                path=settings.base_path + "/auth",
            )
            return response

        @router.post("/app/token")
        async def app_token(request: Request) -> Response:
            try:
                try:
                    body = await request.json()
                except ValueError:
                    body = None
                if not isinstance(body, dict):
                    raise LoginFailed('请求体要是 JSON：{"code": …, "code_verifier": …, "redirect_uri": …}')
                values = [body.get(k) for k in ("code", "code_verifier", "redirect_uri")]
                if not all(isinstance(v, str) for v in values):
                    raise LoginFailed(APP_CODE_INVALID)
                result = await self.flow.exchange_app_code(*values)
            except TianguanError as exc:
                return _json_error(exc)
            return JSONResponse(
                {
                    "token": result.token,
                    "token_type": "Bearer",
                    "expires_in": result.expires_in,
                    "principal": result.principal.to_dict(),
                },
                headers={"Cache-Control": "no-store"},
            )

    def _add_token_routes(self, router: APIRouter) -> None:
        """嵌入登录、微信小程序登录：小程序、App 把凭证交给本系统后端，换回会话令牌；不跳转、不用 Cookie。"""

        issued = self.token_response

        if self.settings.wechat_login:

            @router.post("/wechat")
            async def wechat(request: Request) -> Response:
                try:
                    try:
                        body = await request.json()
                    except ValueError:
                        body = None
                    if not isinstance(body, dict) or not isinstance(body.get("code"), str):
                        raise WechatLoginRefused(
                            "WECHAT_CODE_INVALID",
                            '请求体要是 JSON：{"code": …, 可选 "phone_code" 或 "username"、"password"、"new_password"}',
                        )

                    def text(name: str) -> str | None:
                        value = body.get(name)
                        return value if isinstance(value, str) else None

                    result = await self.flow.wechat_login(
                        body["code"],
                        text("phone_code"),
                        username=text("username"),
                        password=text("password"),
                        new_password=text("new_password"),
                    )
                except TianguanError as exc:
                    return _json_error(exc)
                return issued(result)

        if not self.settings.embedded_login:
            self._add_revoke_route(router)
            return

        @router.post("/token")
        async def token(request: Request) -> Response:
            try:
                try:
                    body = await request.json()
                except ValueError:
                    body = None
                if not isinstance(body, dict):
                    raise LoginFailed('请求体要是 JSON：{"username": …, "password": …}')
                username, password = body.get("username"), body.get("password")
                if not isinstance(username, str) or not isinstance(password, str):
                    raise LoginFailed("请填写登录名和密码。")
                result = await self.flow.password_login(username, password)
            except TianguanError as exc:
                return _json_error(exc)
            return issued(result)

        self._add_revoke_route(router)

    def _add_revoke_route(self, router: APIRouter) -> None:
        @router.post("/token/revoke")
        async def revoke(request: Request) -> Response:
            authorization = request.headers.get("authorization", "")
            bearer = authorization[7:].strip() if authorization[:7].lower() == "bearer " else ""
            if bearer.startswith(TOKEN_PREFIX):
                await self.flow.revoke(bearer.removeprefix(TOKEN_PREFIX))
            return Response(status_code=204, headers={"Cache-Control": "no-store"})

    # ── 错误处理 ────────────────────────────────────────────

    async def _handle_error(self, request: Request, exc: TianguanHTTPException) -> Response:
        wants_html = "text/html" in request.headers.get("accept", "") and not request.url.path.startswith(
            "/api/"
        )
        if not wants_html:
            return JSONResponse({"error": exc.code, "message": exc.message}, status_code=exc.status_code)
        if exc.code == "UNAUTHENTICATED" and request.method == "GET":
            base = self.settings.base_path
            target = request.url.path
            if base and target != base and not target.startswith(base + "/"):
                target = base + target  # 反向代理转发时去掉了前缀
            target += f"?{request.url.query}" if request.url.query else ""
            return RedirectResponse(
                f"{base}/auth/login?return_to={quote(safe_return_path(target), safe='')}", 302
            )
        return HTMLResponse(
            _error_page(exc.code, exc.message, self.settings.base_path), status_code=exc.status_code
        )


def _json_error(error: TianguanError) -> JSONResponse:
    return JSONResponse(
        {"error": error.code, "message": error.message},
        status_code=error.status_code,
        headers={"Cache-Control": "no-store"},
    )


def _error_page(code: str, message: str, base: str = "") -> str:
    titles = {
        "SYSTEM_ACCESS_DENIED": "没有进入本系统的权限",
        "TIANGUAN_UNAVAILABLE": "统一登录服务暂时不可用",
        "LOGIN_FAILED": "登录没有完成",
        "UNAUTHENTICATED": "需要重新登录",
        "CSRF_REJECTED": "请求没有通过校验",
    }
    title = titles.get(code, "出错了")
    return f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>{html.escape(title)}</title>
<style>
body{{margin:0;background:#e8eef0;color:#1d2730;font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;line-height:1.7}}
main{{max-width:480px;margin:18vh auto 0;padding:0 20px}}
h1{{font-family:"Songti SC","Noto Serif CJK SC",STSong,SimSun,serif;font-size:26px;margin:0 0 12px}}
p{{margin:0 0 20px;color:#55626d}} a{{color:#1d2730}}
small{{color:#55626d}}
@media (prefers-color-scheme: dark){{body{{background:#142131;color:#e3eaed}}p,small{{color:#9fb0bb}}a{{color:#e3eaed}}}}
</style></head><body><main>
<h1>{html.escape(title)}</h1>
<p>{html.escape(message)}</p>
<p><a href="{html.escape(base)}/auth/login">重新登录</a>　<a href="{html.escape(base)}/auth/logout">退出当前账号</a></p>
<small>错误码：{html.escape(code)}</small>
</main></body></html>"""
