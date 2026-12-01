"""初始拆表：SQLite 大 JSON 抽屉 → 15 张 PostgreSQL 结构化表。

Revision ID: 0001
Revises:
Create Date: 2026-12-01
"""
from __future__ import annotations

import sys
from pathlib import Path

from alembic import op

# 让迁移能 import app.schema_pg（schema 单一事实来源）
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from app.schema_pg import all_statements  # noqa: E402

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    for stmt in all_statements():
        if stmt.strip() and not stmt.strip().startswith("--"):
            op.execute(stmt)


def downgrade() -> None:
    # 回滚 = 删掉所有业务表。倒序删，避免外键依赖报错。
    tables = [
        "misc_items",
        "teacher_settings",
        "form_entries",
        "form_publish",
        "terms",
        "show_audios",
        "todo_templates",
        "homework",
        "tasks",
        "autofills",
        "student_aliases",
        "records",
        "weeklies",
        "student_status_logs",
        "student_profiles",
        "students",
        "classes",
    ]
    for t in tables:
        op.execute(f"DROP TABLE IF EXISTS {t} CASCADE;")
