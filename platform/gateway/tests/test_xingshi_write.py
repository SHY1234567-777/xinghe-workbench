"""星使写操作（WriteOperation）与幂等存储的测试。

不启动完整 app，直接测：
  1. 写操作 mutate 逻辑正确（改状态、加待办，改的是 payload 副本）；
  2. 乐观锁：版本冲突重试一次后抛 Code.CONFLICT；
  3. 幂等存储：claim 新键返回 None，complete 后重复 claim 返回已存结果。
"""

from __future__ import annotations

import asyncio

import pytest

from app import store, xingshi
from xingshi_connector import Code, ConnectorError, Outcome, QueryRequest, WriteRequest


def _scope(sub="c246bb7f"):
    return {
        "sub": sub,
        "issuer": "https://issuer.test/realms/test",
        "name": "时老师",
        "role": "admin",
        "cloud_bound": False,
        "first_login_at": "2026-11-01",
    }


def _payload():
    return {
        "classes": [{"id": "1001", "name": "1011"}],
        "students": [
            {"id": "1001-s01", "name": "张三", "class_id": "1001", "current_status": 6},
        ],
        "tasks": [],
        "status_logs": [],
    }


def _write_req(args):
    return WriteRequest(scope=_scope(), arguments=args, idempotency_key="k1")


# ── 写操作 mutate 逻辑 ──────────────────────────────────────


def test_update_stage_mutates_payload():
    payload = _payload()
    r = xingshi._do_update_stage(payload, "c246bb7f", {"name": "张三", "stage": "二咨·父母支持"})
    assert r["student"] == "张三"
    assert r["from"] == "二咨·父母不支持"  # v2: 6
    assert r["to"] == "二咨·父母支持"
    assert payload["students"][0]["current_status"] == 4
    assert len(payload["status_logs"]) == 1
    assert payload["status_logs"][0]["to_status"] == 4


def test_update_stage_unknown_status():
    payload = _payload()
    with pytest.raises(ConnectorError) as ei:
        xingshi._do_update_stage(payload, "c246bb7f", {"name": "张三", "stage": "不存在"})
    assert ei.value.code == Code.INVALID_ARGUMENT


def test_update_consult3_multi_select():
    """三咨多选：已报星二 + 已报星三 可同时存，current_status 反算为 3。"""
    payload = _payload()
    r = xingshi._do_update_consult3(
        payload, "c246bb7f", {"name": "张三", "selections": ["已报星二", "已报星三"]}
    )
    assert r["student"] == "张三"
    assert payload["students"][0]["consult3_statuses"] == ["已报星二", "已报星三"]
    # 班级 1011 认不出级别 → class_star=0，both → 连报=2
    assert payload["students"][0]["current_status"] == 2
    assert payload["status_logs"][0]["dim"] == "stage"
    assert payload["status_logs"][0]["to_consult3"] == ["已报星二", "已报星三"]


def test_update_consult3_joint():
    """三咨「连报」→ current_status=2。"""
    payload = _payload()
    xingshi._do_update_consult3(payload, "c246bb7f", {"name": "张三", "selections": ["连报"]})
    assert payload["students"][0]["consult3_statuses"] == ["连报"]
    assert payload["students"][0]["current_status"] == 2


def test_update_consult3_rejects_bad_option():
    payload = _payload()
    with pytest.raises(ConnectorError) as ei:
        xingshi._do_update_consult3(payload, "c246bb7f", {"name": "张三", "selections": ["野鸡选项"]})
    assert ei.value.code == Code.INVALID_ARGUMENT


def test_create_task_mutates_payload():
    payload = _payload()
    r = xingshi._do_create_task(payload, "c246bb7f", {"text": "交材料", "date": "2026-12-20"})
    assert r["text"] == "交材料"
    assert len(payload["tasks"]) == 1
    assert payload["tasks"][0]["source"] == "xingshi"


def test_create_task_rejects_past_date():
    payload = _payload()
    with pytest.raises(ConnectorError) as ei:
        xingshi._do_create_task(payload, "c246bb7f", {"text": "x", "date": "2020-01-01"})
    assert ei.value.code == Code.INVALID_ARGUMENT


# ── 乐观锁 ──────────────────────────────────────────────────


def test_write_with_lock_conflict(monkeypatch):
    """两次 put 都返回 None（版本冲突）→ 抛 CONFLICT。"""
    payload = _payload()
    calls = {"n": 0}

    def fake_get(sub):
        return {"payload": payload, "owner_name": "时老师", "updated_at": "v1"}

    def fake_put(sub, p, expected):
        calls["n"] += 1
        return None  # 永远冲突

    monkeypatch.setattr(xingshi.store, "get_workbench", fake_get)
    monkeypatch.setattr(xingshi.store, "put_workbench_if_match", fake_put)

    with pytest.raises(ConnectorError) as ei:
        xingshi._write_with_lock("c246bb7f", lambda p: {"ok": True})
    assert ei.value.code == Code.CONFLICT
    assert calls["n"] == 2  # 重试一次


def test_write_with_lock_success(monkeypatch):
    payload = _payload()

    def fake_get(sub):
        return {"payload": payload, "owner_name": "时老师", "updated_at": "v1"}

    def fake_put(sub, p, expected):
        return "v2"

    monkeypatch.setattr(xingshi.store, "get_workbench", fake_get)
    monkeypatch.setattr(xingshi.store, "put_workbench_if_match", fake_put)

    r = xingshi._write_with_lock("c246bb7f", lambda p: {"done": True})
    assert r == {"done": True}


# ── 幂等存储 ────────────────────────────────────────────────


def test_idempotency_claim_then_complete(monkeypatch, tmp_path):
    """claim 新键返回 None，complete 后再 claim 返回已存结果。"""
    store_db = {"rows": {}}

    def fake_claim(key, fingerprint):
        if key in store_db["rows"]:
            return store_db["rows"][key]
        store_db["rows"][key] = {"fingerprint": fingerprint, "status": None, "body": None}
        return None

    def fake_complete(key, fingerprint, status, body):
        store_db["rows"][key] = {
            "fingerprint": fingerprint,
            "status": status,
            "body": body.decode("utf-8") if isinstance(body, bytes) else body,
        }

    monkeypatch.setattr(xingshi.store, "claim_idempotency", fake_claim)
    monkeypatch.setattr(xingshi.store, "complete_idempotency", fake_complete)

    idem = xingshi._DbIdempotency()

    # 第一次：新键
    out1 = asyncio.run(idem.claim("key1", "fp1"))
    assert out1 is None

    # complete
    asyncio.run(idem.complete("key1", Outcome("fp1", 200, b'{"ok":true}')))

    # 第二次：返回已存结果
    out2 = asyncio.run(idem.claim("key1", "fp1"))
    assert out2 is not None
    assert out2.status == 200
    assert out2.body == b'{"ok":true}'
