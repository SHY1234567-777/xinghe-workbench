#!/usr/bin/env python3
"""Cici 工作台 · 微信 ClawBot 提醒通道服务.

每个老师绑定一个属于自己的微信 ClawBot, 工作台通过它把提醒直接推进老师微信。

微信侧硬限制 (2026-11-25 实测):
  * 一条 context_token 最多连续发 10 条, 第 11 条返回 ret=-2 prepare failed
  * 老师每发来一条消息, context_token 刷新, 额度重置为 10 条
  * 所以每条提醒末尾都要提示老师回一个「1」

对外 HTTP API (除二维码图片外都需要 X-Cici-Token):
  POST /api/bind/start    {teacherId, teacherName}   开始绑定, 返回二维码 URL
  GET  /api/bind/status   ?teacherId=                绑定/激活状态
  POST /api/send          {teacherId, text}          主动发一条
  GET  /api/status        ?teacherId=                通道详情
  GET  /api/health                                   健康检查
  GET  /qr/<key>.png                                 绑定二维码 (key 为随机串)

凭据落地: <DATA_DIR>/clawbot.json (0600) + <DATA_DIR>/qr/<key>.png
"""

import base64
import json
import os
import random
import secrets
import struct
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

BASE = "https://ilinkai.weixin.qq.com"
CHANNEL_VERSION = "2.0.0"
DATA_DIR = os.environ.get("CLAWBOT_DATA_DIR", "/root/cici-clawbot/data")
STORE_FILE = os.path.join(DATA_DIR, "clawbot.json")
LOG_FILE = os.path.join(DATA_DIR, "clawbot.log")
QR_DIR = os.path.join(DATA_DIR, "qr")
API_TOKEN = os.environ.get("CLAWBOT_API_TOKEN", "")
PORT = int(os.environ.get("CLAWBOT_PORT", "8890"))
QUOTA = 10          # 一条 context_token 的可发条数
QR_TTL = 75         # 二维码存活秒数, 到点换新

# 老师发来的消息转发给工作台（对话读写数据）。
# 为空时不转发：服务仍然只做原来的提醒绑定，行为完全不变。
INBOUND_URL = os.environ.get("CLAWBOT_INBOUND_URL", "")
INBOUND_TOKEN = os.environ.get("WECHAT_INBOUND_TOKEN", "")

_lock = threading.RLock()


def log(msg):
    line = "%s %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg)
    print(line, flush=True)
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


# ---------------------------------------------------------------- 存储

