# -*- coding: utf-8 -*-
"""微信数据桥（本地版专用）

把 wechatauto（微信 4.x 本地数据库解密）包成「stdin 传 JSON、stdout 回 JSON」的
单次命令，供 Node 的 lib/wechat.js 调用。返回字段对齐工作台前端已有的结构，
这样网页、路由、解析逻辑都不用改。

用法（由 Node 自动调用，不需要手工跑）：
    python wechat_bridge.py doctor
    echo {"action":"conversations","limit":50} | python wechat_bridge.py

约定：
  * 只读。不做任何发送/点击，绝不操作微信界面。
  * stdout 只输出一行 JSON；日志走 stderr（Node 只读 stdout）。
  * 错误统一 {ok:false, code, message}，不抛栈给上层。
  * 消息正文只在 messages/search 返回，doctor 等诊断接口不含任何聊天内容。
"""

from __future__ import annotations

import json
import os
import sys
import time
import traceback

# 只读工具：任何异常都不该让 Node 侧拿到半截输出
def out(obj):
    # Windows 控制台默认 GBK，群名/消息里的 emoji 用 ensure_ascii=False 直接写会抛
    # UnicodeEncodeError，导致整次读取失败。改成 ASCII 转义输出，Node 侧 JSON.parse
    # 会自动还原成中文和 emoji，功能完全不受影响。
    sys.stdout.write(json.dumps(obj, ensure_ascii=True))
    sys.stdout.write("\n")
    sys.stdout.flush()


def fail(code, message):
    out({"ok": False, "code": code, "message": message})
    sys.exit(0)


def _lib():
    try:
        from wechatauto.db import WeChatDB  # noqa: F401
        import wechatauto
        return wechatauto
    except Exception as e:  # 没装库 / 依赖缺
        fail("NoLib", "微信读取库没装好：%s" % e)


# ---------- 类型映射：库给的是中文类型名 ----------

def kind_of(type_name):
    t = str(type_name or "")
    if t == "文本":
        return "text"
    if "图片" in t:
        return "image"
    if "语音" in t:
        return "voice"
    if "视频" in t:
        return "video"
    if "表情" in t:
        return "emoji"
    if "系统" in t:
        return "system"
    if "引用" in t:
        return "quote"
    if "位置" in t:
        return "location"
    if "名片" in t:
        return "card"
    if "文件" in t or "链接" in t or "卡片" in t or "小程序" in t:
        return "file"
    return "other"


# ---------- 数据库会话 ----------

class Ctx(object):
    def __init__(self, db):
        self.db = db
        self.me = db.wxid
        self._names = None
        self._self_ids = None

    def self_ids(self):
        """自己的 sender_id。

        微信 4.x 里自己发的消息 sender_username 常为空，只能靠 real_sender_id 认。
        最可靠的锚点：**文件传输助手**里的每一条都是自己发的，取它的 sender_id。
        没有 filehelper 记录时退回「在多个私聊都出现」的频率判断。
        """
        if self._self_ids is None:
            ids = set()
            try:
                for r in self.db.get_messages("filehelper", limit=20) or []:
                    sid = r.get("sender_id")
                    if sid:
                        ids.add(sid)
            except Exception:
                pass
            if not ids:
                seen_in = {}
                for s in self.db.get_sessions(10) or []:
                    u = s.get("username") or ""
                    if not u or "@chatroom" in u:
                        continue
                    got = set()
                    for r in self.db.get_messages(u, limit=30) or []:
                        sid = r.get("sender_id")
                        if sid:
                            got.add(sid)
                    for sid in got:
                        seen_in[sid] = seen_in.get(sid, 0) + 1
                ids = {sid for sid, n in seen_in.items() if n >= 2}
            ids.add(2)
            self._self_ids = ids
        return self._self_ids

    def names(self):
        """wxid → 显示名（备注优先，其次昵称）。"""
        if self._names is None:
            m = {}
            try:
                for k, v in (self.db.nickname_map() or {}).items():
                    if v:
                        m[k] = v
            except Exception:
                pass
            self._names = m
        return self._names

    def group_names(self):
        """群 wxid → 群名。"""
        m = {}
        try:
            for g in self.db.get_groups() or []:
                u = g.get("username") or ""
                if u:
                    m[u] = g.get("name") or ""
        except Exception:
            pass
        return m

    def member_names(self, chatroom):
        """群成员 wxid → 显示名（备注 > 昵称）。"""
        m = {}
        try:
            for x in self.db.get_group_members(chatroom) or []:
                u = x.get("username") or ""
                if u:
                    m[u] = x.get("remark") or x.get("nick_name") or ""
        except Exception:
            pass
        return m


