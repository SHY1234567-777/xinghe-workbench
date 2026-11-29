"""把 src/data/db.js 拆成多文件。

和 tools/split_source.py 同一个原则：**纯切片，拼回去必须逐字节一致**。
所有文件仍在同一个 IIFE 里，共享作用域，不加 import/export。

用法：
    python tools/split_data.py --check
    python tools/split_data.py
"""

from __future__ import annotations

import io
import sys
from pathlib import Path

SRC = Path("src/data/db.js")
OUT = Path("src/data")

# 切点（1-based 行号，均落在两个顶层函数之间）
CUTS = [
    (152, "02-fields.js", "学生 20 字段 + 对接表 13 项"),
    (299, "03-parse-profile.js", "学生信息粘贴识别"),
    (480, "04-weekly.js", "周次评 9 项 + 作业记录"),
    (632, "05-parse-roster.js", "批量加学生的名单解析"),
    (708, "06-parse-checkin.js", "微信接龙表解析"),
    (1248, "07-rubric.js", "评分表与提醒阈值"),
    (1305, "08-show-rubric.js", "课堂展示考核 + 判档"),
    (1774, "09-storage.js", "本地存取"),
    (1790, "10-cloud.js", "云端同步与登录"),
    (2110, "11-calc.js", "指标计算"),
    (2182, "12-api.js", "对外 API（DB 对象）"),
]


def main() -> int:
    check_only = "--check" in sys.argv

    text = io.open(SRC, encoding="utf-8", newline="").read()
    lines = text.split("\n")
    total = len(lines)

    parts = []
    prev = 0
    prev_name = "01-base.js"
    for abs_line, name, label in CUTS:
        rel = abs_line - 1
        parts.append((prev_name, lines[prev:rel]))
        prev, prev_name = rel, name
    parts.append((prev_name, lines[prev:]))

    got = sum(len(p[1]) for p in parts)
    assert got == total, f"行数不匹配 {got} != {total}"

    if check_only:
        for name, chunk in parts:
            print(f"  {name:<22} {len(chunk):>5} 行")
        print(f"合计 {total} 行，校验通过")
        return 0

    # 先写新文件，全部成功后再删旧文件
    written = []
    for name, chunk in parts:
        p = OUT / name
        io.open(p, "w", encoding="utf-8", newline="").write("\n".join(chunk))
        written.append((name, len(chunk)))

    # 拼回去自检
    joined = "\n".join(io.open(OUT / n, encoding="utf-8", newline="").read() for n, _ in written)
    if joined != text:
        print("拼接结果与原文不一致，已中止（未删除 db.js）")
        return 1

    SRC.unlink()
    print(f"已写出 {len(parts)} 个文件，自检逐字节一致，已删除 db.js")
    for name, n in written:
        print(f"  {name:<22} {n:>5} 行")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
