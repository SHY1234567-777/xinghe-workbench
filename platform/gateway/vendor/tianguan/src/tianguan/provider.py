"""读取天关（Keycloak）的 OIDC 配置和签名公钥，并做本地缓存。"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass

import httpx
import jwt

from .config import Settings
from .errors import TianguanUnavailable

log = logging.getLogger("tianguan")

# 遇到不认识的密钥编号（kid）时会重新拉取公钥。为防止有人用随机 kid 刷接口，两次拉取至少间隔这么久。
JWKS_MIN_REFRESH_INTERVAL = 30


@dataclass(frozen=True)
class ProviderMetadata:
    issuer: str
    authorization_endpoint: str
    token_endpoint: str
    jwks_uri: str
    end_session_endpoint: str


class Provider:
    def __init__(self, settings: Settings, http: httpx.AsyncClient, clock: Callable[[], float] = time.time):
        self._settings = settings
        self._http = http
        self._clock = clock
        self._metadata: ProviderMetadata | None = None
        self._keys: dict[str, jwt.PyJWK] = {}
        self._keys_fetched_at = 0.0
        self._lock = asyncio.Lock()

    async def metadata(self) -> ProviderMetadata:
        if self._metadata is not None:
            return self._metadata
        base = self._settings.issuer_internal_url or self._settings.issuer
        try:
            response = await self._http.get(f"{base}/.well-known/openid-configuration")
            response.raise_for_status()
            doc = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            log.warning("读取统一认证配置失败：%s", type(exc).__name__)
            raise TianguanUnavailable() from exc
        if doc.get("issuer", "").rstrip("/") != self._settings.issuer:
            raise TianguanUnavailable(
                f"统一认证返回的签发地址与配置不一致：配置为 {self._settings.issuer}，实际为 {doc.get('issuer')}。"
                "请检查 TIANGUAN_ISSUER。"
            )
        self._metadata = ProviderMetadata(
            issuer=self._settings.issuer,
            authorization_endpoint=doc["authorization_endpoint"],
            token_endpoint=doc["token_endpoint"],
            jwks_uri=doc["jwks_uri"],
            end_session_endpoint=doc.get("end_session_endpoint", ""),
        )
        return self._metadata

    async def signing_key(self, kid: str) -> jwt.PyJWK | None:
        """按 kid 取公钥。本地没有时重新拉取一次；仍然没有则返回 None。"""
        key = self._keys.get(kid)
        if key is not None:
            return key
        async with self._lock:
            key = self._keys.get(kid)
            if key is not None:
                return key
            recently_fetched = self._clock() - self._keys_fetched_at < JWKS_MIN_REFRESH_INTERVAL
            if self._keys and recently_fetched:
                return None
            await self._fetch_keys()
            return self._keys.get(kid)

    async def _fetch_keys(self) -> None:
        metadata = await self.metadata()
        try:
            response = await self._http.get(metadata.jwks_uri)
            response.raise_for_status()
            jwks = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            log.warning("读取统一认证公钥失败：%s", type(exc).__name__)
            if self._keys:
                # 有旧公钥就继续用旧的：已缓存密钥能验证的 Token 照常通过。
                self._keys_fetched_at = self._clock()
                return
            raise TianguanUnavailable() from exc
        keys: dict[str, jwt.PyJWK] = {}
        for item in jwks.get("keys", []):
            if item.get("use") not in (None, "sig") or "kid" not in item:
                continue
            try:
                keys[item["kid"]] = jwt.PyJWK(item)
            except jwt.PyJWTError:
                continue
        self._keys = keys
        self._keys_fetched_at = self._clock()
