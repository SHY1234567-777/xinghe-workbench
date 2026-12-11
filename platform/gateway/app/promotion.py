"""升学口径，与工作台 promotionOutcome / metricsOf 保持一致。"""
import calendar
import re
from datetime import date


def level_of(cls: dict) -> int:
    for value in (cls.get("level"), cls.get("name")):
        value = str(value or "")
        if value in ("star1", "star2", "star3"):
            return int(value[-1]) - 1
        for index, pattern in ((2, r"星三|星3|高级"), (1, r"星二|星2|中级"), (0, r"星一|星1|初级")):
            if re.search(pattern, value):
                return index
    return 0


def status_of(student: dict) -> int:
    try:
        return int(student.get("current_status", student.get("initial_status", 9)))
    except (TypeError, ValueError):
        return 9


def selections_of(student: dict, cls: dict) -> list:
    status = status_of(student)
    if status not in (2, 3):
        return []
    if isinstance(student.get("consult3_statuses"), list):
        return student["consult3_statuses"]
    if status == 2:
        return ["连报"]
    levels = student.get("enroll_levels")
    if not isinstance(levels, list):
        label = str(student.get("enroll_level") or "")
        levels = {"双连报": ["星一", "星二"], "三连报": ["星一", "星二", "星三"]}.get(label)
        if levels is None:
            levels = [name for n, name in enumerate(("星一", "星二", "星三"), 1) if name in label or f"星{n}" in label]
    if level_of(cls) == 1:
        return ["已报星二", "已报星三"] if "星三" in levels or not levels else ["已报星二"]
    selected = ["已报" + x for x in ("星二", "星三") if x in levels]
    return selected or ["已报星二"]


def prepaid_of(student: dict, cls: dict) -> bool:
    if level_of(cls) != 1:
        return False
    if isinstance(student.get("star3_prepaid"), bool):
        return student["star3_prepaid"]
    if isinstance(student.get("entry_consult3"), list):
        return bool({"连报", "已报星三"}.intersection(student["entry_consult3"]))
    if isinstance(student.get("consult3_statuses"), list):
        return "连报" in student["consult3_statuses"]
    return status_of(student) == 2 or str(student.get("initial_status")) == "2"


def outcome(student: dict, cls: dict) -> dict:
    level = level_of(cls)
    selected = selections_of(student, cls)
    prepaid = prepaid_of(student, cls)
    eligible = level != 2 and not student.get("market_joint") and not prepaid
    kind = "none"
    if eligible and level == 0:
        if "连报" in selected or {"已报星二", "已报星三"}.issubset(selected):
            kind = "joint"
        elif "已报星二" in selected:
            kind = "single"
    elif eligible and level == 1 and "已报星三" in selected:
        kind = "single"
    return {"level": level, "eligible": eligible, "prepaid": prepaid, "kind": kind, "enrolled": kind != "none"}


def records_for(cls: dict, students: list, cutoff: str = "9999-12-31") -> list:
    rows = [s for s in students if (s.get("revenue_class_id") or s.get("class_id")) == cls.get("id")]
    seen = {s.get("id") for s in rows}
    for transfer in cls.get("transfers_out") or []:
        sid = transfer.get("studentId")
        if sid in seen or str(transfer.get("at") or "")[:10] > cutoff:
            continue
        seen.add(sid)
        rows.append({**transfer, "id": sid, "current_status": transfer.get("status"),
                     "initial_status": transfer.get("status"), "snapshot": True,
                     "market_joint": bool(transfer.get("market_joint") or str(transfer.get("status")) == "1")})
    return rows


def month_end(month: str) -> str:
    match = re.fullmatch(r"(\d{4})-(\d{2})", str(month or ""))
    if not match:
        return ""
    year, number = int(match.group(1)), int(match.group(2))
    if number < 1 or number > 12:
        return ""
    return f"{year:04d}-{number:02d}-{calendar.monthrange(year, number)[1]:02d}"


def student_as_of(student: dict, logs: list, cutoff: str) -> dict:
    """Replay stage/provenance state for a report cutoff, leaving current data untouched."""
    copy = dict(student)
    stage_logs = sorted(
        (log for log in logs if (log.get("dim") or "stage") == "stage" and str(log.get("changed_at") or "")[:10] <= cutoff),
        key=lambda log: str(log.get("changed_at") or ""),
    )
    if stage_logs:
        first = stage_logs[0]
        copy["current_status"] = first.get("from_status", copy.get("initial_status", 9))
        initial_choices = first.get("from_consult3")
        if isinstance(initial_choices, list):
            copy["consult3_statuses"] = initial_choices
        for log in stage_logs:
            copy["current_status"] = log.get("to_status", copy.get("current_status", 9))
            choices = log.get("to_consult3")
            if isinstance(choices, list):
                copy["consult3_statuses"] = choices
    all_prepaid_logs = [log for log in logs if log.get("dim") == "star3_prepaid"]
    prepaid_logs = sorted(
        (log for log in all_prepaid_logs if str(log.get("changed_at") or "")[:10] <= cutoff),
        key=lambda log: str(log.get("changed_at") or ""),
    )
    if prepaid_logs:
        copy["star3_prepaid"] = bool(prepaid_logs[-1].get("to_status"))
    elif all_prepaid_logs:
        copy.pop("star3_prepaid", None)
    return copy


