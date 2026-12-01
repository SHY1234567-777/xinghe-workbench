"""本系统的数据库访问层（SQLAlchemy 引擎 + 连接池，双后端）。

为什么从「每线程一条 sqlite3 连接 + 一把全局写锁」改成 SQLAlchemy：

1. SQLite 敢用一把全局写锁，是因为它就是个本地文件，写锁代价低；PostgreSQL 是网络服务，
   每次连接都要握手，不做池化的话并发一多就报 too many clients，表现是保存按钮点了没反应。
2. PostgreSQL 自带行级锁和事务，应用层那层 `_write_lock` 纯属多余，还让所有写操作排队。

后端选择规则：
  - DATABASE_URL 留空（本地开发默认）→ SQLite 单文件，走 data/gateway.db，行为与原来一致。
  - DATABASE_URL 填 postgresql://...（生产 compose 注入）→ PostgreSQL，走连接池。

对外 API 保持向后兼容（import_data / import_tables / routes / users 都在用），
`connection()` 返回一个带 execute/executescript/commit/rollback 的薄封装，SQL 文本不变。
"""

from __future__ import annotations

import os
import sqlite3
import threading
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine

from .config import SETTINGS

# 线程本地变量只用于 SQLite 后端的「每线程一条连接」这条旧路径；PG 后端完全走引擎连接池。
_local = threading.local()

# 引擎只建一次。选型取决于 DATABASE_URL。
_engine: Engine | None = None
_backend: str = ""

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

# PG 后端用的 users/audit schema。差异：
#   - audit.id 用 IDENTITY 自增（PG 不认 AUTOINCREMENT）
#   - 字段类型 text 明确化（PG 的 TEXT 是标准类型，可直接用）
PG_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id                text PRIMARY KEY,
    tianguan_issuer   text NOT NULL,
    tianguan_sub      text NOT NULL,
    name              text,
    english_name      text,
    login_name        text,
    email             text,
    phone             text,
    person_type       text,
    status            text,
    role              text NOT NULL DEFAULT 'member',
    cloud_phone       text,
    cloud_note        text,
    first_login_at    text NOT NULL,
    last_seen_at      text,
    updated_at        text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS users_tianguan ON users (tianguan_issuer, tianguan_sub);
CREATE INDEX IF NOT EXISTS users_cloud_phone ON users (cloud_phone);

