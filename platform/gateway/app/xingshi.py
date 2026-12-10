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

# 升学状态 12 态枚举，和 ai-tools-server.js 的 STATUSES 完全一致。顺序就是跟进优先级。
STATUS_NAMES = {
    1: "市场连报",
    2: "连报",
    3: "单报",
    4: "同意",
    5: "后续沟通",
    6: "不同意",
    7: "首次沟通",
    8: "父母知情",
    9: "父母不知情",
    10: "无意愿",
    11: "退款",
    12: "延期",
}


def _status_name(status_id) -> str:
    return STATUS_NAMES.get(int(status_id), f"状态{status_id}")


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


def _student_brief(payload: dict, s: dict) -> dict:
    return {
        "id": s.get("id"),
        "name": s.get("name"),
        "en_name": s.get("en_name", ""),
        "class_name": _class_name(payload, s.get("class_id")),
        "status_name": _status_name(s.get("current_status")),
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

# 状态名 → 数字 id（和 ai-tools-server.js 的 statusId 一致，支持中文名/数字/key）。
_STATUS_BY_NAME = {v: k for k, v in STATUS_NAMES.items()}
_STATUS_BY_KEY = {
    "market_joint": 1, "joint": 2, "single": 3, "agreed": 4, "followup": 5,
    "disagree": 6, "first_contact": 7, "parents_aware": 8, "parents_unaware": 9,
    "no_intent": 10, "refund": 11, "postpone": 12,
}


def _status_id(v) -> int:
    """把状态名/数字/key 转成数字 id，认不出返回 0。"""
    if isinstance(v, int):
        return v if v in STATUS_NAMES else 0
    s = str(v or "").strip()
    if s.isdigit():
        return int(s) if int(s) in STATUS_NAMES else 0
    if s in _STATUS_BY_NAME:
        return _STATUS_BY_NAME[s]
    if s in _STATUS_BY_KEY:
        return _STATUS_BY_KEY[s]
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


def _do_update_status(payload: dict, sub: str, args: dict) -> dict:
    """改升学状态（改 payload 副本 + 记状态日志）。返回给老师看的描述。"""
    from .store import now_iso as _now

    s = _find_student(payload, args)
    if s is None:
        raise ConnectorError(Code.NOT_FOUND, "没找到这个学生，先用 students.list 确认名字。")
    to = _status_id(args.get("status"))
    if not to:
        names = "、".join(STATUS_NAMES.values())
        raise ConnectorError(Code.INVALID_ARGUMENT, f"状态名不认识，可用：{names}。")
    from_status = int(s.get("current_status") or 0)
    if from_status == to:
        raise ConnectorError(Code.INVALID_ARGUMENT, f"「{s.get('name')}」现在就是「{_status_name(to)}」，不用改。")

    at = _now()[:10]  # YYYY-MM-DD
    payload.setdefault("status_logs", []).append({
        "id": "xs" + str(s.get("id")) + "-" + str(int(__import__("time").time() * 1000)),
        "student_id": s.get("id"),
        "from_status": from_status,
        "to_status": to,
        "changed_at": at,
        "changed_by": "xingshi",
        "reason": str(args.get("reason", "")).strip()[:100],
    })
    s["current_status"] = to
    s["status_updated_at"] = at
    return {
        "student": s.get("name"),
        "from": _status_name(from_status),
        "to": _status_name(to),
        "at": at,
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
    r = _write_with_lock(sub, lambda payload: _do_update_status(payload, sub, args))
    summary = f"已把「{r['student']}」的升学状态从「{r['from']}」改为「{r['to']}」"
    return WriteResult(result=r, summary=summary)


async def write_task_create(request: WriteRequest[dict]) -> WriteResult:
    sub = request.scope["sub"]
    args = request.arguments
    r = _write_with_lock(sub, lambda payload: _do_create_task(payload, sub, args))
    when = " ".join(x for x in [r.get("date"), r.get("time")] if x)
    summary = f"已加待办「{r['text']}」" + (f"，时间 {when}" if when else "")
    return WriteResult(result=r, summary=summary)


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
                            "name": {"type": "string", "maxLength": 20},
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
            ],
            writes=[
                WriteOperation(
                    name="student.status",
                    description="修改一个学生的升学状态。必须是这 12 个状态之一：市场连报、连报、单报、同意、后续沟通、不同意、首次沟通、父母知情、父母不知情、无意愿、退款、延期。",
                    permission=PERMISSION_WRITE,
                    receipt="把 {name} 的升学状态改为 {status}",
                    write=write_student_status,
                    input_schema={
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["status"],
                        "properties": {
                            "name": {"type": "string", "maxLength": 20},
                            "id": {"type": "string", "maxLength": 64},
                            "status": {"type": "string", "maxLength": 20},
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
            ],
        ),
    )
    connector.install(app)
    log.info("星使连接器已挂载：%s", endpoint)
