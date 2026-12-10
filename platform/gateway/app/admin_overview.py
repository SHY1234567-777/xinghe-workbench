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

    # 老师列表：按校区分组，未分校区排最后；组内按逾期降序（问题最严重的排前）
    teachers.sort(key=lambda t: ((t["campus"] or "") == "", t["campus"] or "", -t["overdue"], -t["student_count"]))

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


# ── 数据 PK：升学榜（2026-12-06）──────────────────────────────
# 口径唯一真源是前端 index.html 的 metricsOf()，这里精确复刻：
#   应升 den  = cls.effective_count（开班锁定，已剔除市场连报）
#   升学 enrolled = 单报(st=3) + 连报(st=2)，按 revenue_class_id（业绩归属班）统计
#   退款 st=11 / 延期 st=12 / 其他状态 不计入升学
#   率 rate = enrolled ÷ den（den 为 0 时无定义 → 不参与排名）
# 学生当前状态直接用主表 current_status（PK 看的是「现在」，不做历史回放）。

# 前端 STATUSES：3=单报 2=连报（这两个 enrolled=true），11=退款 12=延期
_ENROLLED_STATUS = {2, 3}
_SINGLE_STATUS = 3
_JOINT_STATUS = 2

# 阶段顺序（与前端一致）：星1 / 星2 / 星3
_STAGE_ORDER = ["star1", "star2", "star3"]


def _round_rate(rate: float | None) -> float | None:
    """复刻前端 round(率,3)：round 到 3 位小数，用于并列判定。"""
    if rate is None:
        return None
    return round(rate, 3)


def _rank_rows(entries: list[dict]) -> list[dict]:
    """对一组 {name, enrolled, den, ...} 按率降序排名，round(率,3) 判并列，名次 1,2,2,4。

    不修改入参，返回带 rank 的新列表（排好序）。den=0 或 enrolled 无效的排在末尾且 rank=0（不上榜）。
    """
    ranked = []
    for e in entries:
        den = int(e.get("den") or 0)
        enrolled = int(e.get("enrolled") or 0)
        rate = (enrolled / den) if den else None
        r3 = _round_rate(rate)
        e = dict(e)
        e["rate"] = rate
        e["rate_pct"] = f"{rate * 100:.1f}%" if rate is not None else "—"
        e["_r3"] = r3 if r3 is not None else None
        ranked.append(e)

    def sort_key(e):
        # 有率按 -rate 排前，无率（den=0）排最后；同率按应升人数降序，再按名字稳定
        if e["_r3"] is None:
            return (1, 0, e.get("name", ""))
        return (0, -e["_r3"], -(int(e.get("den") or 0)), e.get("name", ""))

    ranked.sort(key=sort_key)

    prev_r3 = None
    prev_rank = 0
    for i, e in enumerate(ranked):
        if e["_r3"] is None:
            e["rank"] = 0
            e["top"] = False
            e["_r3"] = None
            continue
        if prev_r3 is not None and e["_r3"] == prev_r3:
            e["rank"] = prev_rank
        else:
            e["rank"] = i + 1
            prev_rank = i + 1
        prev_r3 = e["_r3"]
        e["top"] = e["rank"] <= 3
    for e in ranked:
        e.pop("_r3", None)
    return ranked


def _campus_region_map() -> dict[str, str]:
    """校区 → 片区 映射。存 app_config 的 campus_regions（JSON：{"校区名":"片区名"}）。

    管理员维护。没有映射的校区，片区兜底为「未分片区」。
    """
    raw = store.get_config("campus_regions", "")
    if not raw:
        return {}
    try:
        m = json.loads(raw)
        return {str(k): str(v) for k, v in m.items() if str(k) and str(v)}
    except (json.JSONDecodeError, TypeError):
        return {}