def load_store():
    with _lock:
        try:
            with open(STORE_FILE, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return {"teachers": {}}


def save_store(data):
    with _lock:
        os.makedirs(DATA_DIR, exist_ok=True)
        tmp = STORE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.chmod(tmp, 0o600)
        os.replace(tmp, STORE_FILE)


def t_get(tid):
    return load_store()["teachers"].get(tid)


def t_patch(tid, **kw):
    with _lock:
        data = load_store()
        t = data["teachers"].setdefault(tid, {"createdAt": int(time.time())})
        t.update(kw)
        save_store(data)
        return t


# ---------------------------------------------------------------- iLink

def uin():
    return base64.b64encode(struct.pack("<I", random.getrandbits(32))).decode()


def api(path, payload=None, token=None, method="POST", timeout=25):
    data = None
    headers = {"X-WECHAT-UIN": uin(), "AuthorizationType": "ilink_bot_token"}
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", "replace")
            out = json.loads(body) if body.strip() else {}
            code = out.get("ret")
            if code is None:
                code = out.get("errcode")
            if code not in (None, 0):
                return False, out
            return True, out
    except urllib.error.HTTPError as e:
        return False, {"http": e.code, "body": e.read().decode("utf-8", "replace")[:300]}
    except Exception as e:
        return False, {"error": "%s: %s" % (type(e).__name__, e)}


def extract_text(msg):
    parts = []
    for item in msg.get("item_list") or []:
        if item.get("type") == 1 and item.get("text_item"):
            parts.append(str(item["text_item"].get("text") or ""))
    return "".join(parts)


# ---------------------------------------------------------------- 转发给工作台

def _msg_id(msg, sender):
    """稳定消息编号，给工作台去重用。

    微信侧字段名不固定，按可靠性依次退：message_id > msg_id > client_id >
    「发送者 + 时间」。最后一种在极端情况下会撞车，但比重复投递好。
    """
    for k in ("message_id", "msg_id", "client_id", "msgid"):
        v = msg.get(k)
        if v:
            return str(v)
    return "%s:%s" % (sender, msg.get("create_time") or msg.get("createTime") or "")


def forward_inbound(tid, text, msg):
    """把老师的消息丢给工作台。失败只记日志，绝不影响长轮询。"""
    if not INBOUND_URL:
        return

    def run():
        payload = {
            "teacherId": tid,
            "text": text,
            "messageId": _msg_id(msg, msg.get("from_user_id") or ""),
        }
        try:
            req = urllib.request.Request(
                INBOUND_URL,
                data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "x-inbound-token": INBOUND_TOKEN,
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=10) as resp:
                resp.read(2048)
            log("[%s] 已转发消息 %r" % (tid, text[:20]))
        except Exception as e:
            log("[%s] 转发失败 %s" % (tid, str(e)[:160]))

    threading.Thread(target=run, name="fwd-" + tid, daemon=True).start()


# ---------------------------------------------------------------- 每老师一个工作线程

class TeacherWorker(threading.Thread):
    """负责该老师的长轮询; 没有凭据时先走扫码绑定."""

    daemon = True

    def __init__(self, tid):
        super().__init__(name="w-" + tid)
        self.tid = tid
        self.stop_flag = False

    def stop(self):
        self.stop_flag = True

    def run(self):
        while not self.stop_flag:
            t = t_get(self.tid) or {}
            if not t.get("botToken"):
                if not self._bind():
                    return  # 绑定窗口结束，线程退出；老师再点绑定会重新拉起
            else:
                self._listen()

    # -- 扫码绑定
    def _bind(self):
        # 最多刷新 8 轮（约 10 分钟）。老师关了页面就没人扫了，
        # 线程必须自己退出，否则空账号会一直刷二维码、刷日志。
        for _round in range(8):
            if self.stop_flag:
                return
            ok, qr = api("/ilink/bot/get_bot_qrcode?bot_type=3", method="GET")
            if not ok:
                log("[%s] 取二维码失败 %s" % (self.tid, qr))
                time.sleep(3)
                continue
            key = qr.get("qrcode")
            url = qr.get("qrcode_img_content") or ""
            qr_name = secrets.token_hex(8) + ".png"
            try:
                import io

                import segno

                os.makedirs(QR_DIR, exist_ok=True)
                buf = io.BytesIO()
                segno.make(url, error="m").save(buf, kind="png", scale=8, border=4)
                tmp = os.path.join(QR_DIR, qr_name + ".tmp")
                with open(tmp, "wb") as f:
                    f.write(buf.getvalue())
                os.replace(tmp, os.path.join(QR_DIR, qr_name))
            except Exception as e:
                log("[%s] 生成二维码失败 %s" % (self.tid, e))
                time.sleep(3)
                continue

            t_patch(
                self.tid,
                qrcodeKey=key,
                qrcodeFile=qr_name,
                qrcodeAt=int(time.time()),
                bindState="wait",
                activated=False,
            )
            log("[%s] 二维码已生成, 等待扫码" % self.tid)

            deadline = time.time() + QR_TTL
            confirmed = False
            while time.time() < deadline and not self.stop_flag:
                ok2, st = api(
                    "/ilink/bot/get_qrcode_status?qrcode=" + key, method="GET", timeout=40
                )
                if not ok2:
                    time.sleep(2)
                    continue
                if st.get("bot_token"):
                    t_patch(
                        self.tid,
                        botToken=st["bot_token"],
                        botId=st.get("ilink_bot_id") or "",
                        wxUserId=st.get("ilink_user_id") or "",
                        bindState="confirmed",
                        boundAt=int(time.time()),
                        lastError="",
                    )
                    log("[%s] 绑定成功 bot=%s, 等老师发消息激活" % (self.tid, st.get("ilink_bot_id")))
                    confirmed = True
                    break
                if st.get("status") == "expired":
                    break
                time.sleep(1)
            if confirmed:
                return True
            log("[%s] 二维码过期, 换新" % self.tid)
        log("[%s] 绑定窗口结束(10 分钟), 线程退出; 老师再点绑定会重新开始" % self.tid)
        t_patch(self.tid, bindState="idle")
        return False

    # -- 长轮询收消息, 刷新 context_token
    def _listen(self):
        t = t_get(self.tid) or {}
        token = t.get("botToken")
        cursor = t.get("cursor", "")
        backoff = 0
        while not self.stop_flag:
            ok, data = api(
                "/ilink/bot/getupdates",
                {"get_updates_buf": cursor, "base_info": {"channel_version": CHANNEL_VERSION}},
                token=token,
                timeout=45,
            )
            if not ok:
                code = data.get("errcode") or data.get("ret")
                if code == -14:
                    log("[%s] 会话过期(-14), 需要重新绑定" % self.tid)
                    t_patch(self.tid, botToken="", bindState="expired", activated=False,
                            lastError="session expired")
                    return
                if "timed out" in str(data) or "TimeoutError" in str(data):
                    continue
                backoff = min(backoff + 1, 6)
                log("[%s] getupdates 失败 %s, %d 秒后重试" % (self.tid, str(data)[:160], backoff))
                time.sleep(backoff)
                continue
            backoff = 0
            if data.get("get_updates_buf"):
                cursor = data["get_updates_buf"]
                t_patch(self.tid, cursor=cursor)
            for msg in data.get("msgs") or []:
                if msg.get("message_type") == 2:
                    continue
                ctx = msg.get("context_token") or ""
                sender = msg.get("from_user_id") or ""
                text = extract_text(msg)
                if ctx:
                    t_patch(
                        self.tid,
                        toUserId=sender,
                        contextToken=ctx,
                        ctxAt=int(time.time()),
                        activated=True,
                        sentSinceCtx=0,
                        bindState="active",
                        lastActivateText=text[:40],
                        lastError="",
                    )
                    log("[%s] 收到老师消息 %r, context 已刷新, 额度重置 %d" % (self.tid, text[:20], QUOTA))
                    # 刷新完额度再转发：工作台回消息时用的就是刚更新的 context_token。
                    if text.strip():
                        forward_inbound(self.tid, text.strip(), msg)


class Manager:
    def __init__(self):
        self.workers = {}
        self.lock = threading.RLock()

    def ensure(self, tid):
        with self.lock:
            w = self.workers.get(tid)
            if not w or not w.is_alive():
                w = TeacherWorker(tid)
                w.start()
                self.workers[tid] = w
            return w

    def boot(self):
        for tid in load_store()["teachers"]:
            self.ensure(tid)
        log("已恢复 %d 位老师的通道" % len(self.workers))


MGR = Manager()


# ---------------------------------------------------------------- 发送

def send_text(tid, text):
    """返回 (ok, payload)。ok=False 时 payload 里带 reason, 便于上层决定降级."""
    t = t_get(tid) or {}
    token = t.get("botToken")
    ctx = t.get("contextToken")
    to = t.get("toUserId")
    if not token:
        return False, {"reason": "not_bound", "message": "老师还没绑定微信"}
    if not (ctx and to):
        return False, {"reason": "not_activated", "message": "老师还没给 bot 发过消息"}
    used = int(t.get("sentSinceCtx") or 0)
    if used >= QUOTA:
        return False, {"reason": "quota_exhausted", "message": "本轮 10 条已用完, 等老师回一句话"}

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
        "base_info": {"channel_version": CHANNEL_VERSION},
    }
    ok, data = api("/ilink/bot/sendmessage", payload, token=token, timeout=20)
    if ok:
        t_patch(tid, sentSinceCtx=used + 1, lastSendAt=int(time.time()), lastError="")
        return True, {"messageId": data.get("message_id"), "used": used + 1, "quota": QUOTA}
    code = data.get("ret") or data.get("errcode")
    if code == -2:
        t_patch(tid, sentSinceCtx=QUOTA, lastError="prepare failed(-2)")
        return False, {"reason": "quota_exhausted", "message": "微信拒绝(-2), 需老师回一句话", "raw": data}
    if code == -14:
        t_patch(tid, botToken="", bindState="expired", activated=False, lastError="session expired")
        return False, {"reason": "session_expired", "message": "会话过期, 需重新扫码", "raw": data}
    t_patch(tid, lastError=str(data)[:200])
    return False, {"reason": "send_failed", "message": "发送失败", "raw": data}


