# Alembic 迁移环境。数据库 URL 从网关自己的配置读（DATABASE_URL 或 SQLite 兜底）。
from __future__ import annotations

import sys
from pathlib import Path

from sqlalchemy import engine_from_config, pool
from alembic import context

# 让 migrations/env.py 能 import app.config（schema 单一事实来源在 app/schema_pg.py）
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import SETTINGS  # noqa: E402

config = context.config

# 数据库 URL：优先 DATABASE_URL（PG），否则 SQLite 本地文件。
if SETTINGS.db_url.strip():
    url = SETTINGS.db_url
else:
    url = f"sqlite:///{SETTINGS.db_path}"

config.set_main_option("sqlalchemy.url", url)

target_metadata = None  # 本项目用原生 SQL 建表，不走 ORM metadata


def run_migrations_offline() -> None:
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
