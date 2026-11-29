#!/usr/bin/env python3
"""iLink (微信 ClawBot) 主动推送可行性探针.

用途: 回答一个问题——老师给 bot 发过一条消息之后, context_token 能被复用多久、
能连续发几条。这决定了「用 ClawBot 替代 pushplus 做定时提醒」是否成立。

子命令:
  login              生成二维码并等待扫码, 成功后保存 bot_token
  listen             常驻长轮询, 收消息并记录 context_token (供 send 复用)
  send <文本>        用已记录的 context_token 发一条
  burst <条数> [秒]  连发若干条, 逐条记录结果 (默认间隔 3 秒)
  status             打印当前状态

所有状态写在 STATE_DIR, 日志追加到 probe.log。
"""

import base64
import json
import os
import random
import struct
import sys
import time
import urllib.error
import urllib.request

BASE = "https://ilinkai.weixin.qq.com"
STATE_DIR = os.environ.get("ILINK_STATE_DIR", "/root/cici-clawbot")
STATE_FILE = os.path.join(STATE_DIR, "state.json")
TOKEN_FILE = os.path.join(STATE_DIR, "bot_token.txt")
LOG_FILE = os.path.join(STATE_DIR, "probe.log")
QR_FILE = os.path.join(STATE_DIR, "qr.png")
LIVE_DIR = os.path.join(STATE_DIR, "live")
CHANNEL_VERSION = "2.0.0"


def live_put(name, data):
    """原子写, 供网页轮询读取."""
    os.makedirs(LIVE_DIR, exist_ok=True)
    path = os.path.join(LIVE_DIR, name)
    tmp = path + ".tmp"
    mode = "wb" if isinstance(data, bytes) else "w"
    kwargs = {} if isinstance(data, bytes) else {"encoding": "utf-8"}
    with open(tmp, mode, **kwargs) as f:
        f.write(data)
    os.replace(tmp, path)


