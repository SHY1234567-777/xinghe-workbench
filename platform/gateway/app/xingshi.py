"""星使连接器（0.4.0）：查询（只读）为主，预留写入/推送的接入位。

星使能做什么：拿着天关签发的「用户委派令牌」调本系统的接口，令牌里的代办方必须是
星使的代码（默认 ai-assistant）。SDK 负责验签、校验授权和参数、限制返回体积；本文件只声明
「有哪些操作」和「这个人能看到什么」。

数据范围铁律：**sub 永远从授权 scope 里取，绝不做成入参。** 这样星使只能拿到
「本人」的数据，传别人的编号也没用——scope 已经在 authorize 里按委派令牌的
(issuer, subject) 收窄过了。

当前开放（只读）：
  workbench.me      —— 身份
  students.list     —— 本人名下所有学生（含班级、升学状态）
  students.get      —— 单个学生概况
  todos.today       —— 今日/逾期待办
  edu.classes       —— 教务带班班级（复用 delegated._fetch_edu，体现跨系统读）

写入（WriteOperation）和推送（Push）在 0.4.0 里已经支持，但本阶段刻意不开：
  - 写入要接 PG 持久化幂等存储 + 复用 store.put_workbench_if_match 的乐观锁；
  - 推送要先在清单里声明 Push 并重新提交星使审核。
等只读链路验证稳了，再按《迁移方案》第二步、第三步逐个开。
"""

from __future__ import annotations

import logging

from tianguan import Principal
from tianguan.fastapi import TianguanAuth
from xingshi_connector import (
    Authorization,
    Code,
    Config,
    Connector,
    ConnectorError,
    Limits,
    Operation,
    Outcome,
    Push,
    PushClient,
    PushError,
    QueryRequest,
    WriteOperation,
    WriteRequest,
    WriteResult,
)

from . import db, store
from .config import SETTINGS
from .delegated import EduError, _fetch_edu

log = logging.getLogger("gateway.xingshi")

PERMISSION_READ = "workbench.read"
PERMISSION_WRITE = "workbench.write"

# 状态模型 v2（2026-11-27），权威来源 src/data/01-base.js。
# 一个「主阶段」（8 个统计取值）+ 三咨多选 + 独立标记。
# 刻意沿用老 12 态的 id，但改名换义：老「同意」(4) 现在是「二咨·父母支持」，
# 老「单报」(3) 现在是「三咨·已报星二/星三」。旧名不能再当作可选状态暴露给星使。
STATUS_NAMES = {
    9: "一咨·父母不知道",
    8: "一咨·父母知道",
    6: "二咨·父母不支持",
    4: "二咨·父母支持",
    3: "三咨·已报星二/星三",
    2: "三咨·连报",
    11: "退款",
    12: "延期",
}

# 历史日志里的老 id 归到对应阶段（01-base.js 的 LEGACY_STAGE）
_LEGACY_STAGE = {1: 9, 5: 6, 7: 8, 10: 6}

# 三咨多选选项（01-base.js CONSULT3_OPTIONS），存在学生的 consult3_statuses 数组里。
CONSULT3_OPTIONS = ["已报星二", "已报星三", "连报"]


def _status_name(status_id) -> str:
    sid = int(status_id or 0)
    sid = _LEGACY_STAGE.get(sid, sid)
    return STATUS_NAMES.get(sid, f"状态{status_id}")


def _class_name(payload: dict, class_id) -> str:
    for c in payload.get("classes") or []:
        if c.get("id") == class_id:
            return c.get("name", "")
    return ""


def _load_workbench(sub: str) -> dict:
    """取本人整份数据。sub 只能来自 authorize 的 scope。"""
    wb = store.get_workbench(sub)
    if wb is None:
        raise ConnectorError(Code.NOT_FOUND, "你还没有工作台数据，先在浏览器里登录并初始化一次。")
    payload = wb.get("payload")
    if isinstance(payload, str):
        import json

        try:
            payload = json.loads(payload)
        except ValueError:
            raise ConnectorError(Code.UNAVAILABLE, "工作台数据无法解析，请联系管理员。")
    if not isinstance(payload, dict):
        raise ConnectorError(Code.UNAVAILABLE, "工作台数据格式异常，请联系管理员。")
    return payload


async def authorize(person: Principal, permission: str) -> Authorization[dict]:
    """每次调用都重新查本地用户表，不信令牌里的过期信息。"""
    user = db.find_user(person.issuer, person.subject)
    if user is None:
        raise ConnectorError(Code.FORBIDDEN, "你还没有登录过工作台，先在浏览器里登录一次。")
    if permission not in (PERMISSION_READ, PERMISSION_WRITE):
        raise ConnectorError(Code.FORBIDDEN, "你没有这项权限。")
    scope = {
        "sub": user["tianguan_sub"],
        "issuer": person.issuer,
        "name": user.get("name") or person.name or "",
        "role": user.get("role") or "member",
        "cloud_bound": bool(user.get("cloud_phone")),
        "first_login_at": user.get("first_login_at") or "",
        # 原始 Principal 对象，供跨系统查询（edu.classes）复用委派链路。
        "_principal": person,
    }
    return Authorization(scope=scope)


async def workbench_me(request: QueryRequest[dict]) -> dict:
    """只回本人的身份信息，不回别人的。"""
    scope = dict(request.scope)
    scope.pop("_principal", None)
    return scope


# ── 只读：本人学生 / 待办 ──────────────────────────────────────


def _consult3_of(s: dict) -> list[str]:
    """三咨多选（已报星二/已报星三/连报），只回合法选项，去重保序。"""
    raw = s.get("consult3_statuses")
    if not isinstance(raw, list):
        return []
    return [x for x in CONSULT3_OPTIONS if x in raw]


