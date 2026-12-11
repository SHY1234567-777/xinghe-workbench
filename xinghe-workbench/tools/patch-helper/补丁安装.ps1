# 星禾本地助手 · 微信抓取修复补丁（给 AI 助手执行，全程无交互）
#
# 前提：老师电脑上已经装过「微信抓取助手包」（%LOCALAPPDATA%\XingheAgent 存在）。
# 本补丁只更新解析相关文件，不碰 Python 环境、不重装 node、不重新设自启。
#
# 做的事：停旧助手 -> 备份 -> 复制 wechat.js + 微信桥 + 解析快照 -> 修 bat 换行 ->
#         重启助手 -> 自检（health + 微信授权状态）。结果写 patch-result.json。

$ErrorActionPreference = "Continue"
$src = $PSScriptRoot
$dst = Join-Path $env:LOCALAPPDATA "XingheAgent"
$port = 8848
$resultPath = Join-Path $src "patch-result.json"

$steps = @()
function Say($t) { Write-Host $t }
function Step($name, $ok, $detail) {
    $script:steps += [pscustomobject]@{ step = $name; ok = [bool]$ok; detail = [string]$detail }
    Say ("  [" + ($(if ($ok) { "OK" } else { "FAIL" })) + "] " + $name + " - " + $detail)
}
function Finish($code) {
    $obj = [pscustomobject]@{
        ok       = ($code -eq 0)
        exitCode = $code
        finished = (Get-Date).ToString("s")
        steps    = $steps
    }
    $json = $obj | ConvertTo-Json -Depth 5
    try { [System.IO.File]::WriteAllText($resultPath, $json, (New-Object System.Text.UTF8Encoding($true))) } catch {}
    exit $code
}

Say ""
Say "  星禾本地助手 · 微信抓取修复补丁"
Say "  ================================"
Say ""

# ---------- 0. 检查前提 ----------
if (-not (Test-Path $dst)) {
    Step "检查已安装助手" $false "找不到 $dst，请先按 交给AI安装.md 装一次完整助手，再打本补丁。"
    Finish 1
}
$needed = @("lib\wechat.js", "agent\agent.js", "node\node.exe", "bridge\wechat_bridge.py")
$missing = @($needed | Where-Object { -not (Test-Path (Join-Path $dst $_)) })
if ($missing.Count) {
    Step "检查已安装助手" $false "安装目录不完整，缺：$($missing -join ', ')"
    Finish 1
}
$patchWechat = Join-Path $src "wechat.js"
$patchBridge = Join-Path $src "wechat_bridge.py"
$patchSnap = Join-Path $src "_parser-snapshot.js"
if ((-not (Test-Path $patchWechat)) -or (-not (Test-Path $patchBridge)) -or (-not (Test-Path $patchSnap))) {
    Step "检查补丁文件" $false "补丁包里缺 wechat.js、wechat_bridge.py 或 _parser-snapshot.js，重新解压完整补丁包。"
    Finish 1
}
Step "检查前提" $true "已装助手 + 补丁文件都在"

# ---------- 1. 停旧实例 ----------
$old = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if ($old) {
    $old | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
}
Step "停旧助手" $true "已停 8848 上的旧进程（如有）"

# ---------- 2. 备份 + 复制 ----------
$bak = Join-Path $dst "lib\backup-before-patch"
try {
    New-Item -ItemType Directory -Force -Path $bak | Out-Null
    Copy-Item (Join-Path $dst "lib\wechat.js") (Join-Path $bak "wechat.js.bak") -Force -ErrorAction SilentlyContinue
    Copy-Item (Join-Path $dst "bridge\wechat_bridge.py") (Join-Path $bak "wechat_bridge.py.bak") -Force -ErrorAction SilentlyContinue
    Copy-Item $patchWechat (Join-Path $dst "lib\wechat.js") -Force -ErrorAction Stop
    Copy-Item $patchBridge (Join-Path $dst "bridge\wechat_bridge.py") -Force -ErrorAction Stop
    Copy-Item $patchSnap (Join-Path $dst "lib\_parser-snapshot.js") -Force -ErrorAction Stop
    Step "更新解析文件" $true "wechat.js + wechat_bridge.py + _parser-snapshot.js 已就位，旧版备份在 backup-before-patch"
} catch {
    Step "更新解析文件" $false $_.Exception.Message
    Finish 1
}

# ---------- 3. 修 bat 换行（LF -> CRLF，否则双击闪退） ----------
foreach ($n in @("安装.bat", "诊断.bat")) {
    $p = Join-Path $dst $n
    if (Test-Path $p) {
        try {
            $b = [System.IO.File]::ReadAllBytes($p)
            $text = [System.Text.Encoding]::UTF8.GetString($b)
            $text = $text -replace "`r`n", "`n"
            $text = $text -replace "`n", "`r`n"
            [System.IO.File]::WriteAllBytes($p, [System.Text.Encoding]::UTF8.GetBytes($text))
        } catch {}
    }
}
Step "修 bat 换行" $true "安装.bat / 诊断.bat 已转 CRLF"

# ---------- 4. 从 agent.js 读 token ----------
$token = "tk_cfa84e25526639c20c93e5cb7f472af4"
$agentSrc = Get-Content (Join-Path $dst "agent\agent.js") -Raw -Encoding UTF8
$m = [regex]::Match($agentSrc, "TOKEN\s*=\s*process\.env\.AGENT_TOKEN\s*\|\|\s*'([^']+)'")
if ($m.Success) { $token = $m.Groups[1].Value }
$hdr = @{ "Content-Type" = "application/json"; "Origin" = "https://c6o9ex2w.singho-global.com"; "x-asr-token" = $token }

# ---------- 5. 重启助手 ----------
$nodeExe = Join-Path $dst "node\node.exe"
try {
    Start-Process -FilePath $nodeExe -ArgumentList "agent\agent.js" -WorkingDirectory $dst -WindowStyle Minimized -ErrorAction Stop | Out-Null
    Start-Sleep -Seconds 4
    Step "重启助手" $true "已重新启动（最小窗口）"
} catch {
    Step "重启助手" $false $_.Exception.Message
    Finish 1
}

# ---------- 6. 自检 ----------
try {
    $h = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 6 -ErrorAction Stop
    Step "助手健康检查" $true ("health ok=" + $h.ok)
} catch {
    Step "助手健康检查" $false $_.Exception.Message
    Finish 1
}
try {
    $doc = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/wechat" -Method Post -Headers $hdr -Body '{"action":"status"}' -TimeoutSec 120 -ErrorAction Stop
    $auth = $false; try { $auth = [bool]$doc.wechat.authorized } catch {}
    if ($auth) {
        $chats = 0; try { $chats = [int]$doc.wechat.chats } catch {}
        Step "微信读取自检" $true ("已授权，会话数 " + $chats)
    } else {
        Step "微信读取自检" $false "助手起来了但微信未授权，请确认微信客户端已登录。"
        Finish 1
    }
} catch {
    Step "微信读取自检" $false $_.Exception.Message
    Finish 1
}

Say ""
Say "  补丁完成。回到工作台网页重新点一次「拉取信息表」验证。"
Finish 0
