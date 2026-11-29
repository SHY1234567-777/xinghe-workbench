"""CoreClient：按数据权限查人员、办理账号和准入；门籍的拒绝怎么变成异常。"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from conftest import Harness

from tianguan import CoreRejected


async def test_data_scope_calls(harness: Harness) -> None:
    calls: list[httpx.Request] = []

    def core(request: httpx.Request) -> httpx.Response | None:
        calls.append(request)
        path, method = request.url.path, request.method
        if path == "/api/v1/system":
            return httpx.Response(
                200, json={"system_code": "crm", "name": "客户管理", "scopes": ["basic", "email"]}
            )
        if path == "/api/v1/directory/persons" and method == "GET":
            cursor = request.url.params.get("cursor", "")
            if not cursor:
                return httpx.Response(
                    200, json={"persons": [{"sub": "s1", "name": "丙"}], "next_cursor": "s1"}
                )
            return httpx.Response(200, json={"persons": [{"sub": "s2", "name": "丁"}], "next_cursor": None})
        if path == "/api/v1/directory/persons" and method == "POST":
            return httpx.Response(
                403, json={"error": "SCOPE_NOT_GRANTED", "message": "本系统没有这项数据权限"}
            )
        if path == "/api/v1/directory/persons/s1/suspend":
            return httpx.Response(409, json={"error": "NOT_ALLOWED", "message": "持有管理角色的人不能停用"})
        if path == "/api/v1/password-resets":
            if json.loads(request.content)["login"] == "again":
                return httpx.Response(429, json={"error": "RECENTLY_SENT", "message": "重置链接刚刚发出"})
            return httpx.Response(200, json={"sent_to": "l***@x.test", "expires_in": 600, "blocked": False})
        if path == "/api/v1/directory/persons/s1/access/crm":
            return httpx.Response(
                200, json={"sub": "s1", "system_code": "crm", "effective": method == "POST"}
            )
        return None

    harness.idp.core_hook = core
    core_client = harness.auth.core

    assert (await core_client.get_system())["scopes"] == ["basic", "email"]
    names = [p["name"] async for p in core_client.iter_persons(everyone=True)]
    assert names == ["丙", "丁"]
    assert calls[-1].url.params["everyone"] == "true" and calls[-1].url.params["cursor"] == "s1"

    with pytest.raises(CoreRejected) as denied:
        await core_client.create_person("新人", "xinren")
    assert denied.value.code == "SCOPE_NOT_GRANTED" and denied.value.status_code == 403
    body: dict[str, Any] = json.loads(calls[-1].content)
    assert body["login_name"] == "xinren" and body["person_type"] == "FULL_TIME"

    with pytest.raises(CoreRejected) as blocked:
        await core_client.suspend_person("s1", "离职")
    assert blocked.value.code == "NOT_ALLOWED" and "管理角色" in blocked.value.message

    assert (await core_client.grant_access("s1", "crm", "入职"))["effective"] is True
    assert (await core_client.revoke_access("s1", "crm", "调岗"))["effective"] is False
    assert calls[-1].method == "DELETE" and calls[-1].url.params["reason"] == "调岗"
    assert all(c.headers["authorization"].startswith("Bearer ") for c in calls)

    reset = await core_client.request_password_reset("luoheng", "203.0.113.9")
    assert reset == {"sent_to": "l***@x.test", "expires_in": 600, "blocked": False}
    assert json.loads(calls[-1].content) == {"login": "luoheng", "client_ip": "203.0.113.9"}
    with pytest.raises(CoreRejected) as again:
        await core_client.request_password_reset("again")
    assert again.value.code == "RECENTLY_SENT" and again.value.status_code == 429

    with pytest.raises(CoreRejected) as missing:
        await core_client.get_engagements("nobody")
    assert missing.value.status_code == 404


async def test_lookup_and_changes(harness: Harness) -> None:
    calls: list[httpx.Request] = []

    def core(request: httpx.Request) -> httpx.Response | None:
        calls.append(request)
        if request.url.path == "/api/v1/directory/persons:lookup":
            phones = json.loads(request.content)["phones"]
            results = [{"phone": p, "person": None, "ambiguous": False} for p in phones]
            results[0]["person"] = {"sub": "s1", "name": "丙"}
            return httpx.Response(200, json={"results": results})
        if request.url.path == "/api/v1/directory/changes":
            if request.url.params.get("cursor"):
                return httpx.Response(200, json={"changes": [], "next_cursor": "c1", "has_more": False})
            changes = [{"sub": "s1", "name": "丙", "access": True}, {"sub": "s2", "access": False}]
            return httpx.Response(200, json={"changes": changes, "next_cursor": "c1", "has_more": False})
        return None

    harness.idp.core_hook = core
    core_client = harness.auth.core
    results = await core_client.lookup_persons(["13800000003", "13900000000"])
    assert [r["person"] and r["person"]["sub"] for r in results] == ["s1", None]
    page = await core_client.list_changes()
    assert [c["access"] for c in page["changes"]] == [True, False] and "cursor" not in calls[-1].url.params
    again = await core_client.list_changes(page["next_cursor"], limit=50)
    assert again["changes"] == [] and calls[-1].url.params["cursor"] == "c1"
    assert calls[-1].url.params["limit"] == "50"
