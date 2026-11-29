"""自建数据存储：老师的那一份数据 + 问卷两表。

为什么放网关而不是 Node：网关已经有 SQLite、已经验过身份、已经知道「这是谁」。
业务服务（5174）继续只做 AI / 转写 / 微信，不碰数据库。
"""

from __future__ import annotations

import json
import sqlite3
from datetime import UTC, datetime

from . import db

SCHEMA = """
CREATE TABLE IF NOT EXISTS workbench (
    owner_sub   TEXT PRIMARY KEY,
    payload     TEXT NOT NULL,
    owner_name  TEXT,
    updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_rows (
    table_name  TEXT NOT NULL,
    id          TEXT NOT NULL,
    owner_sub   TEXT,
    data        TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    PRIMARY KEY (table_name, id)
);
CREATE INDEX IF NOT EXISTS app_rows_table ON app_rows (table_name);
"""

MAX_PAYLOAD_BYTES = 16 * 1024 * 1024

# 这些是「老师之间共用」的表，和原来云端的 RLS 一致：登录后都能读写。
# 老师本人的业务数据不在这里，在 workbench 那张表里按 sub 隔离。
SHARED_TABLES = {
    "form_publish",         # 已发布的问卷（学生匿名读）
    "form_submissions",     # 学生交上来的答案
    "todo_templates",       # 升学待办模板
    "teacher_directory",    # 老师目录（学生交接用）
    "class_directory",      # 班级目录（学生交接用）
    "student_handoffs",     # 交接单
    "admin_registry",       # 管理员名单
    "campus_options",       # 校区候选
    "todo_photos",          # 待办照片
}

WRITABLE_TABLES = SHARED_TABLES
READABLE_TABLES = SHARED_TABLES


def now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def init_store() -> None:
    conn = db.connection()
    conn.executescript(SCHEMA)
    conn.commit()


# ── 老师那份数据 ──────────────────────────────────────────────


def get_workbench(owner_sub: str) -> dict | None:
    row = db.connection().execute(
        "SELECT payload, owner_name, updated_at FROM workbench WHERE owner_sub = ?", (owner_sub,)
    ).fetchone()
    return dict(row) if row else None


def put_workbench(owner_sub: str, payload: dict, owner_name: str | None) -> str:
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    if len(raw.encode("utf-8")) > MAX_PAYLOAD_BYTES:
        raise ValueError("数据超过 16MB，拒绝保存")
    at = now_iso()
    with db._write_lock:
        conn = db.connection()
        conn.execute(
            "INSERT INTO workbench (owner_sub, payload, owner_name, updated_at) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(owner_sub) DO UPDATE SET payload = excluded.payload, "
            "owner_name = excluded.owner_name, updated_at = excluded.updated_at",
            (owner_sub, raw, owner_name, at),
        )
        conn.commit()
    return at


# ── 通用表（问卷发布 / 问卷提交）────────────────────────────────


def _decode(row: sqlite3.Row) -> dict:
    data = json.loads(row["data"])
    data.setdefault("id", row["id"])
    data.setdefault("created_at", row["created_at"])
    return data


def _match(data: dict, filters: list[list]) -> bool:
    for key, value in filters:
        if str(data.get(key, "")) != str(value):
            return False
    return True


def query(table: str, filters: list[list], limit: int = 0) -> list[dict]:
    if table not in READABLE_TABLES:
        raise ValueError(f"不允许访问的表：{table}")
    rows = db.connection().execute(
        "SELECT * FROM app_rows WHERE table_name = ? ORDER BY created_at", (table,)
    ).fetchall()
    out = [d for d in (_decode(r) for r in rows) if _match(d, filters)]
    return out[:limit] if limit and limit > 0 else out


def upsert(table: str, values: dict, owner_sub: str | None) -> dict:
    if table not in WRITABLE_TABLES:
        raise ValueError(f"不允许写入的表：{table}")
    rid = str(values.get("id") or db.uuid7())
    data = dict(values)
    data["id"] = rid
    at = now_iso()
    with db._write_lock:
        conn = db.connection()
        existing = conn.execute(
            "SELECT created_at FROM app_rows WHERE table_name = ? AND id = ?", (table, rid)
        ).fetchone()
        created = existing["created_at"] if existing else at
        conn.execute(
            "INSERT INTO app_rows (table_name, id, owner_sub, data, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(table_name, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
            (table, rid, owner_sub, json.dumps(data, ensure_ascii=False), created, at),
        )
        conn.commit()
    data["created_at"] = created
    return data


def update(table: str, filters: list[list], values: dict) -> list[dict]:
    if table not in WRITABLE_TABLES:
        raise ValueError(f"不允许写入的表：{table}")
    targets = query(table, filters)
    out = []
    for row in targets:
        merged = dict(row)
        merged.update(values)
        out.append(upsert(table, merged, None))
    return out


def delete(table: str, filters: list[list]) -> int:
    if table not in WRITABLE_TABLES:
        raise ValueError(f"不允许写入的表：{table}")
    targets = query(table, filters)
    with db._write_lock:
        conn = db.connection()
        for row in targets:
            conn.execute(
                "DELETE FROM app_rows WHERE table_name = ? AND id = ?", (table, row["id"])
            )
        conn.commit()
    return len(targets)
