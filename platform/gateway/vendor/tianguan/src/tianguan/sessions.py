"""服务端会话存储。浏览器只拿到一个不含信息的会话编号，Token 留在服务端。"""

from __future__ import annotations

import asyncio
import json
import time
import weakref
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Any, Protocol


class SessionStore(Protocol):
    async def get(self, key: str) -> dict[str, Any] | None: ...

    async def set(self, key: str, value: dict[str, Any], ttl: int) -> None: ...

    async def delete(self, key: str) -> None: ...

    def lock(self, key: str) -> Any:
        """返回一个异步上下文管理器。同一个 key 同一时刻只有一个持有者。"""
        ...


class MemorySessionStore:
    """内存存储：只适合单进程的开发和测试。进程重启后所有人需要重新登录。"""

    def __init__(self, clock: Callable[[], float] = time.time):
        self._clock = clock
        self._data: dict[str, tuple[float, str]] = {}
        self._locks: weakref.WeakValueDictionary[str, asyncio.Lock] = weakref.WeakValueDictionary()

    async def get(self, key: str) -> dict[str, Any] | None:
        item = self._data.get(key)
        if item is None:
            return None
        expires_at, payload = item
        if expires_at <= self._clock():
            self._data.pop(key, None)
            return None
        return json.loads(payload)

    async def set(self, key: str, value: dict[str, Any], ttl: int) -> None:
        if ttl <= 0:
            self._data.pop(key, None)
            return
        self._data[key] = (self._clock() + ttl, json.dumps(value))

    async def delete(self, key: str) -> None:
        self._data.pop(key, None)

    @asynccontextmanager
    async def lock(self, key: str) -> AsyncIterator[None]:
        lock = self._locks.get(key)
        if lock is None:
            lock = asyncio.Lock()
            self._locks[key] = lock
        async with lock:
            yield


class RedisSessionStore:
    """Redis 存储：多实例部署时使用。"""

    def __init__(self, url: str, prefix: str = "tianguan:"):
        try:
            import redis.asyncio as redis
        except ImportError as exc:  # pragma: no cover
            raise RuntimeError("使用 Redis 会话存储需要安装：pip install 'tianguan-sdk[redis]'") from exc
        self._redis = redis.from_url(url, decode_responses=True)
        self._prefix = prefix

    async def get(self, key: str) -> dict[str, Any] | None:
        payload = await self._redis.get(self._prefix + key)
        return json.loads(payload) if payload else None

    async def set(self, key: str, value: dict[str, Any], ttl: int) -> None:
        if ttl <= 0:
            await self.delete(key)
            return
        await self._redis.set(self._prefix + key, json.dumps(value), ex=ttl)

    async def delete(self, key: str) -> None:
        await self._redis.delete(self._prefix + key)

    def lock(self, key: str) -> Any:
        return self._redis.lock(self._prefix + "lock:" + key, timeout=20, blocking_timeout=15)


def create_session_store(url: str) -> SessionStore:
    if url.startswith("memory://"):
        return MemorySessionStore()
    if url.startswith(("redis://", "rediss://")):
        return RedisSessionStore(url)
    raise ValueError(f"不支持的会话存储：{url.split('://')[0]}://。可用：memory://、redis://")
