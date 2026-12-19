<#
  Start safe-imap-mcp with settings from an env file (KEY=VALUE per line).
  Used by the scheduled task created by install-task.ps1, or run by hand:
    powershell -ExecutionPolicy Bypass -File deploy\windows\run.ps1
#>
param(
  [string]$EnvFile = (Join-Path $env:USERPROFILE '.safe-imap-mcp\env'),
  [string]$AppDir = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path $EnvFile)) { throw "Env file not found: $EnvFile" }

foreach ($line in Get-Content -LiteralPath $EnvFile -Encoding UTF8) {
  $t = $line.Trim()
  if ($t -eq '' -or $t.StartsWith('#')) { continue }
  $i = $t.IndexOf('=')
  if ($i -lt 1) { continue }
  $k = $t.Substring(0, $i).Trim()
  $v = $t.Substring($i + 1).Trim()
  if ($v.Length -ge 2 -and (($v[0] -eq '"' -and $v[-1] -eq '"') -or ($v[0] -eq "'" -and $v[-1] -eq "'"))) { $v = $v.Substring(1, $v.Length - 2) }
  [Environment]::SetEnvironmentVariable($k, $v, 'Process')
}

$logDir = Join-Path $env:USERPROFILE '.safe-imap-mcp\logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir ("server-{0:yyyyMMdd}.log" -f (Get-Date))

Set-Location $AppDir
# Audit/info logs go to stderr; append both streams to a daily log file.
& node dist/server.js 2>&1 | ForEach-Object { "$_" } | Add-Content -LiteralPath $log -Encoding UTF8
exit $LASTEXITCODE
