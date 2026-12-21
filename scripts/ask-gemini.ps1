param(
  [Parameter(Mandatory=$true)][string]$Prompt,
  [ValidateSet('text','image')][string]$Mode = 'text',
  [string]$Model = '',
  [string]$OutDir = 'C:\VITAEGIS\kalshiRUST\SYNC'
)
$ErrorActionPreference = 'Stop'
$envFile = Join-Path $env:USERPROFILE '.vitaegis\gemini.env'
$key = ((Get-Content $envFile -Raw) -replace '^GEMINI_API_KEY=', '').Trim()
if (-not $Model) { $Model = if ($Mode -eq 'image') { 'gemini-2.5-flash-image' } else { 'gemini-flash-latest' } }
New-Item -ItemType Directory -Force $OutDir | Out-Null
$body = @{ contents = @(@{ parts = @(@{ text = $Prompt }) }) }
if ($Mode -eq 'image') { $body.generationConfig = @{ responseModalities = @('TEXT','IMAGE') } }
$uri = "https://generativelanguage.googleapis.com/v1beta/models/${Model}:generateContent"
$r = Invoke-RestMethod -Method Post -Uri $uri -Headers @{ 'x-goog-api-key' = $key } -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 8)
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$out = @()
foreach ($p in $r.candidates[0].content.parts) {
  if ($p.text) { $f = Join-Path $OutDir "gemini-$stamp.md"; Add-Content $f $p.text; $out += $f }
  if ($p.inlineData) { $f = Join-Path $OutDir "gemini-$stamp.png"; [IO.File]::WriteAllBytes($f, [Convert]::FromBase64String($p.inlineData.data)); $out += $f }
}
$out | Select-Object -Unique
