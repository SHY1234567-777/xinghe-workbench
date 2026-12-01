"""PostgreSQL 18 拆表 schema（方向二 · 2.1）。

把 workbench.payload 那个 223KB 的 JSON 大抽屉，拆成 15 张结构化表。

原则（清单 2.1）：
  - 列表建表：高频查询字段（owner_sub / student_id / class_id / date / done 等）拆成独立列，
    能走索引；内容字段（周自评 fields、作业 raw_text 等）留 jsonb，因为它们是「展示用」。
  - 配置留 jsonb：settings / myTemplates / todoTpl 这种结构随模板变的，整块存 jsonb。
  - 每张业务表：uuidv7 主键 + owner_sub 租户列 + legacy_id（原始业务 id）+ 时间戳 + version。
  - meta / version 这类服务端自己维护的，不落库。

关于 legacy_id（关键设计）：
  拆表后主键是 PG 的 uuidv7()，但原始业务 id（如 students 里的 "c179317122303577-s01"）
  是前端到处引用的外键。不保留它，迁移脚本就「拼不回原始 JSON」，清单 2.6 的哈希校验无从谈起。
  所以每张列表表都带 legacy_id 列存原始 id，迁移脚本据此把 PG 数据精确拼回 JSON 做 SHA-256 比对。

这个文件是 schema 的单一事实来源：Alembic 迁移和 SQLite→PG 迁移脚本都 import 它，
避免两处各写一套建表 SQL 导致漂移。

所有 SQL 用 PostgreSQL 语法。SQLite 后端不跑这些（SQLite 继续用 store.py 的旧 SCHEMA）。
"""

from __future__ import annotations

# PG 18 原生内置 uuidv7()，无需任何扩展。
CREATE_EXTENSION = "-- uuidv7() 是 PostgreSQL 18 原生函数，无需 CREATE EXTENSION。"

