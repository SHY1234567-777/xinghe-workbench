"""接上本系统自己的用户表（打开了人员登录的系统必须接）。

用户资料以天关为准，但用户表是本系统自己的：业务数据、角色、权限都挂在它上面。SDK 规定一组接口
（UserDirectory），本系统在自己的用户表上实现；SDK 在合适的时候调用：

- 每次登录（跳转、嵌入、微信、App 都算）后：向天关取这个人的资料（TianguanProfile），
  没有记录就 create（首次登录，只给最小权限），有记录就 update，再 touch 记下最近使用时间。
  update 时 SDK 替你判断"准入是否中断过"（access_restarted），中断过要把本地权限重置为最小。
- 凭证每次自动续期时（约 5 分钟一次）：touch。
- sync / sync_all：按天关现在的资料刷新一个人或全部有准入的人（预先导入还没登录过的人）。

接口方法可以是普通函数，也可以是 async 函数；普通函数放在线程里执行，不卡住事件循环。
"""

from __future__ import annotations

import asyncio
import inspect
import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, Protocol
from urllib.parse import quote

from .errors import CoreRejected
from .principal import Principal

if TYPE_CHECKING:
    from .service import CoreClient

log = logging.getLogger("tianguan")


@dataclass(frozen=True)
class TianguanPhone:
    """一个手机号。"""

    number: str
    """中国大陆号码是 11 位数字；其他国家和地区以 + 加国家代码开头，如 +85291234567。"""
    primary: bool = False
    """主手机号：钉钉人员取钉钉通讯录，其他人由天关管理员登记。其余是本人添加的，只作联系方式。"""
    verified: bool = False
    """只有钉钉通讯录给的号为 True；其余天关没有验证过，不要拿来做身份核验。"""


@dataclass(frozen=True)
class TianguanProfile:
    """天关下发的一个人的资料。本系统用户表里建议有对应的列（见接入说明书第 8.1 节）。"""

    issuer: str
    subject: str
    """本系统专属的用户编号（令牌里的 sub）。和 issuer 一起唯一确定一个人，用户表里要有联合唯一约束。"""

    name: str | None = None
    """昵称：各系统里显示的名字。"""
    english_name: str | None = None
    """英文名，本人选填。"""
    login_name: str | None = None
    """要有「登录名」数据权限，否则为 None。"""
    email: str | None = None
    """要有「邮箱」数据权限，否则为 None。"""
    phone: str | None = None
    """主手机号。要有「手机号」数据权限，否则为 None。"""
    phones: tuple[TianguanPhone, ...] = ()
    """全部手机号，主手机号在前。要有「手机号」数据权限，否则为空。"""
    real_name: str | None = None
    """实名。要有「实名」数据权限，否则为 None。"""
    gender: str | None = None
    """MALE / FEMALE / UNDISCLOSED（不愿透露）。要有「性别与国籍」数据权限；本人没填时为 None。"""
    nationality: str | None = None
    """ISO 3166-1 两位字母代码，如 CN。要有「性别与国籍」数据权限；本人没填时为 None。"""
    person_type: str | None = None
    """FULL_TIME / PART_TIME，只用于展示，不要拿它做权限判断。"""
    status: str | None = None
    """ACTIVE（在职）/ LEFT（已离开）。没配置 TIANGUAN_CORE_API 或天关暂时连不上时为 None。"""
    suspended: bool = False
    access_since: str | None = None
    """本次连续准入的起点（ISO 8601）。只在登录时有；sync 时为 None。"""


class UserDirectory(Protocol):
    """本系统在自己的用户表上实现的接口。"""

    def find(self, issuer: str, subject: str) -> Any:
        """按 (issuer, subject) 找本地用户，没有时返回 None。返回值原样交给下面几个方法。"""
        ...

    def create(self, profile: TianguanProfile) -> Any:
        """新建本地用户，只给最小权限。返回新建的用户。

        同一个人同时登录两次时可能撞上唯一约束：抛出异常即可，SDK 会重新查找并改走 update。"""
        ...

    def update(self, user: Any, profile: TianguanProfile, *, access_restarted: bool) -> None:
        """按天关的资料更新本地用户。access_restarted 为 True 时，要把本地权限重置为最小权限。"""
        ...

    def touch(self, user: Any, seen_at: datetime) -> None:
        """记下最近使用时间（UTC）。"""
        ...

    def last_seen_at(self, user: Any) -> datetime | None:
        """取最近使用时间（datetime 或 ISO 8601 字符串），用来判断准入是否中断过。没有记录时返回 None；不带时区的按 UTC。"""
        ...


REQUIRED_METHODS = ("find", "create", "update", "touch", "last_seen_at")

INTERNAL_NO_USER_TABLE: Any = object()
"""只给天关自己的组件（门籍管理台）用：它的名册就是天关的人员目录，没有另外的用户表。业务系统不要用。"""


def check_directory(directory: Any) -> None:
    missing = [name for name in REQUIRED_METHODS if not callable(getattr(directory, name, None))]
    if missing:
        raise TypeError(f"本系统的用户表接口缺少方法：{'、'.join(missing)}（见接入说明书第 8 节）")


@dataclass
class SyncReport:
    created: int = 0
    updated: int = 0


