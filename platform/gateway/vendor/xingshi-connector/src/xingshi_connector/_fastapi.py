"""Mount the manifest, invocation and optional skill on a FastAPI application."""

from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import logging
import math
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import asdict, dataclass
from enum import StrEnum
from time import monotonic
from typing import Any, Generic, TypeVar

from fastapi import APIRouter, FastAPI, Request, Response
from starlette.requests import ClientDisconnect
from tianguan.errors import DelegationNotAllowed, SystemAccessDenied, TianguanError, Unauthenticated
from tianguan.fastapi import Principal, TianguanAuth
from tianguan.flow import TOKEN_PREFIX

from . import _protocol as protocol
from ._idempotency import Idempotency, Outcome
from ._protocol import Limits, Push, Skill, json_body
from ._schema import Schema, compile_schema

Scope = TypeVar("Scope")
_DEFAULT_ACTOR = "ai-assistant"
_MANIFEST_PATH = "/agent/v1/manifest"
_INVOKE_METHODS = ["POST", "GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE", "CONNECT"]


class Code(StrEnum):
    """Error codes understood by the tool proxy."""

    INVALID_ARGUMENT = "invalid_argument"
    UNAUTHENTICATED = "unauthenticated"
    FORBIDDEN = "forbidden"
    NOT_FOUND = "not_found"
    RATE_LIMITED = "rate_limited"
    UNAVAILABLE = "unavailable"
    RESULT_TOO_LARGE = "result_too_large"
    CONFLICT = "conflict"
    """The data changed since the person last saw it. Write operations only."""


_STATUS = {
    Code.INVALID_ARGUMENT: 400,
    Code.UNAUTHENTICATED: 401,
    Code.FORBIDDEN: 403,
    Code.NOT_FOUND: 404,
    Code.RATE_LIMITED: 429,
    Code.UNAVAILABLE: 503,
    Code.RESULT_TOO_LARGE: 413,
    Code.CONFLICT: 409,
}


class ConnectorError(Exception):
    """An intentional failure. The message can be displayed to the end user."""

    def __init__(self, code: Code, message: str):
        self.code = Code(code)
        self.status = _STATUS[self.code]
        self.message = message
        super().__init__(message)


def _unavailable() -> ConnectorError:
    return ConnectorError(Code.UNAVAILABLE, "连接器暂时不可用，请稍后再试。")


def _uncertain() -> ConnectorError:
    return ConnectorError(Code.UNAVAILABLE, "修改超时或出错，结果不确定，请到系统里查看。")


@dataclass(frozen=True)
class Authorization(Generic[Scope]):
    """The effective local scope and its optional revision from the same authorization snapshot."""

    scope: Scope
    scope_epoch: str = ""


@dataclass(frozen=True)
class QueryRequest(Generic[Scope]):
    """Only validated query arguments, the effective local scope and an optional call ID."""

    scope: Scope
    arguments: dict[str, Any]
    call_id: str


@dataclass(frozen=True)
class Operation(Generic[Scope]):
    """A read-only query, its published input schema and the local permission it requires."""

    name: str
    permission: str
    input_schema: dict[str, Any]
    query: Callable[[QueryRequest[Scope]], Awaitable[Any]]
    description: str = ""


@dataclass(frozen=True)
class WriteRequest(Generic[Scope]):
    """A confirmed write: validated arguments, the effective local scope and the idempotency key.

    The SDK has already deduplicated the key through Config.idempotency before calling write."""

    scope: Scope
    arguments: dict[str, Any]
    idempotency_key: str


@dataclass(frozen=True)
class WriteResult:
    """What a write returns. summary is one line (at most 200 characters) shown to the person."""

    result: Any = None
    summary: str = ""


@dataclass(frozen=True)
class WriteOperation(Generic[Scope]):
    """A write. 星使 shows the person a receipt built from receipt (a one-line template such as
    "把 {date} 的班次改为 {shift}") and every argument, and calls write only after the person
    replied 确认. write must still check the person's own write permission within the scope and
    should raise ConnectorError(Code.CONFLICT, …) when the data changed in the meantime.
    irreversible marks operations that cannot be undone; the receipt flags them."""

    name: str
    permission: str
    input_schema: dict[str, Any]
    write: Callable[[WriteRequest[Scope]], Awaitable[WriteResult]]
    description: str = ""
    receipt: str = ""
    irreversible: bool = False