def _student_brief(payload: dict, s: dict) -> dict:
    return {
        "id": s.get("id"),
        "name": s.get("name"),
        "en_name": s.get("en_name", ""),
        "class_name": _class_name(payload, s.get("class_id")),
        "stage": _status_name(s.get("current_status")),
        "consult3": _consult3_of(s),
    }


async def students_list(request: QueryRequest[dict]) -> dict:
    payload = _load_workbench(request.scope["sub"])
    students = payload.get("students") or []
    items = [_student_brief(payload, s) for s in students if s.get("name")]
    return {"count": len(items), "students": items}


async def students_get(request: QueryRequest[dict]) -> dict:
    payload = _load_workbench(request.scope["sub"])
    name = str(request.arguments.get("name", "")).strip()
    sid = str(request.arguments.get("id", "")).strip()
    students = payload.get("students") or []

    hit = None
    if sid:
        hit = next((s for s in students if s.get("id") == sid), None)
    if hit is None and name:
        pool = [s for s in students if str(s.get("name", "")).strip()]
        exact = [s for s in pool if s.get("name") == name]
        if len(exact) == 1:
            hit = exact[0]
        else:
            part = [s for s in pool if name in str(s.get("name", ""))]
            if len(part) == 1:
                hit = part[0]
    if hit is None:
        raise ConnectorError(Code.NOT_FOUND, "没找到这个学生，先用 students.list 确认名字。")

    logs = [
        lg for lg in (payload.get("status_logs") or []) if lg.get("student_id") == hit.get("id")
    ]
    logs.sort(key=lambda x: str(x.get("changed_at") or ""))
    timeline = [
        f"{lg.get('changed_at')} {_status_name(lg.get('from_status'))}→{_status_name(lg.get('to_status'))}"
        for lg in logs[-6:]
    ]

    return {
        "student": _student_brief(payload, hit),
        "enroll_level": hit.get("enroll_level", ""),
        "consult3": _consult3_of(hit),
        "flags": {
            "market_joint": bool(hit.get("market_joint")),
            "maker": bool(hit.get("maker")),
            "growth_confirmed": bool(hit.get("growth_confirmed")),
        },
        "status_timeline": timeline,
    }


async def todos_today(request: QueryRequest[dict]) -> dict:
    from datetime import datetime

    payload = _load_workbench(request.scope["sub"])
    today = datetime.now().strftime("%Y-%m-%d")
    tasks = [t for t in (payload.get("tasks") or []) if t and t.get("text")]

    undone = [t for t in tasks if t.get("date") == today and not t.get("done")]
    overdue = [t for t in tasks if not t.get("done") and t.get("date") and t.get("date") < today]
    done_count = sum(1 for t in tasks if t.get("date") == today and t.get("done"))

    def fmt(t):
        return {"text": t.get("text"), "time": t.get("time", ""), "date": t.get("date", "")}

    return {
        "date": today,
        "undone": [fmt(t) for t in undone[:20]],
        "overdue": [fmt(t) for t in overdue[-10:]],
        "done_count": done_count,
    }


# ── 只读：学生档案详情（基本信息 / 周自评 / 录音） ──────────────

# 周自评 9 项字段的中文标签（权威来源 src/data/04-weekly.js WEEKLY_FIELDS）
_WEEKLY_LABELS = {
    "harvest": "本周课堂收获", "progress": "本周进步", "hardest": "本周最吃力",
    "solution": "解决办法", "time_manage": "时间任务完成", "useless": "是否觉得没用",
    "story": "本周小故事", "score": "努力打分", "score_reason": "扣分原因",
    "next": "下周突破点", "motto": "激励自己的话", "heart": "想对老师说",
}


async def student_detail(request: QueryRequest[dict]) -> dict:
    """查一个学生的完整档案：基本信息 + 周自评 + 录音转写。

    老师问「张三最近什么情况/周自评/录音说了啥」时用这个。
    不在 payload 里的隐私字段（手机号/住址）不返回。
    """
    payload = _load_workbench(request.scope["sub"])
    name = str(request.arguments.get("name", "")).strip()
    sid = str(request.arguments.get("id", "")).strip()
    s = None
    if sid:
        s = next((x for x in (payload.get("students") or []) if x.get("id") == sid), None)
    if s is None and name:
        pool = [x for x in (payload.get("students") or []) if str(x.get("name", "")).strip()]
        exact = [x for x in pool if x.get("name") == name]
        s = exact[0] if len(exact) == 1 else next(
            (x for x in pool if name in str(x.get("name", ""))), None
        )
    if s is None:
        raise ConnectorError(Code.NOT_FOUND, "没找到这个学生，先用 students.list 确认名字。")

    stu_id = s.get("id")
    # 基本信息（profiles 里的档案字段，去掉敏感项）
    prof = (payload.get("profiles") or {}).get(stu_id) or {}
    safe_prof = {k: v for k, v in prof.items() if k not in ("mental_health", "phone", "address")}

    # 周自评（按周倒序，每项带中文标签）
    weekly = []
    for w in sorted(
        (x for x in (payload.get("weeklies") or []) if x.get("student_id") == stu_id),
        key=lambda x: -(int(x.get("week_no") or 0)),
    )[:12]:
        fields = {}
        for k, v in (w.get("fields") or {}).items():
            if str(v or "").strip():
                fields[_WEEKLY_LABELS.get(k, k)] = str(v)[:400]
        weekly.append({"week": w.get("week_no"), "date": w.get("date", ""), "fields": fields})

    # 录音/转写（只回文本和日期，音频本体不进库）
    audios = [
        {"date": a.get("date", ""), "text": str(a.get("text", ""))[:1000],
         "source": a.get("source", ""), "topic": a.get("lesson_topic", "")}
        for a in (payload.get("showAudios") or []) if a.get("student_id") == stu_id
    ]
    audios.sort(key=lambda x: x.get("date", ""), reverse=True)

    return {
        "student": _student_brief(payload, s),
        "profile": safe_prof,
        "weeklies": weekly,
        "audio_count": len(audios),
        "audios": audios[:10],
    }


