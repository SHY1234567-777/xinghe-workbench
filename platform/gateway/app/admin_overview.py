"""管理员总览：跨老师聚合教学数据 + 升学待办完成情况。

给「管理后台」页面用。管理员要看所有老师的教学数据（班级数/学生数）
和升学待办完成情况（完成率/逾期），按校区分组。

关键设计（口径一致性，别推翻）：
  升学待办的「完成」判定，前端唯一事实来源是 index.html 里的 todoJudge()。
  这里在 Python 里精确复刻同一套算法，保证管理员看到的完成率和老师端
  班级矩阵、导出 CSV 完全一致。算法对不上就是 bug，不是「近似」。

  判定的输入：班级(level/lesson_no/todo_from) + 学生 + 已发布模板(periods/groups/tasks)
  + todoLog(留痕记录)。输出五态：done/lack/overdue/todo/future/skip。
  完成率 = done 数 / 应完成数（lessonNo >= task.lessonFrom 且非 skip）。

  组级凭证（group proof）和重复图检测（dup sha）属于细粒度检查，
  不影响「完成/未完成」的二元结果（dup 在老师端也计入 done），
  这里不算，避免把简单数字算复杂。
"""

from __future__ import annotations

import json
import re

from . import db, store

# 级别：与前端 TODO_LEVELS 一致
LEVEL_NAMES = {"star1": "星1", "star2": "星2", "star3": "星3"}


def _level_ok(lv: str) -> bool:
    return lv in ("star1", "star2", "star3")


def _level_or(lv: str) -> str:
    return lv if _level_ok(lv) else "star1"


# ── 前端 todoJudge 的 Python 复刻 ──────────────────────────

_PLACEHOLDER_RE = re.compile(r"^(无|没有|未提及|不详|暂无|—|-|－|/|N/A|na)$", re.IGNORECASE)


def _text_ok(txt) -> bool:
    s = str(txt or "").strip()
    if len(s) < 2:
        return False
    return not bool(_PLACEHOLDER_RE.match(s))


def _photos_of(rec) -> list:
    if not rec or not isinstance(rec.get("photos"), list):
        return []
    return [p for p in rec["photos"] if p and p.get("path")]


def _todo_judge(rec, task, lesson_no: int, start_from: int) -> str:
    """复刻前端 todoJudge，返回 state（done/lack/overdue/todo/future/skip）。"""
    ln = int(lesson_no or 1)
    frm = int(task.get("lessonFrom") or 1)
    to = int(task.get("lessonTo") or frm)
    start = int(start_from or 1)
    if rec is None:
        if to < start:
            return "skip"
        if ln > to:
            return "overdue"
        if ln < frm:
            return "future"
        return "todo"
    photos = _photos_of(rec)
    has_text = _text_ok(rec.get("note"))
    ev = task.get("evidence") or "either"
    if ev == "photo":
        ok = len(photos) > 0
    elif ev == "text":
        ok = has_text
    else:
        ok = len(photos) > 0 or has_text
    if not ok:
        return "lack"
    return "done"


def _tpl_flat(payload) -> list:
    """复刻前端 todoTplFlat：把模板展开成扁平任务列表。"""
    out = []
    for p in (payload or {}).get("periods", []):
        for g in p.get("groups", []):
            for t in g.get("tasks", []):
                if t.get("archived"):
                    continue
                out.append({
                    "periodId": p.get("id"), "periodName": p.get("name"),
                    "periodFrom": p.get("lessonFrom") or 1, "periodTo": p.get("lessonTo") or 999,
                    "groupId": g.get("id"), "groupName": g.get("name"),
                    "proof": g.get("proof") or None, "task": t,
                })
    return out


def _todo_rec_of(todo_log: list, class_id, student_id, task_id):
    hit = None
    for r in todo_log or []:
        if r.get("revoked"):
            continue
        if r.get("class_id") != class_id or r.get("student_id") != student_id or r.get("task_id") != task_id:
            continue
        if hit is None or (r.get("updated_at") or 0) > (hit.get("updated_at") or 0):
            hit = r
    return hit


def _class_todo_stat(payload: dict, cls: dict, tpl_payload) -> dict:
    """算一个班的待办统计。返回 {done, due, overdue, lack, todo}。"""
    stat = {"done": 0, "due": 0, "overdue": 0, "lack": 0, "todo": 0}
    lesson_no = int(cls.get("lesson_no") or 1)
    todo_from = int(cls.get("todo_from") or 1)
    flat = _tpl_flat(tpl_payload)
    if not flat:
        return stat
    students = [s for s in payload.get("students", []) if s.get("class_id") == cls.get("id")]
    todo_log = payload.get("todoLog", [])
    for s in students:
        for x in flat:
            rec = _todo_rec_of(todo_log, cls.get("id"), s.get("id"), x["task"].get("id"))
            state = _todo_judge(rec, x["task"], lesson_no, todo_from)
            if state == "skip":
                continue
            if lesson_no >= int(x["task"].get("lessonFrom") or 1):
                stat["due"] += 1
                if state == "done":
                    stat["done"] += 1
                elif state == "lack":
                    stat["lack"] += 1
                elif state == "overdue":
                    stat["overdue"] += 1
                elif state == "todo":
                    stat["todo"] += 1
    return stat