# 15 张表。顺序有讲究：被外键引用的表先建。
# 注意：uuidv7() 是 PG 18 原生函数（18 起内置），低于 18 会报错——本方案钉死 PG 18。
TABLES: list[str] = [
    # 1. 班级
    """
    CREATE TABLE IF NOT EXISTS classes (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text NOT NULL,
        name            text NOT NULL,
        note            text,
        level           text,
        term_id         text,
        open_date       date,
        start_date      date,
        lesson_no       integer,
        closed          boolean DEFAULT false,
        in_term         boolean DEFAULT true,
        total_students  integer DEFAULT 0,
        effective_count integer DEFAULT 0,
        market_joint_count integer DEFAULT 0,
        todo_from       integer DEFAULT 1,
        plan            jsonb DEFAULT '[]',
        schedule        jsonb DEFAULT '[]',
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 2. 学生
    """
    CREATE TABLE IF NOT EXISTS students (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text NOT NULL,
        class_id        text,
        revenue_class_id text,
        name            text NOT NULL,
        en_name         text,
        enroll_level    text,
        market_joint    boolean DEFAULT false,
        maker           boolean DEFAULT false,
        note            text,
        current_status  integer,
        initial_status  integer,
        status_updated_at date,
        revenue_teacher_id text,
        growth_confirmed boolean DEFAULT false,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 3. 学生画像（profiles + profileTouchedAt 合并）
    """
    CREATE TABLE IF NOT EXISTS student_profiles (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text NOT NULL,
        student_id      text NOT NULL,
        profile         jsonb NOT NULL DEFAULT '{}',
        touched_at      date,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 4. 状态日志
    """
    CREATE TABLE IF NOT EXISTS student_status_logs (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text NOT NULL,
        student_id      text NOT NULL,
        from_status     integer,
        to_status       integer,
        reason          text,
        changed_by      text,
        dim             text,
        changed_at      date,
        created_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 5. 周自评
    """
    CREATE TABLE IF NOT EXISTS weeklies (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text NOT NULL,
        student_id      text NOT NULL,
        week_no         integer,
        date            date NOT NULL,
        fields          jsonb NOT NULL DEFAULT '{}',
        raw_text        text,
        week_pinned     boolean DEFAULT false,
        created_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 6. 跟课记录
    """
    CREATE TABLE IF NOT EXISTS records (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text NOT NULL,
        student_id      text NOT NULL,
        date            date,
        title           text,
        type            text,
        stage_score     text,
        body            text,
        created_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 7. 学生别名（hwAliases）
    """
    CREATE TABLE IF NOT EXISTS student_aliases (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text NOT NULL,
        alias_key       text NOT NULL,
        student_id      text NOT NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 8. 自动填充
    """
    CREATE TABLE IF NOT EXISTS autofills (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text NOT NULL,
        at              date,
        items           jsonb NOT NULL DEFAULT '[]',
        created_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 9. 待办
    """
    CREATE TABLE IF NOT EXISTS tasks (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text NOT NULL,
        title           text NOT NULL,
        due             date,
        done            boolean NOT NULL DEFAULT false,
        tag             text,
        ref             text,
        link            text,
        note            text,
        created_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 10. 作业
    """
    CREATE TABLE IF NOT EXISTS homework (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text NOT NULL,
        class_id        text,
        date            date,
        source          text,
        raw_text        text,
        absent          jsonb DEFAULT '[]',
        reasons         jsonb DEFAULT '{}',
        none            boolean DEFAULT false,
        created_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 11. 待办模板（templates 并入 todo_templates）
    """
    CREATE TABLE IF NOT EXISTS todo_templates (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text NOT NULL,
        title           text,
        tag             text,
        rule            jsonb DEFAULT '{}',
        enabled         boolean DEFAULT true,
        confirmed       boolean DEFAULT false,
        time            text,
        waiting         text,
        next_step       text,
        created_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 12. 展示音频
    """
    CREATE TABLE IF NOT EXISTS show_audios (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text NOT NULL,
        class_id        text,
        student_id      text,
        date            date,
        text            text,
        scope           text,
        source          text,
        audio_url       text,
        created_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 13. 学期
    """
    CREATE TABLE IF NOT EXISTS terms (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text NOT NULL,
        name            text,
        start_date      date,
        end_date        date,
        created_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 14. 问卷发布（forms 并入 form_publish；全局共用，owner_sub 可为空）
    """
    CREATE TABLE IF NOT EXISTS form_publish (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text,
        title           text,
        note            text,
        token           text,
        fields          jsonb DEFAULT '[]',
        status          text DEFAULT 'draft',
        classes         jsonb DEFAULT '[]',
        audience        text,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 15. 问卷提交（formEntries + form_submissions）
    """
    CREATE TABLE IF NOT EXISTS form_entries (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        legacy_id       text,
        owner_sub       text,
        form_id         text NOT NULL,
        student_key     text,
        name            text,
        answers         jsonb DEFAULT '[]',
        status          text DEFAULT 'new',
        source          text,
        submitted_at    timestamptz,
        created_at      timestamptz NOT NULL DEFAULT now(),
        data            jsonb NOT NULL DEFAULT '{}',
        version         integer NOT NULL DEFAULT 1
    );
    """,
    # 老师专属配置：settings / myTemplates / todoTpl，整块 jsonb，一张表解决。
    """
    CREATE TABLE IF NOT EXISTS teacher_settings (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        owner_sub       text NOT NULL,
        settings        jsonb NOT NULL DEFAULT '{}',
        my_templates    jsonb NOT NULL DEFAULT '{}',
        todo_tpl        jsonb NOT NULL DEFAULT '{}',
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        version         integer NOT NULL DEFAULT 1
    );
    """,
]

# 杂项列表（pastes / showRecords / todoLog / formEntries 兜底），数据量极小，一张通用表承载。
MISC_TABLE = """
    CREATE TABLE IF NOT EXISTS misc_items (
        id              uuid PRIMARY KEY DEFAULT uuidv7(),
        owner_sub       text NOT NULL,
        kind            text NOT NULL,
        data            jsonb NOT NULL DEFAULT '{}',
        created_at      timestamptz NOT NULL DEFAULT now(),
        version         integer NOT NULL DEFAULT 1
    );
"""

# 完整原始 payload 快照表：整份 JSON 原样存一份，用于哈希校验和无损验证。
# 拆表是「有损重构」（丢 meta/version/空列表），哈希比对不能对拆表结果做，
# 只能对这个快照做——快照与原始 payload 逐字节一致，才证明「一条数据都没丢」。
# 用 text 存原始 JSON 字符串（不是 jsonb）：jsonb 会重排 key、规范化数值，读回就不是原文了。
SNAPSHOT_TABLE = """
    CREATE TABLE IF NOT EXISTS workbench_snapshot (
        owner_sub       text PRIMARY KEY,
        owner_name      text,
        payload         text NOT NULL,
        updated_at      timestamptz NOT NULL DEFAULT now()
    );
"""

# 清单 2.5：6 个高频索引
INDEXES: list[str] = [
    "CREATE INDEX IF NOT EXISTS tasks_open_due ON tasks (owner_sub, due) WHERE NOT done;",
    "CREATE INDEX IF NOT EXISTS students_owner_class ON students (owner_sub, class_id);",
    "CREATE INDEX IF NOT EXISTS weeklies_student_date ON weeklies (owner_sub, student_id, date DESC);",
    "CREATE INDEX IF NOT EXISTS records_student_date ON records (owner_sub, student_id, date DESC);",
    "CREATE INDEX IF NOT EXISTS status_logs_student ON student_status_logs (student_id, changed_at DESC);",
    "CREATE UNIQUE INDEX IF NOT EXISTS forms_token ON form_publish (token) WHERE status = 'open';",
    # legacy_id 也建索引：迁移后前端可能按原始 id 查，且哈希拼回时要按 legacy_id 排序对齐
    "CREATE INDEX IF NOT EXISTS students_legacy ON students (owner_sub, legacy_id);",
    "CREATE INDEX IF NOT EXISTS weeklies_legacy ON weeklies (owner_sub, legacy_id);",
    "CREATE INDEX IF NOT EXISTS records_legacy ON records (owner_sub, legacy_id);",
]


def all_statements() -> list[str]:
    """返回完整建表语句序列（供迁移脚本和 Alembic 共用）。"""
    return [CREATE_EXTENSION] + TABLES + [MISC_TABLE, SNAPSHOT_TABLE] + INDEXES
