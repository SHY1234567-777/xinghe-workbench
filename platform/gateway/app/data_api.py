"""自建数据接口。前端把它当「云」用，接口形状对齐原来云 SDK 的返回。

三个入口：
  GET  /api/data   取当前老师那一份完整数据
  PUT  /api/data   整份覆盖保存（前端是整份推的，这里保持一致）
  POST /api/db     问卷两张表的通用读写（select / insert / upsert / update / delete）

所有入口都要求天关会话；写操作还要过防跨站（由 require_access 统一处理）。
"""

from __future__ import annotations

import json
import logging

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from tianguan.fastapi import Principal

from . import db, store
from .config import SETTINGS

log = logging.getLogger("gateway.data")


class PayloadBody(BaseModel):
    payload: dict


class DbBody(BaseModel):
    op: str = Field(pattern="^(select|insert|upsert|update|delete)$")
    table: str = Field(max_length=64)
    filters: list[list] = Field(default_factory=list)
    values: dict | None = None
    limit: int = 0


def build_router(require_user) -> APIRouter:
    router = APIRouter(prefix="/api", include_in_schema=False)

    @router.get("/data")
    async def get_data(principal: Principal = Depends(require_user)) -> dict:
        row = store.get_workbench(principal.subject)
        if row is None:
            return {"ok": True, "payload": None, "updated_at": None}
        return {
            "ok": True,
            "payload": json.loads(row["payload"]),
            "updated_at": row["updated_at"],
            "owner_name": row["owner_name"],
        }

    @router.put("/data")
    async def put_data(body: PayloadBody, principal: Principal = Depends(require_user)) -> dict:
        try:
            at = store.put_workbench(principal.subject, body.payload, principal.name)
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}
        return {"ok": True, "updated_at": at}

    @router.post("/db")
    async def db_op(body: DbBody, principal: Principal = Depends(require_user)) -> dict:
        try:
            if body.op == "select":
                return {"ok": True, "data": store.query(body.table, body.filters, body.limit)}
            if body.op in ("insert", "upsert"):
                if not body.values:
                    return {"ok": False, "error": "缺 values"}
                return {"ok": True, "data": [store.upsert(body.table, body.values, principal.subject)]}
            if body.op == "update":
                if not body.values:
                    return {"ok": False, "error": "缺 values"}
                return {"ok": True, "data": store.update(body.table, body.filters, body.values)}
            if body.op == "delete":
                return {"ok": True, "deleted": store.delete(body.table, body.filters)}
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}
        return {"ok": False, "error": "不支持的操作"}

    @router.get("/data/health")
    async def data_health(principal: Principal = Depends(require_user)) -> dict:
        row = store.get_workbench(principal.subject)
        return {
            "ok": True,
            "has_data": row is not None,
            "updated_at": row["updated_at"] if row else None,
        }

    return router


def build_internal_router() -> APIRouter:
    """给业务服务（5174）内部取数用，不走天关会话，靠共享口令。

    路径故意放在 /internal/ 下：入口服务和 nginx 都只转发 /auth /agent /api /asr /ai，
    /internal/ 外网根本到不了，多一层保险。
    """
    router = APIRouter(prefix="/internal", include_in_schema=False)

    def check(token: str | None) -> bool:
        return bool(SETTINGS.internal_token) and token == SETTINGS.internal_token

    @router.get("/workbench")
    async def internal_workbench(request: Request, sub: str = "") -> JSONResponse:
        if not check(request.headers.get("x-internal-token")):
            return JSONResponse({"ok": False, "error": "FORBIDDEN"}, status_code=403)
        row = None
        if sub:
            row = store.get_workbench(sub)
        else:
            # 没指定编号：只有库里恰好一份数据时才返回（单老师部署的兜底）
            rows = db.connection().execute(
                "SELECT owner_sub FROM workbench ORDER BY updated_at DESC LIMIT 2"
            ).fetchall()
            if len(rows) == 1:
                row = store.get_workbench(rows[0]["owner_sub"])
                sub = rows[0]["owner_sub"]
        if row is None:
            return JSONResponse({"ok": False, "error": "NOT_FOUND"}, status_code=404)
        return JSONResponse({
            "ok": True,
            "sub": sub,
            "updated_at": row["updated_at"],
            "payload": json.loads(row["payload"]),
        })

    return router


class SubmitBody(BaseModel):
    teacher_id: str = Field(default="", max_length=64)
    form_id: str = Field(min_length=1, max_length=64)
    token: str = Field(min_length=1, max_length=64)
    class_id: str = Field(default="", max_length=64)
    class_name: str = Field(default="", max_length=64)
    student_name: str = Field(min_length=1, max_length=40)
    answers: dict = Field(default_factory=dict)
    status: str = "new"


def build_public_router() -> APIRouter:
    """学生填问卷用，没有天关账号也能访问。

    只开放两件事，且都受「问卷开着 + 口令对得上」约束：
      GET  /api/public/form/{id}   读问卷定义
      POST /api/public/submissions 交一份答案
    其余一概不开放，老师的数据仍然要登录才能拿到。
    """
    router = APIRouter(prefix="/api/public", include_in_schema=False)

    @router.get("/form/{form_id}")
    async def read_form(form_id: str) -> dict:
        rows = store.query("form_publish", [["id", form_id]])
        if not rows or rows[0].get("status") != "open":
            return {"ok": False, "error": "问卷不存在或已截止"}
        return {"ok": True, "data": rows[0]}

    @router.post("/submissions")
    async def submit(body: SubmitBody) -> dict:
        rows = store.query("form_publish", [["id", body.form_id]])
        if not rows or rows[0].get("status") != "open":
            return {"ok": False, "error": "问卷不存在或已截止"}
        if str(rows[0].get("token", "")) != body.token:
            return {"ok": False, "error": "链接已失效（老师换过口令）"}
        if len(body.answers) > 100:
            return {"ok": False, "error": "答案太多，提交被拒绝"}
        payload = body.model_dump()
        payload["status"] = "new"
        store.upsert("form_submissions", payload, None)
        return {"ok": True}

    return router
