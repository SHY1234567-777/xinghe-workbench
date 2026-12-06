#!/usr/bin/env python3
"""星禾·教师智能工作台 · 提醒守夜（只读）

每分钟的保活由 remind-keepalive.sh 负责；这个脚本负责「看得见」：
每天早上 06:25、晚上 21:25 把所有已激活的微信通道逐个查一遍，
把「今天到底发没发出去」记到 /var/log/remind-keepalive.log。

为什么要它：提醒是「一个进程服务所有老师」，某个人的通道断了、没登记、
没同步数据，只有逐个查 status 才看得出来；不查就只能等老师来投诉。

只读：不修改任何人的设置。要补登记请手动跑 `--repair`。

用法：
  python3 remind-guardian.py            # 巡检并记日志
  python3 remind-guardian.py --repair   # 额外给「已激活但没登记」的人补一条默认设置
"""
import json
import os
import sys
import time
import urllib.request

BASE = os.environ.get("REMIND_BASE", "https://xinghe-workbench-20448.app.workbuddy.host")
SHARE = os.environ.get("REMIND_SHARE", "JTJCEA3UE7")
TOKEN_FILE = "/root/cici-clawbot/.remind-token"
CLAWBOT_JSON = "/root/cici-clawbot/data/clawbot.json"
LOG = "/var/log/remind-keepalive.log"
BACKUP_DIR = "/root/cici-clawbot/backup"


def log(line):
    try:
        with open(LOG, "a") as f:
            f.write("%s %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), line))
    except Exception:
        pass


def token():
    with open(TOKEN_FILE) as f:
        return f.read().strip()


def call(action, body):
    req = urllib.request.Request(
        BASE + "/api/remind?sharecode=" + SHARE,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json", "x-asr-token": token()},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def is_test_account(name, tid):
    low = ("%s %s" % (name, tid)).lower()
    return any(k in low for k in ("test", "测试", "probe", "demo", "样例"))


def parse_hm(hm):
    try:
        h, m = str(hm).split(":")
        h, m = int(h), int(m)
        if 0 <= h <= 23 and 0 <= m <= 59:
            return h * 60 + m
    except Exception:
        pass
    return -1


def main():
    repair = "--repair" in sys.argv
    # 06 点、21 点这两次算「审计」，把每个人的发送结果都写进日志；
    # 其余整点只做补登记和异常记录，免得日志一天刷几百行。
    audit = "--audit" in sys.argv or time.strftime("%H") in ("06", "21")
    try:
        data = json.load(open(CLAWBOT_JSON))
    except Exception as e:
        log("GUARDIAN 读不到 clawbot.json：%s" % e)
        return 0

    teachers = data.get("teachers") or {}
    today = time.strftime("%Y-%m-%d")
    checked = ok = 0
    problems = []
    unregistered = []
    dump = {}
    now_min = int(time.strftime("%H")) * 60 + int(time.strftime("%M"))

    for tid, t in teachers.items():
        if not isinstance(t, dict) or not t.get("activated"):
            continue
        name = (t.get("teacherName") or "").strip() or tid[:6]
        checked += 1
        try:
            st = call("status", {"deviceKey": tid})
        except Exception as e:
            problems.append("%s 查询失败(%s)" % (name, e))
            continue
        if st.get("bound"):
            if st.get("teacherName"):
                name = str(st.get("teacherName"))
            dump[tid] = {
                "name": name, "time": st.get("time"), "scope": st.get("scope"),
                "preEnabled": st.get("preEnabled"), "preMinutes": st.get("preMinutes"),
                "wrapEnabled": st.get("wrapEnabled"), "wrapTime": st.get("wrapTime"),
                "enabled": st.get("enabled"), "hasPassword": st.get("hasPassword"),
                "phoneMasked": st.get("phoneMasked"), "snapshotAt": st.get("snapshotAt"),
            }

        if not st.get("bound"):
            unregistered.append(name)
            # 扫了码但登记没落库的人，通知永远收不到。补一条默认设置：
            # 时间 06:00、提前 60 分钟、21:00 收尾——扫码这个动作本身就代表要收提醒。
            # 测试号不补，免得半夜给测试微信发消息。
            if repair and not is_test_account(name, tid):
                try:
                    call("register", {
                        "deviceKey": tid, "clawbotId": tid, "time": "06:00",
                        "scope": "todo", "preEnabled": True, "preMinutes": 60,
                        "wrapEnabled": True, "wrapTime": "21:00",
                        "enabled": True, "teacherName": name,
                    })
                    log("GUARDIAN 补登记：%s" % name)
                except Exception as e:
                    log("GUARDIAN 补登记失败 %s：%s" % (name, e))
            continue

        due = parse_hm(st.get("time") or "06:00")
        if st.get("lastSentDate") == today:
            ok += 1
            if audit:
                log("AUDIT %s 早报已发 %s（%s 件）"
                    % (name, st.get("lastSentAt") or "?", st.get("lastCount") or 0))
        else:
            # 只有「过了他自己设的时间 30 分钟还没发」才算问题；
            # 有人把早报设在 08:30，06:25 巡检时人家本来就还没到点
            if due >= 0 and now_min >= due + 30:
                problems.append("%s 早报未发（设定 %s，现已 %s）"
                                % (name, st.get("time") or "?", time.strftime("%H:%M")))

        if st.get("wrapEnabled") is not False and st.get("lastWrapDate") != today:
            wdue = parse_hm(st.get("wrapTime") or "21:00")
            if wdue >= 0 and now_min >= wdue + 30:
                problems.append("%s 收尾未发（设定 %s）" % (name, st.get("wrapTime") or "?"))

        if st.get("enabled") is False:
            problems.append("%s 提醒被关闭" % name)
        if st.get("hasPassword") is False and not st.get("snapshotAt"):
            problems.append("%s 没有数据（没密码也没快照）" % name)
        if st.get("lastError"):
            problems.append("%s 报错：%s" % (name, st.get("lastError")[:60]))

    bits = []
    if audit:
        bits.append("共 %d 人，已发 %d" % (checked, ok))
        # 每天留一份「谁绑着、设的几点」的副本：容器一旦被重新发布清空
        # data/remind.json，可以照这份把所有人重新登记回来（密码和快照拿不到，
        # 但时间/开关/通道都在，用户下次打开工作台就恢复正常）
        try:
            os.makedirs(BACKUP_DIR, exist_ok=True)
            with open(os.path.join(BACKUP_DIR, "remind-%s.json" % today), "w") as f:
                json.dump(dump, f, ensure_ascii=False, indent=1)
        except Exception as e:
            bits.append("备份失败(%s)" % e)
    if unregistered:
        bits.append("未登记 %s" % "、".join(unregistered))
    if audit and problems:
        bits.append("异常：%s" % "；".join(problems))
    if bits:
        log("AUDIT %s %s" % (today, "，".join(bits)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