# ── 只读：排课 / 班级规划 ──────────────────────────────────────


def _find_class(payload: dict, args: dict) -> dict | None:
    classes = payload.get("classes") or []
    cid = str(args.get("class_id", args.get("id", ""))).strip()
    if cid:
        hit = next((c for c in classes if c.get("id") == cid), None)
        if hit:
            return hit
    # class_name 优先（plan/schedule 工具里 name 被事项名占用）
    name = str(args.get("class_name", args.get("name", ""))).strip()
    if name:
        exact = [c for c in classes if str(c.get("name", "")) == name]
        if len(exact) == 1:
            return exact[0]
        return next((c for c in classes if name in str(c.get("name", ""))), None)
    return None


def _norm_schedule(raw) -> list[dict]:
    """老数据是单对象 {days,time,duration}，新版是规则数组（01-base/12-api normSchedule）。"""
    if isinstance(raw, list):
        rules = raw
    elif isinstance(raw, dict) and raw:
        rules = [raw]
    else:
        return []
    out = []
    for r in rules:
        r = r or {}
        days = [int(d) for d in (r.get("days") or []) if str(d).isdigit() and 1 <= int(d) <= 7]
        out.append({"days": sorted(set(days)), "time": str(r.get("time") or ""),
                    "duration": int(r.get("duration") or 0)})
    return out


async def schedule_get(request: QueryRequest[dict]) -> dict:
    """查班级每周排课规则。老师问「XX 班什么时候上课」时用。"""
    payload = _load_workbench(request.scope["sub"])
    cls = _find_class(payload, request.arguments)
    if cls is None:
        raise ConnectorError(Code.NOT_FOUND, "没找到这个班级，先用 students.list 看班级名。")
    return {
        "class": {"id": cls.get("id"), "name": cls.get("name")},
        "schedule": _norm_schedule(cls.get("schedule")),
    }


async def plan_get(request: QueryRequest[dict]) -> dict:
    """查班级规划事项。老师问「XX 班规划/待办事项」时用。"""
    payload = _load_workbench(request.scope["sub"])
    cls = _find_class(payload, request.arguments)
    if cls is None:
        raise ConnectorError(Code.NOT_FOUND, "没找到这个班级，先用 students.list 看班级名。")
    items = [
        {"id": it.get("id"), "kind": it.get("kind", "todo"), "name": it.get("name", ""),
         "start": it.get("start", ""), "end": it.get("end", ""), "done": bool(it.get("done"))}
        for it in (cls.get("plan") or [])
    ]
    return {"class": {"id": cls.get("id"), "name": cls.get("name")}, "plan": items}


# ── 只读：教务班级（跨系统） ────────────────────────────────────


async def edu_classes(auth: TianguanAuth, request: QueryRequest[dict]) -> dict:
    """复用 delegated._fetch_edu 拉老师带的班级 + 名单，只读。

    scope 里存了原始 Principal（_principal），直接交给 _fetch_edu 换教务委派令牌，
    由教务按老师在教务的身份返回数据。
    """
    from .delegated import REFUSED_HINTS, EDU_REASON_HINTS

    principal = request.scope.get("_principal")
    if principal is None:
        raise ConnectorError(Code.FORBIDDEN, "缺少身份信息，请重新登录后再试。")

    try:
        result = await _fetch_edu(auth, principal)
    except EduError as exc:
        code = exc.code
        msg = exc.message
        if code in REFUSED_HINTS:
            msg = REFUSED_HINTS[code]
        elif code in EDU_REASON_HINTS:
            msg = EDU_REASON_HINTS[code]
        raise ConnectorError(Code.FORBIDDEN, msg) from exc

    classes = result.get("classes") or []
    return {
        "is_staff": result.get("me", {}).get("is_staff", False),
        "class_count": len(classes),
        "classes": [
            {"id": c.get("id"), "name": c.get("name"), "student_count": len(c.get("students") or [])}
            for c in classes
        ],
    }


# ── 写操作（回执确认 + 乐观锁 + 幂等） ────────────────────────

# 主阶段名 → 数字 id（v2 的 8 个阶段，来自 src/data/01-base.js STATUSES）。
_STATUS_BY_NAME = {v: k for k, v in STATUS_NAMES.items()}
_STATUS_BY_KEY = {
    "c1_unaware": 9, "c1_aware": 8, "c2_oppose": 6, "c2_support": 4,
    "c3_single": 3, "c3_joint": 2, "sp_refund": 11, "sp_postpone": 12,
}
# 兼容老师可能说的简名（短名），映射到规范阶段名
_STATUS_ALIAS = {
    "父母不知道": 9, "父母知道": 8, "父母不支持": 6, "父母支持": 4,
    "已报星二/星三": 3, "已报星二": 3, "已报星三": 3, "连报": 2,
    "退款": 11, "延期": 12,
}


def _status_id(v) -> int:
    """把 v2 阶段名/数字/key/简名转成数字 id，认不出返回 0。"""
    if isinstance(v, int):
        return v if v in STATUS_NAMES else 0
    s = str(v or "").strip()
    if s.isdigit():
        return int(s) if int(s) in STATUS_NAMES else 0
    if s in _STATUS_BY_NAME:
        return _STATUS_BY_NAME[s]
    if s in _STATUS_BY_KEY:
        return _STATUS_BY_KEY[s]
    if s in _STATUS_ALIAS:
        return _STATUS_ALIAS[s]
    return 0


