"""星使新增工具（学生档案详情 / 排课 / 班级规划 / 周自评）的测试。

不启动完整 app，直接测各工具的查询/写入逻辑：
  - student.detail / schedule.get / plan.get 只读结构正确
  - weekly.add / schedule.set / plan.add / plan.toggle 写入改的是 payload 副本
  - 参数对齐：星使 schema 只能传标量/数组，字符串数组里的 JSON 能正确解析
"""

from __future__ import annotations

import asyncio

import pytest

from app import xingshi
from xingshi_connector import Code, ConnectorError, QueryRequest


def _q(args=None) -> QueryRequest:
    return QueryRequest(
        scope={
            "sub": "c246bb7f",
            "issuer": "https://issuer.test/realms/test",
            "name": "时老师", "role": "admin", "cloud_bound": False,
            "first_login_at": "2026-11-01",
        },
        arguments=args or {}, call_id="t1",
    )


def _payload():
    return {
        "classes": [{"id": "1001", "name": "1011", "level": "star1",
                     "schedule": [{"days": [6, 7], "time": "19:00", "duration": 120}],
                     "plan": [{"id": "it1", "kind": "todo", "name": "发通知", "start": "2026-12-20", "done": False}]}],
        "students": [{"id": "1001-s01", "name": "张三", "class_id": "1001",
                      "current_status": 4, "consult3_statuses": []}],
        "profiles": {"1001-s01": {"school": "某大学", "phone": "test-phone", "mental_health": "隐私"}},
        "weeklies": [{"id": "w1", "student_id": "1001-s01", "week_no": 1, "date": "2026-12-01",
                      "fields": {"harvest": "学了泛听", "score": "8分"}}],
        "showAudios": [{"student_id": "1001-s01", "date": "2026-12-02", "text": "录音转写内容", "source": "paste"}],
        "tasks": [], "status_logs": [],
    }


# ── 只读 ─────────────────────────────────────────────────────


def test_student_detail(monkeypatch):
    monkeypatch.setattr(xingshi.store, "get_workbench", lambda sub: {"payload": _payload(), "updated_at": "v1"})
    out = asyncio.run(xingshi.student_detail(_q({"name": "张三"})))
    assert out["student"]["name"] == "张三"
    assert out["profile"].get("school") == "某大学"
    assert "phone" not in out["profile"] and "mental_health" not in out["profile"]  # 隐私脱敏
    assert out["weeklies"][0]["fields"]["本周课堂收获"] == "学了泛听"  # 中文标签
    assert out["audio_count"] == 1
    assert out["audios"][0]["text"] == "录音转写内容"


def test_schedule_get(monkeypatch):
    p = _payload()
    monkeypatch.setattr(xingshi.store, "get_workbench", lambda sub: {"payload": p, "updated_at": "v1"})
    out = asyncio.run(xingshi.schedule_get(_q({"name": "1011"})))
    assert out["class"]["name"] == "1011"
    assert out["schedule"][0]["days"] == [6, 7]
    assert out["schedule"][0]["time"] == "19:00"


def test_schedule_get_old_format(monkeypatch):
    """老数据是单对象 schedule，要能包成数组。"""
    p = _payload()
    p["classes"][0]["schedule"] = {"days": [2], "time": "15:00", "duration": 90}
    monkeypatch.setattr(xingshi.store, "get_workbench", lambda sub: {"payload": p, "updated_at": "v1"})
    out = asyncio.run(xingshi.schedule_get(_q({"name": "1011"})))
    assert len(out["schedule"]) == 1
    assert out["schedule"][0]["days"] == [2]


def test_plan_get(monkeypatch):
    monkeypatch.setattr(xingshi.store, "get_workbench", lambda sub: {"payload": _payload(), "updated_at": "v1"})
    out = asyncio.run(xingshi.plan_get(_q({"name": "1011"})))
    assert out["class"]["name"] == "1011"
    assert out["plan"][0]["name"] == "发通知"


# ── 写入 ─────────────────────────────────────────────────────


def test_weekly_add_parses_label_equals_value():
    p = _payload()
    r = xingshi._do_add_weekly(p, "c246bb7f", {"name": "张三", "fields": ["本周课堂收获=练了口语", "努力打分=9分"]})
    assert r["student"] == "张三"
    assert r["week"] == 2  # 原来 1 周，新增第 2 周
    added = p["weeklies"][-1]
    assert added["fields"]["harvest"] == "练了口语"
    assert added["fields"]["score"] == "9分"


def test_weekly_add_parses_json_string():
    p = _payload()
    xingshi._do_add_weekly(p, "c246bb7f", {"name": "张三", "fields": ['{"harvest":"JSON方式"}']})
    assert p["weeklies"][-1]["fields"]["harvest"] == "JSON方式"


def test_weekly_add_rejects_empty():
    p = _payload()
    with pytest.raises(ConnectorError) as ei:
        xingshi._do_add_weekly(p, "c246bb7f", {"name": "张三", "fields": ["乱七八糟没等号"]})
    assert ei.value.code == Code.INVALID_ARGUMENT


def test_schedule_set_replaces_rules():
    p = _payload()
    rules = ['{"days":[6,7],"time":"20:00","duration":150}']
    r = xingshi._do_set_schedule(p, "c246bb7f", {"name": "1011", "rules": rules})
    assert r["class"] == "1011"
    assert p["classes"][0]["schedule"] == [{"days": [6, 7], "time": "20:00", "duration": 150}]


def test_schedule_set_rejects_bad_time():
    p = _payload()
    with pytest.raises(ConnectorError) as ei:
        xingshi._do_set_schedule(p, "c246bb7f", {"name": "1011", "rules": ['{"days":[6],"time":"下午","duration":120}']})
    assert ei.value.code == Code.INVALID_ARGUMENT


def test_plan_add_and_toggle():
    p = _payload()
    r = xingshi._do_plan_add(p, "c246bb7f", {"class_name": "1011", "name": "周三模考", "kind": "todo", "start": "2026-12-23"})
    assert r["class"] == "1011"
    assert len(p["classes"][0]["plan"]) == 2
    # toggle 完成
    t = xingshi._do_plan_toggle(p, "c246bb7f", {"class_name": "1011", "plan_name": "周三模考"})
    assert t["done"] is True
    assert p["classes"][0]["plan"][-1]["done"] is True
    # 再 toggle 一次翻转
    t2 = xingshi._do_plan_toggle(p, "c246bb7f", {"class_name": "1011", "plan_name": "周三模考"})
    assert t2["done"] is False


def test_plan_toggle_not_found():
    p = _payload()
    with pytest.raises(ConnectorError) as ei:
        xingshi._do_plan_toggle(p, "c246bb7f", {"class_name": "1011", "plan_name": "不存在的"})
    assert ei.value.code == Code.NOT_FOUND
