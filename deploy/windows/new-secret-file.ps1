<#
  Save a secret (e.g. an IMAP password) to a file readable only by you.
  The value is typed hidden and never appears in history or on screen.
    powershell -ExecutionPolicy Bypass -File deploy\windows\new-secret-file.ps1 -Name imap_business_password
#>
param([Parameter(Mandatory)][string]$Name)
$ErrorActionPreference = 'Stop'
if ($Name -notmatch '^[A-Za-z0-9_.-]+$') { throw 'Use letters, digits, _ . - only' }
$dir = Join-Path $env:USERPROFILE '.safe-imap-mcp'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$path = Join-Path $dir $Name

$sec = Read-Host -AsSecureString "Value for $Name"
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
try {
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  [IO.File]::WriteAllText($path, $plain, (New-Object Text.UTF8Encoding($false)))
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  Remove-Variable plain -ErrorAction SilentlyContinue
}
& icacls $path /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
Write-Host "Saved $path (access: $env:USERNAME only)"