def _region_list() -> list[str]:
    """片区列表（独立实体，管理员增删改）。存 app_config 的 region_list（JSON 数组）。

    片区名一旦出现在 region_list，就是「正式的片区」，即使暂时没有校区归属也保留，
    供管理员给校区指派时下拉选择。历史数据里 campus_regions 的值也会并入，避免丢失。
    """
    raw = store.get_config("region_list", "")
    out: list[str] = []
    if raw:
        try:
            arr = json.loads(raw)
            out = [str(x) for x in arr if str(x).strip()]
        except (json.JSONDecodeError, TypeError):
            out = []
    # 合并历史 campus_regions 里出现过的片区名（去重、保序）
    seen = set(out)
    for r in _campus_region_map().values():
        r = str(r).strip()
        if r and r not in seen:
            out.append(r)
            seen.add(r)
    return out


def _save_region_list(regions: list[str]) -> None:
    clean = []
    seen = set()
    for r in (regions or []):
        r = str(r).strip()
        if r and r not in seen:
            clean.append(r)
            seen.add(r)
    store.set_config("region_list", json.dumps(clean, ensure_ascii=False))


def _campus_list() -> list[str]:
    """校区列表（受控实体，管理员增删改）。存 app_config 的 campus_list（JSON 数组）。

    老师设置校区只能从这里选。历史老师 settings.campus 里出现过的值不在列表时，
    rank() 和配置页会兜底展示，但老师下次改校区时只能选受控列表里的。
    """
    raw = store.get_config("campus_list", "")
    if not raw:
        return []
    try:
        arr = json.loads(raw)
        out = []
        seen = set()
        for x in arr:
            x = str(x).strip()
            if x and x not in seen:
                out.append(x)
                seen.add(x)
        return out
    except (json.JSONDecodeError, TypeError):
        return []


def _save_campus_list(campuses: list[str]) -> None:
    clean = []
    seen = set()
    for c in (campuses or []):
        c = str(c).strip()
        if c and c not in seen:
            clean.append(c)
            seen.add(c)
    store.set_config("campus_list", json.dumps(clean, ensure_ascii=False))


def _excluded_subs() -> set[str]:
    """被管理员排除、不参与 PK 统计的老师 sub 集合。存 app_config 的 rank_excluded_subs（JSON 数组）。"""
    raw = store.get_config("rank_excluded_subs", "")
    if not raw:
        return set()
    try:
        arr = json.loads(raw)
        return {str(x) for x in arr if str(x)}
    except (json.JSONDecodeError, TypeError):
        return set()


def _rank_overrides() -> dict[str, dict]:
    """管理员对某些老师应升/升学的「人工修正值」。存 app_config 的 rank_overrides。

    结构：{"老师sub": {"den": int|None, "enrolled": int|None, "note": str, "by": str, "at": str}}
    den/enrolled 为 None 表示该项不覆盖，走自动值。
    """
    raw = store.get_config("rank_overrides", "")
    if not raw:
        return {}
    try:
        m = json.loads(raw)
        out = {}
        for k, v in m.items():
            if isinstance(v, dict):
                out[str(k)] = v
        return out
    except (json.JSONDecodeError, TypeError):
        return {}


def _save_rank_overrides(overrides: dict[str, dict]) -> None:
    store.set_config("rank_overrides", json.dumps(overrides, ensure_ascii=False))


def _teacher_metric(payload: dict) -> dict:
    """算一个老师的升学指标（复刻前端 metricsOf 的跨班汇总）。

    返回 {single, joint, enrolled, den, refund, classes:[{id,name,level,single,joint,enrolled,den,rate}]}
    """
    classes = payload.get("classes", [])
    students = payload.get("students", [])

    # 按 revenue_class_id 建索引：学生归属到业绩班
    by_rev: dict[str, list] = {}
    for s in students:
        rev = s.get("revenue_class_id") or s.get("class_id")
        by_rev.setdefault(rev, []).append(s)

    total = {"single": 0, "joint": 0, "enrolled": 0, "den": 0, "refund": 0, "postpone": 0, "market_joint": 0}
    cls_rows = []
    for c in classes:
        cid = c.get("id")
        den = int(c.get("effective_count") or 0)
        single = joint = enrolled = refund = postpone = market_joint = 0
        for s in by_rev.get(cid, []):
            st = s.get("current_status")
            st = int(st) if isinstance(st, int) or (isinstance(st, str) and st.isdigit()) else None
            if st in _ENROLLED_STATUS:
                enrolled += 1
                if st == _SINGLE_STATUS:
                    single += 1
                if st == _JOINT_STATUS:
                    joint += 1
            elif st == 11:
                refund += 1
            elif st == 12:
                postpone += 1
            if s.get("market_joint"):
                market_joint += 1
        total["single"] += single
        total["joint"] += joint
        total["enrolled"] += enrolled
        total["den"] += den
        total["refund"] += refund
        total["postpone"] += postpone
        total["market_joint"] += market_joint
        cls_rows.append({
            "id": cid, "name": c.get("name", ""),
            "level": c.get("level") or "star1",
            "single": single, "joint": joint, "enrolled": enrolled, "den": den,
            "refund": refund, "postpone": postpone, "market_joint": market_joint,
        })
    total["classes"] = cls_rows
    return total


