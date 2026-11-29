"""本系统用户表接口（tianguan.users.UserDirectory 的实现）。

SDK 在每次登录后调用 find → create/update → touch；凭证续期时调用 touch。
这里只做「天关身份 → 本地一行记录」的映射，业务权限不在这里判断。

关于 access_restarted（说明书第 8.2 节要求重置本地权限）：
本系统当前**没有**挂在本地用户表上的业务权限——老师的班级、学生、周自评都在云端，
按云账号隔离，本地这行记录只是身份档案和云账号绑定关系。绑定关系是「这个人是谁」，
不是「他能做什么」，准入中断不该抹掉它。所以 access_restarted 为真时只更新资料，
不收回绑定。这个决定写进了 README，属于说明书允许的「书面说明不做的理由」。
"""

from __future__ import annotations

import logging
import threading
from datetime import UTC, datetime

from tianguan import TianguanProfile

from . import db
from .config import SETTINGS

log = logging.getLogger("gateway.users")

# 「用户表为空就设管理员」要在一次加锁里判断+写入，否则两个人同时首次登录会都变成管理员
_create_lock = threading.Lock()


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(UTC).isoformat(timespec="seconds")


class LocalUsers:
    """给 TianguanAuth(users=LocalUsers()) 用。"""

    def find(self, issuer: str, subject: str) -> dict | None:
        return db.find_user(issuer, subject)

    def create(self, profile: TianguanProfile) -> dict:
        """首次登录：只建档案，不给任何业务权限。

        用户表为空时（首次部署），第一个登录的人成为管理员——否则没人能进后台做绑定，
        系统会锁死。这件事会写进审计日志，且只在空表时发生一次。
        """
        now = db.now_iso()
        values = {
            "id": db.uuid7(),
            "tianguan_issuer": profile.issuer,
            "tianguan_sub": profile.subject,
            "name": profile.name,
            "english_name": profile.english_name,
            "login_name": profile.login_name,
            "email": profile.email,
            "phone": profile.phone,
            "person_type": profile.person_type,
            "status": profile.status,
            "role": "member",
            "first_login_at": now,
            "updated_at": now,
        }
        # 判断空表和插入必须在同一把锁里，否则两个不同的人同时首次登录会都成管理员
        with _create_lock:
            if SETTINGS.bootstrap_first_admin and db.count_users() == 0:
                values["role"] = "admin"
            created = db.insert_user(values)

        if created["role"] == "admin":
            log.warning("用户表为空，把第一个登录的人设为管理员：%s（%s）", profile.name, profile.subject)
        db.log_audit("user.create", actor_sub=profile.subject, target_sub=profile.subject,
                     detail=f"role={created['role']}")
        return created

    def update(self, user: dict, profile: TianguanProfile, *, access_restarted: bool) -> None:
        """资料以天关为准刷新。绑定关系（cloud_phone）不动，理由见模块开头。"""
        changes = {
            "name": profile.name,
            "english_name": profile.english_name,
            "login_name": profile.login_name,
            "email": profile.email,
            "phone": profile.phone,
            "person_type": profile.person_type,
            "status": profile.status,
            "updated_at": db.now_iso(),
        }
        db.update_user(user["id"], changes)
        if access_restarted:
            log.info("准入中断后重新进入：%s（%s），本地无业务权限可重置", profile.name, profile.subject)

    def touch(self, user: dict, seen_at: datetime) -> None:
        db.update_user(user["id"], {"last_seen_at": _iso(seen_at)})

    def last_seen_at(self, user: dict) -> datetime | None:
        raw = user.get("last_seen_at")
        if not raw:
            return None
        return datetime.fromisoformat(raw.replace("Z", "+00:00"))
