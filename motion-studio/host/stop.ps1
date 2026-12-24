param(
  [int]$Port = 5180
)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $conns) {
  Write-Host "动作工坊未在运行（端口 $Port）。"
  exit 0
}
$killed = @{}
foreach ($c in $conns) {
  if ($killed.ContainsKey($c.OwningProcess)) { continue }
  $killed[$c.OwningProcess] = $true
  Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
  Write-Host "已停止动作工坊进程 PID=$($c.OwningProcess)"
}
exit 0