def open_db():
    wechatauto = _lib()
    try:
        db = wechatauto.WeChatDB()
        return Ctx(db)
    except Exception as e:
        fail("NoDB", "读不到微信数据库：%s（微信要登录着；数据目录不对也会这样）" % e)


# ---------- 各动作 ----------

def act_doctor(_payload):
    t0 = time.time()
    wechatauto = _lib()
    from wechatauto.db import list_accounts, auto_detect_db_dir

    db_dir = auto_detect_db_dir()
    accs = list_accounts() if db_dir else []
    res = {
        "ok": True,
        "python": sys.version.split()[0],
        "lib": getattr(wechatauto, "__version__", ""),
        "dbDir": db_dir or "",
        "accounts": len(accs),
        "account": accs[0].get("account") if accs else "",
        "wxid": accs[0].get("wxid") if accs else "",
        "wechatRunning": _wechat_running(),
        "keyOk": False,
        "groups": 0,
        "chats": 0,
        "elapsedMs": 0,
    }
    if not db_dir:
        res["message"] = "没找到微信数据目录，确认这台电脑装的是微信 4.x 并已登录过"
        res["elapsedMs"] = int((time.time() - t0) * 1000)
        out(res)
        return
    if not accs:
        res["message"] = "数据目录在，但没有已登录的账号目录"
        res["elapsedMs"] = int((time.time() - t0) * 1000)
        out(res)
        return
    try:
        ctx = open_db()
        sess = ctx.db.get_sessions(1)
        res["keyOk"] = True
        res["groups"] = len(ctx.db.get_groups() or [])
        res["chats"] = len(ctx.db.list_message_chats() or [])
        res["sessions"] = len(sess)
    except SystemExit:
        raise
    except Exception as e:
        res["ok"] = False
        res["message"] = "密钥/解密失败：%s" % e
    res["elapsedMs"] = int((time.time() - t0) * 1000)
    out(res)


def _wechat_running():
    try:
        import psutil
        for p in psutil.process_iter(["name"]):
            n = (p.info.get("name") or "").lower()
            if n in ("weixin.exe", "wechat.exe"):
                return True
    except Exception:
        pass
    return False


def act_accounts(_payload):
    from wechatauto.db import list_accounts
    accs = list_accounts() or []
    items = []
    for a in accs:
        items.append({
            "accountId": a.get("account") or "",
            "wxid": a.get("wxid") or "",
            "lastActivityMs": int((a.get("last_activity") or 0) * 1000),
        })
    out({"ok": True, "items": items})


def act_conversations(payload):
    ctx = open_db()
    limit = int(payload.get("limit") or 60)
    gnames = ctx.group_names()
    names = ctx.names()
    items = []
    for s in ctx.db.get_sessions(limit) or []:
        u = s.get("username") or ""
        if not u:
            continue
        is_group = "@chatroom" in u
        name = gnames.get(u) if is_group else (names.get(u) or "")
        items.append({
            "id": u,
            "name": name or s.get("last_sender") or u,
            "isGroup": is_group,
            "unread": int(s.get("unread") or 0),
            "lastTimeMs": int((s.get("last_time") or 0) * 1000),
            "summary": (s.get("summary") or "")[:60],
        })
    out({"ok": True, "items": items})


def act_groups(payload):
    ctx = open_db()
    limit = int(payload.get("limit") or 200)
    items = []
    for g in (ctx.db.get_groups() or [])[:limit]:
        items.append({
            "id": g.get("username") or "",
            "name": g.get("name") or "",
            "memberCount": int(g.get("member_count") or 0),
        })
    out({"ok": True, "items": items})


