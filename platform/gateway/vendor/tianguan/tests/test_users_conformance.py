"""本系统的用户表接口（UserDirectory）：登录、续期、同步时 SDK 怎样调用。

Go 版本的 users_conformance_test.go 覆盖同样的场景。
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs

import httpx
import pytest
from conftest import ISSUER, FakeClock, FakeIdP, Harness, MemoryUsers

from tianguan import Settings, TianguanProfile
from tianguan.fastapi import TianguanAuth

PEOPLE: dict[str, dict[str, Any]] = {
    "alice": {
        "sub": "alice",
        "name": "沈知远",
        "status": "ACTIVE",
        "suspended": False,
        "person_type": "FULL_TIME",
        "login_name": "shenzhiyuan",
        "email": "shen@example.com",
        "english_name": "Alex Shen",
        "real_name": "沈致远",
        "gender": "MALE",
        "nationality": "CN",
        "phone": "13800000001",
        "phones": [
            {"number": "13800000001", "primary": True, "verified": True},
            {"number": "+85291234567", "primary": False, "verified": False},
        ],
    },
    "carol": {
        "sub": "carol",
        "name": "林晚",
        "status": "ACTIVE",
        "suspended": False,
        "person_type": "PART_TIME",
    },
}


def core_people(people: dict[str, dict[str, Any]]):
    def hook(request: httpx.Request) -> httpx.Response | None:
        path = request.url.path
        prefix = "/api/v1/directory/persons"
        if path.startswith(prefix + "/"):
            person = people.get(path[len(prefix) + 1 :])
            if person is None:
                return httpx.Response(404, json={"error": "PERSON_NOT_FOUND"})
            return httpx.Response(200, json=person)
        if path == prefix:
            query = parse_qs(request.url.query.decode())
            cursor = query.get("cursor", [""])[0]
            limit = int(query.get("limit", ["100"])[0])
            rest = sorted(s for s in people if s > cursor)
            page = rest[:limit]
            next_cursor = page[-1] if len(rest) > limit else None
            return httpx.Response(
                200, json={"persons": [people[s] for s in page], "next_cursor": next_cursor}
            )
        return None

    return hook


@pytest.fixture
def people(idp: FakeIdP) -> dict[str, dict[str, Any]]:
    data = {k: dict(v) for k, v in PEOPLE.items()}
    idp.core_hook = core_people(data)
    return data


def row(h: Harness, subject: str) -> dict[str, Any] | None:
    return h.users.find(ISSUER, subject)


async def test_first_login_creates_then_updates(idp: FakeIdP, clock: FakeClock, people: dict) -> None:
    h = Harness(idp, clock)
    assert (await h.login("alice")).status_code == 302
    user = row(h, "alice")
    assert user is not None and user["role"] == "viewer"
    profile: TianguanProfile = user["profile"]
    assert (profile.issuer, profile.name, profile.login_name, profile.email, profile.status) == (
        ISSUER,
        "沈知远",
        "shenzhiyuan",
        "shen@example.com",
        "ACTIVE",
    )
    assert profile.phone == "13800000001"
    assert [(p.number, p.primary, p.verified) for p in profile.phones] == [
        ("13800000001", True, True),
        ("+85291234567", False, False),
    ]
    assert (profile.english_name, profile.real_name, profile.gender, profile.nationality) == (
        "Alex Shen",
        "沈致远",
        "MALE",
        "CN",
    )
    assert profile.access_since == idp.access_since
    assert abs(user["last_seen_at"] - datetime.fromtimestamp(clock(), UTC)) < timedelta(seconds=5)
    assert h.users.calls == [("create", "alice")]
    assert [p.subject for p in h.logins] == ["alice"]  # on_login 在用户表之后照常调用

    user["role"] = "editor"  # 本系统的管理员给了权限
    clock.advance(60)
    await h.login("alice")
    assert h.users.calls == [("create", "alice"), ("update", "alice")]
    assert row(h, "alice")["role"] == "editor"  # 准入没中断：权限保留


async def test_access_restarted_resets_permissions(idp: FakeIdP, clock: FakeClock, people: dict) -> None:
    h = Harness(idp, clock)
    await h.login("alice")
    user = row(h, "alice")
    user["role"] = "editor"
    # 收回准入后又重新开通：本次连续准入的起点晚于上次使用
    clock.advance(3600)
    idp.access_since = datetime.fromtimestamp(clock() - 60, UTC).isoformat()
    await h.login("alice")
    assert row(h, "alice")["role"] == "viewer"


async def test_unknown_access_since_counts_as_restart(idp: FakeIdP, clock: FakeClock, people: dict) -> None:
    h = Harness(idp, clock)
    await h.login("alice")
    row(h, "alice")["role"] = "editor"
    idp.core_down = True  # 取不到准入起点，也取不到人员资料
    assert (await h.login("alice")).status_code == 302
    user = row(h, "alice")
    assert user["role"] == "viewer"
    assert user["profile"].name == "沈知远" and user["profile"].status is None  # 用凭证里的资料


async def test_create_failure_blocks_login(idp: FakeIdP, clock: FakeClock, people: dict) -> None:
    users = MemoryUsers()
    users.fail_create = 1
    h = Harness(idp, clock, users=users)
    with pytest.raises(RuntimeError):
        await h.login("alice")
    assert (await h.browser.get("/api/me")).status_code == 401  # 没留下会话
    assert h.logins == []
    assert (await h.login("alice")).status_code == 302
    assert row(h, "alice") is not None


async def test_concurrent_create_falls_back_to_update(idp: FakeIdP, clock: FakeClock, people: dict) -> None:
    class Racing(MemoryUsers):
        """第一次查找时另一边还没写完，建的时候撞上唯一约束。"""

        def __init__(self) -> None:
            super().__init__()
            self.first = True

        def find(self, issuer: str, subject: str) -> dict[str, Any] | None:
            if self.first:
                self.first = False
                MemoryUsers.create(self, TianguanProfile(issuer=issuer, subject=subject))
                return None
            return super().find(issuer, subject)

    users = Racing()
    h = Harness(idp, clock, users=users)
    assert (await h.login("alice")).status_code == 302
    assert users.calls == [("create", "alice"), ("create", "alice"), ("update", "alice")]


async def test_refresh_touches_last_seen(idp: FakeIdP, clock: FakeClock, people: dict) -> None:
    h = Harness(idp, clock)
    await h.login("alice")
    before = row(h, "alice")["last_seen_at"]
    clock.advance(400)  # 凭证过期，下一次请求自动续期
    assert (await h.browser.get("/api/me")).status_code == 200
    after = row(h, "alice")["last_seen_at"]
    assert after - before >= timedelta(seconds=400)
    assert h.users.calls == [("create", "alice")]  # 续期不改资料


async def test_profile_follows_data_scopes(idp: FakeIdP, clock: FakeClock, people: dict) -> None:
    h = Harness(idp, clock)
    await h.login("alice")
    del people["alice"]["email"]  # 天关管理员收回了「邮箱」数据权限
    people["alice"]["name"] = "沈知远（新）"
    await h.login("alice")
    profile = row(h, "alice")["profile"]
    assert profile.email is None and profile.login_name == "shenzhiyuan" and profile.name == "沈知远（新）"


async def test_sync_and_sync_all(idp: FakeIdP, clock: FakeClock, people: dict) -> None:
    h = Harness(idp, clock)
    await h.login("alice")
    row(h, "alice")["role"] = "editor"
    report = await h.auth.users.sync_all()
    assert (report.created, report.updated) == (1, 1)
    carol = row(h, "carol")
    assert carol is not None and carol["last_seen_at"] is None and carol["profile"].access_since is None
    assert row(h, "alice")["role"] == "editor"  # 同步不做权限重置
    assert await h.auth.users.sync("carol") is False
    assert await h.auth.users.sync("nobody") is None


async def test_async_directory(idp: FakeIdP, clock: FakeClock, people: dict) -> None:
    class AsyncUsers:
        def __init__(self) -> None:
            self.inner = MemoryUsers()

        async def find(self, issuer: str, subject: str) -> Any:
            return self.inner.find(issuer, subject)

        async def create(self, profile: TianguanProfile) -> Any:
            return self.inner.create(profile)

        async def update(self, user: Any, profile: TianguanProfile, *, access_restarted: bool) -> None:
            self.inner.update(user, profile, access_restarted=access_restarted)

        async def touch(self, user: Any, seen_at: datetime) -> None:
            self.inner.touch(user, seen_at)

        async def last_seen_at(self, user: Any) -> datetime | None:
            return self.inner.last_seen_at(user)

    users = AsyncUsers()
    h = Harness(idp, clock, users=users)
    await h.login("alice")
    await h.login("alice")
    assert users.inner.calls == [("create", "alice"), ("update", "alice")]


def test_user_directory_is_required_for_login() -> None:
    base = {"issuer": ISSUER, "client_id": "crm", "client_secret": "x"}
    with pytest.raises(ValueError, match="用户表"):
        TianguanAuth(Settings(**base, redirect_uri="https://crm.test/auth/callback"))
    with pytest.raises(ValueError, match="用户表"):
        TianguanAuth(Settings(**base, embedded_login=True))
    TianguanAuth(Settings(**base))  # 只校验接口凭证的系统不用接
    with pytest.raises(TypeError, match="last_seen_at"):
        TianguanAuth(Settings(**base, redirect_uri="https://crm.test/auth/callback"), users=object())
