# 星禾·教师智能工作台 · 一键发布（本地端）
#
# 干什么：在本地构建镜像 → 上传 → 调服务器上的 remote-deploy.sh 完成部署。
# 为什么不在服务器构建：服务器只有 3.5G 内存，还跑着天关，构建会抢内存。
#
# 用法：
#   .\deploy\release.ps1                      三个服务全量
#   .\deploy\release.ps1 -Services api        只发后端
#   .\deploy\release.ps1 -Services web,api    改了页面（页面在 web 和 api 里各有一份）
#   .\deploy\release.ps1 -SkipBackup          不备份直接发（确认数据无风险时才用）
#
# 改了前端页面的正确顺序：
#   cd xinghe-workbench
#   node build-single.js      由 src/ 生成 index.html，会先跑回归测试
#   cd ..
#   .\deploy\release.ps1 -Services web,api

param(
    [string[]]$Services = @("web", "api", "gateway"),
    [string]$KeyPath = "$env:USERPROFILE\.ssh\xinghe_deployed",
    [string]$SshHost = "deployed@121.41.55.169",
    [switch]$SkipBackup
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Say($msg, $color = "Gray") { Write-Host $msg -ForegroundColor $color }
function Fail($msg) { Write-Host "" ; Write-Host "失败：$msg" -ForegroundColor Red; exit 1 }

# ---------- 前置检查 ----------
$docker = (Get-Command docker -ErrorAction SilentlyContinue).Source
if (-not $docker) { $docker = "C:\Program Files\Docker\Docker\resources\bin\docker.exe" }
if (-not (Test-Path $docker)) { Fail "找不到 docker，先装并启动 Docker Desktop" }
& $docker version --format "{{.Server.Version}}" 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Fail "Docker 引擎没运行，启动 Docker Desktop 再试" }
if (-not (Test-Path $KeyPath)) { Fail "找不到密钥：$KeyPath" }

$valid = @("web", "api", "gateway")
foreach ($s in $Services) {
    if ($valid -notcontains $s) { Fail "服务名只能是 web / api / gateway，收到：$s" }
}

# 页面是不是忘了重新构建
$idx = Join-Path $root "xinghe-workbench\index.html"
$srcDir = Join-Path $root "xinghe-workbench\src"
if ((Test-Path $idx) -and (Test-Path $srcDir)) {
    $newest = Get-ChildItem $srcDir -Recurse -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($newest -and $newest.LastWriteTime -gt (Get-Item $idx).LastWriteTime) {
        Say "警告：src\$($newest.Name) 比 index.html 新，页面可能没重新构建" "Yellow"
        Say "      先跑：cd xinghe-workbench; node build-single.js" "Yellow"
    }
}

$tag = Get-Date -Format "yyyyMMdd-HHmm"
Say "=== 发布 $tag === 服务：$($Services -join ', ')" "Cyan"

# ---------- SSH ----------
Say ""
Say "检查 SSH..."
& ssh -i $KeyPath -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 $SshHost "echo ok" 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Fail "SSH 连不上 $SshHost" }
Say "SSH 正常" "Green"

# ---------- 构建 ----------
$env:DOCKER_DEFAULT_PLATFORM = "linux/amd64"
Say ""
Say "[1/5] 构建镜像（linux/amd64）"
& $docker compose build @Services
if ($LASTEXITCODE -ne 0) { Fail "构建失败，看上面的报错" }

foreach ($s in $Services) {
    & $docker tag "xinghe-workbench-${s}:latest" "xinghe-workbench-${s}:$tag"
    if ($LASTEXITCODE -ne 0) { Fail "打标签失败：$s" }
}
Say "已打标签 $tag（回滚用）" "Green"

# ---------- 导出 ----------
Say ""
Say "[2/5] 导出镜像"
New-Item -ItemType Directory -Force -Path ".deploy-build" | Out-Null
$tarName = "release-$tag.tar"
$tarPath = ".deploy-build\$tarName"
$images = @()
foreach ($s in $Services) { $images += "xinghe-workbench-${s}:latest" }
$saveArgs = @("save", "-o", $tarPath) + $images
& $docker @saveArgs
if ($LASTEXITCODE -ne 0) { Fail "导出失败" }
$mb = [math]::Round((Get-Item $tarPath).Length / 1MB, 1)
Say "已导出 $tarName（$mb MB）" "Green"

# ---------- 上传 ----------
Say ""
Say "[3/5] 上传"
& scp -i $KeyPath $tarPath "${SshHost}:~/xinghe-workbench/"
if ($LASTEXITCODE -ne 0) { Fail "上传镜像失败" }
& scp -i $KeyPath "deploy\remote-deploy.sh" "${SshHost}:~/xinghe-workbench/remote-deploy.sh"
if ($LASTEXITCODE -ne 0) { Fail "上传部署脚本失败" }
Say "上传完成" "Green"

# ---------- 服务器部署 ----------
Say ""
Say "[4/5] 服务器部署（备份 → 导入 → 重启）"
$remoteCmd = "cd ~/xinghe-workbench && bash remote-deploy.sh $tag"
if ($SkipBackup) { $remoteCmd = "cd ~/xinghe-workbench && SKIP_BACKUP=1 bash remote-deploy.sh $tag" }
& ssh -i $KeyPath $SshHost $remoteCmd
if ($LASTEXITCODE -ne 0) { Fail "服务器部署失败，看上面的输出" }

# ---------- 验证 ----------
Say ""
Say "[5/5] 线上验证"
Start-Sleep -Seconds 3
$checks = @(
    @{ Path = "/manifest.json"; Want = "200"; Label = "静态资源" },
    @{ Path = "/?form=probe";   Want = "200"; Label = "匿名问卷" },
    @{ Path = "/";              Want = "302"; Label = "首页跳登录" }
)
$allOk = $true
foreach ($c in $checks) {
    $code = & curl.exe -s -o NUL -w "%{http_code}" --max-time 20 "https://c6o9ex2w.singho-global.com$($c.Path)"
    if ($code -eq $c.Want) {
        Say ("  {0,-10} {1}  正常" -f $c.Label, $code) "Green"
    } else {
        Say ("  {0,-10} {1}  期望 {2}" -f $c.Label, $code, $c.Want) "Red"
        $allOk = $false
    }
}

Say ""
if ($allOk) {
    Say "发布完成：$tag" "Green"
    Say "https://c6o9ex2w.singho-global.com" "Cyan"
} else {
    Say "镜像已上线但验证异常，查日志：" "Yellow"
    Say "  ssh -i `"$KeyPath`" $SshHost `"cd ~/xinghe-workbench && sudo docker compose -f docker-compose.prod.yml logs --tail 50 gateway`"" "Yellow"
}

Say ""
Say "回滚到指定版本（把 TAG 换成 docker images 里看到的标签）：" "DarkGray"
Say "  ssh -i `"$KeyPath`" $SshHost `"cd ~/xinghe-workbench && sudo docker tag xinghe-workbench-api:TAG xinghe-workbench-api:latest && sudo docker compose -f docker-compose.prod.yml up -d`"" "DarkGray"
