"""自建数据存储：老师的那一份数据 + 问卷两表。

为什么放网关而不是 Node：网关已经有 SQLite、已经验过身份、已经知道「这是谁」。
业务服务（5174）继续只做 AI / 转写 / 微信，不碰数据库。
"""

from __future__ import annotations

import json
from datetime import UTC, datetime

from sqlalchemy import text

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

CREATE TABLE IF NOT EXISTS app_config (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS write_idempotency (
    key         TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    status      INTEGER,
    body        TEXT,
    claimed_at  TEXT NOT NULL
);
"""

MAX_PAYLOAD_BYTES = 16 * 1024 * 1024

# PG 后端用的「共享表」schema（问卷 + 全局配置）。PG 语法：
# 没有 AUTOINCREMENT，主键用 text，时间戳用 timestamptz。
PG_SHARED_SCHEMA = """
CREATE TABLE IF NOT EXISTS app_rows (
    table_name  text NOT NULL,
    id          text NOT NULL,
    owner_sub   text,
    data        text NOT NULL,
    created_at  text NOT NULL,
    updated_at  text NOT NULL,
    PRIMARY KEY (table_name, id)
);
CREATE INDEX IF NOT EXISTS app_rows_table ON app_rows (table_name);

CREATE TABLE IF NOT EXISTS app_config (
    key         text PRIMARY KEY,
    value       text NOT NULL,
    updated_at  text NOT NULL
);

CREATE TABLE IF NOT EXISTS write_idempotency (
    key         text PRIMARY KEY,
    fingerprint text NOT NULL,
    status      integer,
    body        text,
    claimed_at  text NOT NULL
);
"""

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
    if db.is_postgres():
        # PG 后端：建 15 张拆表 + snapshot（业务数据）+ 系统表（app_rows / app_config）。
        from .schema_pg import all_statements
        for stmt in all_statements():
            if stmt.strip() and not stmt.strip().startswith("--"):
                conn.execute(stmt)
        # 问卷两表（app_rows）和全局配置（app_config）在 PG 下用兼容语法建
        conn.executescript(PG_SHARED_SCHEMA)
        conn.commit()
        return
    # SQLite 后端：保持原样（workbench 整份 JSON + app_rows + app_config）
    conn.executescript(SCHEMA)
    conn.commit()
    # 自愈：历史库里 app_config 表可能缺失（2026-11-30 实测复现 no such table: app_config）。
    try:
        conn.execute("SELECT 1 FROM app_config LIMIT 1")
    except Exception:
        conn.execute(
            "CREATE TABLE app_config ("
            " key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)"
        )
        conn.commit()


# ── 老师那份数据 ──────────────────────────────────────────────


def get_workbench(owner_sub: str) -> dict | None:
    if db.is_postgres():
        # PG 后端：从 snapshot 表读整份 payload（无损、快）。
        row = db.connection().execute(
            "SELECT payload, owner_name, updated_at FROM workbench_snapshot WHERE owner_sub = ?",
            (owner_sub,),
        ).fetchone()
        if row is None:
            return None
        return {
            "payload": row["payload"],
            "owner_name": row["owner_name"],
            "updated_at": row["updated_at"].isoformat() if hasattr(row["updated_at"], "isoformat") else str(row["updated_at"]),
        }
    row = db.connection().execute(
        "SELECT payload, owner_name, updated_at FROM workbench WHERE owner_sub = ?", (owner_sub,)
    ).fetchone()
    return dict(row) if row else None


def put_workbench(owner_sub: str, payload: dict, owner_name: str | None) -> str:
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    if len(raw.encode("utf-8")) > MAX_PAYLOAD_BYTES:
        raise ValueError("数据超过 16MB，拒绝保存")
    at = now_iso()
    if db.is_postgres():
        # PG 后端：拆表写入（15 张表 + snapshot）。用引擎事务包起来，失败全回滚。
        from .split import split_payload
        engine, _ = db._resolve_backend()
        with engine.begin() as conn:
            split_payload(conn, owner_sub, owner_name, payload)
        return at
    conn = db.connection()
    conn.execute(
        "INSERT INTO workbench (owner_sub, payload, owner_name, updated_at) VALUES (?, ?, ?, ?) "
        "ON CONFLICT(owner_sub) DO UPDATE SET payload = excluded.payload, "
        "owner_name = excluded.owner_name, updated_at = excluded.updated_at",
        (owner_sub, raw, owner_name, at),
    )
    conn.commit()
    return at


def put_workbench_if_match(
    owner_sub: str, payload: dict, expected_updated_at: str, owner_name: str | None = None
) -> str | None:
    """带版本校验的整份保存。

    返回新的 updated_at；版本对不上（别人先改了）返回 None，调用方应重取后重试。
    这样网页和微信同时写的时候，不会后写的把先写的整份冲掉。
    """
    if not expected_updated_at:
        return None
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    if len(raw.encode("utf-8")) > MAX_PAYLOAD_BYTES:
        raise ValueError("数据超过 16MB，拒绝保存")
    at = now_iso()
    if db.is_postgres():
        # PG 后端：用 snapshot 表的 updated_at 做乐观锁，先比对版本再拆表写入。
        from .split import split_payload
        engine, _ = db._resolve_backend()
        with engine.begin() as conn:
            cur = conn.execute(text(
                "UPDATE workbench_snapshot SET updated_at = now() "
                "WHERE owner_sub = :s AND updated_at = :e"
            ), {"s": owner_sub, "e": expected_updated_at})
            if cur.rowcount == 0:
                return None
            split_payload(conn, owner_sub, owner_name, payload)
        return at
    conn = db.connection()
    cur = conn.execute(
        "UPDATE workbench SET payload = ?, "
        "owner_name = COALESCE(?, owner_name), updated_at = ? "
        "WHERE owner_sub = ? AND updated_at = ?",
        (raw, owner_name, at, owner_sub, expected_updated_at),
    )
    if cur.rowcount == 0:
        conn.rollback()
        return None
    conn.commit()
    return at


# ── 写幂等（星使 WriteOperation 去重用）─────────────────────


def claim_idempotency(key: str, fingerprint: str) -> dict | None:
    """原子地认领一个幂等键。

    键是新的 → 记录 fingerprint，返回 None（表示「第一次，请执行」）。
    键已存在 → 返回已存的结果 {"fingerprint","status","body"}。

    用 INSERT ... ON CONFLICT 实现原子认领，SQLite 和 PG 都支持。
    """
    conn = db.connection()
    conn.execute(
        "INSERT INTO write_idempotency (key, fingerprint, status, body, claimed_at) "
        "VALUES (?, ?, NULL, NULL, ?) "
        "ON CONFLICT(key) DO NOTHING",
        (key, fingerprint, now_iso()),
    )
    conn.commit()
    row = conn.execute(
        "SELECT fingerprint, status, body FROM write_idempotency WHERE key = ?", (key,)
    ).fetchone()
    if row is None:
        return None
    return {
        "fingerprint": row["fingerprint"],
        "status": row["status"],
        "body": row["body"],
    }


def complete_idempotency(key: str, fingerprint: str, status: int, body: bytes | None) -> None:
    """写完把结果存下（含失败结果）。重复调用同一键时据此重放，不二次执行。"""
    conn = db.connection()
    body_text = body.decode("utf-8", "replace") if isinstance(body, bytes) else (body or None)
    conn.execute(
        "UPDATE write_idempotency SET status = ?, body = ?, fingerprint = ? WHERE key = ?",
        (status, body_text, fingerprint, key),
    )
    conn.commit()


# ── 全局配置（管理员开关）────────────────────────────────────


def get_config(key: str, default: str = "") -> str:
    row = db.connection().execute(
        "SELECT value FROM app_config WHERE key = ?", (key,)
    ).fetchone()
    return row["value"] if row else default


def set_config(key: str, value: str) -> None:
    conn = db.connection()
    conn.execute(
        "INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        (key, value, now_iso()),
    )
    conn.commit()


# ── 通用表（问卷发布 / 问卷提交）────────────────────────────────


def _decode(row: dict) -> dict:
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


def _directory_row_id(table: str, values: dict) -> str:
    """共享目录表的稳定 id。

    目录表以前不带 id 直接 upsert，后端每次都当新行插入：老师每登录一次、
    每同步一次班级，teacher_directory / class_directory 就多一整份副本，
    交接弹层的「选老师」才会冒出一堆 1 和时浩云（2026-12-07）。
    这里按业务主键算 id，让老前端不再继续制造重复行。
    """
    if table == "teacher_directory" and values.get("uid"):
        return "teacher:" + str(values["uid"])
    if table == "class_directory" and values.get("teacher_uid") and values.get("class_id"):
        return "class:" + str(values["teacher_uid"]) + ":" + str(values["class_id"])
    if table == "campus_options" and values.get("name"):
        return "campus:" + str(values.get("org_id") or "xinghe") + ":" + str(values["name"])
    return ""


def upsert(table: str, values: dict, owner_sub: str | None) -> dict:
    if table not in WRITABLE_TABLES:
        raise ValueError(f"不允许写入的表：{table}")
    rid = str(values.get("id") or _directory_row_id(table, values) or db.uuid7())
    data = dict(values)
    data["id"] = rid
    at = now_iso()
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
    conn = db.connection()
    for row in targets:
        conn.execute(
            "DELETE FROM app_rows WHERE table_name = ? AND id = ?", (table, row["id"])
        )
    conn.commit()
    return len(targets)
