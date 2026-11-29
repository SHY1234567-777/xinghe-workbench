"""把业务请求转给现有 Node 服务（5174）。

为什么要有这一层：天关会话是 HttpOnly Cookie，业务后端不能自己验（Node 没有 SDK）。
网关验完会话，把「这是谁」放进几个内部请求头交给业务后端；业务后端只认这几个头，
且只接受带 INTERNAL_TOKEN 的请求，绕过网关直连 5174 拿不到任何数据。

转发是白名单式的（config.BIZ_PATHS），没有通配 —— 业务后端以后加的内部接口不会被顺手暴露。
"""

from __future__ import annotations

import logging
from typing import Iterable

import httpx
from fastapi import Request, Response

from tianguan.fastapi import Principal

from .config import SETTINGS

log = logging.getLogger("gateway.proxy")

# 逐跳头，不能转发
_HOP_BY_HOP = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "host",
    "content-length",
    "cookie",          # 天关会话不往下游传，业务后端用不着，少一处泄露面
}

# 回包时不能带回来的头（httpx 已经解压，长度会变）
_DROP_RESPONSE = {"content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"}


def _forward_headers(request: Request, principal: Principal | None) -> dict[str, str]:
    headers = {k.lower(): v for k, v in request.headers.items() if k.lower() not in _HOP_BY_HOP}
    headers["x-internal-token"] = SETTINGS.internal_token
    if principal is not None:
        # 中文姓名不能直接放头里，URL 编码后由业务后端解码
        from urllib.parse import quote

        headers["x-tianguan-issuer"] = principal.issuer
        headers["x-tianguan-sub"] = principal.subject
        headers["x-tianguan-name"] = quote(principal.name or "", safe="")
        headers["x-tianguan-actor"] = principal.actor or ""
    return headers


class BusinessProxy:
    def __init__(self, base_url: str | None = None) -> None:
        self._base_url = (base_url or SETTINGS.biz_api).rstrip("/")
        self._client: httpx.AsyncClient | None = None

    async def start(self) -> None:
        self._client = httpx.AsyncClient(
            base_url=self._base_url,
            timeout=httpx.Timeout(SETTINGS.biz_timeout, connect=5.0),
            follow_redirects=False,
        )

    async def stop(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def forward(self, request: Request, principal: Principal | None) -> Response:
        if self._client is None:
            return Response(
                content='{"error":"GATEWAY_NOT_READY","message":"网关还在启动，请稍后重试。"}',
                status_code=503,
                media_type="application/json",
            )

        url = request.url.path
        if request.url.query:
            url += "?" + request.url.query

        body = await request.body()
        try:
            upstream = await self._client.request(
                request.method,
                url,
                content=body or None,
                headers=_forward_headers(request, principal),
            )
        except httpx.TimeoutException:
            log.warning("业务后端超时：%s %s", request.method, request.url.path)
            return Response(
                content='{"error":"UPSTREAM_TIMEOUT","message":"处理超时，请稍后重试。"}',
                status_code=504,
                media_type="application/json",
            )
        except httpx.HTTPError as exc:
            log.error("业务后端连不上：%s %s（%s）", request.method, request.url.path, exc)
            return Response(
                content='{"error":"UPSTREAM_UNAVAILABLE","message":"后端服务暂时不可用。"}',
                status_code=502,
                media_type="application/json",
            )

        headers = {k: v for k, v in upstream.headers.items() if k.lower() not in _DROP_RESPONSE}
        return Response(content=upstream.content, status_code=upstream.status_code, headers=headers)


def is_biz_path(path: str, prefixes: Iterable[tuple[str, bool]]) -> tuple[str, bool] | None:
    exact = [item for item in prefixes if path == item[0]]
    if exact:
        return exact[0]
    for item in prefixes:
        if path.startswith(item[0] + "/"):
            return item
    return None