def _find_student(payload: dict, args: dict) -> dict | None:
    """按 id 或 name 找学生（只在本人 payload 里找）。"""
    students = payload.get("students") or []
    sid = str(args.get("id", "")).strip()
    if sid:
        hit = next((s for s in students if s.get("id") == sid), None)
        if hit:
            return hit
    name = str(args.get("name", "")).strip()
    if name:
        pool = [s for s in students if str(s.get("name", "")).strip()]
        exact = [s for s in pool if s.get("name") == name]
        if len(exact) == 1:
            return exact[0]
        part = [s for s in pool if name in str(s.get("name", ""))]
        if len(part) == 1:
            return part[0]
    return None


def _class_star_level(payload: dict, class_id) -> int:
    """班级级别：星一=0/星二=1/星三=2，认不出=0（跟 01-base.js classStarIndex 对齐）。"""
    cls = next((c for c in (payload.get("classes") or []) if c.get("id") == class_id), None)
    if not cls:
        return 0
    lv = cls.get("level")
    mapping = {"star1": 0, "star2": 1, "star3": 2}
    if lv in mapping:
        return mapping[lv]
    name = str(cls.get("name") or "")
    import re
    if re.search(r"星三|星3|高级", name):
        return 2
    if re.search(r"星二|星2|中级", name):
        return 1
    return 0


def _consult3_stage(selections: list, class_star: int) -> int:
    """三咨选项 → 主阶段 id（01-base.js consult3Stage）。连报=2，其余有选=3，空=0。"""
    selected = [x for x in CONSULT3_OPTIONS if x in (selections or [])]
    both = "已报星二" in selected and "已报星三" in selected
    if "连报" in selected or (class_star != 1 and both):
        return 2
    return 3 if selected else 0


def _do_update_stage(payload: dict, sub: str, args: dict) -> dict:
    """改主阶段（8 阶段之一），改 payload 副本 + 记日志。"""
    from .store import now_iso as _now

    s = _find_student(payload, args)
    if s is None:
        raise ConnectorError(Code.NOT_FOUND, "没找到这个学生，先用 students.list 确认名字。")
    to = _status_id(args.get("stage", args.get("status")))
    if not to:
        names = "、".join(STATUS_NAMES.values())
        raise ConnectorError(Code.INVALID_ARGUMENT, f"阶段名不认识，可用：{names}。")
    from_status = int(s.get("current_status") or 0)
    if from_status == to:
        raise ConnectorError(Code.INVALID_ARGUMENT, f"「{s.get('name')}」现在就是「{_status_name(to)}」，不用改。")

    at = _now()[:10]
    payload.setdefault("status_logs", []).append({
        "id": "xs" + str(s.get("id")) + "-" + str(int(__import__("time").time() * 1000)),
        "student_id": s.get("id"),
        "dim": "stage",
        "from_status": from_status,
        "to_status": to,
        "changed_at": at,
        "changed_by": "xingshi",
        "reason": str(args.get("reason", "")).strip()[:100],
    })
    s["current_status"] = to
    s["status_updated_at"] = at
    return {
        "student": s.get("name"), "kind": "stage",
        "from": _status_name(from_status), "to": _status_name(to), "at": at,
    }


def _do_update_consult3(payload: dict, sub: str, args: dict) -> dict:
    """改三咨多选（已报星二/已报星三/连报），可多选。

    复刻 12-api.js setConsult3 的核心：consult3_statuses 数组 + current_status
    用 consult3Stage 反算（空则退回二咨·父母支持=4）。不碰升学归期（保留历史业绩）。
    """
    from .store import now_iso as _now

    s = _find_student(payload, args)
    if s is None:
        raise ConnectorError(Code.NOT_FOUND, "没找到这个学生，先用 students.list 确认名字。")
    raw = args.get("selections") or args.get("consult3") or []
    if isinstance(raw, str):
        raw = [x.strip() for x in raw.replace("、", ",").split(",") if x.strip()]
    if not isinstance(raw, list):
        raise ConnectorError(Code.INVALID_ARGUMENT, "三咨选项格式不对。")
    bad = [x for x in raw if x not in CONSULT3_OPTIONS]
    if bad:
        raise ConnectorError(
            Code.INVALID_ARGUMENT,
            f"不认识的三咨选项：{'、'.join(bad)}。只能用：{'、'.join(CONSULT3_OPTIONS)}。",
        )
    # 去重保序
    selected = [x for x in CONSULT3_OPTIONS if x in raw]
    previous = _consult3_of(s)
    from_status = int(s.get("current_status") or 0)
    class_star = _class_star_level(payload, s.get("class_id"))
    to = _consult3_stage(selected, class_star) or (4 if from_status in (2, 3) else from_status)

    at = _now()[:10]
    payload.setdefault("status_logs", []).append({
        "id": "xs" + str(s.get("id")) + "-" + str(int(__import__("time").time() * 1000)),
        "student_id": s.get("id"),
        "dim": "stage",
        "from_status": from_status,
        "to_status": to,
        "from_consult3": previous,
        "to_consult3": selected[:],
        "changed_at": at,
        "changed_by": "xingshi",
        "reason": str(args.get("reason", "")).strip()[:100],
    })
    s["consult3_statuses"] = selected
    s["current_status"] = to
    s["status_updated_at"] = at
    return {
        "student": s.get("name"), "kind": "consult3",
        "from": "、".join(previous) or "未选", "to": "、".join(selected) or "未选",
        "stage": _status_name(to), "at": at,
    }