# ── 读模板 ───────────────────────────────────────────────

def _published_tpl(level: str) -> dict | None:
    """从 todo_templates 共享表读某个级别「已发布」的模板（版本号最大）。"""
    rows = store.query("todo_templates", [])
    best = None
    for r in rows:
        if r.get("level") != level:
            continue
        if r.get("status") != "published":
            continue
        v = r.get("version") or 0
        if best is None or v > (best.get("version") or 0):
            best = r
    if best is None:
        return None
    return best.get("payload") or best.get("data") or None


# ── 主入口 ───────────────────────────────────────────────

def list_owner_subs() -> list[dict]:
    """列出所有有 workbench 数据的老师（owner_sub + owner_name）。"""
    if db.is_postgres():
        rows = db.connection().execute(
            "SELECT owner_sub, owner_name, updated_at FROM workbench_snapshot ORDER BY updated_at DESC"
        ).fetchall()
    else:
        rows = db.connection().execute(
            "SELECT owner_sub, owner_name, updated_at FROM workbench ORDER BY updated_at DESC"
        ).fetchall()
    return [dict(r) for r in rows]


def overview() -> dict:
    """聚合所有老师的教学 + 升学待办数据，按校区分组。

    返回：
      teachers: [{sub, name, campus, class_count, student_count,
                  todo_done, todo_due, todo_rate, overdue, last_active}]
      campuses: [{name, teacher_count, student_count, todo_done, todo_due, todo_rate}]
      totals:   {teacher_count, student_count, todo_done, todo_due, todo_rate, overdue}
    """
    owners = list_owner_subs()
    teachers = []
    for o in owners:
        sub = o["owner_sub"]
        row = store.get_workbench(sub)
        if row is None:
            continue
        try:
            payload = json.loads(row["payload"])
        except (json.JSONDecodeError, TypeError):
            continue

        settings = payload.get("settings") or {}
        campus = str(settings.get("campus") or "").strip()
        classes = payload.get("classes", [])
        students = payload.get("students", [])

        # 待办：逐个班算，累加
        done = due = overdue = 0
        for cls in classes:
            level = _level_or(cls.get("level"))
            tpl = _published_tpl(level)
            if not tpl:
                continue
            st = _class_todo_stat(payload, cls, tpl)
            done += st["done"]
            due += st["due"]
            overdue += st["overdue"]

        rate = round(done / due * 100, 1) if due else 0
        teachers.append({
            "sub": sub,
            "name": (row.get("owner_name") or settings.get("teacherName") or "老师"),
            "campus": campus,
            "class_count": len(classes),
            "student_count": len(students),
            "todo_done": done,
            "todo_due": due,
            "todo_rate": rate,
            "overdue": overdue,
            "last_active": str(row.get("updated_at") or ""),
        })

    # 按校区聚合（未分校区兜底）
    campus_map: dict[str, dict] = {}
    for t in teachers:
        c = t["campus"] or "未分校区"
        g = campus_map.setdefault(c, {
            "name": c, "teacher_count": 0, "student_count": 0,
            "todo_done": 0, "todo_due": 0, "overdue": 0,
        })
        g["teacher_count"] += 1
        g["student_count"] += t["student_count"]
        g["todo_done"] += t["todo_done"]
        g["todo_due"] += t["todo_due"]
        g["overdue"] += t["overdue"]

    campuses = []
    for g in campus_map.values():
        g["todo_rate"] = round(g["todo_done"] / g["todo_due"] * 100, 1) if g["todo_due"] else 0
        campuses.append(g)
    # 有校区的排前，未分校区放最后；组内按完成率升序（差的在前）
    campuses.sort(key=lambda g: (g["name"] == "未分校区", g["name"]))

    t_done = sum(t["todo_done"] for t in teachers)
    t_due = sum(t["todo_due"] for t in teachers)
    totals = {
        "teacher_count": len(teachers),
        "student_count": sum(t["student_count"] for t in teachers),
        "todo_done": t_done,
        "todo_due": t_due,
        "todo_rate": round(t_done / t_due * 100, 1) if t_due else 0,
        "overdue": sum(t["overdue"] for t in teachers),
    }

    # 老师列表：按校区分组，组内按逾期降序（问题最严重的排前）
    teachers.sort(key=lambda t: (t["campus"] or "未分校区", -t["overdue"], -t["student_count"]))

    return {"ok": True, "totals": totals, "campuses": campuses, "teachers": teachers}


