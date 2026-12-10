# 发布包装：先清代理环境变量，再跑 release.ps1
# 原因：WorkBuddy 注入的 HTTP(S)_PROXY 会把代理带进 docker build，导致容器内 SSL 报错。
$ErrorActionPreference = "Stop"

$names = @('HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy')
foreach ($n in $names) {
    [Environment]::SetEnvironmentVariable($n, $null, 'Process')
}

& "$PSScriptRoot\release.ps1" -Services @('web','api')