def rank() -> dict:
    """数据 PK 榜：集团总数据 + 阶段进度 + 片区榜 / 校区榜 / 老师榜（单报·连报）。

    返回：
      ok
      totals:   {single, joint, enrolled, den, rate_pct}
      stages:   [{name, single, joint, enrolled, den, rate_pct}]  星1/星2/星3
      regions:  [{name, single, joint, enrolled, den, rate_pct, rank, teacher_count}]
      campuses: [{name, region, single, joint, enrolled, den, rate_pct, rank, teacher_count}]
      teachers: [{sub, name, campus, region, single, joint, enrolled, den, rate_pct, rank}]
      excluded: [sub, ...]  被排除的老师
    """
    region_map = _campus_region_map()
    excluded = _excluded_subs()
    overrides = _rank_overrides()

    owners = list_owner_subs()
    teachers = []
    for o in owners:
        sub = o["owner_sub"]
        if sub in excluded:
            continue
        row = store.get_workbench(sub)
        if row is None:
            continue
        try:
            payload = json.loads(row["payload"])
        except (json.JSONDecodeError, TypeError):
            continue
        settings = payload.get("settings") or {}
        campus = str(settings.get("campus") or "").strip()
        region = region_map.get(campus, "")
        m = _teacher_metric(payload)

        # 管理员人工修正：override 优先于自动值
        ov = overrides.get(sub) or {}
        if isinstance(ov.get("den"), int) and ov["den"] >= 0:
            m["den"] = ov["den"]
        if isinstance(ov.get("enrolled"), int) and ov["enrolled"] >= 0:
            # 修正 enrolled 时，single/joint 无法自动拆分，保留原自动拆分比例
            # 仅当明确给了 single/joint 才覆盖，否则按原比例缩放
            auto_enrolled = m["enrolled"]
            if auto_enrolled > 0:
                scale = ov["enrolled"] / auto_enrolled
                m["single"] = round(m["single"] * scale)
                m["joint"] = round(m["joint"] * scale)
            m["enrolled"] = ov["enrolled"]

        teachers.append({
            "sub": sub,
            "name": row.get("owner_name") or settings.get("teacherName") or "老师",
            "campus": campus,
            "region": region,
            "single": m["single"], "joint": m["joint"], "enrolled": m["enrolled"],
            "den": m["den"], "refund": m["refund"],
            "overridden": sub in overrides,
        })

    # 集团总数据
    t_single = sum(t["single"] for t in teachers)
    t_joint = sum(t["joint"] for t in teachers)
    t_enrolled = sum(t["enrolled"] for t in teachers)
    t_den = sum(t["den"] for t in teachers)
    totals = {
        "single": t_single, "joint": t_joint, "enrolled": t_enrolled, "den": t_den,
        "rate_pct": f"{t_enrolled / t_den * 100:.1f}%" if t_den else "—",
    }

    # 阶段进度（星1/星2/星3）：需要各班 level，重新按班聚合
    stage_map: dict[str, dict] = {}
    for o in owners:
        sub = o["owner_sub"]
        if sub in excluded:
            continue
        row = store.get_workbench(sub)
        if row is None:
            continue
        try:
            payload = json.loads(row["payload"])
        except (json.JSONDecodeError, TypeError):
            continue
        m = _teacher_metric(payload)
        for c in m["classes"]:
            lv = c["level"] if c["level"] in _STAGE_ORDER else "star1"
            g = stage_map.setdefault(lv, {"single": 0, "joint": 0, "enrolled": 0, "den": 0})
            g["single"] += c["single"]
            g["joint"] += c["joint"]
            g["enrolled"] += c["enrolled"]
            g["den"] += c["den"]
    stages = []
    for lv in _STAGE_ORDER:
        g = stage_map.get(lv, {"single": 0, "joint": 0, "enrolled": 0, "den": 0})
        stages.append({
            "name": LEVEL_NAMES.get(lv, lv),
            "single": g["single"], "joint": g["joint"], "enrolled": g["enrolled"], "den": g["den"],
            "rate_pct": f"{g['enrolled'] / g['den'] * 100:.1f}%" if g["den"] else "—",
        })

    # 校区榜（含片区归属）
    campus_map: dict[str, dict] = {}
    for t in teachers:
        cname = t["campus"] or "未分校区"
        g = campus_map.setdefault(cname, {
            "name": cname, "region": region_map.get(cname, ""),
            "single": 0, "joint": 0, "enrolled": 0, "den": 0, "teacher_count": 0,
        })
        g["single"] += t["single"]
        g["joint"] += t["joint"]
        g["enrolled"] += t["enrolled"]
        g["den"] += t["den"]
        g["teacher_count"] += 1
    campuses = _rank_rows(list(campus_map.values()))

    # 片区榜
    region_map_agg: dict[str, dict] = {}
    for t in teachers:
        rname = t["region"] or "未分片区"
        g = region_map_agg.setdefault(rname, {
            "name": rname, "single": 0, "joint": 0, "enrolled": 0, "den": 0, "teacher_count": 0,
        })
        g["single"] += t["single"]
        g["joint"] += t["joint"]
        g["enrolled"] += t["enrolled"]
        g["den"] += t["den"]
        g["teacher_count"] += 1
    regions = _rank_rows(list(region_map_agg.values()))

    # 老师榜
    teachers_ranked = _rank_rows(teachers)

    return {
        "ok": True,
        "totals": totals,
        "stages": stages,
        "regions": regions,
        "campuses": campuses,
        "teachers": teachers_ranked,
        "excluded": sorted(excluded),
    }


