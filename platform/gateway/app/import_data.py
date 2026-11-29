"""把导出的 payload 灌进自建库。

用法（在 platform/gateway 目录下）：
    .venv/Scripts/python.exe -m app.import_data <payload.json> --sub c246bb7f
    .venv/Scripts/python.exe -m app.import_data <payload.json> --sub c246bb7f --dry-run

payload.json 是 12-api.js 里那份完整 db 对象（导出工具产出的 cici_workbench_payload.json）。
--sub 可以只写前 8 位，要求能唯一对上本地用户表里的人。
同一个人的旧数据会被整份覆盖，导入前会先写一份带时间戳的备份到 data/backup/。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from . import db, store


def resolve_sub(prefix: str) -> str:
    rows = db.connection().execute(
        "SELECT tianguan_sub, name FROM users WHERE tianguan_sub LIKE ?", (prefix + "%",)
    ).fetchall()
    if not rows:
        raise SystemExit("用户表里没有编号以 " + prefix + " 开头的人。先让对方用天关登录一次。")
    if len(rows) > 1:
        raise SystemExit("前缀对上多个人：" + ", ".join(r["tianguan_sub"][:12] for r in rows))
    print("导入到：" + (rows[0]["name"] or "") + "（" + rows[0]["tianguan_sub"][:12] + "…）")
    return rows[0]["tianguan_sub"]


def main(argv: list[str]) -> None:
    if not argv:
        print(__doc__)
        return
    path = Path(argv[0])
    if not path.exists():
        raise SystemExit("找不到文件：" + path)

    prefix = ""
    dry = "--dry-run" in argv
    if "--sub" in argv:
        prefix = argv[argv.index("--sub") + 1]

    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise SystemExit("payload 不是一个 JSON 对象")
    for key in ("version", "classes", "students"):
        if key not in payload:
            raise SystemExit("payload 里没有 " + key + "，看起来不是工作台数据")

    counts = {k: (len(v) if isinstance(v, (list, dict)) else v) for k, v in payload.items()}
    print("数据量：班级 %s / 学生 %s / 记录 %s / 周自评 %s / 待办 %s" % (
        counts.get("classes"), counts.get("students"), counts.get("records"),
        counts.get("weeklies"), counts.get("tasks")))

    if dry:
        print("--dry-run，没有写入")
        return

    db.init_db()
    store.init_store()

    if not prefix:
        prefix = input("要导入给谁？输入天关编号前 8 位：").strip()
    sub = resolve_sub(prefix)

    old = store.get_workbench(sub)
    if old is not None:
        backup_dir = Path("data/backup")
        backup_dir.mkdir(parents=True, exist_ok=True)
        stamp = db.now_iso().replace(":", "").replace("-", "")[:15]
        backup = backup_dir / ("workbench-" + sub[:8] + "-" + stamp + ".json")
        backup.write_text(old["payload"], encoding="utf-8")
        print("旧数据已备份到 " + str(backup))

    at = store.put_workbench(sub, payload, None)
    print("已写入，updated_at = " + at)


if __name__ == "__main__":
    main(sys.argv[1:])
