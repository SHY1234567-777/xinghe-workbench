"""网关配置。所有值来自环境变量，.env 由 python-dotenv 载入。

天关自己的配置（TIANGUAN_*）不在这里读——SDK 的 TianguanAuth.from_env() 直接读环境变量，
这里只放本网关自己的开关。
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def _bool(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _list(name: str, default: str = "") -> tuple[str, ...]:
    raw = os.getenv(name, default)
    return tuple(item.strip() for item in raw.replace("\n", ",").split(",") if item.strip())


def _path(name: str, default: str) -> Path:
    raw = os.getenv(name, default)
    path = Path(raw)
    return path if path.is_absolute() else (BASE_DIR / path).resolve()


@dataclass(frozen=True)
class GatewaySettings:
    """本网关自己的配置；天关的配置由 SDK 从 TIANGUAN_* 读。"""

    db_path: Path = field(default_factory=lambda: _path("GATEWAY_DB", "data/gateway.db"))

    db_url: str = field(default_factory=lambda: os.getenv("DATABASE_URL", ""))
    """数据库连接串。留空 = 用 SQLite（db_path）；填 postgresql://... = 用 PostgreSQL。
    生产环境（docker compose）会注入 postgresql://xinghe:...@postgres:5432/xinghe。
    本地开发不填，继续走 SQLite 单文件，零依赖。"""

    db_pool_size: int = field(default_factory=lambda: _int("DB_POOL_SIZE", 10))
    db_max_overflow: int = field(default_factory=lambda: _int("DB_MAX_OVERFLOW", 5))

    biz_api: str = field(default_factory=lambda: os.getenv("BIZ_API", "http://127.0.0.1:5174").rstrip("/"))
    """业务后端（现有 Node 服务）的地址。只允许本机或容器内网，不要对外暴露。"""

    internal_token: str = field(default_factory=lambda: os.getenv("INTERNAL_TOKEN", ""))
    """网关调用业务后端时带的共享口令；业务后端据此确认请求来自网关而不是绕过网关的直连。"""

    biz_timeout: float = field(default_factory=lambda: float(os.getenv("BIZ_TIMEOUT", "300")))
    """/asr、/ai 这类接口可能跑几十秒，读超时给足。"""

    admin_subs: frozenset[str] = field(default_factory=lambda: frozenset(_list("GATEWAY_ADMIN_SUBS")))
    """写死的管理员天关编号（64 位十六进制）。一般不用，用 CLI 把人设成 admin 更方便。"""

    bootstrap_first_admin: bool = field(default_factory=lambda: _bool("GATEWAY_BOOTSTRAP_FIRST_ADMIN", True))
    """用户表为空时，第一个登录的人自动成为管理员。只在首次部署时生效，之后无影响。"""

    static_dir: Path = field(default_factory=lambda: _path("GATEWAY_STATIC_DIR", "../../xinghe-workbench"))

    photo_dir: Path = field(default_factory=lambda: _path("PHOTO_DIR", "data/photos"))
    """照片文件存放目录。生产由 compose 注入 PHOTO_DIR=/app/data/photos（gateway 数据卷），
    本地开发默认落到项目内 data/photos。用 _path 保证相对路径按 BASE_DIR 解析。"""

    public_base_url: str = field(
        default_factory=lambda: os.getenv("PUBLIC_BASE_URL", "http://localhost:5173").rstrip("/")
    )
    """浏览器看到的对外地址。星使清单里的调用地址、回调校验都以它为准。"""

    xingshi_enabled: bool = field(default_factory=lambda: _bool("XINGSHI_ENABLED", True))
    xingshi_version: str = field(default_factory=lambda: os.getenv("XINGSHI_VERSION", "1.0.0"))
    xingshi_allow_http: bool = field(default_factory=lambda: _bool("XINGSHI_ALLOW_HTTP", True))
    """星使要求调用地址是 HTTPS；本机联调时才允许 http（星使那边也要开本机 HTTP 接入）。"""

    edu_base_url: str = field(default_factory=lambda: os.getenv("EDU_BASE_URL", "https://cons.singho-global.com").rstrip("/"))
    """教务系统的对外地址。委派接口挂在它下面的 /api/v1/delegated/。"""

    edu_system_code: str = field(default_factory=lambda: os.getenv("EDU_SYSTEM_CODE", "singho-tms"))
    """教务在天关注册的系统代码（委派的 audience）。实测 = singho-tms。"""

    edu_timeout: float = field(default_factory=lambda: float(os.getenv("EDU_TIMEOUT", "15")))
    """调教务委派接口的超时（秒）。"""


SETTINGS = GatewaySettings()

# 业务后端的接口白名单。只有这些前缀会被转发，其余一律 404 —— 不做「通配转发」，
# 避免哪天业务后端加了内部接口，被网关顺手暴露出去。
BIZ_PATHS: tuple[tuple[str, bool], ...] = (
    # (路径前缀, 是否需要登录)
    ("/api/remind/tick", False),   # 外部定时器唤醒：自己的 token 校验在业务后端里，不带浏览器会话
    ("/api/clawbot/qr", False),    # 绑定二维码：给 <img> 用，带的是服务端生成的随机 key
    ("/api/wechat/inbound", False),  # 微信对话入站：服务器对服务器，靠 x-inbound-token 自校验，不能要求浏览器会话
    ("/asr", True),
    ("/asr/status", True),
    ("/analyze", True),
    ("/export/feedback", True),
    ("/ai", True),
    ("/api/wechat", True),
    ("/api/remind", True),
    ("/api/clawbot", True),
    ("/api/template/parse", True),
)


def match_biz_path(path: str) -> tuple[str, bool] | None:
    """返回 (命中的前缀, 是否需要登录)。精确匹配优先，其次按前缀匹配。"""
    exact = [item for item in BIZ_PATHS if path == item[0]]
    if exact:
        return exact[0]
    for item in BIZ_PATHS:
        if item[0] != "/" and path.startswith(item[0] + "/"):
            return item
    return None
