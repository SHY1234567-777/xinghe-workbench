"""星禾·教师智能工作台 · 天关网关（Python FastAPI）。

职责，按优先级：
1. 登录：/auth/login、/auth/callback、/auth/logout 由天关 SDK（过所）提供，本文件不写 OIDC。
2. 鉴权：所有 /api/* 业务接口先过天关会话校验；没登录 401，没准入 403。
3. 转发：验完把身份塞进内部请求头，转给现有 Node 业务服务（5174）。
4. 星使：只读连接器挂在 /agent/v1（见 xingshi.py）。

为什么不用 Node 写这一层：天关只提供 Python（FastAPI）和 Go 两版 SDK，明确要求不要手写
登录流程和凭证校验。项目主体是 Node，所以鉴权单独起一个 Python 进程，Node 那边保持不动。
"""

from __future__ import annotations

import json
import logging
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response

from tianguan.fastapi import TianguanAuth

from . import db, data_api, store
from .config import SETTINGS, match_biz_path
from .proxy import BusinessProxy
from .routes import LocalPermissionDenied, build_router
from .users import LocalUsers
from . import delegated, xingshi, photo_api


class JsonFormatter(logging.Formatter):
    """结构化日志：一行一个 JSON 对象，带 request_id，方便 nginx → gateway → Node 三层串起来。"""

    def format(self, record: logging.LogRecord) -> str:
        data = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(record.created))
            + f".{int(record.msecs):03d}Z",
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        req_id = getattr(record, "request_id", None)
        if req_id:
            data["request_id"] = req_id
        if record.exc_info:
            data["exc"] = self.formatException(record.exc_info)
        return json.dumps(data, ensure_ascii=False)


def _setup_logging() -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(logging.INFO)


_setup_logging()
log = logging.getLogger("gateway")

PROXY = BusinessProxy()


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    store.init_store()
    await PROXY.start()
    log.info("网关就绪：业务后端 %s，数据库 %s", SETTINGS.biz_api, SETTINGS.db_path)
    yield
    await PROXY.stop()


def create_app() -> FastAPI:
    app = FastAPI(
        title="星禾·教师智能工作台 · 网关",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )

    auth = TianguanAuth.from_env(users=LocalUsers())
    auth.install(app)  # 注册 /auth/*，并把天关的错误统一成 {"error","message"}
    app.state.tianguan = auth  # 测试和排障时能拿到会话存储

    require_user = auth.require_access()  # 只建一次，全局复用

    app.include_router(build_router(auth, require_user))
    app.include_router(data_api.build_router(require_user))
    app.include_router(data_api.build_public_router())
    app.include_router(data_api.build_internal_router(auth))  # 业务服务内部取数，外网到不了  # 学生填问卷：匿名，只读开放中的问卷
    app.include_router(photo_api.build_router(require_user))  # 照片仓库：/api/photo/*，存 VPS 本地卷
    app.include_router(delegated.build_router(auth, require_user))  # 教务委派查询：/api/edu/*
    xingshi.install(app, auth)  # 星使只读连接器：/agent/v1/manifest、/agent/v1/releases/<版本>/invoke

    @app.middleware("http")
    async def request_id_middleware(request: Request, call_next):
        """给每个请求生成 request_id，注入日志上下文，并写进响应头。

        前端和 nginx 日志都能拿到同一个 id，跨层排查不用靠时间戳猜。
        """
        req_id = request.headers.get("x-request-id") or uuid.uuid4().hex
        request.state.request_id = req_id
        start = time.perf_counter()
        response = await call_next(request)
        elapsed_ms = (time.perf_counter() - start) * 1000
        response.headers["x-request-id"] = req_id
        log.info(
            "%s %s -> %d %.1fms",
            request.method,
            request.url.path,
            response.status_code,
            elapsed_ms,
            extra={"request_id": req_id},
        )
        return response

    @app.exception_handler(LocalPermissionDenied)
    async def _local_denied(request: Request, exc: LocalPermissionDenied) -> JSONResponse:
        return JSONResponse(
            {"error": "LOCAL_PERMISSION_DENIED", "message": exc.message},
            status_code=403,
            headers={"Cache-Control": "no-store"},
        )

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception) -> JSONResponse:
        """统一兜底：任何没被具体处理器接住的异常，都输出同一种 JSON 结构，
        而不是 FastAPI 默认的纯文本 500。前端只判断 error/message 两个字段。"""
        req_id = getattr(request.state, "request_id", "")
        log.exception("未处理异常 %s %s", request.method, request.url.path, extra={"request_id": req_id})
        return JSONResponse(
            {"error": "INTERNAL_ERROR", "message": "服务器开小差了，请稍后再试"},
            status_code=500,
        )

    @app.api_route("/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
                   include_in_schema=False)
    async def forward_to_business(request: Request, path: str) -> Response:
        """白名单转发。不在名单里的一律 404，避免顺手暴露业务后端的内部接口。"""
        full_path = "/" + path if path else "/"
        hit = match_biz_path(full_path)
        if hit is None:
            return JSONResponse({"error": "NOT_FOUND", "message": "没有这个接口。"}, status_code=404)

        principal = None
        if hit[1]:
            principal = await require_user(request)  # 未登录/无准入时抛 TianguanHTTPException，由 SDK 输出
        return await PROXY.forward(request, principal)

    return app


app = create_app()