def my_rank(sub: str) -> dict:
    """老师查自己的校区排名（只返回自己的名次和校区总人数，不泄露他人明细）。

    返回 {ok, rank, total, campus, rate_pct}；拿不到（无数据/被排除/无校区）返回 ok=True + total=0。
    """
    region_map = _campus_region_map()
    excluded = _excluded_subs()

    row = store.get_workbench(sub)
    if row is None:
        return {"ok": True, "rank": 0, "total": 0, "campus": "", "rate_pct": ""}
    try:
        payload = json.loads(row["payload"])
    except (json.JSONDecodeError, TypeError):
        return {"ok": True, "rank": 0, "total": 0, "campus": "", "rate_pct": ""}
    settings = payload.get("settings") or {}
    campus = str(settings.get("campus") or "").strip()
    if not campus:
        return {"ok": True, "rank": 0, "total": 0, "campus": "", "rate_pct": ""}

    # 收集同校区所有老师（含自己），按升学率排名
    same_campus = []
    for o in list_owner_subs():
        s = o["owner_sub"]
        if s in excluded:
            continue
        r = store.get_workbench(s)
        if r is None:
            continue
        try:
            p = json.loads(r["payload"])
        except (json.JSONDecodeError, TypeError):
            continue
        st = p.get("settings") or {}
        if str(st.get("campus") or "").strip() != campus:
            continue
        m = _teacher_metric(p)
        den = m["den"]
        enrolled = m["enrolled"]
        rate = (enrolled / den) if den else None
        same_campus.append({
            "sub": s,
            "rate": rate,
            "den": den,
            "enrolled": enrolled,
        })

    # 有率的排前（降序），无率的排后
    def _sk(x):
        return (1, 0) if x["rate"] is None else (0, -round(x["rate"], 3))
    same_campus.sort(key=_sk)

    total = len([x for x in same_campus if x["rate"] is not None])
    rank = 0
    mine_rate = None
    for i, x in enumerate(same_campus):
        if x["sub"] == sub and x["rate"] is not None:
            rank = i + 1
            mine_rate = x["rate"]
            break

    # 校区平均率（加权：Σ升学 ÷ Σ应升，含自己）
    ce = sum(x["enrolled"] for x in same_campus if x["rate"] is not None)
    cd = sum(x["den"] for x in same_campus if x["rate"] is not None)
    campus_avg = (ce / cd) if cd else None
    diff = (mine_rate - campus_avg) if (mine_rate is not None and campus_avg is not None) else None

    return {
        "ok": True,
        "rank": rank,
        "total": total,
        "campus": campus,
        "rate_pct": f"{mine_rate * 100:.1f}%" if mine_rate is not None else "",
        "campus_avg_pct": f"{campus_avg * 100:.1f}%" if campus_avg is not None else "",
        "diff_pct": f"{'+' if (diff or 0) >= 0 else ''}{diff * 100:.1f}pp" if diff is not None else "",
    }


