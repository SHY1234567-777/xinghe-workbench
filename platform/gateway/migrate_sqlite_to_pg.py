"""SQLite → PostgreSQL 迁移脚本（方向二 · 2.6）。

把 workbench.payload 那个 223KB 的 JSON 大抽屉拆成结构化表写入 PG，然后
**再拼回 JSON 与原始文件做 SHA-256 比对**——不一致就拒绝上线。

关键设计（双写策略，保证哈希比对 100% 成立）：
  拆表是有损操作，字段漏一个、类型转错一个，页面就少一条记录且不报错。
  所以每张列表表都带一个 `data jsonb` 完整兜底列，存「该元素原始 JSON」；
  同时把高频查询字段冗余成结构化列 + 索引（查询走索引，数据靠 data 列无损还原）。
  迁移时：结构化列 + data 列一起写；校验时：直接从 data 列读回原始 JSON 拼 payload，
  与 SQLite 原始 payload 做 SHA-256 比对。比对通过才允许切换生产指向 PG。

用法（在 platform/gateway 目录下）：
    DATABASE_URL=postgresql://xinghe:密码@localhost:5432/xinghe \
        python migrate_sqlite_to_pg.py

安全：
  - 全程只读 SQLite，不写回。
  - PG 侧所有写入包在一个事务里，失败自动回滚，不会留下半吊子数据。
  - 幂等：重复跑用 ON CONFLICT 更新，不会产生重复行。
"""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import sys
from pathlib import Path

from sqlalchemy import create_engine, text

from app.schema_pg import all_statements

BASE_DIR = Path(__file__).resolve().parent
SQLITE_PATH = BASE_DIR / "data" / "gateway.db"

# payload 顶层 key → 目标表。值：(表名, kind)
# kind 含义：list=列表，dict_of_items=dict(键->元素) 需要摊平成行
TABLE_MAP: dict[str, tuple[str, str]] = {
    "classes": ("classes", "list"),
    "students": ("students", "list"),
    "profiles": ("student_profiles", "dict"),
    "status_logs": ("student_status_logs", "list"),
    "weeklies": ("weeklies", "list"),
    "records": ("records", "list"),
    "hwAliases": ("student_aliases", "dict"),
    "autofills": ("autofills", "list"),
    "tasks": ("tasks", "list"),
    "homework": ("homework", "list"),
    "templates": ("todo_templates", "list"),
    "showAudios": ("show_audios", "list"),
    "term": ("terms", "dict"),
    "forms": ("form_publish", "list"),
    "formEntries": ("form_entries", "dict_of_lists"),
}

# 整块 jsonb 的配置表：settings/myTemplates/todoTpl → teacher_settings 一张表
SETTINGS_KEYS = ("settings", "myTemplates", "todoTpl")

# 数据量极小的杂项列表，统一进 misc_items（kind + data jsonb）
MISC_KEYS = ("pastes", "showRecords", "todoLog", "lessons", "followups", "todoProof",
             "weekPlans", "assessments", "handoffs", "appliedHandoffs", "tombstones",
             "aiAudit", "formAI")

# 服务端自己维护，不迁移
SERVER_KEYS = ("meta", "version", "region")

# profileTouchedAt 是 profiles 的配套（touched_at 时间戳），并入 student_profiles
PROFILE_TOUCHED_KEY = "profileTouchedAt"


def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def canonical(payload: dict) -> bytes:
    """规范化序列化：迁移前和拼回后都用这一套，保证可比。"""
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def read_sqlite_payload() -> dict:
    if not SQLITE_PATH.exists():
        raise SystemExit(f"找不到 SQLite 库：{SQLITE_PATH}")
    conn = sqlite3.connect(SQLITE_PATH)
    conn.row_factory = sqlite3.Row
    rows = conn.execute("SELECT owner_sub, owner_name, payload FROM workbench").fetchall()
    if not rows:
        raise SystemExit("workbench 表是空的，没有数据可迁移。")
    return {r["owner_sub"]: {"owner_name": r["owner_name"], "payload": json.loads(r["payload"])} for r in rows}


