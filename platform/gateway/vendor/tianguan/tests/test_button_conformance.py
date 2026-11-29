"""一致性测试（七）：登录按钮 <tianguan-button>。与 guosuo/go/tianguan/button_conformance_test.go 一一对应。

SDK 在 /auth/assets/tianguan-button.js 提供按钮脚本，内容必须和 guosuo/web/tianguan-button.js 一字不差。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from conftest import Harness

CANONICAL = Path(__file__).resolve().parents[2] / "web" / "tianguan-button.js"


async def test_button_script_is_served(harness: Harness) -> None:
    response = await harness.browser.get("/auth/assets/tianguan-button.js")
    assert response.status_code == 200
    assert response.headers["content-type"] == "text/javascript; charset=utf-8"
    assert response.headers["cache-control"] == "public, max-age=3600"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["access-control-allow-origin"] == "*"
    assert 'customElements.define("tianguan-button"' in response.text
    assert not response.headers.get_list("set-cookie")
    head = await harness.browser.head("/auth/assets/tianguan-button.js")
    assert head.status_code == 200 and head.content == b""


async def test_button_script_matches_web_copy(harness: Harness) -> None:
    if not CANONICAL.exists():
        pytest.skip("不在仓库里运行，找不到 guosuo/web")
    response = await harness.browser.get("/auth/assets/tianguan-button.js")
    assert response.content == CANONICAL.read_bytes(), "SDK 自带的按钮和 guosuo/web 里的不一致"


async def test_button_script_only_get(harness: Harness) -> None:
    assert (await harness.browser.post("/auth/assets/tianguan-button.js")).status_code == 405
    assert (await harness.browser.get("/auth/assets/other.js")).status_code == 404
