"""Token 校验。签名校验交给 PyJWT，这里只负责组织校验项和解释结果。"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

import jwt

from .config import Settings
from .errors import DelegationNotAllowed, SystemAccessDenied, Unauthenticated
from .principal import Principal
from .provider import Provider

DELEGATED_WRITE_SCOPE = "delegated:write"
"""写入委派令牌 scope 里的声明（设计规范 v4.41 第 12.2 节）。"""

# 只接受非对称签名算法。none 和 HS* 一律拒绝。
ALLOWED_ALGORITHMS = ("RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384")
PRINCIPAL_TYPES = {"user": "USER", "service": "SERVICE"}
PERSON_TYPES = {"full_time": "FULL_TIME", "part_time": "PART_TIME", "external": "EXTERNAL"}


class TokenVerifier:
    def __init__(self, settings: Settings, provider: Provider):
        self._settings = settings
        self._provider = provider

    async def verify_access_token(
        self,
        token: str,
        *,
        check_access: bool = True,
        allow_delegated: bool | Iterable[str] = False,
    ) -> Principal:
        """校验 Access Token，返回主体。

        依次校验：签名、签发方、受众、有效期、主体类型、系统准入、代办。
        任何一项不通过都抛出异常，不会返回"部分可信"的结果。

        带 act 的令牌是别的系统代用户拿的（设计规范第 12.2 节），默认拒绝（DelegationNotAllowed）。
        allow_delegated=True 接受任何代办方；给一组系统代码则只接受这些代办方。
        """
        claims = await self._decode(token, audience=self._settings.client_id)

        raw_type = claims.get("principal_type")
        principal_type = PRINCIPAL_TYPES.get(raw_type) if isinstance(raw_type, str) else None
        if principal_type is None:
            raise Unauthenticated("凭证缺少有效的主体类型。")

        if check_access:
            access = claims.get("system_access")
            roles = access if isinstance(access, list) else []
            if self._settings.required_role not in roles:
                raise SystemAccessDenied()

        actor = _actor(claims)
        if actor is not None and not _delegation_allowed(actor, allow_delegated):
            raise DelegationNotAllowed()

        scope = claims.get("scope")
        write = actor is not None and isinstance(scope, str) and DELEGATED_WRITE_SCOPE in scope.split()
        person_type = claims.get("person_type")
        return Principal(
            issuer=claims["iss"],
            subject=claims["sub"],
            principal_type=principal_type,
            person_type=PERSON_TYPES.get(person_type) if isinstance(person_type, str) else None,
            name=claims.get("name"),
            client_id=claims.get("azp"),
            expires_at=int(claims["exp"]),
            actor=actor,
            delegated_write=write,
        )

    async def verify_id_token(self, token: str, *, nonce: str) -> dict[str, Any]:
        claims = await self._decode(token, audience=self._settings.client_id)
        if claims.get("nonce") != nonce:
            raise Unauthenticated("登录校验失败（nonce 不匹配）。")
        azp = claims.get("azp")
        if azp is not None and azp != self._settings.client_id:
            raise Unauthenticated("登录校验失败（azp 不匹配）。")
        return claims

    async def _decode(self, token: str, *, audience: str) -> dict[str, Any]:
        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError as exc:
            raise Unauthenticated("凭证格式不正确。") from exc

        algorithm = header.get("alg")
        kid = header.get("kid")
        if algorithm not in ALLOWED_ALGORITHMS or not isinstance(kid, str):
            raise Unauthenticated("凭证使用了不被接受的签名方式。")

        key = await self._provider.signing_key(kid)
        if key is None:
            raise Unauthenticated("凭证的签名密钥未知。")

        try:
            return jwt.decode(
                token,
                key=key.key,
                algorithms=[algorithm],
                audience=audience,
                issuer=self._settings.issuer,
                leeway=self._settings.clock_skew,
                options={"require": ["exp", "iat", "iss", "sub", "aud"]},
            )
        except jwt.ExpiredSignatureError as exc:
            raise Unauthenticated("凭证已过期。") from exc
        except jwt.PyJWTError as exc:
            raise Unauthenticated("凭证无效。") from exc


def _actor(claims: dict[str, Any]) -> str | None:
    """令牌里的代办方（act.sub）。没有 act 时为 None；act 不完整时整张令牌不可信。"""
    if "act" not in claims:
        return None
    act = claims["act"]
    sub = act.get("sub") if isinstance(act, dict) else None
    if not isinstance(sub, str) or not sub:
        raise Unauthenticated("凭证的代办方信息不完整。")
    return sub


def _delegation_allowed(actor: str, allow: bool | Iterable[str]) -> bool:
    if isinstance(allow, bool):
        return allow
    return actor in set(allow)
