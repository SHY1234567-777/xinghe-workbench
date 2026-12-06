"""星使只读连接器。

星使能做什么：拿着天关签发的「用户委派令牌」调本系统的只读接口，令牌里的代办方必须是
星使的代码（默认 ai-assistant）。SDK 负责验签、校验授权和参数、限制返回体积；本文件只声明
「有哪些操作」和「这个人能看到什么」。

**只读**是这个 SDK 的硬约束：没有写操作，也没有推送。工作台的微信提醒推送走的是
现有 /api/remind 那条链路（ClawBot），和星使无关。

当前只开放 workbench.me：课表、待办、学生这些数据还在云端，按云账号的 RLS 隔离，
网关读不到。等数据迁到自建后端后，在这里加 Operation 就能开放，authorize 里要按
本人在本地用户表里的身份收窄范围。
"""

from __future__ import annotations

import logging

from tianguan import Principal
from xingshi_connector import (
    Authorization,
    Code,
    Config,
    Connector,
    ConnectorError,
    Limits,
    Operation,
    QueryRequest,
)

from . import db
from .config import SETTINGS

log = logging.getLogger("gateway.xingshi")

PERMISSION_READ = "workbench.read"


async def authorize(person: Principal, permission: str) -> Authorization[dict]:
    """每次调用都重新查本地用户表，不信令牌里的过期信息。"""
    user = db.find_user(person.issuer, person.subject)
    if user is None:
        raise ConnectorError(Code.FORBIDDEN, "你还没有登录过工作台，先在浏览器里登录一次。")
    if permission != PERMISSION_READ:
        raise ConnectorError(Code.FORBIDDEN, "你没有查看工作台信息的权限。")
    scope = {
        "sub": user["tianguan_sub"],
        "name": user.get("name") or person.name or "",
        "role": user.get("role") or "member",
        "cloud_bound": bool(user.get("cloud_phone")),
        "first_login_at": user.get("first_login_at") or "",
    }
    return Authorization(scope=scope)


async def workbench_me(request: QueryRequest[dict]) -> dict:
    """只回本人的身份信息，不回别人的。"""
    return dict(request.scope)


def install(app, auth) -> None:
    if not SETTINGS.xingshi_enabled:
        log.info("星使连接器已关闭（XINGSHI_ENABLED=0）")
        return

    endpoint = f"{SETTINGS.public_base_url}/agent/v1/releases/{SETTINGS.xingshi_version}/invoke"
    connector = Connector(
        auth,
        Config(
            version=SETTINGS.xingshi_version,
            title="星禾·教师智能工作台",
            description="查询当前老师在星禾·教师智能工作台里的身份与绑定状态，只读。",
            endpoint=endpoint,
            allow_http=SETTINGS.xingshi_allow_http,
            limits=Limits(timeout_ms=10_000, max_result_bytes=16 << 10),
            logger=log,
            authorize=authorize,
            operations=[
                Operation(
                    name="workbench.me",
                    description="你在这个工作台里的身份：显示名、角色、是否已绑定云账号、首次登录时间。",
                    permission=PERMISSION_READ,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "properties": {},
                    },
                    query=workbench_me,
                )
            ],
        ),
    )
    connector.install(app)
    log.info("星使连接器已挂载：%s", endpoint)