def act_group_members(payload):
    ctx = open_db()
    conv = str(payload.get("conversation") or "")
    if not conv:
        fail("BadArg", "缺 conversation")
    items = []
    for x in ctx.db.get_group_members(conv) or []:
        items.append({
            "id": x.get("username") or "",
            "name": x.get("remark") or x.get("nick_name") or "",
            "isOwner": bool(x.get("is_owner")),
        })
    out({"ok": True, "items": items})


def _to_msg(ctx, conv, row, display):
    content = row.get("content")
    text = content if isinstance(content, str) else str(content or "")
    kind = kind_of(row.get("type"))
    su = row.get("sender_username") or ""
    sid = row.get("sender_id")
    is_send = (su == ctx.me) or (sid in ctx.self_ids())
    return {
        "id": "%s:%s" % (conv, row.get("local_id")),
        "kind": kind,
        "sender": su,
        "senderName": display or "",
        "isSend": bool(is_send),
        "timeMs": int((row.get("create_time") or 0) * 1000),
        "content": text if kind == "text" else "",
        "rawType": row.get("type"),
    }


def _display_map(ctx, conv):
    """发件人 wxid → 显示名。

    以全局 contact 表（备注优先）打底，再用群成员表覆盖：成员表里带的是该群的
    备注/昵称，更贴近老师看到的；而已经退群的人只在全局表里有，靠打底兜住，
    否则这些历史消息的发送者会变成空名字，认不出学生。
    """
    base = dict(ctx.names())
    if "@chatroom" in conv:
        base.update(ctx.member_names(conv))
    return base


def pull_messages(ctx, conv, since_ms, until_ms, want):
    """按时间窗取消息（升序返回）。库是按 sort_seq 倒序分页，这里翻页到窗口外。"""
    page = 200
    offset = 0
    keep = []
    seen = 0
    hard_cap = max(want * 4, 2000)
    while True:
        rows = ctx.db.get_messages(conv, limit=page, offset=offset) or []
        if not rows:
            break
        stop = False
        for r in rows:
            ts = int((r.get("create_time") or 0) * 1000)
            seen += 1
            if ts > until_ms:
                continue
            if ts < since_ms:
                stop = True
                break
            keep.append(r)
        if stop or len(rows) < page or seen >= hard_cap or len(keep) >= want:
            break
        offset += page
    keep.sort(key=lambda r: (r.get("create_time") or 0, r.get("local_id") or 0))
    if want and len(keep) > want:
        keep = keep[-want:]
    disp = _display_map(ctx, conv)
    return [_to_msg(ctx, conv, r, disp.get(r.get("sender_username") or "", "")) for r in keep]


def act_messages(payload):
    ctx = open_db()
    conv = str(payload.get("conversation") or "")
    if not conv:
        fail("BadArg", "缺 conversation")
    since = int(payload.get("sinceMs") or 0)
    until = int(payload.get("untilMs") or (time.time() * 1000))
    want = int(payload.get("limit") or 500)
    if since <= 0:
        since = until - 48 * 3600 * 1000
    items = pull_messages(ctx, conv, since, until, want)
    out({"ok": True, "items": items, "count": len(items)})


def act_contacts(payload):
    ctx = open_db()
    kw = str(payload.get("keyword") or "").strip()
    limit = int(payload.get("limit") or 50)
    items = []
    if kw:
        for c in ctx.db.search_contact(kw) or []:
            items.append({
                "id": c.get("username") or "",
                "name": c.get("remark") or c.get("nick_name") or "",
            })
    else:
        names = ctx.names()
        for u, n in list(names.items())[:limit]:
            items.append({"id": u, "name": n})
    out({"ok": True, "items": items[:limit]})


