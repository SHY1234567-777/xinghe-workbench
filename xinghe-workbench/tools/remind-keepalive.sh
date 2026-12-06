#!/bin/sh
# 星禾·教师智能工作台 · 提醒保活（常驻服务器 / cron）
#
# 线上工作台跑在「应用托管」的容器里，没人访问就会被回收，进程内的定时器
# 随之消失 —— 06:00 的每日待办、任务前提醒、21:00 闭环都会静默丢掉。
# 这个脚本每分钟叫一次线上服务：容器醒来后立刻按当天时间点补一遍，
# 发过的靠 lastSentDate / fired 去重，重复调用安全。
#
# 只记失败和每小时一次心跳，正常情况日志一天 24 行。

BASE="${REMIND_BASE:-https://xinghe-workbench-20448.app.workbuddy.host}"
SHARE="${REMIND_SHARE:-JTJCEA3UE7}"
TOKEN="${REMIND_TICK_TOKEN:-xinghe-tick-20448}"
LOG="${REMIND_KEEPALIVE_LOG:-/var/log/remind-keepalive.log}"

code=$(curl -s -m 20 -o /dev/null -w '%{http_code}' \
  "$BASE/api/remind/tick?sharecode=$SHARE&token=$TOKEN" 2>/dev/null)

if [ "$code" != "200" ]; then
  # 还没发布带 tick 的版本时返回 404：退化成「叫醒」，
  # 容器启动后 15 秒会自己补跑一次，效果一样
  wake=$(curl -s -m 20 -o /dev/null -w '%{http_code}' \
    "$BASE/health?sharecode=$SHARE" 2>/dev/null)
  [ "$wake" = "200" ] || echo "$(date '+%F %T') tick=$code wake=$wake FAIL" >> "$LOG"
fi

# 整点记一次心跳，方便确认 cron 真的在跑
if [ "$(date +%M)" = "00" ]; then
  echo "$(date '+%F %T') alive tick=$code" >> "$LOG"
fi