# ── PK 配置的读写（片区 / 校区 / 排除名单）────────────────────

def rank_config() -> dict:
    """读 PK 配置，给前端管理页用。"""
    return {
        "ok": True,
        "regions": _campus_region_map(),      # 校区 → 片区 映射
        "region_list": _region_list(),         # 片区列表（独立实体）
        "campus_list": _campus_list(),         # 校区列表（受控实体）
        "excluded": sorted(_excluded_subs()),
    }


def save_campuses(campuses: list[str]) -> None:
    """保存校区列表（受控实体）。"""
    _save_campus_list(campuses)


def add_campus(name: str) -> dict:
    """新增校区（受控实体）。"""
    n = str(name or "").strip()
    if not n:
        raise ValueError("校区名不能为空")
    if len(n) > 40:
        raise ValueError("校区名太长")
    campuses = _campus_list()
    if n in campuses:
        return {"ok": True, "exists": True, "campus_list": campuses}
    campuses.append(n)
    _save_campus_list(campuses)
    return {"ok": True, "exists": False, "campus_list": campuses}


def rename_campus(old_name: str, new_name: str) -> dict:
    """重命名校区：同步更新 campus_list 和 campus_regions 的键。"""
    old = str(old_name or "").strip()
    new = str(new_name or "").strip()
    if not old or not new:
        raise ValueError("校区名不能为空")
    if len(new) > 40:
        raise ValueError("校区名太长")
    campuses = _campus_list()
    if old not in campuses:
        raise ValueError("校区不存在")
    campuses = [new if c == old else c for c in campuses]
    _save_campus_list(campuses)
    # 同步 campus_regions 的键
    mapping = _campus_region_map()
    changed = False
    if old in mapping:
        mapping[new] = mapping.pop(old)
        changed = True
    if changed:
        store.set_config("campus_regions", json.dumps(mapping, ensure_ascii=False))
    return {"ok": True, "campus_list": campuses}


def delete_campus(name: str) -> dict:
    """删除校区：从 campus_list 移除；campus_regions 里的对应键也删。"""
    n = str(name or "").strip()
    if not n:
        raise ValueError("校区名不能为空")
    campuses = [c for c in _campus_list() if c != n]
    _save_campus_list(campuses)
    mapping = _campus_region_map()
    changed = False
    if n in mapping:
        mapping.pop(n, None)
        changed = True
    if changed:
        store.set_config("campus_regions", json.dumps(mapping, ensure_ascii=False))
    return {"ok": True, "campus_list": campuses}


def save_regions(regions: dict[str, str]) -> None:
    """保存校区→片区映射。空 dict 表示清空。

    同时把映射里出现过的片区名并入 region_list，保证指派时下拉可选。
    """
    clean = {str(k).strip(): str(v).strip() for k, v in (regions or {}).items()
             if str(k).strip() and str(v).strip()}
    store.set_config("campus_regions", json.dumps(clean, ensure_ascii=False))
    # 合并片区名
    merged = _region_list()
    for r in clean.values():
        if r not in merged:
            merged.append(r)
    _save_region_list(merged)