async def _call(method: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    if inspect.iscoroutinefunction(method):
        return await method(*args, **kwargs)
    result = await asyncio.to_thread(method, *args, **kwargs)
    if inspect.isawaitable(result):
        return await result
    return result


def _as_utc(value: Any) -> datetime | None:
    if value is None or value == "":
        return None
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value


def access_restarted(last_seen_at: Any, access_since: str | None) -> bool:
    """准入是否中断过：取不到准入起点，或上次使用早于本次连续准入的起点。中断过就要按最小权限处理。"""
    if not access_since:
        return True
    last_seen = _as_utc(last_seen_at)
    since = _as_utc(access_since)
    return last_seen is not None and since is not None and last_seen < since


def profile_from(
    issuer: str, subject: str, principal: Principal | None, person: dict[str, Any] | None
) -> TianguanProfile:
    """凭证里有昵称、人员类型和准入起点；门籍的人员信息更全（英文名，以及跟着数据权限走的登录名、邮箱、手机号列表、实名、性别与国籍）。"""
    person = person or {}
    return TianguanProfile(
        issuer=issuer,
        subject=subject,
        name=person.get("name") or (principal.name if principal else None),
        english_name=person.get("english_name"),
        login_name=person.get("login_name"),
        email=person.get("email"),
        phone=person.get("phone"),
        phones=tuple(
            TianguanPhone(str(p["number"]), bool(p.get("primary")), bool(p.get("verified")))
            for p in person.get("phones") or ()
            if p.get("number")
        ),
        real_name=person.get("real_name"),
        gender=person.get("gender"),
        nationality=person.get("nationality"),
        person_type=person.get("person_type") or (principal.person_type if principal else None),
        status=person.get("status"),
        suspended=bool(person.get("suspended")),
        access_since=principal.access_since if principal else None,
    )


class UserSync:
    """SDK 这一侧：在登录、续期、同步时调用本系统的用户表接口。即 ``auth.users``。"""

    def __init__(
        self,
        issuer: str,
        directory: UserDirectory | None,
        core: CoreClient | None,
        clock: Callable[[], float],
    ):
        if directory is not None:
            check_directory(directory)
        self._issuer = issuer
        self._directory = directory
        self._core = core
        self._clock = clock

    @property
    def enabled(self) -> bool:
        return self._directory is not None

    @property
    def directory(self) -> UserDirectory:
        if self._directory is None:
            raise RuntimeError("没有接上本系统的用户表：TianguanAuth(..., users=本系统的 UserDirectory)")
        return self._directory

    def _now(self) -> datetime:
        return datetime.fromtimestamp(self._clock(), UTC)

    async def login(self, principal: Principal) -> None:
        """登录成功后调用。出错时这次登录不完成。"""
        person = None
        if self._core is not None and self._core.enabled:
            person = await self._core.get_person(principal.subject)  # 门籍连不上时为 None，用凭证里的资料
        profile = profile_from(principal.issuer, principal.subject, principal, person)
        user, _created = await self._save(profile, from_login=True)
        await _call(self.directory.touch, user, self._now())

    async def refreshed(self, principal: Principal) -> None:
        """凭证续期后调用：记下最近使用时间。出错只记日志，不影响请求。"""
        try:
            user = await _call(self.directory.find, principal.issuer, principal.subject)
            if user is not None:
                await _call(self.directory.touch, user, self._now())
        except Exception as exc:  # noqa: BLE001
            log.warning("更新本系统用户的最近使用时间失败：%s", type(exc).__name__)

    async def sync(self, subject: str) -> bool | None:
        """按天关现在的资料刷新这个人（本地没有就新建）。返回是否新建；天关查不到这个人时返回 None。

        要配置 TIANGUAN_CORE_API；天关连不上时抛 TianguanUnavailable。不判断准入中断（access_restarted 为 False）。
        """
        if self._core is None:
            raise RuntimeError("同步需要配置 TIANGUAN_CORE_API")
        try:
            person = await self._core._call("GET", f"/api/v1/directory/persons/{quote(subject, safe='')}")
        except CoreRejected as exc:
            if exc.status_code == 404:
                return None
            raise
        _user, created = await self._save(profile_from(self._issuer, subject, None, person), from_login=False)
        return created

    async def sync_all(self) -> SyncReport:
        """把有本系统准入的人全部导入或刷新（预先建好还没登录过的人）。要配置 TIANGUAN_CORE_API。

        已经不在准入名单里的人不动：要不要停用他的本地账号，由本系统自己决定。
        """
        if self._core is None or not self._core.enabled:
            raise RuntimeError("同步需要配置 TIANGUAN_CORE_API")
        report = SyncReport()
        async for person in self._core.iter_persons():
            profile = profile_from(self._issuer, person["sub"], None, person)
            _user, created = await self._save(profile, from_login=False)
            if created:
                report.created += 1
            else:
                report.updated += 1
        return report

    async def _save(self, profile: TianguanProfile, *, from_login: bool) -> tuple[Any, bool]:
        directory = self.directory
        user = await _call(directory.find, profile.issuer, profile.subject)
        if user is None:
            try:
                return await _call(directory.create, profile), True
            except Exception:
                # 同一个人同时登录了两次：另一边已经建好，改走更新；真没有就是建失败了
                user = await _call(directory.find, profile.issuer, profile.subject)
                if user is None:
                    raise
        restarted = from_login and access_restarted(
            await _call(directory.last_seen_at, user), profile.access_since
        )
        await _call(directory.update, user, profile, access_restarted=restarted)
        return user, False