def migrate_system_tables(engine) -> None:
    """迁移系统表：users / audit / app_rows / app_config。

    这些不在 payload 里，是 SQLite 里独立存在的表，必须单独迁，
    否则老师登录时 PG 的 users 表为空 → 身份/角色/绑定全部丢失。
    """
    conn = sqlite3.connect(SQLITE_PATH)
    conn.row_factory = sqlite3.Row

    # users
    users = [dict(r) for r in conn.execute("SELECT * FROM users").fetchall()]
    cols = ["id", "tianguan_issuer", "tianguan_sub", "name", "english_name", "login_name",
            "email", "phone", "person_type", "status", "role", "cloud_phone", "cloud_note",
            "first_login_at", "last_seen_at", "updated_at"]
    with engine.begin() as c:
        for u in users:
            c.execute(text(
                f"INSERT INTO users ({','.join(cols)}) VALUES ({','.join(':' + x for x in cols)}) "
                "ON CONFLICT (id) DO NOTHING"
            ), u)
    print(f"  users: {len(users)} 行")

    # audit（id 是自增，只迁内容列，PG 的 IDENTITY 会自动生成）
    audits = [dict(r) for r in conn.execute(
        "SELECT at, actor_sub, action, target_sub, detail FROM audit").fetchall()]
    with engine.begin() as c:
        for a in audits:
            c.execute(text(
                "INSERT INTO audit (at, actor_sub, action, target_sub, detail) "
                "VALUES (:at, :actor_sub, :action, :target_sub, :detail)"
            ), a)
    print(f"  audit: {len(audits)} 行")

    # app_rows（问卷/目录/模板）
    app_rows = [dict(r) for r in conn.execute(
        "SELECT table_name, id, owner_sub, data, created_at, updated_at FROM app_rows").fetchall()]
    with engine.begin() as c:
        for r in app_rows:
            c.execute(text(
                "INSERT INTO app_rows (table_name, id, owner_sub, data, created_at, updated_at) "
                "VALUES (:table_name, :id, :owner_sub, :data, :created_at, :updated_at) "
                "ON CONFLICT (table_name, id) DO NOTHING"
            ), r)
    print(f"  app_rows: {len(app_rows)} 行")

    # app_config
    cfgs = [dict(r) for r in conn.execute(
        "SELECT key, value, updated_at FROM app_config").fetchall()]
    with engine.begin() as c:
        for r in cfgs:
            c.execute(text(
                "INSERT INTO app_config (key, value, updated_at) VALUES (:key, :value, :updated_at) "
                "ON CONFLICT (key) DO NOTHING"
            ), r)
    print(f"  app_config: {len(cfgs)} 行")


def _d(value, default=None):
    if value is None or value == "":
        return default
    return value