def add_region(name: str) -> dict:
    """新增一个片区（独立实体）。"""
    n = str(name or "").strip()
    if not n:
        raise ValueError("片区名不能为空")
    if len(n) > 40:
        raise ValueError("片区名太长")
    regions = _region_list()
    if n in regions:
        return {"ok": True, "exists": True, "region_list": regions}
    regions.append(n)
    _save_region_list(regions)
    return {"ok": True, "exists": False, "region_list": regions}


def rename_region(old_name: str, new_name: str) -> dict:
    """重命名片区：同步更新 region_list 和 campus_regions 里的引用。"""
    old = str(old_name or "").strip()
    new = str(new_name or "").strip()
    if not old or not new:
        raise ValueError("片区名不能为空")
    if len(new) > 40:
        raise ValueError("片区名太长")
    regions = _region_list()
    if old not in regions:
        raise ValueError("片区不存在")
    regions = [new if r == old else r for r in regions]
    _save_region_list(regions)
    # 同步 campus_regions 里的引用
    mapping = _campus_region_map()
    changed = False
    for c, r in mapping.items():
        if r == old:
            mapping[c] = new
            changed = True
    if changed:
        store.set_config("campus_regions", json.dumps(mapping, ensure_ascii=False))
    return {"ok": True, "region_list": regions}


def delete_region(name: str) -> dict:
    """删除片区：从 region_list 移除；campus_regions 里指向它的校区改为空（未分片区）。"""
    n = str(name or "").strip()
    if not n:
        raise ValueError("片区名不能为空")
    regions = [r for r in _region_list() if r != n]
    _save_region_list(regions)
    mapping = _campus_region_map()
    changed = False
    for c, r in list(mapping.items()):
        if r == n:
            mapping.pop(c, None)
            changed = True
    if changed:
        store.set_config("campus_regions", json.dumps(mapping, ensure_ascii=False))
    return {"ok": True, "region_list": regions}


def save_excluded(subs: list[str]) -> None:
    """保存排除老师名单。"""
    clean = sorted({str(x).strip() for x in (subs or []) if str(x).strip()})
    store.set_config("rank_excluded_subs", json.dumps(clean, ensure_ascii=False))


# ── 录入台：人工修正应升/升学（override）────────────────────────

def set_teacher_override(sub: str, den: int | None, enrolled: int | None,
                         note: str, actor_sub: str) -> dict:
    """设置某老师的人工修正值。den/enrolled 传 None 表示清除该项覆盖。"""
    overrides = _rank_overrides()
    ov = overrides.get(sub, {})
    changed = False

    if den is None:
        ov.pop("den", None)
        changed = True
    else:
        if den < 0:
            raise ValueError("应升不能为负数")
        if ov.get("den") != den:
            ov["den"] = den
            changed = True

    if enrolled is None:
        ov.pop("enrolled", None)
        changed = True
    else:
        if enrolled < 0:
            raise ValueError("升学不能为负数")
        if ov.get("enrolled") != enrolled:
            ov["enrolled"] = enrolled
            changed = True

    if changed:
        ov["note"] = (note or "").strip()
        ov["by"] = actor_sub
        ov["at"] = db.now_iso()
        if ov.get("den") is None and ov.get("enrolled") is None:
            overrides.pop(sub, None)
        else:
            overrides[sub] = ov
        _save_rank_overrides(overrides)

    return {"ok": True, "override": overrides.get(sub, {})}


def list_overrides() -> dict:
    """列出所有人工修正（给录入台展示）。"""
    return {"ok": True, "overrides": _rank_overrides()}


def list_rank_audit() -> dict:
    """PK 相关审计记录：录入台改数 + 配置改动。"""
    conn = db.connection()
    rows = conn.execute(
        "SELECT at, actor_sub, action, target_sub, detail FROM audit "
        "WHERE action LIKE 'rank.%' ORDER BY at DESC LIMIT 200"
    ).fetchall()
    return {"ok": True, "items": [dict(r) for r in rows]}
