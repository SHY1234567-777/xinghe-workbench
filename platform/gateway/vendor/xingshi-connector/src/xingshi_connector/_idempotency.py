"""Deduplicate writes by idempotency key."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, replace
from time import monotonic
from typing import Protocol


@dataclass(frozen=True)
class Outcome:
    """The saved response of one write. body is None while the first call is still running,
    or if it never finished (for example the process died)."""

    fingerprint: str
    status: int = 0
    body: bytes | None = None


class Idempotency(Protocol):
    """Keys are already scoped to the person and the operation. Keep records for at least a day."""

    async def claim(self, key: str, fingerprint: str) -> Outcome | None:
        """Atomically record key with fingerprint and return None if the key is new;
        otherwise return the stored outcome."""
        ...

    async def complete(self, key: str, outcome: Outcome) -> None:
        """Store the response of the call that claimed key."""
        ...


class MemoryIdempotency:
    """Keeps outcomes in this process. Only for tests and single-process development:
    a restart forgets every key."""

    def __init__(self, ttl: float = 86_400):
        self._ttl = ttl
        self._entries: dict[str, tuple[Outcome, float]] = {}
        self._lock = asyncio.Lock()

    async def claim(self, key: str, fingerprint: str) -> Outcome | None:
        async with self._lock:
            now = monotonic()
            self._entries = {k: v for k, v in self._entries.items() if v[1] > now}
            if key in self._entries:
                return self._entries[key][0]
            self._entries[key] = (Outcome(fingerprint), now + self._ttl)
            return None

    async def complete(self, key: str, outcome: Outcome) -> None:
        async with self._lock:
            if key in self._entries:
                self._entries[key] = (replace(outcome), self._entries[key][1])