def _do_create_task(payload: dict, sub: str, args: dict) -> dict:
    """加待办（改 payload 副本）。返回描述。"""
    from .store import now_iso as _now

    text = str(args.get("text", "")).strip()
    if not text:
        raise ConnectorError(Code.INVALID_ARGUMENT, "待办内容不能为空。")
    date = str(args.get("date", "")).strip()
    time = str(args.get("time", "")).strip()
    # 相对日期拦截：日期在过去直接拒绝（和微信通道一致）。
    import re
    if date and re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
        if date < _now()[:10]:
            raise ConnectorError(Code.INVALID_ARGUMENT, f"日期 {date} 已经过去了。")
    elif date:
        raise ConnectorError(Code.INVALID_ARGUMENT, "日期格式不对，用 YYYY-MM-DD。")

    tid = "tk" + str(int(__import__("time").time() * 1000)) + str(__import__("random").randint(100, 999))
    payload.setdefault("tasks", []).append({
        "id": tid,
        "text": text[:120],
        "date": date or _now()[:10],
        "time": time,
        "done": False,
        "tag": "",
        "note": "星使添加",
        "source": "xingshi",
        "status": "pending",
        "target": "",
        "created_at": _now()[:10],
        "genKey": "",
    })
    return {"id": tid, "text": text[:120], "date": date or _now()[:10], "time": time}


def _load_workbench_for_write(sub: str) -> tuple[dict, str]:
    """取本人整份数据 + 当前版本号，供写操作复用乐观锁。"""
    wb = store.get_workbench(sub)
    if wb is None:
        raise ConnectorError(Code.NOT_FOUND, "你还没有工作台数据，先在浏览器里登录并初始化一次。")
    payload = wb.get("payload")
    if isinstance(payload, str):
        import json
        try:
            payload = json.loads(payload)
        except ValueError:
            raise ConnectorError(Code.UNAVAILABLE, "工作台数据无法解析，请联系管理员。")
    if not isinstance(payload, dict):
        raise ConnectorError(Code.UNAVAILABLE, "工作台数据格式异常，请联系管理员。")
    updated_at = wb.get("updated_at") or ""
    return payload, updated_at


def _write_with_lock(sub: str, mutate) -> dict:
    """取最新数据 → mutate(payload) → 乐观锁落库。冲突重试一次，仍冲突抛 CONFLICT。

    mutate 负责改 payload 副本并返回「给老师看的结果描述」。它抛 ConnectorError 时直接上抛。
    """
    for _attempt in range(2):
        payload, updated_at = _load_workbench_for_write(sub)
        result = mutate(payload)
        new_at = store.put_workbench_if_match(sub, payload, updated_at)
        if new_at is not None:
            return result
    raise ConnectorError(Code.CONFLICT, "数据刚被别处改过，没敢覆盖，请重试一次。")


async def write_student_status(request: WriteRequest[dict]) -> WriteResult:
    sub = request.scope["sub"]
    args = request.arguments
    r = _write_with_lock(sub, lambda payload: _do_update_stage(payload, sub, args))
    summary = f"已把「{r['student']}」的阶段从「{r['from']}」改为「{r['to']}」"
    return WriteResult(result=r, summary=summary)


async def write_student_consult3(request: WriteRequest[dict]) -> WriteResult:
    sub = request.scope["sub"]
    args = request.arguments
    r = _write_with_lock(sub, lambda payload: _do_update_consult3(payload, sub, args))
    summary = f"已把「{r['student']}」的三咨从「{r['from']}」改为「{r['to']}」（阶段：{r['stage']}）"
    return WriteResult(result=r, summary=summary)


async def write_task_create(request: WriteRequest[dict]) -> WriteResult:
    sub = request.scope["sub"]
    args = request.arguments
    r = _write_with_lock(sub, lambda payload: _do_create_task(payload, sub, args))
    when = " ".join(x for x in [r.get("date"), r.get("time")] if x)
    summary = f"已加待办「{r['text']}」" + (f"，时间 {when}" if when else "")
    return WriteResult(result=r, summary=summary)


# ── 写工具：周自评 / 排课 / 班级规划 ────────────────────────────


def _do_add_weekly(payload: dict, sub: str, args: dict) -> dict:
    """加一条周自评（复刻 12-api.js addWeekly）：fields 至少一项非空，周次自动排。"""
    from .store import now_iso as _now
    import random

    s = _find_student(payload, args)
    if s is None:
        raise ConnectorError(Code.NOT_FOUND, "没找到这个学生，先用 students.list 确认名字。")
    # 星使 schema 不支持 object 参数：fields 传字符串数组，每条「字段名=内容」。
    raw = args.get("fields") or []
    if isinstance(raw, str):
        raw = [raw]
    import json as _json
    parsed: dict = {}
    for item in raw:
        text = str(item or "").strip()
        if not text:
            continue
        # 支持 JSON 对象字符串（模型可能直接传 '{"harvest":"..."}'）
        if text.startswith("{"):
            try:
                obj = _json.loads(text)
                if isinstance(obj, dict):
                    parsed.update(obj)
                    continue
            except ValueError:
                pass
        # 支持「字段名=值」或「字段名：值」
        for sep in ("=", "："):
            if sep in text:
                k, v = text.split(sep, 1)
                parsed[k.strip()] = v.strip()
                break
    # 把中文 label 转回英文 key
    label_to_key = {v: k for k, v in _WEEKLY_LABELS.items()}
    fields = {}
    for k, v in parsed.items():
        key = k if k in _WEEKLY_LABELS else label_to_key.get(str(k), None)
        if key and str(v or "").strip():
            fields[key] = str(v)[:4000]
    if not fields:
        labels = "、".join(_WEEKLY_LABELS.values())
        raise ConnectorError(Code.INVALID_ARGUMENT, f"周自评内容为空，或字段名不认识。可用字段：{labels}。")

    stu_id = s.get("id")
    mine = [w for w in (payload.get("weeklies") or []) if w.get("student_id") == stu_id]
    week_no = max((int(w.get("week_no") or 0) for w in mine), default=0) + 1
    rec = {
        "id": "w" + str(int(__import__("time").time() * 1000)) + str(random.randint(0, 999)),
        "student_id": stu_id,
        "date": str(args.get("date") or _now()[:10]),
        "week_no": week_no,
        "fields": fields,
        "raw_text": "",
        "created_at": _now()[:10],
    }
    payload.setdefault("weeklies", []).append(rec)
    return {"student": s.get("name"), "week": week_no, "fields_count": len(fields)}


