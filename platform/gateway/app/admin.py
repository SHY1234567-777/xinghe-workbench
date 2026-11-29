"""命令行维护本地用户表。给管理员用，不需要浏览器。

用法（在 platform/gateway 目录下）：
    .venv/Scripts/python.exe -m app.admin list
    .venv/Scripts/python.exe -m app.admin bind <天关编号前 8 位或完整编号> 13800000000
    .venv/Scripts/python.exe -m app.admin role <天关编号> admin
    .venv/Scripts/python.exe -m app.admin unbind <天关编号>

编号可以在 list 里看到。绑定的含义：这个天关身份对应哪个云账号，当前只做记录，
不改变登录方式（老师进来以后还是用云账号同步数据）。
"""

from __future__ import annotations

import sys

from . import db


def find_by_prefix(prefix: str) -> list[dict]:
    rows = db.connection().execute(
        "SELECT * FROM users WHERE tianguan_sub LIKE ? ORDER BY first_login_at DESC", (prefix + "%",)
    ).fetchall()
    return [dict(r) for r in rows]


def one(prefix: str) -> dict:
    rows = find_by_prefix(prefix)
    if not rows:
        raise SystemExit("没有这个人：" + prefix)
    if len(rows) > 1:
        raise SystemExit("前缀对上了 %d 个人，写长一点：%s" % (len(rows), ", ".join(r["tianguan_sub"][:12] for r in rows)))
    return rows[0]


def cmd_list() -> None:
    rows = db.connection().execute(
        "SELECT * FROM users ORDER BY first_login_at DESC"
    ).fetchall()
    if not rows:
        print("用户表是空的。让老师先用天关登录一次，这里就会有记录。")
        return
    print("%-10s %-12s %-6s %-13s %-10s %s" % ("编号", "姓名", "角色", "云账号", "首次登录", "最近使用"))
    for r in rows:
        print("%-10s %-12s %-6s %-13s %-10s %s" % (
            r["tianguan_sub"][:8],
            (r["name"] or "")[:10],
            r["role"],
            r["cloud_phone"] or "-",
            (r["first_login_at"] or "")[:10],
            (r["last_seen_at"] or "-")[:16],
        ))


def cmd_bind(prefix: str, phone: str) -> None:
    user = one(prefix)
    phone = phone.strip()
    if phone and not (phone.isdigit() and len(phone) == 11):
        raise SystemExit("手机号要是 11 位数字")
    db.update_user(user["id"], {"cloud_phone": phone or None, "updated_at": db.now_iso()})
    db.log_audit("user.bind.cli", target_sub=user["tianguan_sub"], detail=phone)
    print("已绑定 %s（%s）→ %s" % (user["name"] or "", user["tianguan_sub"][:8], phone or "解绑"))


def cmd_role(prefix: str, role: str) -> None:
    if role not in ("member", "admin"):
        raise SystemExit("角色只能是 member 或 admin")
    user = one(prefix)
    db.update_user(user["id"], {"role": role, "updated_at": db.now_iso()})
    db.log_audit("user.role.cli", target_sub=user["tianguan_sub"], detail=role)
    print("已把 %s 设为 %s" % (user["name"] or "", role))


def main(argv: list[str]) -> None:
    db.init_db()
    if not argv or argv[0] == "list":
        cmd_list()
        return
    if argv[0] == "bind" and len(argv) == 3:
        cmd_bind(argv[1], argv[2])
        return
    if argv[0] == "unbind" and len(argv) == 2:
        cmd_bind(argv[1], "")
        return
    if argv[0] == "role" and len(argv) == 3:
        cmd_role(argv[1], argv[2])
        return
    print(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
