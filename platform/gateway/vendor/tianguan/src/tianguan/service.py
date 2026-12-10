"""服务账号：本系统以自己的身份调用天关或其他系统时使用。"""

from __future__ import annotations

import logging
import time
from collections.abc import AsyncIterator, Callable
from typing import Any
from urllib.parse import quote

import httpx

from .config import Settings
from .errors import CoreRejected, DelegationRefused, TianguanUnavailable
from .provider import Provider

log = logging.getLogger("tianguan")


class ServiceClient:
    """用 Client Credentials 方式获取服务 Token，并缓存到快过期为止。"""

    def __init__(
        self,
        settings: Settings,
        provider: Provider,
        http: httpx.AsyncClient,
        clock: Callable[[], float] = time.time,
    ):
        self._settings = settings
        self._provider = provider
        self._http = http
        self._clock = clock
        self._cache: dict[str, tuple[float, str]] = {}

    async def token(self, scope: str = "tianguan-api") -> str:
        cached = self._cache.get(scope)
        if cached and cached[0] - 30 > self._clock():
            return cached[1]
        metadata = await self._provider.metadata()
        try:
            response = await self._http.post(
                metadata.token_endpoint,
                data={"grant_type": "client_credentials", "scope": scope},
                auth=(self._settings.client_id, self._settings.client_secret),
            )
        except httpx.HTTPError as exc:
            raise TianguanUnavailable() from exc
        if response.status_code != 200:
            log.warning("获取服务 Token 失败：HTTP %s", response.status_code)
            raise TianguanUnavailable("获取服务 Token 失败。请检查本系统的 Client 配置。")
        body = response.json()
        self._cache[scope] = (self._clock() + int(body.get("expires_in", 60)), body["access_token"])
        return body["access_token"]


DELEGATION_GRANT = "urn:tianguan:params:oauth:grant-type:delegation"
DELEGATION_MAX_LIFETIME = 300


def _external_item(person: dict[str, Any]) -> dict[str, Any]:
    """只发接口认识的字段；org_nodes 缺省为空列表（表示不在本类任何部门）。"""
    return {
        "ref": person.get("ref", ""),
        "real_name": person.get("real_name", ""),
        "name": person.get("name"),
        "phone": person.get("phone", ""),
        "org_nodes": [str(n) for n in person.get("org_nodes") or []],
    }


class DelegationClient:
    """代某人访问别的系统（设计规范第 12.2 节）：本系统由天关管理员设为发起方、目标系统允许了本系统之后，
    用本系统的密钥向天关换此人在目标系统的令牌（sub 是此人在目标系统的编号，act.sub 是本系统代码）。

    天关每次签发都检查许可、在职和此人在两边的准入，所以这里只缓存签出来的令牌（到过期前 30 秒），
    不缓存"能不能"。目标系统回 401 时调 forget 丢掉缓存再换一次。
    """

    def __init__(
        self,
        settings: Settings,
        provider: Provider,
        http: httpx.AsyncClient,
        clock: Callable[[], float] = time.time,
    ):
        self._settings = settings
        self._provider = provider
        self._http = http
        self._clock = clock
        self._cache: dict[tuple[str, str], tuple[float, str]] = {}

    async def token(self, subject: str, audience: str) -> str:
        """subject：此人在本系统的编号（本系统用户表里的 sub）；audience：目标系统的系统代码。

        被拒时抛 DelegationRefused（code 是原因码）；天关连不上或回答看不懂时抛 TianguanUnavailable。
        """
        key = (subject, audience)
        cached = self._cache.get(key)
        if cached and cached[0] - 30 > self._clock():
            return cached[1]
        metadata = await self._provider.metadata()
        try:
            response = await self._http.post(
                metadata.token_endpoint,
                data={"grant_type": DELEGATION_GRANT, "subject": subject, "audience": audience},
                auth=(self._settings.client_id, self._settings.client_secret),
            )
        except httpx.HTTPError as exc:
            raise TianguanUnavailable() from exc
        try:
            body = response.json()
        except ValueError:
            body = {}
        if not isinstance(body, dict):
            body = {}
        if response.status_code != 200:
            code = body.get("tianguan_error")
            if isinstance(code, str) and code:
                self._cache.pop(key, None)
                raise DelegationRefused(code, body.get("error_description"))
            log.warning("换取委派令牌失败：HTTP %s", response.status_code)
            raise TianguanUnavailable("换取委派令牌失败。请检查本系统的 Client 配置。")
        token = body.get("access_token")
        if not isinstance(token, str) or not token:
            raise TianguanUnavailable("换取委派令牌失败：统一认证返回的内容无法识别。")
        try:
            lifetime = int(body.get("expires_in") or DELEGATION_MAX_LIFETIME)
        except (TypeError, ValueError):
            lifetime = DELEGATION_MAX_LIFETIME
        if lifetime <= 0 or lifetime > DELEGATION_MAX_LIFETIME:
            lifetime = DELEGATION_MAX_LIFETIME
        now = self._clock()
        for stale in [k for k, (expires, _) in self._cache.items() if expires <= now]:
            del self._cache[stale]
        self._cache[key] = (now + lifetime, token)
        return token

    def forget(self, subject: str, audience: str) -> None:
        """丢掉缓存的令牌：目标系统说令牌无效（401）时用。"""
        self._cache.pop((subject, audience), None)


