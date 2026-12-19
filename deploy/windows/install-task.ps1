<#
  Register a scheduled task that starts safe-imap-mcp at boot (no logon needed)
  and restarts it if it stops. Run once in an elevated PowerShell:
    powershell -ExecutionPolicy Bypass -File deploy\windows\install-task.ps1
  Remove with: Unregister-ScheduledTask -TaskName safe-imap-mcp
#>
param([string]$TaskName = 'safe-imap-mcp')
$ErrorActionPreference = 'Stop'
$run = Join-Path $PSScriptRoot 'run.ps1'
$user = "$env:USERDOMAIN\$env:USERNAME"

$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$run`""
$trigger = New-ScheduledTaskTrigger -AtStartup
# S4U: runs whether or not you are logged on, without storing your Windows password.
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 `
  -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
  -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Host "Registered and started task '$TaskName' as $user."
Write-Host "Logs: $env:USERPROFILE\.safe-imap-mcp\logs"
