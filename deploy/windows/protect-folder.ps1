<#
  Restrict %USERPROFILE%\.safe-imap-mcp (env, secrets, OAuth state, logs) to you,
  SYSTEM and Administrators.
#>
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:USERPROFILE '.safe-imap-mcp'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
& icacls $dir /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F" "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" | Out-Null
Write-Host "Protected $dir"