CREATE TABLE IF NOT EXISTS audit (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at         text NOT NULL,
    actor_sub  text,
    action     text NOT NULL,
    target_sub text,
    detail     text
);
"""


def _resolve_backend() -> tuple[Engine, str]:
    """选后端：DATABASE_URL 有值走 PG，否则走 SQLite。只执行一次。"""
    global _engine, _backend
    if _engine is not None:
        return _engine, _backend
    url = SETTINGS.db_url.strip()
    if url:
        # PostgreSQL：连接池。pool_size + max_overflow 控制在 4GB 机器上吃得消的规模。
        _engine = create_engine(
            url,
            pool_size=SETTINGS.db_pool_size,
            max_overflow=SETTINGS.db_max_overflow,
            pool_pre_ping=True,          # 拿连接前先 ping，避免拿到被服务端掐掉的死连接
            pool_recycle=1800,           # 30 分钟回收，绕开 PG idle 连接被回收的坑
        )
        _backend = "postgresql"
    else:
        # SQLite：本地单文件。check_same_thread=False 保持与旧实现一致。
        SETTINGS.db_path.parent.mkdir(parents=True, exist_ok=True)
        _engine = create_engine(
            f"sqlite:///{SETTINGS.db_path}",
            connect_args={"check_same_thread": False, "timeout": 10},
            poolclass=None,  # SQLite 用 NullPool，连接不跨线程共享
        )
        _backend = "sqlite"
    return _engine, _backend


class _CompatConn:
    """给旧调用方用的薄封装：把 SQLAlchemy 连接包装成带 execute/executescript/commit 的对象。

    PG 后端：每个操作从引擎连接池借一条连接，用完即还（with 块内事务提交/回滚）。
    SQLite 后端：复用一个线程本地连接，保持与旧实现一致（WAL + foreign_keys）。
    """

    def __init__(self, engine: Engine, backend: str):
        self._engine = engine
        self._backend = backend
        self._sqlite_conn: sqlite3.Connection | None = None

    def _conn(self):
        if self._backend == "sqlite":
            conn = getattr(_local, "conn", None)
            if conn is None:
                # SQLite 后端直接用原生 sqlite3，不经 SQLAlchemy：它本来就是本地单文件，
                # 不需要连接池，原生连接带 row_factory 更简单可靠。按线程复用，和旧实现一致。
                SETTINGS.db_path.parent.mkdir(parents=True, exist_ok=True)
                conn = sqlite3.connect(
                    SETTINGS.db_path, check_same_thread=False, timeout=10
                )
                conn.row_factory = sqlite3.Row
                conn.execute("PRAGMA journal_mode=WAL")
                conn.execute("PRAGMA foreign_keys=ON")
                _local.conn = conn
            return conn
        return None

    def execute(self, sql: str, params=()):
        """执行一条语句，返回带 fetchone/fetchall 的结果对象（两边都返回 dict 行）。

        兼容 sqlite3 的调用习惯：`conn.execute(sql, (a, b))`。SQL 文本里用 `?` 占位符，
        SQLite 后端直接原样跑；PG 后端把 `?` 换成命名参数再交给 SQLAlchemy text()。
        """
        params = tuple(params)
        if self._backend == "sqlite":
            return self._conn().execute(sql, params)
        # PG：把 ? 占位符转成 :p0/:p1/...，再把 tuple 参数映射成 dict。
        named_sql = sql
        for i in range(len(params)):
            named_sql = named_sql.replace("?", f":p{i}", 1)
        param_dict = {f"p{i}": v for i, v in enumerate(params)}
        with self._engine.connect() as conn:
            result = conn.execute(text(named_sql), param_dict)
            conn.commit()
            if result.returns_rows:
                return _PGResult(result)
            return _NoRowsResult(result)

    def executescript(self, script: str):
        """只用于建表 DDL（init_db / init_store）。逐条拆开执行，兼容两种后端。"""
        statements = [s.strip() for s in script.split(";") if s.strip()]
        if self._backend == "sqlite":
            self._conn().executescript(script)
            self._conn().commit()
            return
        with self._engine.begin() as conn:
            for stmt in statements:
                conn.execute(text(stmt))

    def commit(self):
        if self._backend == "sqlite":
            self._conn().commit()

    def rollback(self):
        if self._backend == "sqlite":
            self._conn().rollback()


class _PGResult:
    """把 SQLAlchemy 的 Result 包装成 sqlite3 风格：fetchone/fetchall 返回 dict。"""

    def __init__(self, result):
        self._result = result
        self._rows = result.mappings().all()
        self._idx = 0

    def fetchone(self):
        if self._idx >= len(self._rows):
            return None
        row = dict(self._rows[self._idx])
        self._idx += 1
        return row

    def fetchall(self):
        rows = [dict(r) for r in self._rows[self._idx:]]
        self._idx = len(self._rows)
        return rows

    @property
    def rowcount(self):
        return self._result.rowcount if self._result.rowcount is not None else len(self._rows)


class _NoRowsResult:
    """DDL / UPDATE 这类不返回结果集的语句的包装。只有 rowcount 有意义。"""

    def __init__(self, result):
        self._result = result

    def fetchone(self):
        return None

    def fetchall(self):
        return []

    @property
    def rowcount(self):
        return self._result.rowcount if self._result.rowcount is not None else -1


def is_postgres() -> bool:
    """当前是否 PG 后端（DATABASE_URL 有值）。store.py 据此决定走拆表还是整份 JSON。"""
    _, backend = _resolve_backend()
    return backend == "postgresql"


def uuid7() -> str:
    """UUIDv7：前 48 位是毫秒时间戳，按时间有序，便于排查。

    注：PG 18 后端建表用数据库原生的 uuidv7() 做主键默认值，这里保留这个函数
    是为了 SQLite 后端和「应用层先造 id 再插库」的调用方（store.upsert 等）继续能用。
    """
    millis = int(time.time() * 1000)
    rand = int.from_bytes(os.urandom(10), "big")
    value = (millis << 80) | (0x7 << 76) | (rand & ((1 << 76) - 1))
    return str(uuid.UUID(int=value))


def now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def connection() -> _CompatConn:
    """返回一个兼容旧调用习惯的连接对象。"""
    engine, backend = _resolve_backend()
    return _CompatConn(engine, backend)


def init_db() -> None:
    """建 users / audit 表。幂等。按后端选 schema（PG 不认 AUTOINCREMENT）。"""
    conn = connection()
    if is_postgres():
        conn.executescript(PG_SCHEMA)
    else:
        conn.executescript(SCHEMA)


def row_to_dict(row) -> dict | None:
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
    row = connection().execute("SELECT COUNT(*) AS n FROM users").fetchone()
    return int(row["n"])


def insert_user(values: dict) -> dict:
    columns = ", ".join(values)
    marks = ", ".join("?" for _ in values)
    conn = connection()
    conn.execute(f"INSERT INTO users ({columns}) VALUES ({marks})", tuple(values.values()))
    conn.commit()
    row = connection().execute("SELECT * FROM users WHERE id = ?", (values["id"],)).fetchone()
    return dict(row)


def update_user(user_id: str, values: dict) -> None:
    if not values:
        return
    assignments = ", ".join(f"{key} = ?" for key in values)
    conn = connection()
    conn.execute(f"UPDATE users SET {assignments} WHERE id = ?", (*values.values(), user_id))
    conn.commit()


def log_audit(action: str, actor_sub: str | None = None, target_sub: str | None = None, detail: str = "") -> None:
    conn = connection()
    conn.execute(
        "INSERT INTO audit (at, actor_sub, action, target_sub, detail) VALUES (?, ?, ?, ?, ?)",
        (now_iso(), actor_sub, action, target_sub, detail),
    )
    conn.commit()
