<#
  Restart the safe-imap-mcp scheduled task, including the node.exe it started
  (Stop-ScheduledTask only stops powershell.exe, which can leave node running
  and holding the port). Run in an elevated PowerShell:
    powershell -ExecutionPolicy Bypass -File deploy\windows\restart.ps1
#>
param([string]$TaskName = 'safe-imap-mcp', [int]$Port = 8787)
$ErrorActionPreference = 'Stop'

Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*dist/server.js*' -or $_.CommandLine -like '*dist\server.js*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2
Start-ScheduledTask -TaskName $TaskName

$ok = $false
for ($i = 0; $i -lt 15; $i++) {
  Start-Sleep -Seconds 1
  try {
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "http://127.0.0.1:$Port/healthz"
    if ($r.Content -eq 'ok') { $ok = $true; break }
  } catch {}
}
$log = Get-ChildItem (Join-Path $env:USERPROFILE '.safe-imap-mcp\logs') -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime | Select-Object -Last 1
if ($ok) { Write-Host "safe-imap-mcp is running (healthz ok)." }
else {
  Write-Warning "safe-imap-mcp did not answer on port $Port. Last log lines:"
  if ($log) { Get-Content $log.FullName -Tail 20 }
}
