"""网关自己的接口：会话、鉴权检查、管理员维护。

登录本身由天关 SDK 挂在 /auth/ 下（/auth/login、/auth/callback、/auth/logout），这里不重复实现。
"""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from tianguan.fastapi import Principal

from . import db, store
from . import admin_overview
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


class ReminderSwitchBody(BaseModel):
    enabled: bool


class RegionsBody(BaseModel):
    regions: dict[str, str]


class ExcludedBody(BaseModel):
    subs: list[str]


class OverrideBody(BaseModel):
    subject: str
    den: int | None = None
    enrolled: int | None = None
    note: str = ""


class RegionBody(BaseModel):
    name: str


class RenameRegionBody(BaseModel):
    old_name: str
    new_name: str


class CampusBody(BaseModel):
    name: str


class RenameCampusBody(BaseModel):
    old_name: str
    new_name: str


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

    @router.get("/admin/overview")
    async def get_admin_overview(principal: Principal = Depends(require_admin)) -> dict:
        """管理员总览：所有老师的教学数据 + 升学待办完成情况，按校区分组。"""
        return admin_overview.overview()

    @router.get("/admin/rank")
    async def get_admin_rank(level: str = "all", period: str = "total", month: str = "",
                             principal: Principal = Depends(require_admin)) -> dict:
        """数据 PK 榜，支持月度和累计口径。"""
        return admin_overview.rank(level, period, month)

    @router.get("/admin/rank/config")
    async def get_rank_config(principal: Principal = Depends(require_admin)) -> dict:
        """读 PK 配置：校区→片区映射 + 排除老师名单。"""
        return admin_overview.rank_config()

    @router.get("/campus-list")
    async def get_campus_list(principal: Principal = Depends(require_user)) -> dict:
        """受控校区列表（登录即可读，老师设置校区时下拉用）。"""
        return {"ok": True, "items": admin_overview._campus_list()}

    @router.get("/my/rank")
    async def get_my_rank(period: str = "total", month: str = "",
                          principal: Principal = Depends(require_user)) -> dict:
        """老师查自己的校区排名（只返回自己的名次，不泄露他人明细）。"""
        return admin_overview.my_rank(principal.subject, period, month)

    @router.post("/admin/rank/config/regions")
    async def set_rank_regions(body: RegionsBody, principal: Principal = Depends(require_admin)) -> dict:
        """保存校区→片区映射（JSON：{"校区名":"片区名"}）。"""
        admin_overview.save_regions(body.regions)
        db.log_audit("rank.config.regions", actor_sub=principal.subject, target_sub="",
                     detail=json.dumps(body.regions, ensure_ascii=False))
        return {"ok": True}

    @router.post("/admin/rank/config/region/add")
    async def add_rank_region(body: RegionBody, principal: Principal = Depends(require_admin)) -> dict:
        """新增片区。"""
        try:
            result = admin_overview.add_region(body.name)
        except ValueError as e:
            raise LocalPermissionDenied(str(e))
        db.log_audit("rank.config.region_add", actor_sub=principal.subject, target_sub="",
                     detail=body.name)
        return result

    @router.post("/admin/rank/config/region/rename")
    async def rename_rank_region(body: RenameRegionBody, principal: Principal = Depends(require_admin)) -> dict:
        """重命名片区（同步更新映射）。"""
        try:
            result = admin_overview.rename_region(body.old_name, body.new_name)
        except ValueError as e:
            raise LocalPermissionDenied(str(e))
        db.log_audit("rank.config.region_rename", actor_sub=principal.subject, target_sub="",
                     detail=f"{body.old_name} → {body.new_name}")
        return result

    @router.post("/admin/rank/config/region/delete")
    async def delete_rank_region(body: RegionBody, principal: Principal = Depends(require_admin)) -> dict:
        """删除片区（校区回到未分片区）。"""
        try:
            result = admin_overview.delete_region(body.name)
        except ValueError as e:
            raise LocalPermissionDenied(str(e))
        db.log_audit("rank.config.region_delete", actor_sub=principal.subject, target_sub="",
                     detail=body.name)
        return result

    @router.post("/admin/rank/config/campus/add")
    async def add_rank_campus(body: CampusBody, principal: Principal = Depends(require_admin)) -> dict:
        """新增校区（受控实体）。"""
        try:
            result = admin_overview.add_campus(body.name)
        except ValueError as e:
            raise LocalPermissionDenied(str(e))
        db.log_audit("rank.config.campus_add", actor_sub=principal.subject, target_sub="",
                     detail=body.name)
        return result

    @router.post("/admin/rank/config/campus/rename")
    async def rename_rank_campus(body: RenameCampusBody, principal: Principal = Depends(require_admin)) -> dict:
        """重命名校区（同步更新映射）。"""
        try:
            result = admin_overview.rename_campus(body.old_name, body.new_name)
        except ValueError as e:
            raise LocalPermissionDenied(str(e))
        db.log_audit("rank.config.campus_rename", actor_sub=principal.subject, target_sub="",
                     detail=f"{body.old_name} → {body.new_name}")
        return result

    @router.post("/admin/rank/config/campus/delete")
    async def delete_rank_campus(body: CampusBody, principal: Principal = Depends(require_admin)) -> dict:
        """删除校区。"""
        try:
            result = admin_overview.delete_campus(body.name)
        except ValueError as e:
            raise LocalPermissionDenied(str(e))
        db.log_audit("rank.config.campus_delete", actor_sub=principal.subject, target_sub="",
                     detail=body.name)
        return result

    @router.post("/admin/rank/config/excluded")
    async def set_rank_excluded(body: ExcludedBody, principal: Principal = Depends(require_admin)) -> dict:
        """保存排除老师名单（sub 数组）。"""
        admin_overview.save_excluded(body.subs)
        db.log_audit("rank.config.excluded", actor_sub=principal.subject, target_sub="",
                     detail=json.dumps(body.subs, ensure_ascii=False))
        return {"ok": True}

    @router.get("/admin/rank/overrides")
    async def list_rank_overrides(principal: Principal = Depends(require_admin)) -> dict:
        """录入台：列出所有人工修正值。"""
        return admin_overview.list_overrides()

    @router.post("/admin/rank/override")
    async def set_rank_override(body: OverrideBody, principal: Principal = Depends(require_admin)) -> dict:
        """录入台：设置某老师的人工修正值（应升/升学）。传 None 表示清除覆盖。"""
        try:
            result = admin_overview.set_teacher_override(
                body.subject, body.den, body.enrolled, body.note, principal.subject)
        except ValueError as e:
            raise LocalPermissionDenied(str(e))
        db.log_audit("rank.override", actor_sub=principal.subject, target_sub=body.subject,
                     detail=json.dumps({"den": body.den, "enrolled": body.enrolled, "note": body.note},
                                       ensure_ascii=False))
        return result

    @router.get("/admin/rank/audit")
    async def list_rank_audit(principal: Principal = Depends(require_admin)) -> dict:
        """审计：PK 相关操作留痕。"""
        return admin_overview.list_rank_audit()

    @router.get("/admin/teacher/{subject}")
    async def get_admin_teacher(subject: str, principal: Principal = Depends(require_admin)) -> dict:
        """管理员以只读视角查看某个老师的完整数据。"""
        return admin_overview.teacher_detail(subject)

    @router.get("/admin/teacher/{subject}/matrix")
    async def get_admin_teacher_matrix(
        subject: str, class_id: str = "", principal: Principal = Depends(require_admin)
    ) -> dict:
        """管理员以只读视角查看某个老师的升学待办完整矩阵（与老师端口径一致）。"""
        return admin_overview.teacher_matrix(subject, class_id)

    @router.get("/admin/config/wechat-reminder")
    async def get_wechat_reminder(principal: Principal = Depends(require_admin)) -> dict:
        return {
            "ok": True,
            "enabled": store.get_config("wechat_reminder_enabled", "1") == "1",
        }

    @router.post("/admin/config/wechat-reminder")
    async def set_wechat_reminder(
        body: ReminderSwitchBody, principal: Principal = Depends(require_admin)
    ) -> dict:
        """一键关掉/打开全站微信提醒。

        关掉后提醒任务照跑但直接退出，不取数、不发消息、不改老师记录；
        老师端的绑定和设置原样保留，随时能重新打开。
        """
        store.set_config("wechat_reminder_enabled", "1" if body.enabled else "0")
        db.log_audit(
            "config.wechat_reminder",
            actor_sub=principal.subject,
            target_sub="",
            detail="on" if body.enabled else "off",
        )
        return {"ok": True, "enabled": body.enabled}

    @router.get("/healthz")
    async def healthz() -> JSONResponse:
        """存活探针：进程活着就 200。不碰数据库，数据库挂了这里也照样 200，
        给负载均衡判断「这个副本还能不能留」用。业务就绪看 /readyz。"""
        return JSONResponse({"ok": True})

    @router.get("/readyz")
    async def readyz() -> JSONResponse:
        """就绪探针：数据库连得上才算就绪。连不上返回 503，
        负载均衡据此摘流量，避免把请求打到数据库挂了的副本上。"""
        try:
            db.connection().execute("SELECT 1")
            return JSONResponse({"ok": True})
        except Exception:
            return JSONResponse(
                {"ok": False, "error": "DATABASE_UNAVAILABLE"},
                status_code=503,
            )

    return router