@dataclass(frozen=True)
class Config(Generic[Scope]):
    """One release of a connector. The system code comes from the provided TianguanAuth."""

    version: str
    title: str
    description: str
    endpoint: str
    authorize: Callable[[Principal, str], Awaitable[Authorization[Scope]]]
    operations: Sequence[Operation[Scope]]
    tool: str = ""
    manifest_path: str = _MANIFEST_PATH
    limits: Limits = Limits()
    skill: Skill | None = None
    scope_epoch: bool = False
    push: Push | None = None
    actor: str = _DEFAULT_ACTOR
    allow_http: bool = False
    logger: logging.Logger | None = None
    writes: Sequence[WriteOperation[Scope]] = ()
    """At most 10 write operations. They require idempotency."""
    idempotency: Idempotency | None = None
    """Stores the outcome of every write by its key, so a repeated call returns the first outcome.
    Use a shared durable store in production; MemoryIdempotency only suits tests and development."""


@dataclass(frozen=True)
class _Operation(Generic[Scope]):
    schema: Schema
    permission: str
    query: Callable[[QueryRequest[Scope]], Awaitable[Any]] | None = None
    write: Callable[[WriteRequest[Scope]], Awaitable[WriteResult]] | None = None


@dataclass
class _Invocation:
    call_id: str
    operation: str = ""
    scope_epoch: str = ""
    write: bool = False
    claim_key: str = ""
    fingerprint: str = ""
    replay: Outcome | None = None


def _scoped_key(principal: Principal, operation: str, key: str) -> str:
    """Keeps one person's keys apart from another's and from other operations."""
    raw = "\x00".join((principal.issuer, principal.subject, operation, key))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    values: dict[str, Any] = {}
    for key, value in pairs:
        if key in values:
            raise ValueError("duplicate JSON key")
        values[key] = value
    return values


def _invalid_constant(value: str) -> Any:
    raise ValueError("invalid JSON number")


async def _payload(request: Request) -> tuple[str, dict[str, Any]]:
    media_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
    if media_type != "application/json":
        raise ConnectorError(Code.INVALID_ARGUMENT, "请求体必须是 application/json。")
    raw = bytearray()
    try:
        async for chunk in request.stream():
            if len(raw) + len(chunk) > protocol.MAX_REQUEST_BYTES:
                failure = ConnectorError(Code.INVALID_ARGUMENT, "请求体超过 64 KiB。")
                failure.status = 413
                raise failure
            raw.extend(chunk)
        payload = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique, parse_constant=_invalid_constant)
    except (ClientDisconnect, ValueError, RecursionError) as exc:
        raise ConnectorError(Code.INVALID_ARGUMENT, "请求体必须是完整且无重复键的 JSON 对象。") from exc
    if (
        not isinstance(payload, dict)
        or payload.keys() != {"operation", "arguments"}
        or not isinstance(payload["operation"], str)
        or not payload["operation"]
        or not isinstance(payload["arguments"], dict)
    ):
        raise ConnectorError(Code.INVALID_ARGUMENT, "请求必须包含 operation 和 arguments。")
    return payload["operation"], payload["arguments"]


