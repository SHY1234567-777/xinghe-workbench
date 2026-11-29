"""转发链路的行为：网关把「这是谁」放进内部请求头，业务后端据此认人。

用一个假的后端进程收请求，验证：
- 带会话的请求被转发，并且 x-tianguan-sub / x-tianguan-name 正确（中文姓名是 URL 编码的）
- 带共享口令 x-internal-token
- 天关会话 Cookie 不往下游传
"""

from __future__ import annotations

import asyncio
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
from fastapi.testclient import TestClient
from tianguan import Principal

from app import db
from app import main as main_mod
from app.main import app
from app.proxy import BusinessProxy

ISSUER = "https://issuer.test/realms/test"
captured: dict = {}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        captured["path"] = self.path
        captured["headers"] = {k.lower(): v for k, v in self.headers.items()}
        body = json.dumps({"ok": True}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):  # 静音
        pass


@pytest.fixture()
def upstream():
    server = HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield server.server_address[1]
    server.shutdown()


@pytest.fixture()
def client(upstream, monkeypatch):
    db.init_db()
    conn = db.connection()
    conn.execute("DELETE FROM users")
    conn.commit()

    # 直接给假后端地址：lifespan 里会调 PROXY.start()，构造时传进去才不会被覆盖
    monkeypatch.setattr(main_mod, "PROXY", BusinessProxy(base_url=f"http://127.0.0.1:{upstream}"))

    with TestClient(app) as c:
        yield c


def seed(subject: str, name: str) -> str:
    session_id = "s" + subject[:6]
    now = int(time.time())
    principal = Principal(
        issuer=ISSUER,
        subject=subject,
        principal_type="USER",
        person_type="FULL_TIME",
        name=name,
        client_id="test-app",
        expires_at=now + 3600,
    )
    asyncio.run(
        app.state.tianguan.store.set(
            f"session:{session_id}",
            {"created_at": now, "principal": principal.to_dict(), "csrf": "c"},
            3600,
        )
    )
    return session_id


def test_identity_headers_reach_business(client):
    subject = "a" * 64
    db.insert_user(
        {
            "id": db.uuid7(),
            "tianguan_issuer": ISSUER,
            "tianguan_sub": subject,
            "name": "王老师",
            "role": "member",
            "first_login_at": db.now_iso(),
            "updated_at": db.now_iso(),
        }
    )
    sid = seed(subject, "王老师")
    captured.clear()

    r = client.get("/api/remind", cookies={"tg_session": sid})
    assert r.status_code == 200

    headers = captured["headers"]
    assert headers["x-tianguan-sub"] == subject
    assert headers["x-tianguan-issuer"] == ISSUER
    # 中文姓名不能直接放头里，网关做 URL 编码，业务后端再解
    from urllib.parse import unquote

    assert unquote(headers["x-tianguan-name"]) == "王老师"
    assert "x-internal-token" in headers
    # 天关会话不能漏给业务后端
    assert "cookie" not in headers
    assert r.text == '{"ok": true}'


def test_public_path_bypasses_login(client):
    """定时唤醒和绑定二维码不走登录：它们各自有自己的口令/随机 key。"""
    captured.clear()
    r = client.get("/api/remind/tick?token=x")
    assert r.status_code == 200
    assert "x-tianguan-sub" not in captured["headers"]
    assert "x-internal-token" in captured["headers"]
