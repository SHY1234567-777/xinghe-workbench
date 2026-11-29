"""把导出包里的全局表灌进自建库。

用法（在 platform/gateway 目录下）：
    .venv/Scripts/python.exe -m app.import_tables "D:/AI/_migration_exports/xinghe_cici_20261129/global/global_tables.json"

全局表是老师之间共用的（问卷、升学模板、交接目录、校区候选），不按人隔离。
重复导入按 id 覆盖，不会产生重复行。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from . import db, store


def main(argv: list[str]) -> None:
    if not argv:
        print(__doc__)
        return
    path = Path(argv[0])
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise SystemExit("格式不对：顶层应该是一个对象，键是表名")

    db.init_db()
    store.init_store()

    for table, rows in data.items():
        if table not in store.SHARED_TABLES:
            print("跳过不认识的表：" + table)
            continue
        if not isinstance(rows, list):
            print("跳过（不是数组）：" + table)
            continue
        for row in rows:
            if isinstance(row, dict):
                store.upsert(table, row, None)
        print("%-18s 导入 %d 行" % (table, len(rows)))

    print("完成。")


if __name__ == "__main__":
    main(sys.argv[1:])
