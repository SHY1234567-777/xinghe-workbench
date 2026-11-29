"""用户表接口的单元测试。

覆盖说明书第 10 节第 7 项要求的几点：create 只给最小权限；update 时保留本地绑定（本系统
没有挂在本地表上的业务权限，理由写在 app/users.py 开头）；last_seen_at 能正确读回。
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from tianguan import TianguanProfile

from app import db
from app.users import LocalUsers

ISSUER = "https://issuer.test/realms/test"


@pytest.fixture(autouse=True)
def fresh_db():
    db.init_db()
    conn = db.connection()
    conn.execute("DELETE FROM users")
    conn.execute("DELETE FROM audit")
    conn.commit()
    yield


def profile(subject: str = "a" * 64, name: str = "张三") -> TianguanProfile:
    return TianguanProfile(issuer=ISSUER, subject=subject, name=name, person_type="FULL_TIME")


def test_create_gives_minimal_permission_and_is_stable():
    users = LocalUsers()
    first = users.create(profile("1" * 64))
    # 用户表非空之后，新来的人只是 member，不会因为「能登录」就变成管理员
    second = users.create(profile("2" * 64, "李四"))
    assert first["role"] == "admin", "空表时第一个登录的人应是管理员，否则没人能进后台"
    assert second["role"] == "member"
    assert first["cloud_phone"] is None


def test_find_uses_issuer_and_subject_only():
    users = LocalUsers()
    users.create(profile("3" * 64, "王五"))
    assert users.find(ISSUER, "3" * 64) is not None
    assert users.find(ISSUER, "4" * 64) is None
    assert users.find("https://other.test/realms/x", "3" * 64) is None


def test_update_refreshes_profile_but_keeps_binding():
    users = LocalUsers()
    user = users.create(profile("5" * 64, "旧名字"))
    db.update_user(user["id"], {"cloud_phone": "13800000000"})

    users.update(users.find(ISSUER, "5" * 64), profile("5" * 64, "新名字"), access_restarted=True)

    after = users.find(ISSUER, "5" * 64)
    assert after["name"] == "新名字"
    assert after["cloud_phone"] == "13800000000", "准入中断不应抹掉身份绑定"


def test_touch_and_last_seen_roundtrip():
    users = LocalUsers()
    user = users.create(profile("6" * 64))
    assert users.last_seen_at(user) is None

    seen = datetime(2026, 11, 29, 7, 30, tzinfo=UTC)
    users.touch(user, seen)

    stored = users.last_seen_at(users.find(ISSUER, "6" * 64))
    assert stored == seen


def test_duplicate_subject_violates_unique_index():
    users = LocalUsers()
    users.create(profile("7" * 64))
    with pytest.raises(Exception):
        users.create(profile("7" * 64))