def _do_set_schedule(payload: dict, sub: str, args: dict) -> dict:
    """改班级排课（复刻 12-api.js setClassSchedule）：rules 是 [{days,time,duration}]。"""
    import re

    cls = _find_class(payload, args)
    if cls is None:
        raise ConnectorError(Code.NOT_FOUND, "没找到这个班级，先用 students.list 看班级名。")
    import json as _json

    rules = args.get("rules")
    if isinstance(rules, str):
        rules = [rules]
    if not isinstance(rules, list) or not rules:
        raise ConnectorError(Code.INVALID_ARGUMENT, "排课规则为空。用 rules 传数组，每条如 {\"days\":[6,7],\"time\":\"19:00\",\"duration\":120}。")
    parsed_rules = []
    for item in rules:
        if isinstance(item, dict):
            parsed_rules.append(item)
        else:
            try:
                obj = _json.loads(str(item))
                if isinstance(obj, dict):
                    parsed_rules.append(obj)
            except ValueError:
                raise ConnectorError(Code.INVALID_ARGUMENT, f"排课规则格式不对：{str(item)[:60]}。")
    cleaned = []
    for r in parsed_rules:
        r = r or {}
        days = [int(d) for d in (r.get("days") or []) if str(d).isdigit() and 1 <= int(d) <= 7]
        days = sorted(set(days))
        if not days:
            continue
        time = str(r.get("time") or "").strip() or "19:00"
        if not re.match(r"^([01]\d|2[0-3]):[0-5]\d$", time):
            raise ConnectorError(Code.INVALID_ARGUMENT, f"时间格式不对：{time}，要写成 19:00。")
        dur = int(r.get("duration") or 120)
        if dur < 30 or dur > 360:
            dur = 120
        cleaned.append({"days": days, "time": time, "duration": dur})
    if not cleaned:
        raise ConnectorError(Code.INVALID_ARGUMENT, "没有有效的排课规则（days 必须是 1-7 的星期几）。")
    cls["schedule"] = cleaned
    return {"class": cls.get("name"), "rules": cleaned}


def _do_plan_add(payload: dict, sub: str, args: dict) -> dict:
    """加班级规划事项（复刻 normalizePlanItems）：kind=todo 单日 / consult 区间。"""
    import random
    import re

    cls = _find_class(payload, args)
    if cls is None:
        raise ConnectorError(Code.NOT_FOUND, "没找到这个班级，先用 students.list 看班级名。")
    name = str(args.get("name", "")).strip()[:24]
    if not name:
        raise ConnectorError(Code.INVALID_ARGUMENT, "规划事项名称不能为空。")
    kind = "consult" if args.get("kind") == "consult" else "todo"
    start = str(args.get("start") or "").strip()
    if start and not re.match(r"^\d{4}-\d{2}-\d{2}$", start):
        raise ConnectorError(Code.INVALID_ARGUMENT, "start 日期格式不对，用 YYYY-MM-DD。")
    end = str(args.get("end") or "").strip()
    if kind == "consult":
        if end and not re.match(r"^\d{4}-\d{2}-\d{2}$", end):
            raise ConnectorError(Code.INVALID_ARGUMENT, "end 日期格式不对，用 YYYY-MM-DD。")
        if start and not end:
            end = start
    else:
        end = ""
    item = {
        "id": "it" + str(int(__import__("time").time() * 1000)) + str(random.randint(0, 9999)),
        "kind": kind, "name": name, "start": start, "end": end,
        "done": False, "note": str(args.get("note") or "")[:500],
    }
    cls.setdefault("plan", []).append(item)
    return {"class": cls.get("name"), "item": item}


def _do_plan_toggle(payload: dict, sub: str, args: dict) -> dict:
    """勾选/取消班级规划事项完成状态。按 id 或 name 匹配。"""
    cls = _find_class(payload, args)
    if cls is None:
        raise ConnectorError(Code.NOT_FOUND, "没找到这个班级。")
    items = cls.get("plan") or []
    item_id = str(args.get("item_id", "")).strip()
    name = str(args.get("plan_name", args.get("name", ""))).strip()
    hit = next((it for it in items if item_id and it.get("id") == item_id), None)
    if hit is None and name:
        exact = [it for it in items if it.get("name") == name]
        hit = exact[0] if len(exact) == 1 else next(
            (it for it in items if name in str(it.get("name", ""))), None
        )
    if hit is None:
        raise ConnectorError(Code.NOT_FOUND, "没找到这条规划事项，先用 plan.get 看看。")
    want = args.get("done")
    hit["done"] = bool(want) if want is not None else not bool(hit.get("done"))
    return {"class": cls.get("name"), "name": hit.get("name"), "done": hit["done"]}


async def write_weekly_add(request: WriteRequest[dict]) -> WriteResult:
    args = request.arguments
    r = _write_with_lock(request.scope["sub"], lambda p: _do_add_weekly(p, request.scope["sub"], args))
    return WriteResult(result=r, summary=f"已给「{r['student']}」记了第 {r['week']} 周自评（{r['fields_count']} 项）")


async def write_schedule_set(request: WriteRequest[dict]) -> WriteResult:
    args = request.arguments
    r = _write_with_lock(request.scope["sub"], lambda p: _do_set_schedule(p, request.scope["sub"], args))
    return WriteResult(result=r, summary=f"已更新「{r['class']}」的排课：{len(r['rules'])} 条规则")


async def write_plan_add(request: WriteRequest[dict]) -> WriteResult:
    args = request.arguments
    r = _write_with_lock(request.scope["sub"], lambda p: _do_plan_add(p, request.scope["sub"], args))
    return WriteResult(result=r, summary=f"已给「{r['class']}」加规划：{r['item']['name']}")


