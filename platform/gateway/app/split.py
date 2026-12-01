"""payload 拆表 / 拼回的通用逻辑（PG 后端用）。

把 workbench 那份整份 JSON（223KB）拆成 15 张结构化表，或从 snapshot 整份读回。
这份逻辑同时被：
  - store.py 的 put_workbench（PG 后端：保存时拆表写入）
  - migrate_sqlite_to_pg.py（迁移：批量拆表导入）

拆表字段映射以 2026-12-01 实测数据快照为准，见 schema_pg.py。

关键设计（双写）：
  - 每张列表表带 data jsonb 完整兜底列 + legacy_id（原始业务 id）
  - 读整份数据走 workbench_snapshot（无损、快）
  - 拆表只用于「写时拆分」+ 将来「按需查询」走索引
"""

from __future__ import annotations

import json

from sqlalchemy import text


def _d(value, default=None):
    if value is None or value == "":
        return default
    return value


def split_payload(conn, owner_sub: str, owner_name: str | None, payload: dict) -> None:
    """把一份 payload 拆解写入 15 张表（含 snapshot）。幂等：先删该 owner 的旧行再插。

    conn 是一个已开的 SQLAlchemy 连接（调用方负责事务）。
    """
    # 先清掉该 owner 的旧拆表数据，避免残留
    for table in ("classes", "students", "student_profiles", "student_status_logs",
                  "weeklies", "records", "student_aliases", "autofills", "tasks",
                  "homework", "todo_templates", "show_audios", "terms", "form_publish",
                  "form_entries", "teacher_settings", "misc_items"):
        conn.execute(text(f"DELETE FROM {table} WHERE owner_sub = :s"), {"s": owner_sub})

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

    # profiles + profileTouchedAt
    profiles = payload.get("profiles", {})
    touched = payload.get("profileTouchedAt", {})
    for sid, prof in profiles.items():
        conn.execute(text("""
            INSERT INTO student_profiles (legacy_id, owner_sub, student_id, profile, touched_at, data)
            VALUES (:legacy_id, :owner_sub, :student_id, :profile, :touched_at, :data)
        """), {
            "legacy_id": sid, "owner_sub": owner_sub, "student_id": sid,
            "profile": json.dumps(prof, ensure_ascii=False), "touched_at": _d(touched.get(sid)),
            "data": json.dumps(prof, ensure_ascii=False),
        })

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

    # hwAliases
    for alias_key, sid in payload.get("hwAliases", {}).items():
        conn.execute(text("""
            INSERT INTO student_aliases (legacy_id, owner_sub, alias_key, student_id, data)
            VALUES (:legacy_id, :owner_sub, :alias_key, :student_id, :data)
        """), {
            "legacy_id": alias_key, "owner_sub": owner_sub, "alias_key": alias_key,
            "student_id": sid, "data": json.dumps(sid, ensure_ascii=False),
        })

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

    # term → terms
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

    # formEntries → form_entries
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

    # misc_items（数据量极小的杂项列表）
    MISC_KEYS = ("pastes", "showRecords", "todoLog", "lessons", "followups", "todoProof",
                 "weekPlans", "assessments", "handoffs", "appliedHandoffs", "tombstones",
                 "aiAudit", "formAI")
    for key in MISC_KEYS:
        v = payload.get(key)
        if v is None or v == [] or v == {}:
            continue
        conn.execute(text("""
            INSERT INTO misc_items (owner_sub, kind, data)
            VALUES (:owner_sub, :kind, :data)
        """), {"owner_sub": owner_sub, "kind": key, "data": json.dumps(v, ensure_ascii=False)})

    # snapshot：整份 payload 原样存（无损、读走这里）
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
