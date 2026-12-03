"""教务信息委派查询：工作台作为「发起方」，代老师本人调教务的委派接口。

数据流（见《教务系统委派设计》第 5 节）：
1. 老师登录工作台，拿到 principal.subject（天关给工作台的编号）；
2. 用 auth.delegation.token(subject, EDU_SYSTEM_CODE) 换一张委派令牌（sub 是老师在教务的编号）；
3. 拿令牌调教务 https://<EDU_BASE_URL>/api/v1/delegated/*，教务按老师在教务的身份返回数据。

只读，不写任何业务数据。一次 sync 拉全量：带班班级（progress.done）+ 名单（每生 my_progress.done）。
三个字段对应用途：
  - 班级 progress.done  -> 工作台「上课次数」
  - 班级出勤          -> 由 progress.done / total 推算（教务不直接给出勤）
  - 学生 my_progress.done -> 工作台「已上课次」
"""

from __future__ import annotations

import logging

import httpx
from fastapi import APIRouter, Depends
from tianguan import DelegationRefused, TianguanUnavailable
from tianguan.fastapi import Principal

from .config import SETTINGS

log = logging.getLogger("gateway.delegated")

# 教务委派接口的 5 个路径（设计文档 5.3）
PATH_ME = "/api/v1/delegated/me"
PATH_TEACHING = "/api/v1/delegated/me/teaching-classes"
PATH_ENROLLED = "/api/v1/delegated/me/enrolled-classes"
PATH_CLASS = "/api/v1/delegated/classes/{class_id}"
PATH_STUDENTS = "/api/v1/delegated/classes/{class_id}/students"

# 委派令牌被天关拒绝时，原因码 → 给老师看的中文提示。
# 来自 SDK 的 DelegationRefused.code 与设计文档 5.1 的原因码。
REFUSED_HINTS = {
    "DELEGATION_NO_TARGET_ACCESS": "你在教务系统还没有准入，请联系教务负责人开通。",
    "DELEGATION_NO_INITIATOR_ACCESS": "你在工作台还没有准入。",
    "ACCOUNT_DISABLED": "你的账号已停用或已离开。",
    "DELEGATION_SUBJECT_UNKNOWN": "工作台认不出这个账号，请重新登录。",
    "DELEGATION_NOT_INITIATOR": "工作台还没被天关设为委派发起方，请联系天关管理员。",
    "DELEGATION_TARGET_UNKNOWN": "教务的系统代码配置不对，请联系管理员核对。",
    "DELEGATION_NOT_APPROVED": "教务还没允许工作台代用户查询，请联系教务负责人开通。",
}

# 教务接口返回的业务原因码（设计文档 5.1 data.reason）→ 提示
EDU_REASON_HINTS = {
    "DELEGATION_REQUIRED": "教务拒绝了这个请求（不是委派令牌）。",
    "UNAUTHENTICATED": "委派令牌失效，请重试一次。",
    "DELEGATION_NOT_ALLOWED": "工作台不在教务的允许名单里。",
    "SYSTEM_ACCESS_DENIED": "你在教务系统没有准入。",
    "EDU_NOT_BOUND": "教务认不出你的天关身份，请先用天关登录一次教务系统。",
    "EDU_NO_IDENTITY": "你在教务既不是员工也不是学员。",
    "NOT_CLASS_TEACHER": "你不是这个班的带班老师。",
    "CLASS_NOT_FOUND": "没有这个班级。",
    "TIANGUAN_UNAVAILABLE": "天关暂时不可用，请稍后再试。",
}


class EduError(Exception):
    """教务查询失败，code 是稳定的原因码，message 是给老师看的说明。"""

    def __init__(self, status_code: int, code: str, message: str):
        self.status_code = status_code
        self.code = code
        self.message = message


async def _get_json(client: httpx.AsyncClient, url: str, token: str) -> tuple[int, dict]:
    """带委派令牌 GET 教务接口，返回 (http_status, body)。"""
    resp = await client.get(url, headers={"Authorization": f"Bearer {token}"})
    try:
        body = resp.json()
    except Exception:
        body = {}
    return resp.status_code, body


