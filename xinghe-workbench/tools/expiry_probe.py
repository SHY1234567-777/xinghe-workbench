#!/usr/bin/env python3
"""context_token 有效期探针.

微信限制里有一条没验证: context_token 超过 24 小时是否失效。
如果失效, 老师每天都必须回一句话; 如果不失效, 只要没发满 10 条就能一直推。

做法: 到点先把测试账号的额度计数清零（排除"额度用完"的干扰），
再用现存 context_token 发一条，把结果写进 expiry.log。

挂 cron:
  0 23 * * *  ... expiry_probe.py 11h
  0 9  * * *  ... expiry_probe.py 21h
  0 14 * * *  ... expiry_probe.py 26h
"""

import json
import os
import sys
import time
import urllib.request

DATA = "/root/cici-clawbot/data/clawbot.json"
LOG = "/root/cici-clawbot/data/expiry.log"
API = "http://127.0.0.1:8890"
TID = "t_test001"


def log(msg):
    line = "%s %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg)
    print(line, flush=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")


def api_token():
    with open("/root/cici-clawbot/env", encoding="utf-8") as f:
        for line in f:
            if line.startswith("CLAWBOT_API_TOKEN="):
                return line.split("=", 1)[1].strip()
    return ""


def reset_quota():
    d = json.load(open(DATA, encoding="utf-8"))
    t = d["teachers"].get(TID)
    if not t:
        return None
    t["sentSinceCtx"] = 0
    tmp = DATA + ".tmp"
    json.dump(d, open(tmp, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    os.replace(tmp, DATA)
    return t.get("ctxAt")


def main():
    label = sys.argv[1] if len(sys.argv) > 1 else "?"
    ctx_at = reset_quota()
    if not ctx_at:
        log("[%s] 没有测试账号凭据" % label)
        return 1
    age_h = (time.time() - ctx_at) / 3600.0
    body = json.dumps({"teacherId": TID, "text": "有效期探针 %s（会话已存活 %.1f 小时）" % (label, age_h)}).encode()
    req = urllib.request.Request(
        API + "/api/send",
        data=body,
        method="POST",
        headers={"Content-Type": "application/json", "X-Cici-Token": api_token()},
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            out = json.loads(r.read().decode())
        if out.get("ok"):
            log("[%s] 存活 %.1f 小时 -> 发送成功 messageId=%s" % (label, age_h, out.get("messageId")))
        else:
            log("[%s] 存活 %.1f 小时 -> 失败 reason=%s raw=%s" % (label, age_h, out.get("reason"), str(out.get("raw") or out)[:160]))
    except Exception as e:
        log("[%s] 存活 %.1f 小时 -> 异常 %s: %s" % (label, age_h, type(e).__name__, e))
    return 0


if __name__ == "__main__":
    sys.exit(main())
