param(
  [Parameter(Mandatory=$true)][string]$Prompt,
  [string]$Model = 'sonnet',
  [string]$OutDir = 'C:\VITAEGIS\kalshiRUST\SYNC'
)
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $OutDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$f = Join-Path $OutDir "claude-$stamp.md"
Push-Location 'C:\VITAEGIS'
try { $reply = & claude -p $Prompt --model $Model --output-format text 2>&1 | Out-String } finally { Pop-Location }
Set-Content -Path $f -Value $reply
$f
