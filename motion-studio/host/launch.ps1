param(
  [int]$Port = 5180,
  [switch]$NoBrowser
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$node = Join-Path (Split-Path $root -Parent) 'SPINE-portable-20260917\CODE\.toolchain\node\node.exe'
$vite = Join-Path (Split-Path $root -Parent) 'SPINE-portable-20260917\CODE\.toolchain\npm-workspace\node_modules\vite\bin\vite.js'
$healthUrl = "http://127.0.0.1:$Port/api/health"
$appUrl = "http://127.0.0.1:$Port"
$dataDir = Join-Path ($env:LOCALAPPDATA) 'SPINE\motion-studio-v1'
$logDir = Join-Path $dataDir 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$stdoutLog = Join-Path $logDir 'server.out.log'
$stderrLog = Join-Path $logDir 'server.err.log'

if (-not (Test-Path $node)) {
  Write-Host "[错误] 找不到内置 Node：$node" -ForegroundColor Red
  exit 1
}

function Test-StudioHealth {
  try {
    $r = Invoke-RestMethod $healthUrl -TimeoutSec 2
    return [bool]$r.ok
  } catch {
    return $false
  }
}

if (Test-StudioHealth) {
  Write-Host "动作工坊已在运行：$appUrl"
  if (-not $NoBrowser) { Start-Process $appUrl }
  exit 0
}

$distIndex = Join-Path $root 'dist\index.html'
if (-not (Test-Path $distIndex)) {
  Write-Host '[提示] 正在首次构建前端页面...'
  Push-Location $root
  try {
    & $node $vite build
    if ($LASTEXITCODE -ne 0) { throw "前端构建失败 (exit $LASTEXITCODE)" }
  } finally {
    Pop-Location
  }
}

Write-Host "正在启动 AI Spine 动作工坊 (端口 $Port)..."
$env:MOTION_STUDIO_PORT = [string]$Port
Start-Process -FilePath $node -ArgumentList @('host/server.mjs') -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog | Out-Null

$ready = $false
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 250
  if (Test-StudioHealth) {
    $ready = $true
    break
  }
}

if (-not $ready) {
  Write-Host "[错误] 动作工坊启动超时，请查看日志：$stderrLog" -ForegroundColor Red
  if (Test-Path $stderrLog) { Get-Content $stderrLog -Tail 30 }
  exit 1
}

Write-Host "已启动：$appUrl"
if (-not $NoBrowser) { Start-Process $appUrl }
exit 0