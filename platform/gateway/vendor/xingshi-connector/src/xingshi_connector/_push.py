"""Send reminders to a person's own WeChat assistant through 星使.

A connector whose approved manifest declares push sends to the person's subject in this
system, the same (issuer, subject) subject its connector receives. It authenticates with its
own 天关 service token: pass 过所's ``auth.service`` to ``PushClient.for_connector``, nothing
else to configure. A push app without 天关 sends to the push code the person handed over,
with the push key an administrator gave it.
"""

from __future__ import annotations

import json
import os
import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol
from urllib.parse import quote, urlsplit

import httpx

DEFAULT_BASE_URL = "https://ai-assistant.xinghexingsui.com"
SCOPE = "assistant-push"
"""The 天关 scope a connector's service account requests to push."""
MAX_TEXT = 1000
_KEY_PREFIX = "xsp_"
_MAX_RESPONSE = 64 << 10
_IDEMPOTENCY_KEY = re.compile(r"[\x21-\x7e]{1,128}")
_RETRYABLE = frozenset({429}) | frozenset(range(500, 600))


class TokenSource(Protocol):
    """This system's own 天关 service tokens. 过所's ``auth.service`` (ServiceClient) is one."""

    async def token(self, scope: str) -> str: ...


@dataclass(frozen=True)
class Receipt:
    """The state of a reminder: queued, sending, sent, failed or dropped."""

    id: str
    state: str
    created_at: datetime
    error_code: str = ""
    finished_at: datetime | None = None
    duplicate: bool = False
    """True when the idempotency key had already been used; this is the first reminder's receipt."""


class PushError(Exception):
    """A refusal from 星使. A 409 cannot be delivered now: do not retry it."""

    def __init__(self, status: int, code: str, message: str, retry_after: int = 0):
        self.status = status
        self.code = code
        self.message = message
        self.retry_after = retry_after
        super().__init__(f"{status} {code}: {message}")

    @property
    def retryable(self) -> bool:
        """Send again later with the same idempotency key: after retry_after seconds for 429."""
        return self.status in _RETRYABLE


def _text(value: str) -> str:
    text = value.strip() if isinstance(value, str) else ""
    if (
        not text
        or len(text) > MAX_TEXT
        or any(c not in "\n\t" and unicodedata.category(c) == "Cc" for c in text)
    ):
        raise ValueError(f"text 不能为空，最多 {MAX_TEXT} 字，不能有控制字符")
    return text


def _receipt(data: Any, duplicate: bool) -> Receipt:
    if not isinstance(data, dict) or not isinstance(data.get("id"), str) or not data["id"]:
        raise ValueError
    finished = data.get("finished_at")
    return Receipt(
        id=data["id"],
        state=str(data["state"]),
        created_at=datetime.fromisoformat(data["created_at"]),
        error_code=str(data.get("error_code") or ""),
        finished_at=datetime.fromisoformat(finished) if finished else None,
        duplicate=duplicate,
    )


