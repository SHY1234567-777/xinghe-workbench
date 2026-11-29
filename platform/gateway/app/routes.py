"""网关自己的接口：会话、鉴权检查、管理员维护。

登录本身由天关 SDK 挂在 /auth/ 下（/auth/login、/auth/callback、/auth/logout），这里不重复实现。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from tianguan.fastapi import Principal

from . import db
from .config import SETTINGS


class LocalPermissionDenied(Exception):
    """本系统自己的拒绝。响应体与天关 SDK 一致：{"error","message"}（说明书第 8.4 节）。"""

    def __init__(self, message: str):
        self.message = message


def public_view(user: dict | None, principal: Principal) -> dict:
    """给前端的身份信息。不含任何令牌、会话编号。"""
    return {
        "sub": principal.subject,
        "name": (user or {}).get("name") or principal.name,
        "role": (user or {}).get("role") or "member",
        "issuer": principal.issuer,
        "person_type": principal.person_type,
        "access_since": principal.access_since,
        "stale": principal.stale,
        "cloud_phone": (user or {}).get("cloud_phone"),
        "first_login_at": (user or {}).get("first_login_at"),
    }


class BindBody(BaseModel):
    """云账号绑定。当前只做记录，不改登录方式。"""

    cloud_phone: str = Field(default="", max_length=32)
    note: str = Field(default="", max_length=200)


class RoleBody(BaseModel):
    role: str = Field(pattern="^(member|admin)$")


def build_router(auth, require_user) -> APIRouter:
    router = APIRouter(prefix="/api", include_in_schema=False)

    def is_admin(principal: Principal, user: dict | None) -> bool:
        if principal.subject in SETTINGS.admin_subs:
            return True
        return bool(user and user.get("role") == "admin")

    async def require_admin(principal: Principal = Depends(require_user)) -> Principal:
        user = db.find_user(principal.issuer, principal.subject)
        if not is_admin(principal, user):
            raise LocalPermissionDenied("这个操作需要管理员权限。")
        return principal

    @router.get("/session")
    async def session(principal: Principal = Depends(require_user)) -> dict:
        """当前登录的人。前端启动时问一次，拿不到就说明没登录。"""
        user = db.find_user(principal.issuer, principal.subject)
        data = public_view(user, principal)
        data["is_admin"] = is_admin(principal, user)
        return {"ok": True, "user": data}

    @router.get("/auth/check")
    async def auth_check(request: Request) -> Response:
        """给反向代理做 auth_request 用：登录了返回 204，没登录返回 401。不读 body。"""
        principal = await auth.current_principal(request)
        if principal is None:
            return Response(status_code=401)
        return Response(status_code=204)

    @router.get("/csrf")
    async def csrf(request: Request, principal: Principal = Depends(require_user)) -> dict:
        """前端和接口同源时用不上；留在这里方便以后前后端分开部署。"""
        return {"token": await auth.csrf_token(request)}

    # ── 管理员 ───────────────────────────────────────────────

    @router.get("/admin/users")
    async def list_users(
        q: str = "", limit: int = 200, principal: Principal = Depends(require_admin)
    ) -> dict:
        limit = max(1, min(int(limit or 200), 500))
        sql = "SELECT * FROM users"
        args: list = []
        if q:
            sql += " WHERE name LIKE ? OR login_name LIKE ? OR cloud_phone LIKE ?"
            args = [f"%{q}%"] * 3
        sql += " ORDER BY first_login_at DESC LIMIT ?"
        args.append(limit)
        rows = db.connection().execute(sql, tuple(args)).fetchall()
        items = []
        for row in rows:
            item = dict(row)
            item.pop("tianguan_issuer", None)
            items.append(item)
        return {"ok": True, "items": items}

    @router.post("/admin/users/{subject}/bind")
    async def bind_user(
        subject: str, body: BindBody, principal: Principal = Depends(require_admin)
    ) -> dict:
        """把天关身份绑到现有云账号（手机号）。当前只做记录，不改登录方式。"""
        user = db.find_user(principal.issuer, subject)
        if user is None:
            raise LocalPermissionDenied("本地用户表里没有这个人，先让他登录一次。")
        phone = body.cloud_phone.strip()
        if phone and not (phone.isdigit() and len(phone) == 11):
            raise LocalPermissionDenied("云账号手机号要是 11 位数字。")
        db.update_user(user["id"], {"cloud_phone": phone or None, "cloud_note": body.note,
                                    "updated_at": db.now_iso()})
        db.log_audit("user.bind", actor_sub=principal.subject, target_sub=subject,
                     detail=f"cloud_phone={phone or '-'}")
        return {"ok": True}

    @router.post("/admin/users/{subject}/role")
    async def set_role(
        subject: str, body: RoleBody, principal: Principal = Depends(require_admin)
    ) -> dict:
        user = db.find_user(principal.issuer, subject)
        if user is None:
            raise LocalPermissionDenied("本地用户表里没有这个人。")
        if subject == principal.subject and body.role != "admin":
            raise LocalPermissionDenied("不能取消自己的管理员权限，先给另一个人设管理员。")
        db.update_user(user["id"], {"role": body.role, "updated_at": db.now_iso()})
        db.log_audit("user.role", actor_sub=principal.subject, target_sub=subject, detail=body.role)
        return {"ok": True, "role": body.role}

    @router.get("/healthz")
    async def healthz() -> JSONResponse:
        return JSONResponse({"ok": True, "users": db.count_users()})

    return router