async def _fetch_edu(auth, principal: Principal) -> dict:
    """换委派令牌 + 拉取全量教务数据。失败抛 EduError。"""
    async with httpx.AsyncClient(
        timeout=httpx.Timeout(SETTINGS.edu_timeout, connect=5.0),
        base_url=SETTINGS.edu_base_url,
    ) as client:
        # 1. 换委派令牌（缓存由 SDK 管，5 分钟内复用）
        try:
            token = await auth.delegation.token(principal.subject, SETTINGS.edu_system_code)
        except DelegationRefused as exc:
            code = getattr(exc, "code", "DELEGATION_REFUSED")
            hint = REFUSED_HINTS.get(code, "天关拒绝了代用户查询，请联系管理员。")
            raise EduError(403, code, hint) from exc
        except TianguanUnavailable as exc:
            raise EduError(503, "TIANGUAN_UNAVAILABLE", "天关暂时不可用，请稍后再试。") from exc

        # 2. 查身份
        status, me = await _get_json(client, PATH_ME, token)
        if status == 401:
            # 令牌失效，按 SDK 约定 forget 后重换一次
            auth.delegation.forget(principal.subject, SETTINGS.edu_system_code)
            try:
                token = await auth.delegation.token(principal.subject, SETTINGS.edu_system_code)
            except (DelegationRefused, TianguanUnavailable) as exc:
                code = getattr(exc, "code", "TIANGUAN_UNAVAILABLE")
                raise EduError(503, code, "委派令牌刷新失败，请稍后再试。") from exc
            status, me = await _get_json(client, PATH_ME, token)

        if status != 200:
            reason = (me.get("data") or {}).get("reason", "UNKNOWN")
            hint = EDU_REASON_HINTS.get(reason, me.get("message") or "教务查询失败。")
            raise EduError(status, reason, hint)

        data = me.get("data") or {}

        # 3. 拉带班班级
        status, teaching = await _get_json(client, PATH_TEACHING, token)
        if status != 200:
            reason = (teaching.get("data") or {}).get("reason", "UNKNOWN")
            raise EduError(status, reason, EDU_REASON_HINTS.get(reason, "查班级失败。"))
        classes = (teaching.get("data") or []) if isinstance(teaching.get("data"), list) else []

        # 4. 逐个班级拉名单（每生 my_progress.done）
        for cls in classes:
            cid = cls.get("id")
            if not cid:
                continue
            status, students = await _get_json(client, PATH_STUDENTS.format(class_id=cid), token)
            if status == 200:
                cls["students"] = students.get("data") or []
            else:
                cls["students"] = []

        return {
            "me": data,
            "classes": classes,
        }


def build_router(auth, require_user) -> APIRouter:
    router = APIRouter(prefix="/api/edu", include_in_schema=False)

    @router.post("/sync")
    async def sync(principal: Principal = Depends(require_user)) -> dict:
        """一键同步：拉取老师带的班级 + 名单 + 进度，返回给前端落库。只读。"""
        try:
            result = await _fetch_edu(auth, principal)
        except EduError as exc:
            return {
                "ok": False,
                "error": exc.code,
                "message": exc.message,
                "status": exc.status_code,
            }

        me = result["me"]
        classes = result["classes"]
        total_students = sum(len(c.get("students") or []) for c in classes)
        log.info(
            "教务同步：%s 拉了 %d 个班、%d 名学生",
            principal.subject, len(classes), total_students,
        )
        return {
            "ok": True,
            "is_staff": me.get("is_staff", False),
            "classes": classes,
            "class_count": len(classes),
            "student_count": total_students,
        }

    @router.get("/me")
    async def me(principal: Principal = Depends(require_user)) -> dict:
        """只查身份（不拉班级），给前端判断「是不是老师」用。"""
        try:
            result = await _fetch_edu(auth, principal)
        except EduError as exc:
            return {"ok": False, "error": exc.code, "message": exc.message, "status": exc.status_code}
        return {"ok": True, "me": result["me"], "classes": result["classes"]}

    return router