async def write_plan_toggle(request: WriteRequest[dict]) -> WriteResult:
    args = request.arguments
    r = _write_with_lock(request.scope["sub"], lambda p: _do_plan_toggle(p, request.scope["sub"], args))
    state = "已完成" if r["done"] else "未完成"
    return WriteResult(result=r, summary=f"已把「{r['class']}」的规划「{r['name']}」标为{state}")


class _DbIdempotency:
    """接 store 的持久化幂等存储，实现 SDK 的 Idempotency 协议。

    claim：原子认领键，新键返回 None，旧键返回已存的 Outcome。
    complete：把结果（含失败）存下，重复调用同一键时重放，不二次执行。
    """

    async def claim(self, key: str, fingerprint: str) -> Outcome | None:
        row = store.claim_idempotency(key, fingerprint)
        if row is None:
            return None
        body = row.get("body")
        body_bytes = body.encode("utf-8") if isinstance(body, str) else body
        return Outcome(
            fingerprint=row.get("fingerprint") or fingerprint,
            status=int(row.get("status") or 0),
            body=body_bytes,
        )

    async def complete(self, key: str, outcome: Outcome) -> None:
        store.complete_idempotency(key, outcome.fingerprint, outcome.status, outcome.body)


# ── 星使推送（给 Node 内部接口用） ─────────────────────────────


async def push_to_teacher(auth: TianguanAuth, subject: str, text: str, idempotency_key: str) -> dict:
    """用天关服务令牌，经星使平台把一条消息推给老师（subject = 天关 sub）。

    由 Node 的内部接口调用：Node 拿不到天关 client secret，只能让网关来换令牌。
    返回 {"ok": bool, "receipt_id"?, "error"?}，失败时由调用方（remind.js）降级回 ClawBot。
    """
    if not SETTINGS.xingshi_enabled:
        return {"ok": False, "error": "xingshi_disabled"}
    if not subject or len(subject) > 256:
        return {"ok": False, "error": "subject 不合法"}
    if not text or len(text) > 1000:
        return {"ok": False, "error": "text 为空或超过 1000 字"}
    if not idempotency_key:
        import secrets
        idempotency_key = secrets.token_hex(16)

    try:
        client = PushClient.for_connector(auth.service)
        try:
            receipt = await client.send(text, idempotency_key, subject=subject)
            return {"ok": True, "receipt_id": receipt.id, "state": receipt.state}
        finally:
            await client.aclose()
    except PushError as exc:
        return {"ok": False, "error": exc.code or "push_failed", "message": exc.message,
                "retryable": exc.retryable}
    except Exception as exc:  # noqa: BLE001
        log.warning("星使推送失败 %s: %s", subject[:8], type(exc).__name__)
        return {"ok": False, "error": "push_unavailable", "message": str(exc)[:160]}