class Connector(Generic[Scope]):
    """An immutable, validated connector registration that reuses the supplied Auth."""

    def __init__(self, auth: TianguanAuth, config: Config[Scope]):
        if not isinstance(auth, TianguanAuth) or not callable(config.authorize):
            raise ValueError("必须设置 TianguanAuth 和本地权限校验")
        if type(config.allow_http) is not bool or type(config.scope_epoch) is not bool:
            raise ValueError("allow_http 和 scope_epoch 必须是布尔值")
        if config.push is not None and not isinstance(config.push, Push):
            raise ValueError("push 必须是 Push")
        if not config.actor or config.actor.strip() != config.actor:
            raise ValueError("必须填写无首尾空白的代办方代码")
        self._auth = auth
        self._actor = config.actor
        self._authorize = config.authorize
        self._scope_epoch = config.scope_epoch
        self._limits = config.limits
        self._logger = config.logger
        self._idempotency = config.idempotency
        if config.writes and config.idempotency is None:
            raise ValueError("有写操作时必须配置 idempotency（按幂等键去重）")
        self._manifest_path = protocol.route_path(config.manifest_path)
        self._invoke_path = protocol.url_path(config.endpoint, config.allow_http)
        self._skill_path: str | None = None
        self._skill: bytes | None = None
        self._operations: dict[str, _Operation[Scope]] = {}
        self._manifest = self._register(config)

    def _register(self, config: Config[Scope]) -> bytes:
        system = self._auth.settings.system_code
        prefix = system.replace("-", "_") + "_"
        tool = config.tool or prefix + "query"
        if not protocol.SYSTEM_CODE.fullmatch(system) or not protocol.VERSION.fullmatch(config.version):
            raise ValueError("系统代码或版本格式不对")
        if (
            not protocol.TOOL.fullmatch(tool)
            or len(tool) > 48
            or not tool.startswith(prefix)
            or tool in protocol.BUILTIN_TOOLS
        ):
            raise ValueError(f"tool 必须以 {prefix} 开头，且不能与内置工具重名")
        if (
            not protocol.plain_text(config.title, 40)
            or "\n" in config.title
            or not protocol.plain_text(config.description, 2000)
        ):
            raise ValueError("标题或描述格式不对")
        if not 1 <= len(config.operations) + len(config.writes) <= 40:
            raise ValueError("清单须有 1–40 个操作")
        if len(config.writes) > protocol.MAX_WRITE_OPERATIONS:
            raise ValueError(f"写操作最多 {protocol.MAX_WRITE_OPERATIONS} 个")
        operations = self._register_operations(config.operations, config.writes)
        manifest = dict(
            system_code=system,
            version=config.version,
            tool=tool,
            title=config.title,
            description=config.description,
            endpoint=config.endpoint,
            operations=operations,
            limits=asdict(self._limits),
            scope_epoch=self._scope_epoch,
        )
        if config.push is not None:
            manifest["push"] = {"description": config.push.description}
        paths = [self._manifest_path, self._invoke_path]
        if config.skill is not None:
            self._skill = bytes(config.skill.archive)
            protocol.validate_skill(self._skill, system)
            self._skill_path = protocol.url_path(config.skill.url, config.allow_http)
            paths.append(self._skill_path)
            manifest["skill"] = {"url": config.skill.url, "sha256": hashlib.sha256(self._skill).hexdigest()}
        if len(paths) != len(set(paths)):
            raise ValueError("清单、调用和技能的路由必须互不相同")
        body = json_body(manifest)
        if len(body) > protocol.MAX_MANIFEST_BYTES:
            raise ValueError("清单超过 256 KiB")
        return body

    def _register_operations(
        self, operations: Sequence[Operation[Scope]], writes: Sequence[WriteOperation[Scope]]
    ) -> list[dict[str, Any]]:
        wire = []
        shared: dict[str, Any] = {}
        for op in [*operations, *writes]:
            is_write = isinstance(op, WriteOperation)
            handler = op.write if is_write else op.query
            if not protocol.OPERATION.fullmatch(op.name) or len(op.name) > 64 or op.name in self._operations:
                raise ValueError(f"操作名 {op.name!r} 不合法或重复")
            if not op.permission.strip() or not callable(handler):
                raise ValueError(f"操作 {op.name!r} 须声明权限与处理器")
            if not isinstance(op.description, str) or len(op.description) > 2000:
                raise ValueError(f"操作 {op.name!r} 的描述过长或格式不对")
            schema = compile_schema(copy.deepcopy(op.input_schema))
            for name, prop in schema.properties.items():
                if shared.setdefault(name, prop.wire) != prop.wire:
                    raise ValueError(f"同名参数 {name!r} 在不同操作中的 schema 不一致")
            item: dict[str, Any] = {"name": op.name, "read_only": not is_write, "input_schema": schema.wire}
            if op.description:
                item["description"] = op.description
            if is_write:
                self._check_write(op, schema)
                if op.receipt:
                    item["receipt"] = op.receipt
                if op.irreversible:
                    item["irreversible"] = True
                self._operations[op.name] = _Operation(schema, op.permission, write=op.write)
            else:
                self._operations[op.name] = _Operation(schema, op.permission, query=op.query)
            wire.append(item)
        return wire

    @staticmethod
    def _check_write(op: WriteOperation[Scope], schema: Schema) -> None:
        if type(op.irreversible) is not bool or not isinstance(op.receipt, str):
            raise ValueError(f"写操作 {op.name!r} 的 receipt 或 irreversible 格式不对")
        if not op.receipt and not op.description.strip():
            raise ValueError(f"写操作 {op.name!r} 要写 receipt 或 description，回执单上要用")
        if op.receipt:
            try:
                protocol.check_receipt(op.receipt, schema.properties)
            except ValueError as exc:
                raise ValueError(f"写操作 {op.name!r}：{exc}") from exc
        for name, prop in schema.properties.items():
            leaf = prop.items.wire if prop.items is not None else prop.wire
            if (
                leaf["type"] == "string"
                and not leaf.get("enum")
                and leaf.get("maxLength", math.inf) > protocol.MAX_WRITE_TEXT
            ):
                raise ValueError(
                    f"写操作 {op.name!r} 的参数 {name}：自由文本的 maxLength 最多 {protocol.MAX_WRITE_TEXT}"
                )

    def install(self, app: FastAPI | APIRouter) -> None:
        """Register routes on a FastAPI app or router. Install Auth separately for browser login."""
        app.add_api_route(
            self._manifest_path, self._get_manifest, methods=["GET", "HEAD"], include_in_schema=False
        )
        app.add_api_route(self._invoke_path, self._invoke, methods=_INVOKE_METHODS, include_in_schema=False)
        if self._skill_path is not None:
            app.add_api_route(
                self._skill_path, self._get_skill, methods=["GET", "HEAD"], include_in_schema=False
            )

    async def _get_manifest(self) -> Response:
        return Response(self._manifest, media_type="application/json", headers={"Cache-Control": "no-store"})

    async def _get_skill(self) -> Response:
        return Response(self._skill, media_type="application/gzip", headers={"Cache-Control": "no-store"})

    async def _principal(self, request: Request) -> Principal:
        headers = request.headers.getlist("authorization")
        fields = headers[0].split() if len(headers) == 1 else []
        if len(fields) != 2 or fields[0].lower() != "bearer" or fields[1].startswith(TOKEN_PREFIX):
            raise ConnectorError(Code.UNAUTHENTICATED, "需要一个天关委派令牌。")
        try:
            principal = await self._auth.verifier.verify_access_token(
                fields[1], allow_delegated=(self._actor,)
            )
        except Unauthenticated as exc:
            raise ConnectorError(Code.UNAUTHENTICATED, "委派令牌无效或已过期。") from exc
        except (SystemAccessDenied, DelegationNotAllowed) as exc:
            raise ConnectorError(Code.FORBIDDEN, "这个调用没有权限。") from exc
        except TianguanError as exc:
            raise _unavailable() from exc
        if not principal.subject:
            raise ConnectorError(Code.UNAUTHENTICATED, "委派令牌没有有效的人员编号。")
        if not principal.is_user or principal.actor != self._actor:
            raise ConnectorError(Code.FORBIDDEN, "调用方必须是获准的用户委派。")
        return principal

    async def _execute(self, request: Request, call: _Invocation) -> bytes:
        principal = await self._principal(request)
        name, params = await _payload(request)
        operation = self._operations.get(name)
        if operation is None:
            raise ConnectorError(Code.INVALID_ARGUMENT, "未知的操作。")
        call.operation = name
        if operation.write is not None:
            call.write = True
            if not principal.delegated_write:
                raise ConnectorError(Code.FORBIDDEN, "修改要用写入委派令牌。")
            if not call.call_id:
                raise ConnectorError(Code.INVALID_ARGUMENT, "修改必须带 Idempotency-Key。")
        if not operation.schema.accepts(params):
            raise ConnectorError(Code.INVALID_ARGUMENT, "查询参数不符合操作定义。")
        authorization = await self._authorize(principal, operation.permission)
        if self._scope_epoch:
            if not protocol.SCOPE_EPOCH.fullmatch(authorization.scope_epoch):
                raise _unavailable()
            call.scope_epoch = authorization.scope_epoch
        if operation.write is not None:
            return await self._write(principal, operation, authorization.scope, params, call)
        result = await operation.query(QueryRequest(authorization.scope, params, call.call_id))
        body = json_body({"result": result})
        if len(body) > self._limits.max_result_bytes:
            raise ConnectorError(Code.RESULT_TOO_LARGE, "查询结果太大，请缩小范围或减少条数。")
        return body

    async def _write(
        self,
        principal: Principal,
        operation: _Operation[Scope],
        scope: Scope,
        params: dict[str, Any],
        call: _Invocation,
    ) -> bytes:
        assert self._idempotency is not None and operation.write is not None
        key = _scoped_key(principal, call.operation, call.call_id)
        canonical = json.dumps(params, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        fingerprint = hashlib.sha256(f"{call.operation}\x00{canonical}".encode()).hexdigest()
        previous = await self._idempotency.claim(key, fingerprint)
        if previous is not None:
            if previous.fingerprint != fingerprint:
                raise ConnectorError(Code.INVALID_ARGUMENT, "这个 Idempotency-Key 已经用于另一次修改。")
            if previous.body is None:
                raise ConnectorError(Code.UNAVAILABLE, "同一次修改正在处理或结果不确定，请到系统里查看。")
            call.replay = previous
            return previous.body
        call.claim_key, call.fingerprint = key, fingerprint
        outcome = await operation.write(WriteRequest(scope, params, call.call_id))
        if not isinstance(outcome, WriteResult):
            raise _unavailable()
        summary = protocol.summary_line(outcome.summary)
        body: dict[str, Any] = {"result": outcome.result}
        if summary:
            body["summary"] = summary
        encoded = json_body(body)
        if len(encoded) > self._limits.max_result_bytes:
            encoded = json_body({"result": None, **({"summary": summary} if summary else {})})
        return encoded

    def _error_body(self, failure: ConnectorError) -> bytes:
        details = {"code": failure.code, "message": failure.message or "查询无法完成。"}
        try:
            body = json_body({"error": details})
            if len(body) <= self._limits.max_result_bytes:
                return body
        except (ValueError, TypeError):
            pass
        return json_body({"error": {"code": failure.code, "message": "查询无法完成。"}})

    async def _invoke(self, request: Request) -> Response:
        started = monotonic()
        key = request.headers.get("idempotency-key", "")
        call = _Invocation(key if protocol.CALL_ID.fullmatch(key) else "")
        headers = {"Cache-Control": "no-store"}
        status, code = 200, "ok"
        timeout = self._limits.timeout_ms / 1000
        try:
            if request.method != "POST":
                failure = ConnectorError(Code.INVALID_ARGUMENT, "调用入口只接受 POST。")
                failure.status = 405
                headers["Allow"] = "POST"
                raise failure
            async with asyncio.timeout(timeout):
                body = await self._execute(request, call)
            if call.replay is not None:
                status, code = call.replay.status, "replayed"
                headers["Idempotent-Replayed"] = "true"
            elif monotonic() - started >= timeout:
                raise _uncertain() if call.claim_key else _unavailable()
            elif self._scope_epoch and not call.write:
                headers["X-Scope-Epoch"] = call.scope_epoch
        except ConnectorError as exc:
            status, code = exc.status, exc.code
            if status == 401:
                headers["WWW-Authenticate"] = "Bearer"
            body = self._error_body(exc)
        except Exception:
            failure = _uncertain() if call.claim_key else _unavailable()
            status, code = failure.status, failure.code
            body = self._error_body(failure)
        if call.claim_key:
            # Save every outcome after the claim, failures included: the write may have
            # happened, so a repeated call must not run it again.
            try:
                await asyncio.shield(
                    self._idempotency.complete(call.claim_key, Outcome(call.fingerprint, status, body))
                )
            except Exception:
                if self._logger is not None:
                    self._logger.error(
                        "写操作结果没有存下", extra=dict(call_id=call.call_id, operation=call.operation)
                    )
        if self._logger is not None:
            self._logger.info(
                "连接器调用",
                extra=dict(
                    call_id=call.call_id,
                    operation=call.operation,
                    status=status,
                    code=code,
                    duration_ms=int((monotonic() - started) * 1000),
                ),
            )
        return Response(body, status_code=status, media_type="application/json", headers=headers)
