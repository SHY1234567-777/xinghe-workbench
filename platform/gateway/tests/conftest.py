"""测试的环境准备：必须在导入 app 之前把环境变量设好（SETTINGS 是模块级单例）。"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

_TMP = Path(tempfile.mkdtemp(prefix="gateway-test-"))

os.environ.update(
    {
        "TIANGUAN_ISSUER": "https://issuer.test/realms/test",
        "TIANGUAN_CLIENT_ID": "test-app",
        "TIANGUAN_CLIENT_SECRET": "test-secret",
        "TIANGUAN_SYSTEM_CODE": "test-app",
        "TIANGUAN_REDIRECT_URI": "http://localhost:5173/auth/callback",
        "TIANGUAN_SESSION_STORE": "memory://",
        "GATEWAY_DB": str(_TMP / "gateway.db"),
        "BIZ_API": "http://127.0.0.1:59999",
        "INTERNAL_TOKEN": "test-internal-token",
        "GATEWAY_BOOTSTRAP_FIRST_ADMIN": "1",
        "XINGSHI_ENABLED": "0",  # 连接器单独测，避免这里掺进清单校验
    }
)