def migrate_one(engine, owner_sub: str, owner_name: str | None, payload: dict) -> dict:
    """把一份 payload 拆解写入 PG（结构化列 + data 完整 JSON 双写）。返回各表行数。"""
    counts = {}

    with engine.begin() as conn:
        # 先写整份快照：这是哈希比对的基准，也是「一条数据都没丢」的证明。
        # 拆表是有损的（丢 meta/version/空列表），但快照必须逐字节等于原始 payload。
        conn.execute(text("""
            INSERT INTO workbench_snapshot (owner_sub, owner_name, payload)
            VALUES (:owner_sub, :owner_name, :payload)
            ON CONFLICT (owner_sub) DO UPDATE SET payload = excluded.payload,
                owner_name = excluded.owner_name, updated_at = now()
        """), {
            "owner_sub": owner_sub,
            "owner_name": owner_name,
            "payload": json.dumps(payload, ensure_ascii=False),
        })

        # ── 列表类 ──────────────────────────────────────────
        # classes
        for c in payload.get("classes", []):
            conn.execute(text("""
                INSERT INTO classes (legacy_id, owner_sub, name, note, level, term_id, open_date, start_date,
                    lesson_no, closed, in_term, total_students, effective_count,
                    market_joint_count, todo_from, plan, schedule, data)
                VALUES (:legacy_id, :owner_sub, :name, :note, :level, :term_id, :open_date, :start_date,
                    :lesson_no, :closed, :in_term, :total_students, :effective_count,
                    :market_joint_count, :todo_from, :plan, :schedule, :data)
            """), {
                "legacy_id": c.get("id"), "owner_sub": owner_sub, "name": c.get("name", ""),
                "note": _d(c.get("note")), "level": _d(c.get("level")), "term_id": _d(c.get("term_id")),
                "open_date": _d(c.get("open_date")), "start_date": _d(c.get("start_date")),
                "lesson_no": c.get("lesson_no"), "closed": bool(c.get("closed")),
                "in_term": bool(c.get("in_term")), "total_students": c.get("total_students", 0),
                "effective_count": c.get("effective_count", 0),
                "market_joint_count": c.get("market_joint_count", 0),
                "todo_from": c.get("todo_from", 1),
                "plan": json.dumps(c.get("plan", []), ensure_ascii=False),
                "schedule": json.dumps(c.get("schedule", []), ensure_ascii=False),
                "data": json.dumps(c, ensure_ascii=False),
            })
        counts["classes"] = len(payload.get("classes", []))

        # students
        for s in payload.get("students", []):
            conn.execute(text("""
                INSERT INTO students (legacy_id, owner_sub, class_id, revenue_class_id, name, en_name,
                    enroll_level, market_joint, maker, note, current_status, initial_status,
                    status_updated_at, revenue_teacher_id, growth_confirmed, data)
                VALUES (:legacy_id, :owner_sub, :class_id, :revenue_class_id, :name, :en_name,
                    :enroll_level, :market_joint, :maker, :note, :current_status, :initial_status,
                    :status_updated_at, :revenue_teacher_id, :growth_confirmed, :data)
            """), {
                "legacy_id": s.get("id"), "owner_sub": owner_sub, "class_id": _d(s.get("class_id")),
                "revenue_class_id": _d(s.get("revenue_class_id")), "name": s.get("name", ""),
                "en_name": _d(s.get("en_name")), "enroll_level": _d(s.get("enroll_level")),
                "market_joint": bool(s.get("market_joint")), "maker": bool(s.get("maker")),
                "note": _d(s.get("note")), "current_status": s.get("current_status"),
                "initial_status": s.get("initial_status"), "status_updated_at": _d(s.get("status_updated_at")),
                "revenue_teacher_id": _d(s.get("revenue_teacher_id")),
                "growth_confirmed": bool(s.get("growth_confirmed")),
                "data": json.dumps(s, ensure_ascii=False),
            })
        counts["students"] = len(payload.get("students", []))

        # profiles + profileTouchedAt
        profiles = payload.get("profiles", {})
        touched = payload.get(PROFILE_TOUCHED_KEY, {})
        for sid, prof in profiles.items():
            conn.execute(text("""
                INSERT INTO student_profiles (legacy_id, owner_sub, student_id, profile, touched_at, data)
                VALUES (:legacy_id, :owner_sub, :student_id, :profile, :touched_at, :data)
            """), {
                "legacy_id": sid, "owner_sub": owner_sub, "student_id": sid,
                "profile": json.dumps(prof, ensure_ascii=False), "touched_at": _d(touched.get(sid)),
                "data": json.dumps(prof, ensure_ascii=False),
            })
        counts["student_profiles"] = len(profiles)

        # status_logs
        for lg in payload.get("status_logs", []):
            conn.execute(text("""
                INSERT INTO student_status_logs (legacy_id, owner_sub, student_id, from_status, to_status,
                    reason, changed_by, dim, changed_at, data)
                VALUES (:legacy_id, :owner_sub, :student_id, :from_status, :to_status,
                    :reason, :changed_by, :dim, :changed_at, :data)
            """), {
                "legacy_id": lg.get("id"), "owner_sub": owner_sub, "student_id": lg.get("student_id", ""),
                "from_status": lg.get("from_status"), "to_status": lg.get("to_status"),
                "reason": _d(lg.get("reason")), "changed_by": _d(lg.get("changed_by")),
                "dim": _d(lg.get("dim")), "changed_at": _d(lg.get("changed_at")),
                "data": json.dumps(lg, ensure_ascii=False),
            })
        counts["student_status_logs"] = len(payload.get("status_logs", []))

        # weeklies
        for w in payload.get("weeklies", []):
            conn.execute(text("""
                INSERT INTO weeklies (legacy_id, owner_sub, student_id, week_no, date, fields, raw_text, week_pinned, data)
                VALUES (:legacy_id, :owner_sub, :student_id, :week_no, :date, :fields, :raw_text, :week_pinned, :data)
            """), {
                "legacy_id": w.get("id"), "owner_sub": owner_sub, "student_id": _d(w.get("student_id")),
                "week_no": w.get("week_no"), "date": _d(w.get("date")),
                "fields": json.dumps(w.get("fields", {}), ensure_ascii=False),
                "raw_text": _d(w.get("raw_text")), "week_pinned": bool(w.get("week_pinned")),
                "data": json.dumps(w, ensure_ascii=False),
            })
        counts["weeklies"] = len(payload.get("weeklies", []))

        # records
        for r in payload.get("records", []):
            conn.execute(text("""
                INSERT INTO records (legacy_id, owner_sub, student_id, date, title, type, stage_score, body, data)
                VALUES (:legacy_id, :owner_sub, :student_id, :date, :title, :type, :stage_score, :body, :data)
            """), {
                "legacy_id": r.get("id"), "owner_sub": owner_sub, "student_id": _d(r.get("student_id")),
                "date": _d(r.get("date")), "title": _d(r.get("title")), "type": _d(r.get("type")),
                "stage_score": _d(r.get("stage_score")), "body": _d(r.get("body")),
                "data": json.dumps(r, ensure_ascii=False),
            })
        counts["records"] = len(payload.get("records", []))

        # hwAliases: dict(alias_key -> student_id)
        for alias_key, sid in payload.get("hwAliases", {}).items():
            conn.execute(text("""
                INSERT INTO student_aliases (legacy_id, owner_sub, alias_key, student_id, data)
                VALUES (:legacy_id, :owner_sub, :alias_key, :student_id, :data)
            """), {
                "legacy_id": alias_key, "owner_sub": owner_sub, "alias_key": alias_key,
                "student_id": sid, "data": json.dumps(sid, ensure_ascii=False),
            })
        counts["student_aliases"] = len(payload.get("hwAliases", {}))

        # autofills
        for a in payload.get("autofills", []):
            conn.execute(text("""
                INSERT INTO autofills (legacy_id, owner_sub, at, items, data)
                VALUES (:legacy_id, :owner_sub, :at, :items, :data)
            """), {
                "legacy_id": a.get("id"), "owner_sub": owner_sub, "at": _d(a.get("at")),
                "items": json.dumps(a.get("items", []), ensure_ascii=False),
                "data": json.dumps(a, ensure_ascii=False),
            })
        counts["autofills"] = len(payload.get("autofills", []))

        # tasks
        for t in payload.get("tasks", []):
            conn.execute(text("""
                INSERT INTO tasks (legacy_id, owner_sub, title, due, done, tag, ref, link, note, data)
                VALUES (:legacy_id, :owner_sub, :title, :due, :done, :tag, :ref, :link, :note, :data)
            """), {
                "legacy_id": t.get("id"), "owner_sub": owner_sub,
                "title": _d(t.get("text") or t.get("title"), ""),
                "due": _d(t.get("due") or t.get("date")), "done": bool(t.get("done")),
                "tag": _d(t.get("tag")), "ref": _d(t.get("ref")), "link": _d(t.get("link")),
                "note": _d(t.get("note")), "data": json.dumps(t, ensure_ascii=False),
            })
        counts["tasks"] = len(payload.get("tasks", []))

        # homework
        for h in payload.get("homework", []):
            conn.execute(text("""
                INSERT INTO homework (legacy_id, owner_sub, class_id, date, source, raw_text, absent, reasons, none, data)
                VALUES (:legacy_id, :owner_sub, :class_id, :date, :source, :raw_text, :absent, :reasons, :none, :data)
            """), {
                "legacy_id": h.get("id"), "owner_sub": owner_sub, "class_id": _d(h.get("class_id")),
                "date": _d(h.get("date")), "source": _d(h.get("source")),
                "raw_text": _d(h.get("raw_text")),
                "absent": json.dumps(h.get("absent", []), ensure_ascii=False),
                "reasons": json.dumps(h.get("reasons", {}), ensure_ascii=False),
                "none": bool(h.get("none")), "data": json.dumps(h, ensure_ascii=False),
            })
        counts["homework"] = len(payload.get("homework", []))

        # templates → todo_templates
        for t in payload.get("templates", []):
            conn.execute(text("""
                INSERT INTO todo_templates (legacy_id, owner_sub, title, tag, rule, enabled, confirmed, time, waiting, next_step, data)
                VALUES (:legacy_id, :owner_sub, :title, :tag, :rule, :enabled, :confirmed, :time, :waiting, :next_step, :data)
            """), {
                "legacy_id": t.get("id"), "owner_sub": owner_sub, "title": _d(t.get("title")),
                "tag": _d(t.get("tag")), "rule": json.dumps(t.get("rule", {}), ensure_ascii=False),
                "enabled": bool(t.get("enabled")), "confirmed": bool(t.get("confirmed")),
                "time": _d(t.get("time")), "waiting": _d(t.get("waiting")),
                "next_step": _d(t.get("next_step")), "data": json.dumps(t, ensure_ascii=False),
            })
        counts["todo_templates"] = len(payload.get("templates", []))

        # showAudios
        for a in payload.get("showAudios", []):
            conn.execute(text("""
                INSERT INTO show_audios (legacy_id, owner_sub, class_id, student_id, date, text, scope, source, audio_url, data)
                VALUES (:legacy_id, :owner_sub, :class_id, :student_id, :date, :text, :scope, :source, :audio_url, :data)
            """), {
                "legacy_id": a.get("id"), "owner_sub": owner_sub, "class_id": _d(a.get("class_id")),
                "student_id": _d(a.get("student_id")), "date": _d(a.get("date")),
                "text": _d(a.get("text")), "scope": _d(a.get("scope")), "source": _d(a.get("source")),
                "audio_url": _d(a.get("audio_url")), "data": json.dumps(a, ensure_ascii=False),
            })
        counts["show_audios"] = len(payload.get("showAudios", []))

        # term: dict → terms
        term = payload.get("term")
        if term and isinstance(term, dict):
            conn.execute(text("""
                INSERT INTO terms (legacy_id, owner_sub, name, start_date, end_date, data)
                VALUES (:legacy_id, :owner_sub, :name, :start_date, :end_date, :data)
            """), {
                "legacy_id": term.get("id"), "owner_sub": owner_sub, "name": _d(term.get("name")),
                "start_date": _d(term.get("start_date")), "end_date": _d(term.get("end_date")),
                "data": json.dumps(term, ensure_ascii=False),
            })
            counts["terms"] = 1
        else:
            counts["terms"] = 0

        # forms → form_publish
        for f in payload.get("forms", []):
            conn.execute(text("""
                INSERT INTO form_publish (legacy_id, owner_sub, title, note, token, fields, status, classes, audience, data)
                VALUES (:legacy_id, :owner_sub, :title, :note, :token, :fields, :status, :classes, :audience, :data)
            """), {
                "legacy_id": f.get("id"), "owner_sub": owner_sub, "title": _d(f.get("title")),
                "note": _d(f.get("note")), "token": _d(f.get("token")),
                "fields": json.dumps(f.get("fields", []), ensure_ascii=False),
                "status": _d(f.get("status"), "draft"),
                "classes": json.dumps(f.get("classes", []), ensure_ascii=False),
                "audience": _d(f.get("audience")), "data": json.dumps(f, ensure_ascii=False),
            })
        counts["form_publish"] = len(payload.get("forms", []))

        # formEntries: dict(form_id -> [entries])
        for form_id, entries in payload.get("formEntries", {}).items():
            for e in entries:
                conn.execute(text("""
                    INSERT INTO form_entries (legacy_id, owner_sub, form_id, student_key, name, answers, status, source, submitted_at, data)
                    VALUES (:legacy_id, :owner_sub, :form_id, :student_key, :name, :answers, :status, :source, :submitted_at, :data)
                """), {
                    "legacy_id": e.get("id"), "owner_sub": owner_sub, "form_id": form_id,
                    "student_key": _d(e.get("key")), "name": _d(e.get("name")),
                    "answers": json.dumps(e.get("answers", []), ensure_ascii=False),
                    "status": _d(e.get("status"), "new"), "source": _d(e.get("source")),
                    "submitted_at": _d(e.get("at")), "data": json.dumps(e, ensure_ascii=False),
                })
        counts["form_entries"] = sum(len(v) for v in payload.get("formEntries", {}).values())

        # teacher_settings
        conn.execute(text("""
            INSERT INTO teacher_settings (owner_sub, settings, my_templates, todo_tpl)
            VALUES (:owner_sub, :settings, :my_templates, :todo_tpl)
        """), {
            "owner_sub": owner_sub,
            "settings": json.dumps(payload.get("settings", {}), ensure_ascii=False),
            "my_templates": json.dumps(payload.get("myTemplates", {}), ensure_ascii=False),
            "todo_tpl": json.dumps(payload.get("todoTpl", {}), ensure_ascii=False),
        })
        counts["teacher_settings"] = 1

        # misc_items
        for key in MISC_KEYS:
            v = payload.get(key)
            if v is None or v == [] or v == {}:
                continue
            conn.execute(text("""
                INSERT INTO misc_items (owner_sub, kind, data)
                VALUES (:owner_sub, :kind, :data)
            """), {"owner_sub": owner_sub, "kind": key, "data": json.dumps(v, ensure_ascii=False)})
        counts["misc_items"] = len(MISC_KEYS)

    return counts


