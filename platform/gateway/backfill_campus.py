"""一次性脚本：给已注册工作台的老师批量填校区。

逻辑：遍历 users 表里每个老师，用天关委派换令牌 → 拉教务 teaching-classes →
取「开班日期最新」班的 campus.name → 写进该老师 payload 的 settings.campus。

用法（在 gateway 容器内）：
    python backfill_campus.py [--dry-run]

--dry-run 只打印会怎么改，不落库。
"""

from __future__ import annotations

import asyncio
import json
import sys

import httpx

from app.config import SETTINGS
from app import store
from app import db
from app.users import LocalUsers
from tianguan.fastapi import TianguanAuth

PATH_TEACHING = "/api/v1/delegated/me/teaching-classes"


async def main(dry_run: bool) -> None:
    auth = TianguanAuth.from_env(users=LocalUsers())

    # 拿所有已注册老师
    conn = db.connection()
    rows = conn.execute(
        "SELECT tianguan_sub, name FROM users WHERE tianguan_sub IS NOT NULL ORDER BY first_login_at"
    ).fetchall()

    print(f"共 {len(rows)} 个老师\n")

    results = []
    for row in rows:
        sub = row["tianguan_sub"]
        name = row["name"] or sub[:8]
        try:
            # 换委派令牌
            token = await auth.delegation.token(sub, SETTINGS.edu_system_code)
        except Exception as exc:
            print(f"[跳过] {name}: 换委派令牌失败 {type(exc).__name__}: {exc}")
            continue

        # 拉班级
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(SETTINGS.edu_timeout, connect=5.0),
                base_url=SETTINGS.edu_base_url,
            ) as client:
                resp = await client.get(PATH_TEACHING, headers={"Authorization": f"Bearer {token}"})
                body = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {}
                classes = (body.get("data") or []) if isinstance(body.get("data"), list) else []
        except Exception as exc:
            print(f"[跳过] {name}: 拉班级失败 {type(exc).__name__}: {exc}")
            continue

        if not classes:
            print(f"[空] {name}: 教务没有带班班级")
            continue

        # 取「开班日期最新」班的 campus。教务班级没有 open_date，用班名里的日期数字（MMDD）比较，
        # 或者用 name 里能提取到的日期。这里直接用班名里的 4 位数字当日期排序（找不到的排最后）。
        def _date_key(c):
            import re
            m = re.search(r"(\d{4})", str(c.get("name") or ""))
            if not m:
                return ""
            mmdd = m.group(1)
            y = "2026"
            return f"{y}-{mmdd[:2]}-{mmdd[2:]}"

        latest = max(classes, key=_date_key)
        campus = (latest.get("campus") or {}).get("name") or ""
        if not campus:
            print(f"[无校区] {name}: 最新班「{latest.get('name')}」没有校区字段")
            continue
        # 跳过虚拟校区（教务用「线上校区」标纯线上班，不是真实地理校区，不进 PK）
        if "线上" in campus or "虚拟" in campus:
            print(f"[跳过虚拟校区] {name}: 校区是「{campus}」，非真实校区，跳过")
            continue

        # 读该老师 payload，改 settings.campus
        wb = store.get_workbench(sub)
        if wb is None:
            print(f"[无数据] {name}: 工作台还没有数据快照")
            continue
        payload = wb["payload"] if isinstance(wb["payload"], dict) else json.loads(wb["payload"])
        settings = payload.get("settings") or {}
        old = settings.get("campus") or ""
        if old == campus:
            print(f"[已一致] {name}: 校区已是 {campus}")
            continue

        settings["campus"] = campus
        payload["settings"] = settings

        if dry_run:
            print(f"[预览] {name}: {old or '(空)'} -> {campus}  (最新班 {latest.get('name')})")
        else:
            store.put_workbench(sub, payload, wb.get("owner_name"))
            print(f"[已写入] {name}: {old or '(空)'} -> {campus}  (最新班 {latest.get('name')})")

        results.append((name, old, campus))

    print(f"\n完成：{len(results)} 个老师校区已更新")


if __name__ == "__main__":
    dry = "--dry-run" in sys.argv
    asyncio.run(main(dry))