def promotion_date(student: dict, cls: dict, logs: list, cutoff: str = "9999-12-31") -> str:
    """Find the first date the current earned outcome became enrolled."""
    was_enrolled = False
    earned_on = ""
    stage_logs = sorted(
        (log for log in logs if (log.get("dim") or "stage") == "stage"
         and str(log.get("changed_at") or "")[:10] <= cutoff),
        key=lambda log: str(log.get("changed_at") or ""),
    )
    copy = dict(student)
    if stage_logs:
        first = stage_logs[0]
        copy["current_status"] = first.get("from_status", copy.get("initial_status", 9))
        if isinstance(first.get("from_consult3"), list):
            copy["consult3_statuses"] = first["from_consult3"]
        was_enrolled = outcome(copy, cls)["enrolled"]
        for log in stage_logs:
            copy["current_status"] = log.get("to_status", copy.get("current_status", 9))
            if isinstance(log.get("to_consult3"), list):
                copy["consult3_statuses"] = log["to_consult3"]
            is_enrolled = outcome(copy, cls)["enrolled"]
            if is_enrolled and not was_enrolled:
                earned_on = str(log.get("changed_at") or "")[:10]
            was_enrolled = is_enrolled
    if earned_on:
        return earned_on
    corrections = [log for log in logs if log.get("dim") == "star3_prepaid"
                   and not bool(log.get("to_status")) and str(log.get("changed_at") or "")[:10] <= cutoff]
    if corrections:
        return str(sorted(corrections, key=lambda log: str(log.get("changed_at") or ""))[-1].get("changed_at") or "")[:10]
    return str(student.get("promoted_at") or student.get("at") or "")[:10]


def teacher_metric(payload: dict, level: str = "all", period: str = "total", month: str = "") -> dict:
    today = date.today().isoformat()
    cutoff = min(month_end(month), today) if period == "month" else today
    if not cutoff:
        cutoff = today
    keys = ("single", "joint", "enrolled", "den", "refund", "postpone", "market_joint", "prepaid")
    total = dict.fromkeys(keys, 0)
    total.update(star1_den=0, star1_single=0, star1_joint=0, star2_den=0, star2_single=0, undated=0)
    classes = []
    logs_by_student: dict[str, list] = {}
    for log in payload.get("status_logs") or []:
        logs_by_student.setdefault(str(log.get("student_id") or ""), []).append(log)
    for cls in payload.get("classes") or []:
        grade = level_of(cls)
        if level != "all" and level != f"star{grade + 1}":
            continue
        opened = str(cls.get("open_date") or cls.get("start_date") or "")[:10]
        if opened and opened > cutoff:
            continue
        row = dict.fromkeys(keys, 0)
        row.update(star1_den=0, star1_single=0, star1_joint=0, star2_den=0, star2_single=0, undated=0)
        row.update(id=cls.get("id"), name=cls.get("name", ""), level=f"star{grade + 1}", eligible=grade != 2)
        row["den"] = int(cls.get("effective_count") or 0)
        records = records_for(cls, payload.get("students") or [], cutoff)
        for record in records:
            student_logs = logs_by_student.get(str(record.get("id") or ""), [])
            student = record if record.get("snapshot") else student_as_of(record, student_logs, cutoff)
            result = outcome(student, cls)
            status = status_of(student)
            row["refund"] += status == 11
            row["postpone"] += status == 12
            row["market_joint"] += bool(student.get("market_joint"))
            is_prepaid = result["prepaid"] and not student.get("market_joint", False)
            row["prepaid"] += is_prepaid
            if result["enrolled"]:
                earned = promotion_date(record, cls, student_logs, cutoff)
                if not earned:
                    row["undated"] += 1
                    if period == "month":
                        continue
                if period == "month" and earned[:7] != month:
                    continue
                if earned and earned > cutoff:
                    continue
                row["enrolled"] += 1
                row[result["kind"]] += 1
        row["den"] = max(0, row["den"] - row["prepaid"]) if grade != 2 else 0
        if grade == 0:
            row["star1_den"] = row["den"]
            row["star1_single"] = row["single"]
            row["star1_joint"] = row["joint"]
        elif grade == 1:
            row["star2_den"] = row["den"]
            row["star2_single"] = row["single"]
        row["rate"] = row["enrolled"] / row["den"] if row["den"] else None
        classes.append(row)
        if grade != 2:
            for key in keys:
                total[key] += row[key]
            for key in ("star1_den", "star1_single", "star1_joint", "star2_den", "star2_single", "undated"):
                total[key] += row[key]
    total["classes"] = classes
    total["period"] = period
    total["month"] = month if period == "month" else ""
    return total
