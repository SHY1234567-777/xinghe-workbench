#!/bin/sh
# 星禾·教师智能工作台 · 每天核一次「到底发没发」
#
# 定时器的日志只留在容器的 data/remind.log 里，外部看不到；
# 但 /health 的 remind.lastTick 始终是「最后一条日志」，所以用它取证：
#   - 已推送 N 件待办  → 早上那条发出去了
#   - 已推送今日收尾    → 晚上闭环发出去了
#   - 今日待办为空，跳过 → 发了但没内容（说明快照里今天没事可做）
#   - 提醒定时器已启动  → 这次是重启后的启动行，说明前面没跑
# 06:10 / 21:10 各记一行到 /var/log/remind-keepalive.log。

BASE="${REMIND_BASE:-https://xinghe-workbench-20448.app.workbuddy.host}"
SHARE="${REMIND_SHARE:-JTJCEA3UE7}"
LOG="${REMIND_KEEPALIVE_LOG:-/var/log/remind-keepalive.log}"

body=$(curl -s -m 20 "$BASE/health?sharecode=$SHARE" 2>/dev/null)
tick=$(printf '%s' "$body" | sed -n 's/.*"lastTick":"\([^"]*\)".*/\1/p')
echo "$(date '+%F %T') CHECK ${tick:-no-response}" >> "$LOG"
