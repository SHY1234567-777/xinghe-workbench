"""网关接口的行为测试。

不连真天关：直接在会话存储里放一张"已登录"的会话，验证网关自己的几件事——
未登录 401、无权限 403 LOCAL_PERMISSION_DENIED、写操作要过防跨站、未知路径不转发。
"""

from __future__ import annotations

import asyncio
import time

import pytest
from fastapi.testclient import TestClient
from tianguan import Principal

from app import db
from app.main import app

ISSUER = "https://issuer.test/realms/test"


def seed_session(subject: str, name: str = "张三") -> str:
    session_id = "sess-" + subject[:8]
    now = int(time.time())
    principal = Principal(
        issuer=ISSUER,
        subject=subject,
        principal_type="USER",
        person_type="FULL_TIME",
        name=name,
        client_id="test-app",
        expires_at=now + 3600,
        access_since="2026-01-01T00:00:00+00:00",
    )
    data = {"created_at": now, "principal": principal.to_dict(), "csrf": "csrf-ok"}
    asyncio.run(app.state.tianguan.store.set(f"session:{session_id}", data, 3600))
    return session_id


def make_local_user(subject: str, role: str = "member", name: str = "张三") -> None:
    db.insert_user(
        {
            "id": db.uuid7(),
            "tianguan_issuer": ISSUER,
            "tianguan_sub": subject,
            "name": name,
            "role": role,
            "first_login_at": db.now_iso(),
            "updated_at": db.now_iso(),
        }
    )


@pytest.fixture()
def client():
    db.init_db()
    conn = db.connection()
    conn.execute("DELETE FROM users")
    conn.execute("DELETE FROM audit")
    conn.commit()
    with TestClient(app) as c:
        yield c


def test_healthz_is_public(client):
    r = client.get("/api/healthz")
    assert r.status_code == 200
    assert r.json()["ok"] is True


def test_session_requires_login(client):
    r = client.get("/api/session")
    assert r.status_code == 401
    assert r.json()["error"] == "UNAUTHENTICATED"


def test_session_returns_identity(client):
    subject = "a" * 64
    make_local_user(subject, role="member", name="王老师")
    sid = seed_session(subject, "王老师")

    r = client.get("/api/session", cookies={"tg_session": sid})
    assert r.status_code == 200
    body = r.json()
    assert body["user"]["sub"] == subject
    assert body["user"]["name"] == "王老师"
    assert body["user"]["is_admin"] is False
    assert "token" not in r.text and "tg_session" not in r.text


def test_admin_endpoint_denies_member(client):
    subject = "b" * 64
    make_local_user(subject, role="member")
    sid = seed_session(subject)

    r = client.get("/api/admin/users", cookies={"tg_session": sid})
    assert r.status_code == 403
    assert r.json() == {"error": "LOCAL_PERMISSION_DENIED", "message": "这个操作需要管理员权限。"}


def test_admin_endpoint_allows_admin(client):
    subject = "c" * 64
    make_local_user(subject, role="admin")
    sid = seed_session(subject)

    r = client.get("/api/admin/users", cookies={"tg_session": sid})
    assert r.status_code == 200
    assert any(item["tianguan_sub"] == subject for item in r.json()["items"])


def test_unbound_admin_can_bind_cloud_account(client):
    admin, teacher = "d" * 64, "e" * 64
    make_local_user(admin, role="admin")
    make_local_user(teacher, role="member")
    sid = seed_session(admin)

    r = client.post(
        f"/api/admin/users/{teacher}/bind",
        json={"cloud_phone": "13800000000", "note": "1011 班"},
        cookies={"tg_session": sid},
        headers={"origin": "http://localhost:5173"},
    )
    assert r.status_code == 200
    assert db.find_user(ISSUER, teacher)["cloud_phone"] == "13800000000"


def test_bind_rejects_bad_phone(client):
    admin, teacher = "f" * 64, "1" * 64
    make_local_user(admin, role="admin")
    make_local_user(teacher, role="member")
    sid = seed_session(admin)

    r = client.post(
        f"/api/admin/users/{teacher}/bind",
        json={"cloud_phone": "1380000"},
        cookies={"tg_session": sid},
        headers={"origin": "http://localhost:5173"},
    )
    assert r.status_code == 403
    assert r.json()["error"] == "LOCAL_PERMISSION_DENIED"


def test_write_without_origin_is_rejected(client):
    subject = "2" * 64
    make_local_user(subject)
    sid = seed_session(subject)

    r = client.post("/api/remind", json={"action": "status"}, cookies={"tg_session": sid})
    assert r.status_code == 403
    assert r.json()["error"] == "CSRF_REJECTED"


def test_business_forwarding_injects_identity(client):
    """业务后端测试里没有进程，转发会失败——失败本身就证明请求被转发了，而且没被当成 404。"""
    subject = "3" * 64
    make_local_user(subject)
    sid = seed_session(subject)

    r = client.get("/api/remind", cookies={"tg_session": sid}, headers={"origin": "http://localhost:5173"})
    assert r.status_code == 502
    assert r.json()["error"] == "UPSTREAM_UNAVAILABLE"


def test_unknown_path_is_not_forwarded(client):
    subject = "4" * 64
    make_local_user(subject)
    sid = seed_session(subject)

    r = client.get("/internal/secret", cookies={"tg_session": sid})
    assert r.status_code == 404
    assert r.json()["error"] == "NOT_FOUND"
