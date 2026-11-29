from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
import runpy
import tarfile
import time
from dataclasses import replace
from pathlib import Path

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import Depends, FastAPI
from tianguan.config import Settings
from tianguan.fastapi import TianguanAuth
from xingshi_connector import Authorization, Code, Config, Connector, ConnectorError, Operation, Skill
from xingshi_connector import Limits as ConnectorLimits

SDK_ROOT = Path(__file__).resolve().parents[2]
CONFORMANCE = json.loads((SDK_ROOT / "conformance/http-v1.json").read_text(encoding="utf-8"))
ISSUER = "https://tianguan.example.com/realms/test"
INVOKE = "/agent/v1/releases/1.0.0/invoke"
BODY = '{"operation":"shifts.list","arguments":{"query":"排班"}}'


@pytest.fixture
def identity_provider():
    key = ec.generate_private_key(ec.SECP256R1())

    def route(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/.well-known/openid-configuration"):
            return httpx.Response(
                200,
                json={
                    "issuer": ISSUER,
                    "authorization_endpoint": ISSUER + "/auth",
                    "token_endpoint": ISSUER + "/token",
                    "jwks_uri": ISSUER + "/keys",
                },
            )
        if request.url.path.endswith("/keys"):
            jwk = jwt.algorithms.ECAlgorithm.to_jwk(key.public_key(), as_dict=True)
            return httpx.Response(200, json={"keys": [{**jwk, "kid": "test-key", "use": "sig"}]})
        return httpx.Response(404)

    client = httpx.AsyncClient(transport=httpx.MockTransport(route))
    auth = TianguanAuth(Settings(issuer=ISSUER, client_id="roster", client_secret="synthetic"), http=client)

    def bearer(**overrides) -> str:
        now = int(time.time())
        claims = dict(
            iss=ISSUER,
            aud="roster",
            sub="person-a",
            iat=now,
            exp=now + 300,
            principal_type="user",
            system_access=["system:roster"],
            act={"sub": "ai-assistant"},
        )
        claims = {k: v for k, v in (claims | overrides).items() if v is not None}
        return "Bearer " + jwt.encode(claims, key, algorithm="ES256", headers={"kid": "test-key"})

    yield auth, bearer
    asyncio.run(client.aclose())


def _request(app: FastAPI, method: str, path: str, **kwargs) -> httpx.Response:
    async def send():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.request(method, path, **kwargs)

    return asyncio.run(send())


def _invoke(app: FastAPI, body: str = BODY, bearer: str = "", **kwargs) -> httpx.Response:
    headers = [("Content-Type", "application/json"), ("Idempotency-Key", "trial:42")]
    if bearer:
        headers.append(("Authorization", bearer))
    headers.extend(kwargs.pop("headers", []))
    return _request(app, "POST", INVOKE, content=body.encode(), headers=headers, **kwargs)


def _config() -> Config[str]:
    manifest = CONFORMANCE["manifest"]

    async def authorize(person, permission):
        assert person.issuer == ISSUER
        assert permission == "shifts.read"
        return Authorization(person.subject, "revision-7")

    async def query(request):
        return {"subject": request.scope, "call_id": request.call_id}

    (operation,) = manifest["operations"]
    return Config(
        version=manifest["version"],
        title=manifest["title"],
        description=manifest["description"],
        endpoint=manifest["endpoint"],
        scope_epoch=manifest["scope_epoch"],
        limits=ConnectorLimits(**manifest["limits"]),
        authorize=authorize,
        operations=[
            Operation(
                operation["name"],
                "shifts.read",
                operation["input_schema"],
                query,
                description=operation["description"],
            )
        ],
    )


def _app(auth: TianguanAuth, config: Config | None = None) -> FastAPI:
    app = FastAPI()
    Connector(auth, config or _config()).install(app)
    return app


def _assert_error(response: httpx.Response, status: int, code: Code) -> None:
    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code
    assert response.json()["error"]["message"]
    assert response.headers["cache-control"] == "no-store"
    assert "x-scope-epoch" not in response.headers


@pytest.mark.parametrize("case", CONFORMANCE["calls"], ids=lambda case: case["name"])
def test_http_v1_conformance(identity_provider, case):
    auth, bearer = identity_provider
    app = _app(auth)
    manifest = _request(app, "GET", "/agent/v1/manifest")
    assert manifest.status_code == 200
    assert manifest.json() == CONFORMANCE["manifest"]
    response = _invoke(app, case["body"], bearer())
    if case["status"] == 200:
        assert response.status_code == 200, response.text
        assert response.headers["x-scope-epoch"] == "revision-7"
        assert response.json() == {"result": {"subject": "person-a", "call_id": "trial:42"}}
    else:
        _assert_error(response, case["status"], Code.INVALID_ARGUMENT)


@pytest.mark.parametrize(
    ("overrides", "status", "code"),
    [
        ({"act": None}, 403, Code.FORBIDDEN),
        (
            {"act": None, "principal_type": None, "system_access": None, "nonce": "login"},
            401,
            Code.UNAUTHENTICATED,
        ),
        ({"act": {"sub": "other"}}, 403, Code.FORBIDDEN),
        ({"act": {}}, 401, Code.UNAUTHENTICATED),
        ({"principal_type": "service"}, 403, Code.FORBIDDEN),
        ({"aud": "other"}, 401, Code.UNAUTHENTICATED),
        ({"iss": "https://other.example.com"}, 401, Code.UNAUTHENTICATED),
        ({"sub": ""}, 401, Code.UNAUTHENTICATED),
        ({"exp": 1}, 401, Code.UNAUTHENTICATED),
        ({"system_access": []}, 403, Code.FORBIDDEN),
    ],
)
def test_delegation_authentication(identity_provider, overrides, status, code):
    auth, bearer = identity_provider
    _assert_error(_invoke(_app(auth), bearer=bearer(**overrides)), status, code)


def test_token_header_cookie_and_method(identity_provider):
    auth, bearer = identity_provider
    app = _app(auth)
    valid = bearer()
    forged = valid.rsplit(".", 1)[0] + "." + "A" * 86
    for token in ("", "Bearer tgs_session", forged):
        response = _invoke(app, bearer=token, headers=[("Cookie", f"{auth.settings.cookie_name}=session")])
        _assert_error(response, 401, Code.UNAUTHENTICATED)
        assert response.headers["www-authenticate"] == "Bearer"
        assert "location" not in response.headers
    _assert_error(_invoke(app, bearer=valid, headers=[("Authorization", valid)]), 401, Code.UNAUTHENTICATED)
    response = _request(app, "GET", INVOKE)
    _assert_error(response, 405, Code.INVALID_ARGUMENT)
    assert response.headers["allow"] == "POST"


def test_browser_routes_keep_tianguan_access_rules(identity_provider):
    auth, bearer = identity_provider
    app = FastAPI()
    auth.install(app)
    Connector(auth, _config()).install(app)

    @app.get("/api/ordinary", dependencies=[Depends(auth.require_access())])
    async def ordinary():
        return {"page": "ordinary"}

    token = bearer()
    assert _invoke(app, bearer=token).status_code == 200
    response = _request(
        app, "GET", "/api/ordinary", headers={"Authorization": token, "Accept": "application/json"}
    )
    assert response.status_code == 403
    response = _request(app, "GET", "/api/ordinary", headers={"Authorization": bearer(act=None)})
    assert response.json() == {"page": "ordinary"}


def test_input_bounds(identity_provider):
    auth, bearer = identity_provider
    app = _app(auth)
    _assert_error(_invoke(app, BODY + " " * (64 << 10), bearer()), 413, Code.INVALID_ARGUMENT)
    for value in ("Infinity", "NaN", "1e400"):
        body = BODY.replace('"arguments":{', f'"arguments":{{"limit":{value},')
        _assert_error(_invoke(app, body, bearer()), 400, Code.INVALID_ARGUMENT)
    _assert_error(_invoke(app, BODY.replace("排班", r"\ud800"), bearer()), 400, Code.INVALID_ARGUMENT)


def test_reloads_authorization_and_does_not_expose_private_errors(identity_provider, caplog):
    import logging

    auth, bearer = identity_provider
    config = _config()
    present = {"person-a": "revision-7", "person-b": "revision-8"}

    async def authorize(person, permission):
        if person.subject not in present:
            raise ConnectorError(Code.FORBIDDEN, "这个账号没有权限。")
        return Authorization(person.subject, present[person.subject])

    async def query(request):
        if request.scope == "person-b":
            raise RuntimeError("private-query-error")
        return {"subject": request.scope}

    logger = logging.getLogger("xingshi-connector-test")
    caplog.set_level(logging.INFO, logger=logger.name)
    app = _app(
        auth,
        replace(
            config,
            authorize=authorize,
            operations=[replace(config.operations[0], query=query)],
            logger=logger,
        ),
    )
    alice = bearer()
    response = _invoke(app, bearer=alice)
    assert response.json()["result"]["subject"] == "person-a"
    assert response.headers["x-scope-epoch"] == present["person-a"]
    response = _invoke(app, bearer=bearer(sub="person-b"))
    _assert_error(response, 503, Code.UNAVAILABLE)
    assert "private-query-error" not in response.text + caplog.text
    assert alice not in caplog.text and "person-a" not in caplog.text
    assert any(record.call_id == "trial:42" for record in caplog.records)
    del present["person-a"]
    _assert_error(_invoke(app, bearer=alice), 403, Code.FORBIDDEN)


def test_result_size_and_timeout(identity_provider):
    auth, bearer = identity_provider
    config = _config()

    async def oversize(request):
        return "x" * config.limits.max_result_bytes

    async def slow(request):
        await asyncio.sleep(4)

    for query, status, code in [(oversize, 413, Code.RESULT_TOO_LARGE), (slow, 503, Code.UNAVAILABLE)]:
        app = _app(auth, replace(config, operations=[replace(config.operations[0], query=query)]))
        _assert_error(_invoke(app, bearer=bearer()), status, code)


def _archive(path: str) -> bytes:
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as bundle:
        content = b"---\nname: roster\n---\n# Shift lookup\n"
        member = tarfile.TarInfo(path)
        member.size = len(content)
        bundle.addfile(member, io.BytesIO(content))
    return out.getvalue()


def test_skill_routes(identity_provider):
    auth, _ = identity_provider
    skill = Skill("https://roster.example.com/agent/v1/skill.tar.gz", _archive("roster/SKILL.md"))
    app = _app(auth, replace(_config(), skill=skill))
    reference = _request(app, "GET", "/agent/v1/manifest").json()["skill"]
    response = _request(app, "GET", "/agent/v1/skill.tar.gz")
    assert response.content == skill.archive
    assert reference["sha256"] == hashlib.sha256(response.content).hexdigest()
    with pytest.raises(ValueError, match="路径"):
        _app(auth, replace(_config(), skill=replace(skill, archive=_archive("other/SKILL.md"))))


@pytest.mark.parametrize(
    "fields",
    [
        {"endpoint": "http://roster.example.com/agent/v1/invoke"},
        {"manifest_path": INVOKE},
        {"manifest_path": "/agent/{id}"},
        {"tool": "other_query"},
        {"operations": []},
        {"actor": " ai-assistant"},
    ],
)
def test_reject_bad_registration(identity_provider, fields):
    auth, _ = identity_provider
    with pytest.raises(ValueError):
        _app(auth, replace(_config(), **fields))


@pytest.mark.parametrize(
    "property_schema",
    [
        {"type": "string"},
        {"type": "string", "maxLength": 20, "pattern": r"(?=unsafe)"},
        {"type": "string", "maxLength": 20, "pattern": r"\C"},
        {"type": "array", "maxItems": 201, "items": {"type": "number"}},
        {"type": "boolean", "enum": [1]},
        {"type": "number", "default": 2},
    ],
)
def test_reject_unsupported_schema(identity_provider, property_schema):
    auth, _ = identity_provider
    config = _config()
    op = replace(
        config.operations[0],
        input_schema={
            "type": "object",
            "additionalProperties": False,
            "properties": {"field": property_schema},
        },
    )
    with pytest.raises(ValueError):
        _app(auth, replace(config, operations=[op]))


def test_example_isolates_two_people(identity_provider, monkeypatch):
    auth, bearer = identity_provider
    example = Path(os.getenv("XINGSHI_PYTHON_EXAMPLE_DIR", str(SDK_ROOT / "examples/python")))
    create_app = runpy.run_path(str(example / "app.py"))["create_app"]
    monkeypatch.setenv("DEMO_PUBLIC_URL", "https://roster.example.com")
    monkeypatch.setenv("DEMO_ALICE_SUBJECT", "person-a")
    monkeypatch.setenv("DEMO_BOB_SUBJECT", "person-b")
    app = create_app(auth)
    body = '{"operation":"shifts.list","arguments":{"limit":1}}'
    for who, date in [("person-a", "2026-11-21"), ("person-b", "2026-11-22")]:
        response = _invoke(app, body, bearer(sub=who))
        assert response.status_code == 200, response.text
        assert response.json()["result"]["items"][0]["date"] == date
        assert "x-scope-epoch" not in response.headers
    _assert_error(_invoke(app, body, bearer(sub="not-present")), 403, Code.FORBIDDEN)
