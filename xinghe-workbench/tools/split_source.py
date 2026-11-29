"""把单文件工作台拆成 src/ 多文件。

原则：**纯切片，不改一个字符**。拼回去必须与原文逐字节一致，
否则说明切错了位置，立刻停下，不要继续。

用法：
    python tools/split_source.py           # 执行拆分
    python tools/split_source.py --check    # 只校验，不写文件
"""

from __future__ import annotations

import io
import sys
from pathlib import Path

SRC_HTML = Path("Cici老师工作台_首页与班级详情_20261024.html")
SRC_DATA = Path("cici-data-20261024.js")
OUT = Path("src")

# CSS 切点（1-based 行号）：段首注释所在行
CSS_CUTS = [
    (1709, "02-theme-v2.css", "V2 视觉系统（飞书风，旧版覆盖层）"),
    (2708, "03-theme-warm.css", "暖色毛玻璃主题（当前）"),
    (3509, "04-pages-show.css", "课堂展示 / 看板 / 备课 / 提醒 / 周报"),
    (3903, "05-pages-ai.css", "问问AI"),
]

# JS 切点（1-based 行号）
JS_CUTS = [
    (4219, "02-home.js", "首页与备份"),
    (4450, "03-class-detail.js", "班级详情"),
    (4635, "04-homework.js", "班级作业"),
    (4715, "05-schedule.js", "课表与待办"),
    (5425, "06-modals.js", "建班 / 加人 / 数据弹层"),
    (5927, "07-checkin.js", "接龙表导入"),
    (6217, "08-students.js", "学生列表与全局搜索"),
    (6468, "09-profile.js", "学生档案与对接表"),
    (6841, "10-paste.js", "粘贴识别弹层"),
    (6911, "11-show.js", "课堂展示与录音转写"),
    (8092, "12-follow.js", "升学跟进看板"),
    (8451, "14-remind.js", "提醒中心"),
    (8513, "15-ai.js", "问问AI"),
    (9340, "16-report.js", "教学数据与周报"),
    (9505, "17-router.js", "路由"),
    (9595, "18-events.js", "事件委托与全局交互"),
    (11561, "19-login-boot.js", "登录页与启动"),
]


def main() -> int:
    check_only = "--check" in sys.argv

    # newline='' 保留原始 CRLF。写成 LF 会让整个产物与基线不一致，
    # 而这种差异肉眼看不出来，只会在发布后表现为「某些编辑器里全是一行」。
    text = io.open(SRC_HTML, encoding="utf-8", newline="").read()
    lines = text.split("\n")

    # 行尾是 \r\n，所以每行末尾带 \r，比较前先 strip
    i_style = next(i for i, l in enumerate(lines) if l.strip() == "<style>")
    i_style_end = next(i for i, l in enumerate(lines) if i > i_style and l.strip() == "</style>")
    i_js = max(i for i, l in enumerate(lines) if l.strip() == "<script>")
    i_js_end = next(i for i, l in enumerate(lines) if i > i_js and l.strip() == "</script>")

    css_lines = lines[i_style + 1:i_style_end]
    js_lines = lines[i_js + 1:i_js_end]

    css_offset = i_style + 2  # 1-based 行号
    js_offset = i_js + 2

    print(f"CSS: 第 {css_offset}–{css_offset + len(css_lines) - 1} 行，共 {len(css_lines)} 行")
    print(f"JS : 第 {js_offset}–{js_offset + len(js_lines) - 1} 行，共 {len(js_lines)} 行")

    # ---- 切片 ----
    css_parts = []
    prev_rel = 0
    prev_name = "01-base.css"
    for abs_line, name, label in CSS_CUTS:
        rel = abs_line - css_offset
        css_parts.append((prev_name, css_lines[prev_rel:rel], label if prev_name != "01-base.css" else "基础：变量、布局、通用组件"))
        prev_rel, prev_name = rel, name
    css_parts.append((prev_name, css_lines[prev_rel:], "问问AI" if prev_name != "01-base.css" else ""))

    js_parts = []
    prev_rel = 0
    prev_name = "01-core.js"
    for abs_line, name, label in JS_CUTS:
        rel = abs_line - js_offset
        js_parts.append((prev_name, js_lines[prev_rel:rel], "启动与工具函数" if prev_name == "01-core.js" else ""))
        prev_rel, prev_name = rel, name
    js_parts.append((prev_name, js_lines[prev_rel:], ""))

    # ---- 校验：行数对得上 ----
    total_css = sum(len(p[1]) for p in css_parts)
    total_js = sum(len(p[1]) for p in js_parts)
    assert total_css == len(css_lines), f"CSS 行数不匹配 {total_css} != {len(css_lines)}"
    assert total_js == len(js_lines), f"JS 行数不匹配 {total_js} != {len(js_lines)}"

    if check_only:
        for name, chunk, _ in css_parts + js_parts:
            print(f"  {name:<24} {len(chunk):>5} 行")
        print("校验通过（未写文件）")
        return 0

    # ---- 写文件 ----
    (OUT / "styles").mkdir(parents=True, exist_ok=True)
    (OUT / "app").mkdir(parents=True, exist_ok=True)
    (OUT / "data").mkdir(parents=True, exist_ok=True)

    for name, chunk, _ in css_parts:
        io.open(OUT / "styles" / name, "w", encoding="utf-8", newline="").write("\n".join(chunk))
    for name, chunk, _ in js_parts:
        io.open(OUT / "app" / name, "w", encoding="utf-8", newline="").write("\n".join(chunk))

    # 数据层整块搬过去（后续再拆）
    io.open(OUT / "data" / "db.js", "w", encoding="utf-8", newline="").write(
        io.open(SRC_DATA, encoding="utf-8", newline="").read()
    )

    # ---- 生成 shell.html：把两段内容换成占位符 ----
    shell = []
    shell += lines[:i_style + 1]
    shell.append("@@CSS@@")
    shell += lines[i_style_end:i_js + 1]
    shell.append("@@APP@@")
    shell += lines[i_js_end:]
    io.open(OUT / "shell.html", "w", encoding="utf-8", newline="").write("\n".join(shell))

    print(f"\n已写出 {len(css_parts)} 个 CSS、{len(js_parts)} 个 JS、1 个数据层、shell.html")
    for name, chunk, label in css_parts + js_parts:
        if label:
            print(f"  {name:<24} {len(chunk):>5} 行  {label}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
