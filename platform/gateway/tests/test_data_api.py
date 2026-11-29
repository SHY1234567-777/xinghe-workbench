"""自建数据接口的行为测试：整份数据存取 + 问卷表读写 + 未登录拒绝。"""

from __future__ import annotations

import asyncio
import time

import pytest
from fastapi.testclient import TestClient
from tianguan import Principal

from app import db, store
from app.main import app

ISSUER = "https://issuer.test/realms/test"
ORIGIN = {"origin": "http://localhost:5173"}


def seed_session(subject: str, name: str = "时老师") -> str:
    sid = "d" + subject[:6]
    now = int(time.time())
    p = Principal(
        issuer=ISSUER, subject=subject, principal_type="USER", person_type="FULL_TIME",
        name=name, client_id="test-app", expires_at=now + 3600,
    )
    asyncio.run(app.state.tianguan.store.set(f"session:{sid}", {"created_at": now, "principal": p.to_dict(), "csrf": "c"}, 3600))
    return sid


@pytest.fixture()
def client():
    db.init_db()
    store.init_store()
    conn = db.connection()
    conn.execute("DELETE FROM users")
    conn.execute("DELETE FROM workbench")
    conn.execute("DELETE FROM app_rows")
    conn.commit()
    with TestClient(app) as c:
        yield c


def test_data_requires_login(client):
    assert client.get("/api/data").status_code == 401
    assert client.put("/api/data", json={"payload": {}}).status_code == 401


def test_roundtrip(client):
    sub = "a1" * 32
    sid = seed_session(sub)
    cookies = {"tg_session": sid}

    empty = client.get("/api/data", cookies=cookies)
    assert empty.status_code == 200
    assert empty.json()["payload"] is None

    payload = {"version": 1, "classes": [{"id": "c1", "name": "0705"}], "students": [], "meta": {"remoteAt": 1}}
    put = client.put("/api/data", json={"payload": payload}, cookies=cookies, headers=ORIGIN)
    assert put.status_code == 200
    assert put.json()["ok"] is True

    got = client.get("/api/data", cookies=cookies).json()
    assert got["payload"]["classes"][0]["name"] == "0705"
    assert got["updated_at"]


def test_save_is_per_user(client):
    a, b = "b1" * 32, "b2" * 32
    sa, sb = seed_session(a), seed_session(b)
    client.put("/api/data", json={"payload": {"x": "A"}}, cookies={"tg_session": sa}, headers=ORIGIN)
    rb = client.get("/api/data", cookies={"tg_session": sb}).json()
    assert rb["payload"] is None, "别人的数据不能串"


def test_form_tables(client):
    sub = "c1" * 32
    sid = seed_session(sub)
    cookies = {"tg_session": sid}

    ins = client.post("/api/db", json={
        "op": "insert", "table": "form_publish",
        "values": {"id": "f1", "status": "open", "title": "问卷"},
    }, cookies=cookies, headers=ORIGIN)
    assert ins.status_code == 200 and ins.json()["ok"] is True

    sel = client.post("/api/db", json={
        "op": "select", "table": "form_publish", "filters": [["id", "f1"]],
    }, cookies=cookies, headers=ORIGIN)
    assert sel.json()["data"][0]["title"] == "问卷"

    upd = client.post("/api/db", json={
        "op": "update", "table": "form_publish", "filters": [["id", "f1"]], "values": {"status": "closed"},
    }, cookies=cookies, headers=ORIGIN)
    assert upd.json()["ok"] is True
    assert store.query("form_publish", [["id", "f1"]])[0]["status"] == "closed"


def test_unknown_table_rejected(client):
    sid = seed_session("d1" * 32)
    r = client.post("/api/db", json={"op": "select", "table": "users"}, cookies={"tg_session": sid}, headers=ORIGIN)
    assert r.status_code == 200
    assert r.json()["ok"] is False
