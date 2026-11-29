"""一致性测试（一）：Token 校验。对应设计规范第 10.6 节。"""

from __future__ import annotations

import base64
import json

import jwt
from conftest import ISSUER, Harness
from cryptography.hazmat.primitives.asymmetric import rsa


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def test_valid_token_passes(harness: Harness) -> None:
    response = await harness.browser.get("/api/me", headers=bearer(harness.idp.access_token()))
    assert response.status_code == 200
    body = response.json()
    assert body["subject"] == "alice"
    assert body["issuer"] == ISSUER
    assert body["principal_type"] == "USER"
    assert body["person_type"] == "FULL_TIME"
    assert body["name"] == "沈知远"


async def test_audience_as_list_passes(harness: Harness) -> None:
    token = harness.idp.access_token(aud=["crm"], azp="crm", system_access=["system:crm"])
    assert (await harness.browser.get("/api/me", headers=bearer(token))).status_code == 200


async def test_tampered_signature_rejected(harness: Harness) -> None:
    head, payload, signature = harness.idp.access_token().split(".")
    claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    claims["sub"] = "mallory"
    forged = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=").decode()
    response = await harness.browser.get("/api/me", headers=bearer(f"{head}.{forged}.{signature}"))
    assert response.status_code == 401
    assert response.json()["error"] == "UNAUTHENTICATED"


async def test_token_signed_by_other_key_rejected(harness: Harness) -> None:
    attacker = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    claims = jwt.decode(harness.idp.access_token(), options={"verify_signature": False})
    token = harness.idp.sign(claims, kid="k1", key=attacker)
    assert (await harness.browser.get("/api/me", headers=bearer(token))).status_code == 401


async def test_wrong_issuer_rejected(harness: Harness) -> None:
    token = harness.idp.access_token(iss="https://evil.test/realms/t")
    assert (await harness.browser.get("/api/me", headers=bearer(token))).status_code == 401


async def test_wrong_audience_rejected(harness: Harness) -> None:
    """系统 A 的 Token 不能拿来访问系统 B。"""
    harness.idp.users["alice"]["roles"] = ["system:crm", "system:erp"]
    token = harness.idp.access_token(aud="erp")
    assert (await harness.browser.get("/api/me", headers=bearer(token))).status_code == 401


async def test_expired_token_rejected(harness: Harness) -> None:
    token = harness.idp.access_token(exp_in=-120)
    assert (await harness.browser.get("/api/me", headers=bearer(token))).status_code == 401


async def test_alg_none_rejected(harness: Harness) -> None:
    claims = jwt.decode(harness.idp.access_token(), options={"verify_signature": False})
    token = jwt.encode(claims, key=None, algorithm="none", headers={"kid": "k1"})
    assert (await harness.browser.get("/api/me", headers=bearer(token))).status_code == 401


async def test_hmac_with_public_key_rejected(harness: Harness) -> None:
    """拒绝对称算法，防止有人拿公钥当 HMAC 密钥伪造签名。"""
    claims = jwt.decode(harness.idp.access_token(), options={"verify_signature": False})
    token = jwt.encode(claims, key="x" * 32, algorithm="HS256", headers={"kid": "k1"})
    assert (await harness.browser.get("/api/me", headers=bearer(token))).status_code == 401


async def test_unknown_kid_refreshes_jwks_once(harness: Harness) -> None:
    idp = harness.idp
    assert (await harness.browser.get("/api/me", headers=bearer(idp.access_token()))).status_code == 200
    assert idp.jwks_fetches == 1

    # 天关轮换了密钥：新密钥已发布，SDK 本地还没有 → 重新拉取一次后通过。
    idp.keys["k2"] = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    idp.published.append("k2")
    claims = jwt.decode(idp.access_token(), options={"verify_signature": False})
    harness.clock.advance(60)
    claims.update(iat=int(harness.clock()), exp=int(harness.clock()) + 300)
    assert (
        await harness.browser.get("/api/me", headers=bearer(idp.sign(claims, kid="k2")))
    ).status_code == 200
    assert idp.jwks_fetches == 2

    # 完全未知的 kid：拉取后仍然没有 → 拒绝。短时间内再来也不会反复拉取。
    idp.keys["ghost"] = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    harness.clock.advance(60)
    claims.update(iat=int(harness.clock()), exp=int(harness.clock()) + 300)
    ghost = idp.sign(claims, kid="ghost")
    assert (await harness.browser.get("/api/me", headers=bearer(ghost))).status_code == 401
    assert (await harness.browser.get("/api/me", headers=bearer(ghost))).status_code == 401
    assert idp.jwks_fetches == 3


