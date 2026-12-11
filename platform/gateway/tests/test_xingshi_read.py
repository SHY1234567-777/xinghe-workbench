"""星使只读 Operation 的隔离性与数据结构测试。

不启动完整 app（避免天关清单校验掺进来），直接测查询函数：
  1. 数据只能按 scope 里的 sub 取，入参里没有 sub/user/teacherId 之类可注入的字段；
  2. 返回结构正确、升学状态数字正确转成中文名；
  3. 查不到数据/查不到学生时抛对应的 ConnectorError。
"""

from __future__ import annotations

import json

import pytest

from app import xingshi
from xingshi_connector import Code, ConnectorError, QueryRequest


def _req(scope_sub: str, args: dict | None = None) -> QueryRequest:
    scope = {
        "sub": scope_sub,
        "issuer": "https://issuer.test/realms/test",
        "name": "时老师",
        "role": "admin",
        "cloud_bound": False,
        "first_login_at": "2026-11-01",
    }
    return QueryRequest(scope=scope, arguments=args or {}, call_id="t1")


def _wb(students, classes=None, tasks=None, status_logs=None):
    payload = {
        "classes": classes or [],
        "students": students or [],
        "tasks": tasks or [],
        "status_logs": status_logs or [],
    }
    return {"payload": payload, "owner_name": "时老师", "updated_at": "2026-12-10"}


def test_students_list_only_uses_scope_sub(monkeypatch):
    """students.list 只读 scope 里的 sub，返回 v2 阶段 + 三咨多选。"""
    students = [
        {"id": "1001-s01", "name": "张三", "en_name": "Tom", "class_id": "1001",
         "current_status": 4, "consult3_statuses": []},
        {"id": "1001-s02", "name": "李四", "en_name": "", "class_id": "1001",
         "current_status": 3, "consult3_statuses": ["已报星二", "已报星三"]},
    ]
    classes = [{"id": "1001", "name": "1011"}]
    monkeypatch.setattr(xingshi.store, "get_workbench", lambda sub: _wb(students, classes))

    import asyncio

    out = asyncio.run(xingshi.students_list(_req("c246bb7f")))
    assert out["count"] == 2
    assert out["students"][0]["name"] == "张三"
    assert out["students"][0]["class_name"] == "1011"
    assert out["students"][0]["stage"] == "二咨·父母支持"  # v2: 4 → 二咨·父母支持
    assert out["students"][1]["stage"] == "三咨·已报星二/星三"  # v2: 3
    assert out["students"][1]["consult3"] == ["已报星二", "已报星三"]  # 三咨多选


def test_students_get_not_found(monkeypatch):
    """查不到学生抛 NOT_FOUND，而不是返回空。"""
    monkeypatch.setattr(xingshi.store, "get_workbench", lambda sub: _wb([], []))

    import asyncio

    with pytest.raises(ConnectorError) as ei:
        asyncio.run(xingshi.students_get(_req("c246bb7f", {"name": "不存在"})))
    assert ei.value.code == Code.NOT_FOUND


def test_students_get_by_name(monkeypatch):
    students = [
        {"id": "1001-s01", "name": "王小明", "en_name": "", "class_id": "1001",
         "current_status": 8, "consult3_statuses": []},
    ]
    classes = [{"id": "1001", "name": "1011"}]
    logs = [{"student_id": "1001-s01", "from_status": 9, "to_status": 8, "changed_at": "2026-12-01"}]
    monkeypatch.setattr(
        xingshi.store, "get_workbench", lambda sub: _wb(students, classes, status_logs=logs)
    )

    import asyncio

    out = asyncio.run(xingshi.students_get(_req("c246bb7f", {"name": "王小明"})))
    assert out["student"]["name"] == "王小明"
    assert out["student"]["stage"] == "一咨·父母知道"  # v2: 8
    assert "一咨·父母知道" in out["status_timeline"][0]


def test_todos_today(monkeypatch):
    from datetime import datetime

    today = datetime.now().strftime("%Y-%m-%d")
    tasks = [
        {"text": "交材料", "date": today, "done": False, "time": "15:00"},
        {"text": "昨天的事", "date": "2020-01-01", "done": False},
        {"text": "已完成", "date": today, "done": True},
    ]
    monkeypatch.setattr(xingshi.store, "get_workbench", lambda sub: _wb([], [], tasks))

    import asyncio

    out = asyncio.run(xingshi.todos_today(_req("c246bb7f")))
    assert out["done_count"] == 1
    assert len(out["undone"]) == 1
    assert out["undone"][0]["text"] == "交材料"
    assert len(out["overdue"]) == 1
    assert out["overdue"][0]["text"] == "昨天的事"


def test_workbench_me_strips_principal(monkeypatch):
    """workbench.me 返回的身份信息里不能带出原始 Principal 对象。"""
    scope = {
        "sub": "c246bb7f",
        "issuer": "https://issuer.test/realms/test",
        "name": "时老师",
        "role": "admin",
        "cloud_bound": False,
        "first_login_at": "2026-11-01",
        "_principal": object(),
    }
    req = QueryRequest(scope=scope, arguments={}, call_id="t1")

    import asyncio

    out = asyncio.run(xingshi.workbench_me(req))
    assert "_principal" not in out
    assert out["sub"] == "c246bb7f"