def act_search(payload):
    """跨会话搜消息：先按联系人/群名过滤会话，再拉时间窗内的消息做关键词过滤。

    不做全库扫（631 个会话 × N 条太慢）——只扫最近的会话；contact 给了名字时
    先缩小到匹配的会话。
    """
    ctx = open_db()
    hours = float(payload.get("hours") or 72)
    kw = str(payload.get("keyword") or "").strip().lower()
    contact = str(payload.get("contact") or "").strip().lower()
    limit = max(1, min(int(payload.get("limit") or 80), 150))
    until = int(time.time() * 1000)
    since = until - int(hours * 3600 * 1000)

    gnames = ctx.group_names()
    names = ctx.names()
    sess = ctx.db.get_sessions(200) or []
    targets = []
    for s in sess:
        u = s.get("username") or ""
        if not u:
            continue
        nm = gnames.get(u) if "@chatroom" in u else names.get(u)
        nm = nm or s.get("last_sender") or ""
        if contact and contact not in (nm or "").lower() and contact not in u.lower():
            continue
        targets.append((u, nm or u))
        if len(targets) >= 40:
            break

    hit = []
    for u, nm in targets:
        for m in pull_messages(ctx, u, since, until, 400):
            if m["kind"] != "text":
                continue
            t = (m["content"] or "")
            if kw and kw not in t.lower():
                continue
            hit.append({
                "timeMs": m["timeMs"],
                "conversation": u,
                "conversationName": nm,
                "from": "我" if m["isSend"] else (m["senderName"] or m["sender"]),
                "text": t[:300],
            })
    hit.sort(key=lambda x: x["timeMs"])
    total = len(hit)
    if len(hit) > limit:
        hit = hit[-limit:]
    out({"ok": True, "totalMatched": total, "returned": len(hit), "items": hit,
         "truncated": total > len(hit)})


def act_direct_inbox(payload):
    """一次进程内扫完最近私聊（周自评 / 学生信息表都走这条）。

    鸿雁当年是一条 export 命令导全部私聊；这里同样只起一次进程，避免
    「每个会话一次 Python 启动」把几十秒拖成几分钟。
    """
    ctx = open_db()
    hours = float(payload.get("hours") or 72)
    hours = max(1.0, min(hours, 24 * 31))
    requested_chats = int(payload.get("chats", 40))
    # chats=0 means scan every private session that can have a message in the
    # requested window. The old hard cap of 40 dropped valid forms whenever a
    # teacher had more than 40 active student conversations.
    scan_all = requested_chats <= 0
    limit_chats = 1000000 if scan_all else max(1, min(requested_chats, 120))
    until = int(time.time() * 1000)
    since = until - int(hours * 3600 * 1000)

    names = ctx.names()
    msgs = []
    scanned = 0
    for s in ctx.db.get_sessions(limit_chats + 40) or []:
        u = s.get("username") or ""
        if not u or "@chatroom" in u:
            continue          # 只扫私聊
        if not scan_all and scanned >= limit_chats:
            break
        # SessionTable is ordered by recent activity. A stale session cannot
        # contain a message in the selected window, so skip it without opening
        # its message table. Keep scanning rather than relying on ordering for
        # databases produced by older WeChat versions.
        last_time = float(s.get("last_time") or 0)
        if last_time and last_time * 1000 < since:
            continue
        scanned += 1
        cname = names.get(u) or s.get("last_sender") or u
        for m in pull_messages(ctx, u, since, until, 400):
            if m["kind"] != "text":
                continue
            m["conversation"] = u
            m["conversationName"] = cname
            msgs.append(m)
    msgs.sort(key=lambda x: x["timeMs"])
    out({"ok": True, "items": msgs, "count": len(msgs), "chats": scanned,
         "sinceMs": since, "untilMs": until})


ACTIONS = {
    "doctor": act_doctor,
    "accounts": act_accounts,
    "conversations": act_conversations,
    "groups": act_groups,
    "groupMembers": act_group_members,
    "messages": act_messages,
    "directInbox": act_direct_inbox,
    "contacts": act_contacts,
    "search": act_search,
}


def main():
    payload = {}
    action = "doctor"
    try:
        raw = sys.stdin.read()
        if raw.strip():
            payload = json.loads(raw)
            action = str(payload.get("action") or "doctor")
    except Exception as e:
        fail("BadJSON", "入参不是合法 JSON：%s" % e)
    # 也允许 `python wechat_bridge.py doctor` 这种直调（调试用）
    if len(sys.argv) > 1 and sys.argv[1] in ACTIONS:
        action = sys.argv[1]
    if action not in ACTIONS:
        fail("BadAction", "不认识的动作：%s" % action)
    try:
        ACTIONS[action](payload)
    except SystemExit:
        raise
    except Exception as e:
        traceback.print_exc(file=sys.stderr)
        fail("Error", "%s: %s" % (type(e).__name__, e))


if __name__ == "__main__":
    main()