# ---------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    server_version = "cici-clawbot/1.0"

    def log_message(self, fmt, *args):
        pass

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def _authed(self):
        if not API_TOKEN:
            return True
        got = self.headers.get("X-Cici-Token") or ""
        if got == API_TOKEN:
            return True
        self._json(401, {"ok": False, "error": "unauthorized"})
        return False

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except ValueError:
            return {}

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Cici-Token")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()

    def do_GET(self):
        u = urlparse(self.path)
        path = u.path
        qs = parse_qs(u.query)
        if path == "/api/health":
            return self._json(200, {"ok": True, "teachers": len(load_store()["teachers"]),
                                    "workers": len(MGR.workers), "quota": QUOTA})
        if path.startswith("/qr/"):
            name = os.path.basename(path)[:-4]
            fp = os.path.join(QR_DIR, name + ".png")
            if not (name.isalnum() and os.path.isfile(fp)):
                return self._json(404, {"ok": False, "error": "not found"})
            with open(fp, "rb") as f:
                body = f.read()
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        if not self._authed():
            return
        if path == "/api/bind/status":
            tid = (qs.get("teacherId") or [""])[0]
            t = t_get(tid) or {}
            return self._json(200, {
                "ok": True,
                "bindState": t.get("bindState") or "none",
                "activated": bool(t.get("activated")),
                "qrcodeUrl": ("/qr/" + t["qrcodeFile"]) if t.get("qrcodeFile") else "",
                "botId": t.get("botId") or "",
                "used": int(t.get("sentSinceCtx") or 0),
                "quota": QUOTA,
                "lastError": t.get("lastError") or "",
            })
        if path == "/api/status":
            tid = (qs.get("teacherId") or [""])[0]
            t = t_get(tid) or {}
            return self._json(200, {
                "ok": True,
                "bound": bool(t.get("botToken")),
                "activated": bool(t.get("activated")),
                "used": int(t.get("sentSinceCtx") or 0),
                "quota": QUOTA,
                "ctxAgeHours": round((time.time() - t["ctxAt"]) / 3600, 2) if t.get("ctxAt") else None,
                "lastSendAt": t.get("lastSendAt"),
                "lastError": t.get("lastError") or "",
            })
        return self._json(404, {"ok": False, "error": "no route"})

    def do_POST(self):
        if not self._authed():
            return
        u = urlparse(self.path)
        body = self._body()
        tid = str(body.get("teacherId") or "").strip()
        if u.path == "/api/bind/start":
            if not tid:
                return self._json(400, {"ok": False, "error": "teacherId required"})
            t = t_get(tid) or {}
            if t.get("botToken") and t.get("activated"):
                return self._json(200, {"ok": True, "already": True, "bindState": "active"})
            t_patch(tid, teacherName=str(body.get("teacherName") or "")[:40])
            MGR.ensure(tid)
            for _ in range(20):
                t = t_get(tid) or {}
                if t.get("qrcodeFile"):
                    return self._json(200, {"ok": True, "bindState": t.get("bindState") or "wait",
                                            "qrcodeUrl": "/qr/" + t["qrcodeFile"],
                                            "ttl": QR_TTL})
                time.sleep(0.2)
            return self._json(503, {"ok": False, "error": "qrcode not ready"})
        if u.path == "/api/send":
            if not tid:
                return self._json(400, {"ok": False, "error": "teacherId required"})
            text = str(body.get("text") or "")
            if not text:
                return self._json(400, {"ok": False, "error": "text required"})
            ok, detail = send_text(tid, text[:1800])
            return self._json(200 if ok else 200, {"ok": ok, **detail})
        return self._json(404, {"ok": False, "error": "no route"})


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    os.makedirs(QR_DIR, exist_ok=True)
    log("服务启动 port=%d quota=%d 鉴权=%s" % (PORT, QUOTA, "开" if API_TOKEN else "关"))
    MGR.boot()
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
