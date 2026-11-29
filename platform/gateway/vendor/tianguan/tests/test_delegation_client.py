"""发起委派（设计规范第 12.2 节）：代某人向别的系统换令牌，按（此人, 目标系统）缓存到过期前 30 秒。"""

from __future__ import annotations

import jwt
import pytest
from conftest import Harness

from tianguan import DelegationRefused, TianguanUnavailable


def claims(token: str) -> dict:
    return jwt.decode(token, options={"verify_signature": False})


async def test_token_is_cached_per_person_and_target(harness: Harness) -> None:
    delegation = harness.auth.delegation
    first = await delegation.token("alice-sub", "edu")
    assert claims(first)["sub"] == "alice-sub@edu" and claims(first)["act"] == {"sub": "crm"}
    assert await delegation.token("alice-sub", "edu") == first
    assert harness.idp.delegations_issued == 1
    await delegation.token("bob-sub", "edu")
    await delegation.token("alice-sub", "hr")
    assert harness.idp.delegations_issued == 3

    harness.clock.advance(271)  # 过期前 30 秒内换新的
    assert await delegation.token("alice-sub", "edu") != first
    assert harness.idp.delegations_issued == 4


async def test_forget_after_target_says_401(harness: Harness) -> None:
    delegation = harness.auth.delegation
    first = await delegation.token("alice-sub", "edu")
    harness.clock.advance(1)
    delegation.forget("alice-sub", "edu")
    assert await delegation.token("alice-sub", "edu") != first


async def test_refusal_code_is_passed_through(harness: Harness) -> None:
    harness.idp.delegation_refusals[("crm", "carol-sub", "edu")] = "DELEGATION_NO_TARGET_ACCESS"
    with pytest.raises(DelegationRefused) as refused:
        await harness.auth.delegation.token("carol-sub", "edu")
    assert refused.value.code == "DELEGATION_NO_TARGET_ACCESS" and refused.value.status_code == 403


async def test_refusal_drops_the_cached_token(harness: Harness) -> None:
    delegation = harness.auth.delegation
    await delegation.token("alice-sub", "edu")
    harness.clock.advance(280)
    harness.idp.delegation_refusals[("crm", "alice-sub", "edu")] = "ACCOUNT_DISABLED"
    with pytest.raises(DelegationRefused):
        await delegation.token("alice-sub", "edu")
    del harness.idp.delegation_refusals[("crm", "alice-sub", "edu")]
    harness.idp.down = True
    with pytest.raises(TianguanUnavailable):  # 没有留下旧令牌可用
        await delegation.token("alice-sub", "edu")


async def test_unavailable_when_idp_down(harness: Harness) -> None:
    await harness.auth.provider.metadata()
    harness.idp.failing = True
    with pytest.raises(TianguanUnavailable):
        await harness.auth.delegation.token("alice-sub", "edu")


async def test_learner_person_type(harness: Harness) -> None:
    from tianguan import Principal  # noqa: F401  导出不变

    harness.idp.users["dave"] = {
        "roles": ["system:crm"],
        "enabled": True,
        "name": "学员",
        "person_type": "learner",
    }
    token = harness.idp.access_token("dave")
    response = await harness.browser.get("/api/me", headers={"Authorization": f"Bearer {token}"})
    assert response.json()["person_type"] == "LEARNER"