def log(msg):
    line = "%s %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg)
    print(line, flush=True)
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def state_get():
    try:
        with open(STATE_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def state_put(**kw):
    st = state_get()
    st.update(kw)
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(st, f, ensure_ascii=False, indent=2)
    os.replace(tmp, STATE_FILE)
    return st


def read_token():
    try:
        with open(TOKEN_FILE, encoding="utf-8") as f:
            return f.read().strip()
    except OSError:
        return ""


def save_token(tok):
    with open(TOKEN_FILE, "w", encoding="utf-8") as f:
        f.write(tok)
    os.chmod(TOKEN_FILE, 0o600)


def uin():
    """官方要求: 随机 4 字节 -> uint32 -> base64."""
    return base64.b64encode(struct.pack("<I", random.getrandbits(32))).decode()


def api(method, path, payload=None, token=None, timeout=20):
    """返回 (ok, data_or_error)。不抛异常, 交调用方判断。"""
    url = BASE + path
    data = None
    headers = {
        "X-WECHAT-UIN": uin(),
        "AuthorizationType": "ilink_bot_token",
    }
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", "replace")
            data = json.loads(body) if body.strip() else {}
            # ret / errcode 非 0 视为业务失败, 不能只看 HTTP 200
            code = data.get("ret")
            if code is None:
                code = data.get("errcode")
            if code not in (None, 0):
                return False, data
            return True, data
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")[:400]
        return False, {"http_status": e.code, "body": body}
    except Exception as e:  # 网络层, 交给调用方重试
        return False, {"error": "%s: %s" % (type(e).__name__, e)}


def base_info():
    return {"channel_version": CHANNEL_VERSION}


def make_qr(url):
    import segno

    segno.make(url, error="m").save(QR_FILE, scale=8, border=4)
    log("二维码已生成: %s (%d 字节)" % (QR_FILE, os.path.getsize(QR_FILE)))
    return QR_FILE


def cmd_login():
    ok, data = api("GET", "/ilink/bot/get_bot_qrcode?bot_type=3")
    if not ok:
        log("获取二维码失败: %s" % data)
        return 1
    key = data.get("qrcode")
    img_url = data.get("qrcode_img_content")
    log("拿到二维码 key=%s" % key)
    log("扫码链接: %s" % img_url)
    make_qr(img_url)
    state_put(qrcode_key=key, qrcode_url=img_url, login_started_at=int(time.time()))

    deadline = time.time() + 8 * 60
    last = ""
    while time.time() < deadline:
        ok, st = api("GET", "/ilink/bot/get_qrcode_status?qrcode=" + key, timeout=40)
        if not ok:
            log("轮询扫码状态出错: %s" % st)
            time.sleep(2)
            continue
        cur = json.dumps(st, ensure_ascii=False)
        if cur != last:
            log("扫码状态: %s" % cur[:300])
            last = cur
        tok = st.get("bot_token")
        if tok:
            save_token(tok)
            state_put(
                bot_token_saved_at=int(time.time()),
                baseurl=st.get("baseurl") or BASE,
                account_id=st.get("account_id") or st.get("bot_id") or "",
            )
            log("登录成功, bot_token 已保存 (长度 %d)" % len(tok))
            # 立刻探一次会话, 判断 token 是"出生即失效"还是"用久了才失效"
            for attempt in (1, 2, 3):
                ok2, test = api(
                    "POST",
                    "/ilink/bot/getupdates",
                    {"get_updates_buf": "", "base_info": base_info()},
                    token=tok,
                    timeout=15,
                )
                log("登录后第 %d 次会话探测(%s): %s"
                    % (attempt, "ok" if ok2 else "fail",
                       json.dumps(test, ensure_ascii=False)[:240]))
                if ok2 and not test.get("errcode"):
                    break
                time.sleep(2)
            return 0
        time.sleep(1.5)
    log("扫码超时(8分钟), 请重新执行 login")
    return 2


def extract_text(msg):
    parts = []
    for item in msg.get("item_list") or []:
        if item.get("type") == 1 and item.get("text_item"):
            parts.append(str(item["text_item"].get("text") or ""))
    return "".join(parts)


def cmd_listen():
    token = read_token()
    if not token:
        log("没有 bot_token, 先跑 login")
        return 1
    cursor = state_get().get("cursor", "")
    log("开始长轮询收消息 (cursor=%s)" % (cursor[:24] or "空"))
    while True:
        ok, data = api(
            "POST",
            "/ilink/bot/getupdates",
            {"get_updates_buf": cursor, "base_info": base_info()},
            token=token,
            timeout=45,
        )
        if not ok:
            err = str(data)
            # 长轮询超时是正常的
            if "timed out" in err or "TimeoutError" in err:
                continue
            log("getupdates 失败: %s" % err[:300])
            time.sleep(3)
            continue
        if data.get("errcode") == -14:
            log("会话失效 errcode=-14 (session timeout), 需要重新扫码")
            live_put("status.txt", "invalid %d" % int(time.time()))
            return 3
        if data.get("get_updates_buf"):
            cursor = data["get_updates_buf"]
            state_put(cursor=cursor)
        for msg in data.get("msgs") or []:
            if msg.get("message_type") == 2:
                continue
            sender = msg.get("from_user_id") or msg.get("sender_id") or ""
            ctx = msg.get("context_token") or ""
            text = extract_text(msg)
            log("收到消息 from=%s ctx=%s text=%r" % (sender, (ctx[:16] + "...") if ctx else "无", text[:60]))
            if ctx:
                state_put(
                    to_user_id=sender,
                    context_token=ctx,
                    ctx_updated_at=int(time.time()),
                    ctx_from_text=text[:80],
                )
                log("已记录 context_token (长度 %d), 可用于主动发送" % len(ctx))


def send_once(text, token=None, ctx=None, to=None):
    st = state_get()
    token = token or read_token()
    ctx = ctx or st.get("context_token", "")
    to = to or st.get("to_user_id", "")
    if not (token and ctx and to):
        return False, {"error": "缺少 token / context_token / to_user_id"}
    payload = {
        "msg": {
            "from_user_id": "",
            "to_user_id": to,
            "client_id": "cici-%s" % random.getrandbits(48),
            "message_type": 2,
            "message_state": 2,
            "context_token": ctx,
            "item_list": [{"type": 1, "text_item": {"text": text}}],
        },
        "base_info": base_info(),
    }
    return api("POST", "/ilink/bot/sendmessage", payload, token=token, timeout=20)


def cmd_send(text):
    ok, data = send_once(text)
    log("发送%s: %s" % ("成功" if ok else "失败", json.dumps(data, ensure_ascii=False)[:300]))
    return 0 if ok else 1


def cmd_burst(count, gap):
    for i in range(1, count + 1):
        t0 = time.time()
        ok, data = send_once("测试消息 %d/%d · %s" % (i, count, time.strftime("%H:%M:%S")))
        cost = time.time() - t0
        log(
            "第 %d 条 %s 耗时 %.2fs 返回=%s"
            % (i, "成功" if ok else "失败", cost, json.dumps(data, ensure_ascii=False)[:200])
        )
        if not ok:
            log("在第 %d 条处中断" % i)
            return 1
        if i < count:
            time.sleep(gap)
    log("连发 %d 条全部成功" % count)
    return 0


def cmd_serve():
    """常驻: 二维码自动续期 -> 扫码成功 -> 转长轮询。给网页调用, 不会因过码而中断。"""
    import io

    import segno

    os.makedirs(LIVE_DIR, exist_ok=True)
    while True:
        if read_token():
            live_put("status.txt", "listening %d" % int(time.time()))
            rc = cmd_listen()
            if rc == 3:
                try:
                    os.remove(TOKEN_FILE)
                except OSError:
                    pass
                log("已清除失效 token, 重新进入扫码")
                continue
            return rc

        ok, data = api("GET", "/ilink/bot/get_bot_qrcode?bot_type=3")
        if not ok:
            log("取二维码失败: %s" % data)
            time.sleep(3)
            continue
        key = data.get("qrcode")
        url = data.get("qrcode_img_content")
        buf = io.BytesIO()
        segno.make(url, error="m").save(buf, kind="png", scale=8, border=4)
        live_put("qr.png", buf.getvalue())
        live_put("status.txt", "wait %d" % int(time.time()))
        log("二维码已刷新 (key=%s)" % key)

        # 按时间换码: 服务端每次 status 请求会 hold 约 30s, 用次数控制会拖到一小时
        deadline = time.time() + 80
        while time.time() < deadline:
            ok2, st = api("GET", "/ilink/bot/get_qrcode_status?qrcode=" + key, timeout=40)
            if not ok2:
                time.sleep(2)
                continue
            if st.get("bot_token"):
                save_token(st["bot_token"])
                state_put(
                    bot_token_saved_at=int(time.time()),
                    baseurl=st.get("baseurl") or BASE,
                    account_id=st.get("ilink_bot_id") or "",
                    wx_user_id=st.get("ilink_user_id") or "",
                )
                live_put("status.txt", "confirmed %d" % int(time.time()))
                log("登录成功 bot_id=%s, 转入监听" % st.get("ilink_bot_id"))
                break
            if st.get("status") == "expired":
                live_put("status.txt", "expired %d" % int(time.time()))
                log("二维码过期, 自动换新")
                break
            time.sleep(1)


def cmd_status():
    st = state_get()
    tok = read_token()
    log("state_dir=%s" % STATE_DIR)
    log("bot_token: %s" % ("已保存(长度 %d)" % len(tok) if tok else "无"))
    for k in ("account_id", "to_user_id", "context_token", "ctx_updated_at", "cursor"):
        v = st.get(k)
        if k == "context_token" and v:
            v = v[:16] + "...(长度 %d)" % len(st["context_token"])
        if k == "cursor" and v:
            v = v[:24] + "..."
        log("%s: %s" % (k, v))
    ts = st.get("ctx_updated_at")
    if ts:
        log("context_token 已存活 %.1f 小时" % ((time.time() - ts) / 3600.0))
    return 0


def main():
    os.makedirs(STATE_DIR, exist_ok=True)
    args = sys.argv[1:]
    if not args:
        print(__doc__)
        return 0
    cmd = args[0]
    if cmd == "login":
        return cmd_login()
    if cmd == "listen":
        return cmd_listen()
    if cmd == "serve":
        return cmd_serve()
    if cmd == "send":
        return cmd_send(args[1] if len(args) > 1 else "测试")
    if cmd == "burst":
        n = int(args[1]) if len(args) > 1 else 10
        gap = float(args[2]) if len(args) > 2 else 3.0
        return cmd_burst(n, gap)
    if cmd == "status":
        return cmd_status()
    print("未知子命令: %s" % cmd)
    return 2


if __name__ == "__main__":
    sys.exit(main())