class PushClient:
    """An async client for POST /api/push/v1/messages.

    Connectors pass ``tokens`` (过所's ``auth.service``) and send by ``subject``. Push apps
    without 天关 pass ``key`` (keep it in secret configuration) and send by ``to``.
    """

    def __init__(
        self,
        key: str = "",
        base_url: str = DEFAULT_BASE_URL,
        *,
        tokens: TokenSource | None = None,
        allow_http: bool = False,
        http: httpx.AsyncClient | None = None,
        timeout: float = 10.0,
    ):
        parts = urlsplit(base_url or DEFAULT_BASE_URL)
        if (
            not parts.hostname
            or parts.username is not None
            or parts.query
            or parts.fragment
            or parts.scheme not in ({"https", "http"} if allow_http else {"https"})
        ):
            raise ValueError("星使地址必须是无用户凭据的 https 地址")
        if tokens is not None and key:
            raise ValueError("tokens 和 key 只填一个：连接器用 tokens，推送应用用 key")
        if tokens is None and (
            not isinstance(key, str)
            or not key.startswith(_KEY_PREFIX)
            or len(key) < 20
            or any(c.isspace() for c in key)
        ):
            raise ValueError(
                f"连接器要传 tokens（过所的 auth.service）；推送应用的推送密钥应以 {_KEY_PREFIX} 开头"
            )
        self._base = (base_url or DEFAULT_BASE_URL).rstrip("/")
        self._key = key
        self._tokens = tokens
        self._http = http or httpx.AsyncClient(timeout=timeout)
        self._owned = http is None

    @classmethod
    def for_connector(cls, tokens: TokenSource, **kwargs: Any) -> PushClient:
        """For connectors: 过所's auth.service. Optional XINGSHI_PUSH_URL, XINGSHI_PUSH_ALLOW_HTTP=1."""
        if tokens is None:
            raise ValueError("连接器要传 tokens（过所的 auth.service）")
        return cls(
            "",
            os.environ.get("XINGSHI_PUSH_URL") or DEFAULT_BASE_URL,
            tokens=tokens,
            allow_http=os.environ.get("XINGSHI_PUSH_ALLOW_HTTP") == "1",
            **kwargs,
        )

    @classmethod
    def from_env(cls, **kwargs: Any) -> PushClient:
        """For push apps: XINGSHI_PUSH_KEY, optional XINGSHI_PUSH_URL, XINGSHI_PUSH_ALLOW_HTTP=1."""
        return cls(
            os.environ.get("XINGSHI_PUSH_KEY", ""),
            os.environ.get("XINGSHI_PUSH_URL") or DEFAULT_BASE_URL,
            allow_http=os.environ.get("XINGSHI_PUSH_ALLOW_HTTP") == "1",
            **kwargs,
        )

    async def aclose(self) -> None:
        if self._owned:
            await self._http.aclose()

    async def __aenter__(self) -> PushClient:
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self.aclose()

    async def send(self, text: str, idempotency_key: str, *, subject: str = "", to: str = "") -> Receipt:
        """Queue a reminder to subject (connectors) or to (push apps); set exactly one.

        Raises PushError when refused. On a network error the outcome is unknown: retry with the
        same idempotency_key, which never sends twice.
        """
        if bool(subject) == bool(to) or len(subject) > 256 or len(to) > 64:
            raise ValueError("subject 和 to 只填一个")
        if self._tokens is not None and to:
            raise ValueError("连接器按 subject 推送；to 是推送应用用的")
        if self._tokens is None and subject:
            raise ValueError("推送应用按 to 推送；subject 是连接器用的（要传 tokens）")
        if not isinstance(idempotency_key, str) or not _IDEMPOTENCY_KEY.fullmatch(idempotency_key):
            raise ValueError("idempotency_key 要 1–128 个可见 ASCII 字符")
        body = {"text": _text(text), **({"subject": subject} if subject else {"to": to})}
        status, data = await self._request(
            "POST", "/api/push/v1/messages", json=body, headers={"Idempotency-Key": idempotency_key}
        )
        return self._receipt(status, data, status == 200)

    async def status(self, push_id: str) -> Receipt:
        """The state of a reminder this system sent."""
        status, data = await self._request("GET", "/api/push/v1/messages/" + quote(push_id, safe=""))
        return self._receipt(status, data, False)

    @staticmethod
    def _receipt(status: int, data: Any, duplicate: bool) -> Receipt:
        try:
            return _receipt(data, duplicate)
        except (KeyError, TypeError, ValueError) as exc:
            raise PushError(status, "unavailable", "响应格式不对") from exc

    async def _request(self, method: str, path: str, **kwargs: Any) -> tuple[int, Any]:
        # Nothing is sent if the token cannot be had: safe to retry with the same key.
        credential = await self._tokens.token(SCOPE) if self._tokens is not None else self._key
        headers = {
            "Authorization": "Bearer " + credential,
            "Accept": "application/json",
            **kwargs.pop("headers", {}),
        }
        # Never follow redirects: the credential must not reach another host.
        async with self._http.stream(
            method, self._base + path, headers=headers, follow_redirects=False, **kwargs
        ) as resp:
            raw = bytearray()
            async for chunk in resp.aiter_bytes():
                raw.extend(chunk)
                if len(raw) > _MAX_RESPONSE:
                    raise PushError(resp.status_code, "unavailable", "响应太大")
        try:
            data = json.loads(raw)
        except ValueError:
            data = None
        if resp.status_code in (200, 202):
            if not isinstance(data, dict) or not data.get("id"):
                raise PushError(resp.status_code, "unavailable", "响应格式不对")
            return resp.status_code, data
        error = data.get("error") if isinstance(data, dict) else None
        code = error.get("code") if isinstance(error, dict) else None
        message = error.get("message", "") if isinstance(error, dict) else ""
        try:
            retry_after = max(int(resp.headers.get("retry-after", "0")), 0)
        except ValueError:
            retry_after = 0
        if not isinstance(code, str) or not code:
            raise PushError(resp.status_code, "unavailable", resp.reason_phrase, retry_after)
        raise PushError(resp.status_code, code, str(message), retry_after)
