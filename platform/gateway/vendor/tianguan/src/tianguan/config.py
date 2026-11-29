"""SDK 配置。全部来自环境变量，前缀 TIANGUAN_。"""

from __future__ import annotations

import os
import re
from collections.abc import Mapping
from dataclasses import dataclass
from urllib.parse import urlsplit

# 不能用作 App 回跳地址的协议：http 可能被同一网络里的人截走，其余能在浏览器里执行代码或读本地文件
_BANNED_SCHEMES = {"http", "javascript", "data", "file", "vbscript", "about", "blob", "ftp", "ws", "wss"}
_CUSTOM_SCHEME = re.compile(r"^[a-z][a-z0-9+.-]*\.[a-z0-9+.-]+$")


def check_app_redirect_uri(uri: str) -> str | None:
    """App 回跳地址不合格时返回原因，合格时返回 None。

    两种写法：https 的通用链接（Universal Link / App Link），或倒写域名的自定义协议（如 com.example.crm:/auth），
    后者是 RFC 8252 的要求，避免和别的 App 撞上。不能带 #。
    """
    parts = urlsplit(uri)
    scheme = parts.scheme.lower()
    if not scheme or parts.fragment or "#" in uri:
        return "要写完整的地址，不能带 #"
    if scheme in _BANNED_SCHEMES:
        return f"不能用 {scheme}:"
    if scheme == "https":
        return None if parts.netloc else "https 地址要有域名"
    if not _CUSTOM_SCHEME.match(scheme):
        return "自定义协议要用倒写的域名，如 com.example.crm:/auth"
    return None


@dataclass(frozen=True)
class Settings:
    issuer: str
    """天关的签发地址，如 https://auth.example.com/realms/group-prod。必须和 Token 里的 iss 完全一致。"""

    client_id: str
    client_secret: str
    redirect_uri: str = ""
    """登录回调地址，如 https://crm.example.com/auth/callback。只做接口校验（API 模式）时可以不填。"""

    system_code: str = ""
    """本系统在天关注册的系统代码。默认与 client_id 相同。"""

    post_logout_redirect_uri: str = ""
    core_api: str = ""
    """门籍（天关核心服务）的地址。填了才能取得 access_since。"""

    session_store: str = "memory://"
    """会话存储。memory:// 只适合单进程开发；生产用 redis://主机:端口/库。"""

    outage_grace: int = 1800
    """天关连不上时，已登录会话还能继续使用多久（秒）。设为 0 表示不宽限。"""

    issuer_internal_url: str = ""
    """可选。本系统从内网访问天关的地址；只用来读取配置和密钥，不影响 iss 校验。"""

    cookie_name: str = "tg_session"
    session_max_age: int = 43200
    """本地会话最长保留时间（秒）。默认 12 小时，与天关的会话上限一致。"""

    http_timeout: float = 5.0
    clock_skew: int = 30

    embedded_login: bool = False
    """嵌入登录：小程序、App 不跳转天关，把登录名和密码交给本系统后端，由 SDK 发给天关换取许可。
    打开后注册 POST /auth/token 和 POST /auth/token/revoke。还要天关管理员在管理台为本系统开通。"""

    wechat_login: bool = False
    """微信小程序登录：小程序把 wx.login 得到的临时凭证交给本系统后端，由 SDK 交给天关换取许可。
    打开后注册 POST /auth/wechat 和 POST /auth/token/revoke。还要在天关管理台的系统页填上小程序的 AppID 和 AppSecret。"""

    app_redirect_uris: tuple[str, ...] = ()
    """App 跳转登录：App 用系统浏览器打开 /auth/app/login，登录完回跳到这里列出的地址之一（精确匹配）。
    环境变量里用逗号或空格分隔。填了才注册 GET /auth/app/login、POST /auth/app/token 和 POST /auth/token/revoke。"""

    def __post_init__(self) -> None:
        uris = self.app_redirect_uris
        if isinstance(uris, str):
            uris = tuple(u for u in re.split(r"[\s,]+", uris) if u)
        object.__setattr__(self, "app_redirect_uris", tuple(uris))
        for uri in self.app_redirect_uris:
            problem = check_app_redirect_uri(uri)
            if problem:
                raise ValueError(f"TIANGUAN_APP_REDIRECT_URIS 里的 {uri} 不能用：{problem}")
        object.__setattr__(self, "issuer", self.issuer.rstrip("/"))
        object.__setattr__(self, "issuer_internal_url", self.issuer_internal_url.rstrip("/"))
        object.__setattr__(self, "core_api", self.core_api.rstrip("/"))
        if not self.system_code:
            object.__setattr__(self, "system_code", self.client_id)
        missing = [name for name in ("issuer", "client_id", "client_secret") if not getattr(self, name)]
        if missing:
            names = "、".join(f"TIANGUAN_{name.upper()}" for name in missing)
            raise ValueError(f"缺少必填配置：{names}")

    @property
    def app_login(self) -> bool:
        """填了 App 回跳地址就打开 App 跳转登录。"""
        return bool(self.app_redirect_uris)

    @property
    def token_sessions(self) -> bool:
        """是否认会话令牌（tgs_…）：嵌入登录、微信小程序登录、App 跳转登录都发会话令牌。"""
        return self.embedded_login or self.wechat_login or self.app_login

    @property
    def cookie_secure(self) -> bool:
        return self.redirect_uri.startswith("https://")

    @property
    def base_path(self) -> str:
        """SDK 路由在站点上的前缀，从 redirect_uri 推出：回调地址是 https://host/crm/auth/callback 时为 /crm，
        挂在站点根上或回调地址不以 /auth/callback 结尾时为空。登录过程的 Cookie、未登录时的跳转和错误页上的链接
        都加上这个前缀，本系统挂在子路径下（反向代理按前缀转发）也能登录。"""
        path = urlsplit(self.redirect_uri).path
        return path.removesuffix("/auth/callback") if path.endswith("/auth/callback") else ""

    @property
    def required_role(self) -> str:
        return f"system:{self.system_code}"

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None, prefix: str = "TIANGUAN_") -> Settings:
        env = os.environ if env is None else env

        def get(name: str, default: str = "") -> str:
            return env.get(prefix + name, default).strip()

        return cls(
            issuer=get("ISSUER"),
            client_id=get("CLIENT_ID"),
            client_secret=get("CLIENT_SECRET"),
            redirect_uri=get("REDIRECT_URI"),
            system_code=get("SYSTEM_CODE"),
            post_logout_redirect_uri=get("POST_LOGOUT_REDIRECT_URI"),
            core_api=get("CORE_API"),
            session_store=get("SESSION_STORE", "memory://"),
            outage_grace=int(get("OUTAGE_GRACE", "1800")),
            issuer_internal_url=get("ISSUER_INTERNAL_URL"),
            cookie_name=get("COOKIE_NAME", "tg_session"),
            session_max_age=int(get("SESSION_MAX_AGE", "43200")),
            embedded_login=get("EMBEDDED_LOGIN").lower() in ("1", "true", "yes", "on"),
            wechat_login=get("WECHAT_LOGIN").lower() in ("1", "true", "yes", "on"),
            app_redirect_uris=get("APP_REDIRECT_URIS"),  # type: ignore[arg-type]
        )