def install(app, auth: TianguanAuth) -> None:
    if not SETTINGS.xingshi_enabled:
        log.info("星使连接器已关闭（XINGSHI_ENABLED=0）")
        return

    endpoint = f"{SETTINGS.public_base_url}/agent/v1/releases/{SETTINGS.xingshi_version}/invoke"
    connector = Connector(
        auth,
        Config(
            version=SETTINGS.xingshi_version,
            title="星禾·教师智能工作台",
            description="查询当前老师在星禾·教师智能工作台里的身份、学生、待办、教务班级（只读），并经本人确认后修改升学状态、添加待办（写入）。",
            endpoint=endpoint,
            allow_http=SETTINGS.xingshi_allow_http,
            limits=Limits(timeout_ms=10_000, max_result_bytes=64 << 10),
            logger=log,
            authorize=authorize,
            idempotency=_DbIdempotency(),
            push=Push("老师使用期间，向本人推送待办、提醒与完成情况。"),
            operations=[
                Operation(
                    name="workbench.me",
                    description="你在这个工作台里的身份：显示名、角色、是否已绑定云账号、首次登录时间。",
                    permission=PERMISSION_READ,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "properties": {},
                    },
                    query=workbench_me,
                ),
                Operation(
                    name="students.list",
                    description="列出本人名下所有学生：姓名、英文名、班级、升学状态。",
                    permission=PERMISSION_READ,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "properties": {},
                    },
                    query=students_list,
                ),
                Operation(
                    name="students.get",
                    description="按姓名或 id 查一个学生的概况：班级、升学状态、状态变动记录、报名档位。",
                    permission=PERMISSION_READ,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "properties": {
                            "name": {"type": "string", "maxLength": 24},
                            "id": {"type": "string", "maxLength": 64},
                        },
                    },
                    query=students_get,
                ),
                Operation(
                    name="todos.today",
                    description="读取待办：今日未完成项、逾期项、今日已完成数量。",
                    permission=PERMISSION_READ,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "properties": {},
                    },
                    query=todos_today,
                ),
                Operation(
                    name="edu.classes",
                    description="读取你在教务系统里带的班级及其人数（跨系统，只读）。",
                    permission=PERMISSION_READ,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "properties": {},
                    },
                    query=lambda req: edu_classes(auth, req),
                ),
                Operation(
                    name="student.detail",
                    description="查一个学生的完整档案：基本信息、最近12周周自评、录音转写记录。老师问「XX 最近情况/周自评/录音说了啥」时用。",
                    permission=PERMISSION_READ,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "properties": {
                            "name": {"type": "string", "maxLength": 24},
                            "id": {"type": "string", "maxLength": 64},
                        },
                    },
                    query=student_detail,
                ),
                Operation(
                    name="schedule.get",
                    description="查一个班级的每周排课规则（星期几、时间、时长）。老师问「XX 班什么时候上课」时用。",
                    permission=PERMISSION_READ,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "properties": {
                            "name": {"type": "string", "maxLength": 24},
                            "id": {"type": "string", "maxLength": 64},
                        },
                    },
                    query=schedule_get,
                ),
                Operation(
                    name="plan.get",
                    description="查一个班级的规划事项清单（名称、日期、是否完成）。老师问「XX 班有什么规划/事项」时用。",
                    permission=PERMISSION_READ,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "properties": {
                            "name": {"type": "string", "maxLength": 24},
                            "id": {"type": "string", "maxLength": 64},
                        },
                    },
                    query=plan_get,
                ),
            ],
            writes=[
                WriteOperation(
                    name="student.status",
                    description="修改一个学生的主阶段。只能是这 8 个之一：一咨·父母不知道、一咨·父母知道、二咨·父母不支持、二咨·父母支持、三咨·已报星二/星三、三咨·连报、退款、延期。注意：三咨的多选项请用 student.consult3，不要用这个。",
                    permission=PERMISSION_WRITE,
                    receipt="把 {name} 的阶段改为 {stage}",
                    write=write_student_status,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["stage"],
                        "properties": {
                            "name": {"type": "string", "maxLength": 24},
                            "id": {"type": "string", "maxLength": 64},
                            "stage": {"type": "string", "maxLength": 20},
                            "reason": {"type": "string", "maxLength": 100},
                        },
                    },
                ),
                WriteOperation(
                    name="student.consult3",
                    description="修改一个学生的三咨多选状态，可同时选多个。选项只有三种：已报星二、已报星三、连报。传数组，例如只要报了星二和星三就传 ['已报星二','已报星三']；连报就传 ['连报']；清空就传空数组。",
                    permission=PERMISSION_WRITE,
                    receipt="把 {name} 的三咨改为 {selections}",
                    write=write_student_consult3,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["selections"],
                        "properties": {
                            "name": {"type": "string", "maxLength": 24},
                            "id": {"type": "string", "maxLength": 64},
                            "selections": {
                                "type": "array",
                                "maxItems": 3,
                                "items": {"type": "string", "enum": ["已报星二", "已报星三", "连报"]},
                            },
                            "reason": {"type": "string", "maxLength": 100},
                        },
                    },
                ),
                WriteOperation(
                    name="task.create",
                    description="新建一条待办。date=YYYY-MM-DD，time=HH:MM 可省略。",
                    permission=PERMISSION_WRITE,
                    receipt="新建待办 {text}",
                    write=write_task_create,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["text"],
                        "properties": {
                            "text": {"type": "string", "maxLength": 120},
                            "date": {"type": "string", "maxLength": 10},
                            "time": {"type": "string", "maxLength": 5},
                        },
                    },
                ),
                WriteOperation(
                    name="weekly.add",
                    description="给一个学生记一条周自评。fields 用中文字段名，例如 本周课堂收获、本周进步、本周最吃力、解决办法、努力打分、下周突破点等；也可以传英文 key。周次自动往下排。",
                    permission=PERMISSION_WRITE,
                    receipt="给 {name} 记一条周自评",
                    write=write_weekly_add,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["name", "fields"],
                        "properties": {
                            "name": {"type": "string", "maxLength": 24},
                            "id": {"type": "string", "maxLength": 64},
                            "date": {"type": "string", "maxLength": 10},
                            "fields": {
                                "type": "array",
                                "maxItems": 12,
                                "items": {"type": "string", "maxLength": 500},
                            },
                        },
                    },
                ),
                WriteOperation(
                    name="schedule.set",
                    description="改一个班级的每周排课规则，覆盖式替换。name 是班级名。rules 每条是一个 JSON 字符串，形如 {\"days\":[6,7],\"time\":\"19:00\",\"duration\":120}，days 是星期几(1-7)。",
                    permission=PERMISSION_WRITE,
                    receipt="更新 {name} 的排课规则",
                    write=write_schedule_set,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["name", "rules"],
                        "properties": {
                            "name": {"type": "string", "maxLength": 24},
                            "id": {"type": "string", "maxLength": 64},
                            "rules": {"type": "array", "maxItems": 10, "items": {"type": "string", "maxLength": 200}},
                        },
                    },
                ),
                WriteOperation(
                    name="plan.add",
                    description="给一个班级加一条规划事项。class_name 是班级名，name 是事项名称。kind=todo 单日事项用 start，kind=consult 跨天区间用 start 和 end。",
                    permission=PERMISSION_WRITE,
                    receipt="给 {class_name} 加规划 {name}",
                    write=write_plan_add,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["class_name", "name"],
                        "properties": {
                            "class_name": {"type": "string", "maxLength": 20},
                            "class_id": {"type": "string", "maxLength": 64},
                            "name": {"type": "string", "maxLength": 24},
                            "kind": {"type": "string", "enum": ["todo", "consult"]},
                            "start": {"type": "string", "maxLength": 10},
                            "end": {"type": "string", "maxLength": 10},
                        },
                    },
                ),
                WriteOperation(
                    name="plan.toggle",
                    description="勾选或取消一个班级规划事项的完成状态。class_name 是班级名，plan_name 是事项名称；不传 done 就翻转当前状态。",
                    permission=PERMISSION_WRITE,
                    receipt="更新 {class_name} 的规划 {plan_name}",
                    write=write_plan_toggle,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["class_name", "plan_name"],
                        "properties": {
                            "class_name": {"type": "string", "maxLength": 20},
                            "class_id": {"type": "string", "maxLength": 64},
                            "plan_name": {"type": "string", "maxLength": 24},
                            "item_id": {"type": "string", "maxLength": 64},
                            "done": {"type": "boolean"},
                        },
                    },
                ),
            ],
        ),
    )
    connector.install(app)
    log.info("星使连接器已挂载：%s", endpoint)
