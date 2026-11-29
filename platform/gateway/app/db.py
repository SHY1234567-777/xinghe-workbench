"""本系统的用户表（SQLite）。

为什么用 SQLite：单机、几十到一百人，够用且零运维。表结构照天关接入说明书第 8.1 节，
主键不用自增整数，用 UUIDv7（这里用 uuid7 的等价实现：时间前缀 + 随机，避免额外依赖）。

并发：SDK 会把同步方法丢到线程池里执行，所以连接开 check_same_thread=False，
所有写操作过一把全局锁。这个量级不需要连接池。
"""

from __future__ import annotations

import os
import sqlite3
import threading
import time
import uuid
from datetime import UTC, datetime

from .config import SETTINGS

_local = threading.local()
_write_lock = threading.Lock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id                TEXT PRIMARY KEY,
    tianguan_issuer   TEXT NOT NULL,
    tianguan_sub      TEXT NOT NULL,
    name              TEXT,
    english_name      TEXT,
    login_name        TEXT,
    email             TEXT,
    phone             TEXT,
    person_type       TEXT,
    status            TEXT,
    role              TEXT NOT NULL DEFAULT 'member',
    cloud_phone       TEXT,
    cloud_note        TEXT,
    first_login_at    TEXT NOT NULL,
    last_seen_at      TEXT,
    updated_at        TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS users_tianguan ON users (tianguan_issuer, tianguan_sub);
CREATE INDEX IF NOT EXISTS users_cloud_phone ON users (cloud_phone);

CREATE TABLE IF NOT EXISTS audit (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    at         TEXT NOT NULL,
    actor_sub  TEXT,
    action     TEXT NOT NULL,
    target_sub TEXT,
    detail     TEXT
);
"""


def uuid7() -> str:
    """UUIDv7：前 48 位是毫秒时间戳，按时间有序，便于排查。"""
    millis = int(time.time() * 1000)
    rand = int.from_bytes(os.urandom(10), "big")
    value = (millis << 80) | (0x7 << 76) | (rand & ((1 << 76) - 1))
    return str(uuid.UUID(int=value))


def now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def connection() -> sqlite3.Connection:
    """每个线程一个连接；SQLite 连接不能跨线程共享。"""
    conn = getattr(_local, "conn", None)
    if conn is None:
        SETTINGS.db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(SETTINGS.db_path, check_same_thread=False, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        _local.conn = conn
    return conn


def init_db() -> None:
    with _write_lock:
        conn = connection()
        conn.executescript(SCHEMA)
        conn.commit()


def row_to_dict(row: sqlite3.Row | None) -> dict | None:
    return dict(row) if row is not None else None


def find_user(issuer: str, subject: str) -> dict | None:
    cur = connection().execute(
        "SELECT * FROM users WHERE tianguan_issuer = ? AND tianguan_sub = ?", (issuer, subject)
    )
    return row_to_dict(cur.fetchone())


def get_user(user_id: str) -> dict | None:
    cur = connection().execute("SELECT * FROM users WHERE id = ?", (user_id,))
    return row_to_dict(cur.fetchone())


def count_users() -> int:
    return int(connection().execute("SELECT COUNT(*) AS n FROM users").fetchone()["n"])


def insert_user(values: dict) -> dict:
    columns = ", ".join(values)
    marks = ", ".join("?" for _ in values)
    with _write_lock:
        conn = connection()
        conn.execute(f"INSERT INTO users ({columns}) VALUES ({marks})", tuple(values.values()))
        conn.commit()
    # 回读整行：SDK 会把返回值原样交给 touch/update，列不全会在后面炸
    row = connection().execute("SELECT * FROM users WHERE id = ?", (values["id"],)).fetchone()
    return dict(row)


def update_user(user_id: str, values: dict) -> None:
    if not values:
        return
    assignments = ", ".join(f"{key} = ?" for key in values)
    with _write_lock:
        conn = connection()
        conn.execute(f"UPDATE users SET {assignments} WHERE id = ?", (*values.values(), user_id))
        conn.commit()


def log_audit(action: str, actor_sub: str | None = None, target_sub: str | None = None, detail: str = "") -> None:
    with _write_lock:
        conn = connection()
        conn.execute(
            "INSERT INTO audit (at, actor_sub, action, target_sub, detail) VALUES (?, ?, ?, ?, ?)",
            (now_iso(), actor_sub, action, target_sub, detail),
        )
        conn.commit()