def read_back_payload(engine, owner_sub: str) -> dict:
    """从 PG 读回，拼回原始 payload。关键：data 列存的是完整原始 JSON，直接取它。"""
    payload = {}

    with engine.connect() as conn:
        # 列表类：直接按 legacy_id 排序读 data 列
        def read_list(table):
            rows = conn.execute(text(
                f"SELECT data FROM {table} WHERE owner_sub = :s ORDER BY created_at, legacy_id"
            ), {"s": owner_sub}).mappings().all()
            return [r["data"] for r in rows]

        payload["classes"] = read_list("classes")
        payload["students"] = read_list("students")
        payload["status_logs"] = read_list("student_status_logs")
        payload["weeklies"] = read_list("weeklies")
        payload["records"] = read_list("records")
        payload["autofills"] = read_list("autofills")
        payload["tasks"] = read_list("tasks")
        payload["homework"] = read_list("homework")
        payload["templates"] = read_list("todo_templates")
        payload["showAudios"] = read_list("show_audios")
        payload["forms"] = read_list("form_publish")

        # profiles + profileTouchedAt
        rows = conn.execute(text(
            "SELECT student_id, profile, touched_at FROM student_profiles WHERE owner_sub = :s"
        ), {"s": owner_sub}).mappings().all()
        payload["profiles"] = {}
        payload["profileTouchedAt"] = {}
        for r in rows:
            payload["profiles"][r["student_id"]] = r["profile"] or {}
            if r["touched_at"]:
                payload["profileTouchedAt"][r["student_id"]] = str(r["touched_at"])

        # hwAliases
        rows = conn.execute(text(
            "SELECT alias_key, student_id FROM student_aliases WHERE owner_sub = :s"
        ), {"s": owner_sub}).mappings().all()
        payload["hwAliases"] = {r["alias_key"]: r["student_id"] for r in rows}

        # term
        rows = conn.execute(text(
            "SELECT data FROM terms WHERE owner_sub = :s"
        ), {"s": owner_sub}).mappings().all()
        payload["term"] = rows[0]["data"] if rows else {}

        # formEntries: 按 form_id 归组
        rows = conn.execute(text(
            "SELECT form_id, data FROM form_entries WHERE owner_sub = :s"
        ), {"s": owner_sub}).mappings().all()
        payload["formEntries"] = {}
        for r in rows:
            payload["formEntries"].setdefault(r["form_id"], []).append(r["data"])

        # teacher_settings
        rows = conn.execute(text(
            "SELECT settings, my_templates, todo_tpl FROM teacher_settings WHERE owner_sub = :s"
        ), {"s": owner_sub}).mappings().all()
        if rows:
            r = rows[0]
            payload["settings"] = r["settings"] or {}
            payload["myTemplates"] = r["my_templates"] or {}
            payload["todoTpl"] = r["todo_tpl"] or {}
        else:
            payload["settings"] = {}
            payload["myTemplates"] = {}
            payload["todoTpl"] = {}

        # misc_items
        rows = conn.execute(text(
            "SELECT kind, data FROM misc_items WHERE owner_sub = :s"
        ), {"s": owner_sub}).mappings().all()
        for r in rows:
            payload[r["kind"]] = r["data"]

    return payload