async def test_missing_principal_type_rejected(harness: Harness) -> None:
    token = harness.idp.access_token(principal_type=None)
    assert (await harness.browser.get("/api/me", headers=bearer(token))).status_code == 401


async def test_invalid_principal_type_rejected(harness: Harness) -> None:
    token = harness.idp.access_token(principal_type="robot")
    assert (await harness.browser.get("/api/me", headers=bearer(token))).status_code == 401


async def test_without_system_access_denied(harness: Harness) -> None:
    token = harness.idp.access_token(system_access=[])
    response = await harness.browser.get("/api/me", headers=bearer(token))
    assert response.status_code == 403
    assert response.json()["error"] == "SYSTEM_ACCESS_DENIED"


async def test_other_system_access_does_not_count(harness: Harness) -> None:
    token = harness.idp.access_token(system_access=["system:erp", "system:crm-admin"])
    assert (await harness.browser.get("/api/me", headers=bearer(token))).status_code == 403


async def test_principal_type_restriction(harness: Harness) -> None:
    user_token = harness.idp.access_token()
    assert (await harness.browser.get("/api/internal", headers=bearer(user_token))).status_code == 401
    service_token = harness.idp.access_token(
        sub="service-account-erp",
        azp="erp",
        principal_type="service",
        system_access=["system:crm"],
        person_type=None,
    )
    response = await harness.browser.get("/api/internal", headers=bearer(service_token))
    assert response.status_code == 200
    assert response.json() == {"caller": "erp"}


async def test_cached_key_still_verifies_when_provider_down(harness: Harness) -> None:
    """接口模式：公钥已缓存时，天关连不上也能校验未过期的 Token。"""
    token = harness.idp.access_token()
    assert (await harness.browser.get("/api/me", headers=bearer(token))).status_code == 200
    harness.idp.down = True
    assert (await harness.browser.get("/api/me", headers=bearer(token))).status_code == 200


async def test_unavailable_when_keys_cannot_be_fetched(harness: Harness) -> None:
    token = harness.idp.access_token()
    harness.idp.down = True
    response = await harness.browser.get("/api/me", headers=bearer(token))
    assert response.status_code == 503
    assert response.json()["error"] == "TIANGUAN_UNAVAILABLE"


# ── 代用户访问（设计规范第 12.2 节）：带 act 的令牌默认拒绝 ──────────

ASSISTANT = {"sub": "ai-assistant"}


async def test_delegated_token_rejected_by_default(harness: Harness) -> None:
    token = harness.idp.access_token(act=ASSISTANT)
    response = await harness.browser.get("/api/me", headers=bearer(token))
    assert response.status_code == 403
    assert response.json()["error"] == "DELEGATION_NOT_ALLOWED"


async def test_delegated_token_accepted_where_allowed(harness: Harness) -> None:
    token = harness.idp.access_token(act=ASSISTANT)
    response = await harness.browser.get("/api/delegated", headers=bearer(token))
    assert response.status_code == 200
    assert response.json() == {"subject": "alice", "actor": "ai-assistant"}
    plain = await harness.browser.get("/api/delegated", headers=bearer(harness.idp.access_token()))
    assert plain.status_code == 200
    assert not plain.json()["actor"]


async def test_delegated_token_from_unlisted_actor_rejected(harness: Harness) -> None:
    other = harness.idp.access_token(act={"sub": "other"})
    response = await harness.browser.get("/api/delegated/assistant-only", headers=bearer(other))
    assert response.status_code == 403
    assert response.json()["error"] == "DELEGATION_NOT_ALLOWED"
    token = harness.idp.access_token(act=ASSISTANT)
    ok = await harness.browser.get("/api/delegated/assistant-only", headers=bearer(token))
    assert ok.status_code == 200


async def test_malformed_act_rejected(harness: Harness) -> None:
    for act in ("ai-assistant", {}, {"sub": ""}, {"sub": 1}):
        token = harness.idp.access_token(act=act)
        response = await harness.browser.get("/api/delegated", headers=bearer(token))
        assert response.status_code == 401, act
        assert response.json()["error"] == "UNAUTHENTICATED"


async def test_delegated_token_still_needs_system_access(harness: Harness) -> None:
    token = harness.idp.access_token(act=ASSISTANT, system_access=[])
    response = await harness.browser.get("/api/delegated", headers=bearer(token))
    assert response.status_code == 403
    assert response.json()["error"] == "SYSTEM_ACCESS_DENIED"