class CoreClient:
    """调用门籍（天关核心服务）的对外接口，以本系统的服务账号身份。

    人员一律用本系统专属的用户编号（principal.subject，即令牌里的 sub）指称：同一个人在每个系统里的编号都不一样，
    在本系统里永远不变。能拿到哪些信息、能办哪些事，由天关管理员开放给本系统的数据权限决定（get_system）。

    get_access、get_person 在门籍不可用或查不到时返回 None，不抛异常（登录时用，查不到也不该挡住登录）。
    其余方法出错时抛异常：门籍连不上抛 TianguanUnavailable；门籍拒绝（没有数据权限、没有这个人、
    内容不对等）抛 CoreRejected，code 说明原因。
    """

    def __init__(self, settings: Settings, service: ServiceClient, http: httpx.AsyncClient):
        self._settings = settings
        self._service = service
        self._http = http

    @property
    def enabled(self) -> bool:
        return bool(self._settings.core_api)

    async def get_access(self, subject: str) -> dict[str, Any] | None:
        """取某人对本系统的准入状态：{"effective": bool, "access_since": "..."}。"""
        return await self._get(f"/api/v1/access/{subject}")

    async def get_person(self, subject: str) -> dict[str, Any] | None:
        """取某人的姓名、状态、人员类型。已离开的人也能查到，用于显示历史数据里的姓名。"""
        return await self._get(f"/api/v1/directory/persons/{subject}")

    # ── 读取 ──────────────────────────────────────────────

    async def get_system(self) -> dict[str, Any]:
        """本系统的信息和数据权限：{"system_code", "name", "scopes": ["basic", "email", ...]}。"""
        return await self._call("GET", "/api/v1/system")

    async def get_persons(self, subjects: list[str]) -> list[dict[str, Any]]:
        """一次查多个人（最多 500 个）。查不到的人不在结果里。"""
        body = await self._call("POST", "/api/v1/directory/persons:batch", json={"subs": subjects})
        return body["persons"]

    async def list_persons(
        self, cursor: str = "", limit: int = 100, everyone: bool = False
    ) -> dict[str, Any]:
        """翻页列人员：{"persons": [...], "next_cursor": "..." 或 None}。

        默认只列有本系统准入的人；everyone=True 列所有人，要有管理类数据权限。
        """
        params: dict[str, Any] = {"limit": limit}
        if cursor:
            params["cursor"] = cursor
        if everyone:
            params["everyone"] = "true"
        return await self._call("GET", "/api/v1/directory/persons", params=params)

    async def iter_persons(
        self, everyone: bool = False, page_size: int = 200
    ) -> AsyncIterator[dict[str, Any]]:
        """逐个取出全部人员（自动翻页）。用于建立或核对本系统自己的用户表。"""
        cursor = ""
        while True:
            page = await self.list_persons(cursor=cursor, limit=page_size, everyone=everyone)
            for person in page["persons"]:
                yield person
            cursor = page.get("next_cursor") or ""
            if not cursor:
                return

    async def lookup_persons(self, phones: list[str]) -> list[dict[str, Any]]:
        """按主手机号找人（最多 100 个号码），要有「手机号」数据权限。

        返回和 phones 同序的 [{"phone": 原样, "person": 人员信息或 None, "ambiguous": bool}]。
        只认有本系统准入的人；对不上、没有准入的 person 为 None。用于认出外部名单里的内部人。
        """
        body = await self._call("POST", "/api/v1/directory/persons:lookup", json={"phones": phones})
        return body["results"]

    async def list_changes(self, cursor: str = "", limit: int = 100) -> dict[str, Any]:
        """增量同步：{"changes": [...], "next_cursor": "...", "has_more": bool}。

        cursor 是上次返回的 next_cursor（原样保存，不带就从头开始）。每一项是人员信息加 "access": True；
        失去本系统准入（含离开、停用）的人只有 {"sub", "access": False}，请在本系统里停用他。
        同一个人可能重复出现，按 sub 覆盖即可。天关只给 30 秒以前的变化。
        """
        params: dict[str, Any] = {"limit": limit}
        if cursor:
            params["cursor"] = cursor
        return await self._call("GET", "/api/v1/directory/changes", params=params)

    async def get_org_nodes(self, include_closed: bool = False) -> list[dict[str, Any]]:
        """部门树，按树的顺序平铺。要有「部门与任职」数据权限。

        每个节点有 external（在外部人员那棵树里，含外部人员根节点）和 category（所在外部人员类别的键，如
        "learner"；公司组织的部门为 None）。判断内部、外部人员请看任职所在部门，不要用 person_type。
        """
        params = {"include_closed": "true"} if include_closed else None
        return (await self._call("GET", "/api/v1/directory/org-nodes", params=params))["nodes"]

    async def get_engagements(self, subject: str) -> list[dict[str, Any]]:
        """某人的有效任职。要有「部门与任职」数据权限。每条带所在部门的 external、category，含义同 get_org_nodes。"""
        path = f"/api/v1/directory/persons/{quote(subject, safe='')}/engagements"
        return (await self._call("GET", path))["engagements"]

    # ── 管理（要有对应的管理类数据权限，每次都记在天关的审计里） ──────

    async def create_person(
        self,
        name: str,
        login_name: str,
        *,
        phone: str = "",
        person_type: str = "FULL_TIME",
        org_node_id: str = "",
        real_name: str = "",
    ) -> dict[str, Any]:
        """新建天关账号：{"person": {...}, "temporary_password": "..."}。

        name 是昵称，real_name 是实名（不填时和昵称相同）。
        临时密码只返回这一次，请交给本人；本人首次登录时必须修改。要有「新建天关账号」数据权限。
        """
        body = {
            "name": name,
            "real_name": real_name,
            "login_name": login_name,
            "phone": phone,
            "person_type": person_type,
            "org_node_id": org_node_id,
        }
        return await self._call("POST", "/api/v1/directory/persons", json=body)

    async def suspend_person(self, subject: str, reason: str) -> dict[str, Any]:
        """紧急停用：账号立即不可用，收回全部准入。持有天关管理角色的人不能停用。要有「停用、启用天关账号」。"""
        path = f"/api/v1/directory/persons/{quote(subject, safe='')}/suspend"
        return await self._call("POST", path, json={"reason": reason})

    async def resume_person(self, subject: str) -> dict[str, Any]:
        """解除紧急停用。默认规则给的准入自动恢复，单独开通的准入要重新开通。"""
        path = f"/api/v1/directory/persons/{quote(subject, safe='')}/resume"
        return await self._call("POST", path)

    async def grant_access(
        self, subject: str, system_code: str, reason: str = "", valid_until: str | None = None
    ) -> dict[str, Any]:
        """直接开通某人对某业务系统的准入（不经负责人批准）。valid_until 是 ISO 8601 时间，不填长期有效。

        返回 {"sub", "system_code", "effective", "access_since"}。要有「开通、收回系统准入」数据权限。
        """
        path = f"/api/v1/directory/persons/{quote(subject, safe='')}/access/{quote(system_code, safe='')}"
        return await self._call("POST", path, json={"reason": reason, "valid_until": valid_until})

    async def revoke_access(self, subject: str, system_code: str, reason: str = "") -> dict[str, Any]:
        """收回单独开通的准入。收回后 effective 仍为 True，说明默认规则也给了他（要在天关里给规则加排除）。"""
        path = f"/api/v1/directory/persons/{quote(subject, safe='')}/access/{quote(system_code, safe='')}"
        return await self._call("DELETE", path, params={"reason": reason} if reason else None)

    async def request_password_reset(self, login: str, client_ip: str = "") -> dict[str, Any]:
        """替本系统的用户申请重置密码：天关把重置链接发到本人绑定的邮箱，本系统拿不到链接。

        login 是本人填的登录名或邮箱，client_ip 是本人的 IP（天关按来源限次数）。只认有本系统准入的人。
        返回 {"sent_to"（打码的邮箱）, "expires_in"（秒）, "blocked"}；blocked 为 True 表示这个人能授予天关管理角色，
        不能用邮箱重置，没有发链接。被拒时抛 CoreRejected，code 是 ACCOUNT_NOT_FOUND、ACCOUNT_DISABLED、
        NO_PASSWORD、NO_EMAIL、RECENTLY_SENT、TOO_MANY_REQUESTS、LOGIN_REQUIRED 之一。要有「找回密码」数据权限。
        """
        body = {"login": login, "client_ip": client_ip}
        return await self._call("POST", "/api/v1/password-resets", json=body)

    # ── 写入外部人员（v4.33：要有「写入外部人员」数据权限，且天关管理员允许本系统写这个类别） ──────

    async def write_external_persons(
        self, category: str, persons: list[dict[str, Any]], *, dry_run: bool = False
    ) -> dict[str, Any]:
        """按类别写入外部人员（如 category="learner" 写学员），一次最多 100 条，每分钟最多 60 次。

        persons 每项：{"ref": 本系统里的编号, "real_name": 实名, "name": 昵称（可空）, "phone": 主手机号,
        "org_nodes": [此人应在的本类部门编号]}。部门以本次为准：多出的开设，少了的结束；空列表结束此人在本类的
        全部任职。同一条重复写入结果不变，可以放心重试。

        返回 {"category", "dry_run", "results": [{"ref", "result", "sub", "warnings", "error"?, "message"?}]}，
        result 是 created / attached / updated / unchanged / ended / pending_review / held / rejected 之一，
        一条出错不影响其他条。dry_run=True 只算结果、不写入，供首次导入前预演。
        类别不存在抛 CoreRejected（code 为 CATEGORY_NOT_FOUND）；不允许写这个类别为 CATEGORY_NOT_GRANTED；
        写得太频繁为 RATE_LIMITED。
        """
        params: dict[str, Any] = {"category": category}
        if dry_run:
            params["dry_run"] = "true"
        body = {"persons": [_external_item(p) for p in persons]}
        return await self._call("POST", "/api/v1/external-persons:batch", json=body, params=params)

    async def list_external_persons(
        self, category: str, cursor: str = "", limit: int = 100
    ) -> dict[str, Any]:
        """翻页列出本系统写入的这一类外部人员（按编号排序），供对账：
        {"category", "persons": [{"ref", "sub", "org_nodes", "status"}], "next_cursor": "..." 或 None}。

        status 是 active / ended / pending_review / rejected。"""
        params: dict[str, Any] = {"category": category, "limit": limit}
        if cursor:
            params["cursor"] = cursor
        return await self._call("GET", "/api/v1/external-persons", params=params)

    async def iter_external_persons(
        self, category: str, page_size: int = 200
    ) -> AsyncIterator[dict[str, Any]]:
        """逐个取出本系统写入的这一类外部人员（自动翻页）。"""
        cursor = ""
        while True:
            page = await self.list_external_persons(category, cursor=cursor, limit=page_size)
            for person in page["persons"]:
                yield person
            cursor = page.get("next_cursor") or ""
            if not cursor:
                return

    async def _call(
        self,
        method: str,
        path: str,
        *,
        json: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if not self.enabled:
            raise TianguanUnavailable("没有配置门籍地址（TIANGUAN_CORE_API）。")
        token = await self._service.token()
        try:
            response = await self._http.request(
                method,
                self._settings.core_api + path,
                headers={"Authorization": f"Bearer {token}"},
                json=json,
                params=params,
                timeout=10.0,
            )
        except httpx.HTTPError as exc:
            log.warning("调用门籍失败：%s", type(exc).__name__)
            raise TianguanUnavailable("门籍暂时不可用。") from exc
        if response.status_code >= 500 or response.status_code == 401:
            log.warning("调用门籍失败：HTTP %s", response.status_code)
            raise TianguanUnavailable("门籍暂时不可用。")
        try:
            body = response.json()
        except ValueError as exc:
            if response.status_code == 200:
                raise TianguanUnavailable("门籍返回的内容无法识别。") from exc
            body = {}
        if response.status_code != 200:
            detail = body.get("detail", body) if isinstance(body, dict) else {}
            if not isinstance(detail, dict):
                detail = {}
            code = str(detail.get("error") or ("NOT_FOUND" if response.status_code == 404 else ""))
            raise CoreRejected(response.status_code, code, detail.get("message"))
        return body

    async def _get(self, path: str) -> dict[str, Any] | None:
        if not self.enabled:
            return None
        try:
            token = await self._service.token()
            response = await self._http.get(
                self._settings.core_api + path,
                headers={"Authorization": f"Bearer {token}"},
                timeout=3.0,
            )
            if response.status_code != 200:
                log.warning("调用门籍 %s 失败：HTTP %s", path.rsplit("/", 1)[0], response.status_code)
                return None
            return response.json()
        except (httpx.HTTPError, ValueError, TianguanUnavailable) as exc:
            log.warning("调用门籍失败：%s", type(exc).__name__)
            return None