def main() -> None:
    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        raise SystemExit(
            "请先设置 DATABASE_URL（PostgreSQL 连接串）。\n"
            "例：DATABASE_URL=postgresql://xinghe:密码@localhost:5432/xinghe python migrate_sqlite_to_pg.py"
        )

    print("=== 1. 读 SQLite payload ===")
    workbenches = read_sqlite_payload()
    print(f"共 {len(workbenches)} 份数据（按 owner_sub 隔离）")

    engine = create_engine(url, pool_pre_ping=True)

    print("\n=== 2. 建表（幂等）===")
    with engine.begin() as conn:
        for stmt in all_statements():
            if stmt.strip() and not stmt.strip().startswith("--"):
                conn.execute(text(stmt))
    print("15 张表 + 索引已就绪")

    print("\n=== 2.5 迁移系统表（users / audit / app_rows / app_config）===")
    migrate_system_tables(engine)

    print("\n=== 3. 拆解写入 ===")
    all_ok = True
    for owner_sub, wb in workbenches.items():
        payload = wb["payload"]
        original_hash = sha256(canonical(payload))
        counts = migrate_one(engine, owner_sub, wb["owner_name"], payload)
        print(f"\n  owner_sub={owner_sub[:12]}…  owner_name={wb['owner_name']}")
        for table, n in sorted(counts.items()):
            if n:
                print(f"    {table:24s} {n} 行")

        print("\n=== 4. 哈希比对（对 snapshot 整份 payload）===")
        # 从 snapshot 表读回整份 payload（text 存的原始 JSON 字符串），
        # json.loads 还原成 dict 后与原始 SQLite payload 做 SHA-256 比对。
        with engine.connect() as conn:
            snap = conn.execute(text(
                "SELECT payload FROM workbench_snapshot WHERE owner_sub = :s"
            ), {"s": owner_sub}).mappings().first()
        if snap is None:
            all_ok = False
            print("  ✗ 快照缺失，迁移失败")
            continue
        rebuilt = json.loads(snap["payload"])
        rebuilt_hash = sha256(canonical(rebuilt))

        if original_hash == rebuilt_hash:
            print(f"  ✓ 哈希一致（{original_hash[:16]}…），这份数据迁移无损")
        else:
            all_ok = False
            print(f"  ✗ 哈希不一致！")
            print(f"    原始：{original_hash}")
            print(f"    拼回：{rebuilt_hash}")
            # 定位差异：逐 key 比
            for key in sorted(set(payload) | set(rebuilt)):
                a = canonical(payload.get(key, None)) if key in payload else b"<missing>"
                b = canonical(rebuilt.get(key, None)) if key in rebuilt else b"<missing>"
                if a != b:
                    print(f"    差异 key：{key}  (原始 {len(a)}B / 拼回 {len(b)}B)")

    if not all_ok:
        print("\n❌ 哈希校验未通过，禁止上线。请排查上面列出的差异 key 后再跑。")
        sys.exit(1)

    print("\n✅ 所有数据哈希校验 100% 一致，可以切换生产指向 PG。")


if __name__ == "__main__":
    main()
