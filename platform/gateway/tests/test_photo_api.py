"""照片仓库测试：上传→读取→越权拒绝→删除。

用真 app + 真天关会话，和 test_data_api.py 同一套路。照片写到临时目录，
不碰生产数据卷。上传走 base64 JSON（不依赖 python-multipart）。
"""

from __future__ import annotations

import asyncio
import base64
import time

import pytest
from fastapi.testclient import TestClient
from tianguan import Principal

from app import db, store, photo_api
from app.main import app

ISSUER = "https://issuer.test/realms/test"
ORIGIN = {"origin": "http://localhost:5173"}

# 1x1 真 JPEG（FFD8FF 开头，能通过魔数校验）
JPEG = bytes.fromhex(
    "ffd8ffe000104a46494600010100000100010000"
    "ffdb004300ffffffffffffffffffffffffffffffffff"
    "ffc0001108000100010301110002110003110001"
    "ffda0008010100003f00d2cf20ffd9"
)
B64 = base64.b64encode(JPEG).decode()


def seed_session(subject: str, name: str = "时老师") -> str:
    sid = "p" + subject[:6]
    now = int(time.time())
    p = Principal(
        issuer=ISSUER, subject=subject, principal_type="USER", person_type="FULL_TIME",
        name=name, client_id="test-app", expires_at=now + 3600,
    )
    asyncio.run(app.state.tianguan.store.set(
        f"session:{sid}", {"created_at": now, "principal": p.to_dict(), "csrf": "c"}, 3600))
    return sid


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db.init_db()
    store.init_store()
    # SETTINGS 是 frozen dataclass，改不了字段；直接让 photo_root 返回临时目录。
    tmp_path.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(photo_api, "photo_root", lambda: tmp_path)
    with TestClient(app) as c:
        yield c


def test_photo_requires_login(client):
    assert client.get("/api/photo/xx/todo/a.jpg").status_code == 401
    assert client.post("/api/photo/upload", json={"data": B64}).status_code == 401


def test_upload_read_delete_roundtrip(client):
    sub = "a1" * 32
    cookies = {"tg_session": seed_session(sub)}

    up = client.post(
        "/api/photo/upload",
        json={"scope": "chat", "mime": "image/jpeg", "data": B64},
        cookies=cookies, headers=ORIGIN,
    )
    assert up.status_code == 200, up.text
    body = up.json()
    assert body["ok"] is True
    path = body["path"]
    assert path.startswith(sub + "/chat/")
    assert body["bytes"] == len(JPEG)

    got = client.get("/api/photo/" + path, cookies=cookies)
    assert got.status_code == 200
    assert got.content == JPEG
    assert got.headers["content-type"].startswith("image/jpeg")

    dele = client.request("DELETE", "/api/photo/delete", json={"path": path}, cookies=cookies, headers=ORIGIN)
    assert dele.status_code == 200 and dele.json()["ok"] is True
    assert client.get("/api/photo/" + path, cookies=cookies).status_code == 404


def test_cannot_read_or_delete_other_teacher_photo(client):
    a, b = "b1" * 32, "b2" * 32
    ca, cb = {"tg_session": seed_session(a)}, {"tg_session": seed_session(b)}

    up = client.post(
        "/api/photo/upload",
        json={"scope": "todo", "data": B64},
        cookies=ca, headers=ORIGIN,
    ).json()
    path = up["path"]

    assert client.get("/api/photo/" + path, cookies=cb).status_code == 404
    dele = client.request("DELETE", "/api/photo/delete", json={"path": path}, cookies=cb, headers=ORIGIN)
    assert dele.status_code == 400
    assert client.get("/api/photo/" + path, cookies=ca).status_code == 200


def test_rejects_non_image_and_traversal(client):
    sub = "c1" * 32
    cookies = {"tg_session": seed_session(sub)}

    bad = client.post(
        "/api/photo/upload",
        json={"data": base64.b64encode(b"not an image at all").decode(), "mime": "image/jpeg"},
        cookies=cookies, headers=ORIGIN,
    )
    assert bad.status_code == 415

    traversal = client.get("/api/photo/" + sub + "/../" + sub + "/todo/x.jpg", cookies=cookies)
    assert traversal.status_code in (400, 404)