def teacher_detail(sub: str) -> dict:
    """单个老师的完整数据（只读视角用）。返回该老师的 payload + 摘要。"""
    row = store.get_workbench(sub)
    if row is None:
        return {"ok": False, "error": "NOT_FOUND"}
    try:
        payload = json.loads(row["payload"])
    except (json.JSONDecodeError, TypeError):
        return {"ok": False, "error": "BAD_DATA"}
    settings = payload.get("settings") or {}
    return {
        "ok": True,
        "sub": sub,
        "name": row.get("owner_name") or settings.get("teacherName") or "老师",
        "campus": str(settings.get("campus") or "").strip(),
        "payload": payload,
    }


def teacher_matrix(sub: str, class_id: str = "") -> dict:
    """返回老师（或某个班）的升学待办完整矩阵，结构与前端 todoBoard 返回一致。

    前端管理页拿这个结果直接喂给 todoMatrixHtml/todoCardsHtml 渲染，
    保证管理员看到的矩阵和老师端一模一样（同一套 todoJudge 口径）。

    返回：
      ok / sub / name / campus
      classes: [{id, name, level, levelName, lessonNo, todoFrom,
                 hasTpl, stat, dueTotal, students, cols, cells}]
      说明：cells[studentId][taskId] = {state, why, rec, task}
    """
    row = store.get_workbench(sub)
    if row is None:
        return {"ok": False, "error": "NOT_FOUND"}
    try:
        payload = json.loads(row["payload"])
    except (json.JSONDecodeError, TypeError):
        return {"ok": False, "error": "BAD_DATA"}
    settings = payload.get("settings") or {}
    out = {
        "ok": True,
        "sub": sub,
        "name": row.get("owner_name") or settings.get("teacherName") or "老师",
        "campus": str(settings.get("campus") or "").strip(),
        "classes": [],
    }
    for cls in payload.get("classes", []):
        if class_id and cls.get("id") != class_id:
            continue
        level = _level_or(cls.get("level"))
        tpl = _published_tpl(level)
        if tpl is None:
            out["classes"].append({
                "id": cls.get("id"), "name": cls.get("name"),
                "level": cls.get("level"), "levelName": LEVEL_NAMES.get(level, "未定级"),
                "hasTpl": False, "stat": None, "dueTotal": 0,
                "students": [], "cols": [], "cells": {},
            })
            continue
        flat = _tpl_flat(tpl)
        lesson_no = int(cls.get("lesson_no") or 1)
        todo_from = int(cls.get("todo_from") or 1)
        students = [s for s in payload.get("students", []) if s.get("class_id") == cls.get("id")]
        todo_log = payload.get("todoLog", [])

        cells = {}
        stat = {"done": 0, "lack": 0, "overdue": 0, "todo": 0, "future": 0, "dup": 0}
        due_total = 0
        for s in students:
            cells[s.get("id")] = {}
            for x in flat:
                rec = _todo_rec_of(todo_log, cls.get("id"), s.get("id"), x["task"].get("id"))
                state = _todo_judge(rec, x["task"], lesson_no, todo_from)
                why = ""
                if state == "skip":
                    why = "第 %d 课之前，不纳入考核" % todo_from
                elif state == "overdue":
                    why = "lesson %s 就该做了" % (x["task"].get("lessonTo"))
                elif state == "future":
                    why = "第 %s 课才要" % (x["task"].get("lessonFrom"))
                elif state == "todo":
                    why = "该做了还没填"
                elif state == "lack":
                    ev = x["task"].get("evidence") or "either"
                    why = "这一步要照片" if ev == "photo" else ("这一步要写说明" if ev == "text" else "照片和说明都空着")
                cells[s.get("id")][x["task"].get("id")] = {
                    "state": state, "why": why, "rec": rec, "task": x["task"],
                }
                if state == "skip":
                    continue
                if lesson_no >= int(x["task"].get("lessonFrom") or 1):
                    due_total += 1
                    if state == "done":
                        stat["done"] += 1
                    elif state == "lack":
                        stat["lack"] += 1
                    elif state == "overdue":
                        stat["overdue"] += 1
                    elif state == "todo":
                        stat["todo"] += 1
                    elif state == "future":
                        stat["future"] += 1

        out["classes"].append({
            "id": cls.get("id"), "name": cls.get("name"),
            "level": cls.get("level"), "levelName": LEVEL_NAMES.get(level, "未定级"),
            "lessonNo": lesson_no, "todoFrom": todo_from,
            "hasTpl": True, "stat": stat, "dueTotal": due_total,
            "students": students, "cols": flat, "cells": cells,
        })
    return out
