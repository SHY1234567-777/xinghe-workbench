# 星禾·教师智能工作台 · 提醒保活（Windows 兜底）
#
# 线上容器没人访问会被回收，06:00 的定时器就不存在了。
# 这台电脑开着的时候，每 5 分钟叫一次线上服务；关机就由别的常驻机器负责
# （见 remind-keepalive.sh，建议挂在真正的服务器上）。
#
# 注册计划任务（管理员 PowerShell 执行一次）：
#   schtasks /create /tn "星禾提醒保活" /sc minute /mo 5 /f ^
#     /tr "powershell -NoProfile -ExecutionPolicy Bypass -File D:\AI\星禾教师工作台\xinghe-workbench\tools\remind-keepalive.ps1"

$Base  = "https://xinghe-workbench-20448.app.workbuddy.host"
$Share = "JTJCEA3UE7"
$Token = "xinghe-tick-20448"

try {
  Invoke-WebRequest -UseBasicParsing -TimeoutSec 25 "$Base/api/remind/tick?sharecode=$Share&token=$Token" | Out-Null
} catch {
  try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 25 "$Base/health?sharecode=$Share" | Out-Null } catch { }
}
