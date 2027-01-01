# Saves your LLM API key in server/.env without showing it on screen or putting it in code or chat.
# In the server folder run:
#   powershell -ExecutionPolicy Bypass -File scripts\set-key.ps1
# Another provider:  add -Provider anthropic   (openai | anthropic | gemini | openai-compatible)
# Model up front:    add -Model <model id>
param(
  [ValidateSet('openai', 'anthropic', 'gemini', 'openai-compatible')]
  [string]$Provider = 'openai',
  [string]$Model = '',
  [string]$BaseUrl = '',
  [securestring]$Key  # leave it out and you are asked for it (only tests pass it)
)
$ErrorActionPreference = 'Stop'
$server = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $server '.env'
$template = if (Test-Path $envFile) { $envFile } else { Join-Path $server '.env.example' }
$lines = New-Object System.Collections.Generic.List[string]
$lines.AddRange([string[]][IO.File]::ReadAllLines($template))

function Get-EnvValue([string]$Name) {
  foreach ($line in $lines) { if ($line -match "^$Name=(.*)$") { return $Matches[1].Trim() } }
  return ''
}
function Set-EnvValue([string]$Name, [string]$Value) {
  for ($i = 0; $i -lt $lines.Count; $i++) {
    if ($lines[$i] -match "^$Name=") { $lines[$i] = "$Name=$Value"; return }
  }
  $lines.Add("$Name=$Value")
}

if (-not $Key) { $Key = Read-Host "Paste your $Provider API key and press Enter (nothing will show)" -AsSecureString }
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Key)
try { $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
if (-not $plain) { Write-Host 'No key entered. Nothing was changed.'; exit 1 }
if ($plain -match '[\s"''#=]') { Write-Host 'That does not look like an API key (it has spaces, quotes, # or =). Nothing was changed.'; exit 1 }

if (-not $Model) {
  $current = Get-EnvValue 'LLM_MODEL'
  $hint = if ($current) { "Enter keeps $current" } else { 'not sure? press Enter, then npm run check lists them' }
  $Model = (Read-Host "Model ID ($hint)").Trim()
  if (-not $Model) { $Model = $current }
}
if ($Provider -eq 'openai-compatible') {
  if (-not $BaseUrl) { $BaseUrl = Get-EnvValue 'LLM_BASE_URL' }
  if (-not $BaseUrl) { $BaseUrl = (Read-Host 'Base URL of the service (e.g. https://openrouter.ai/api/v1)').Trim() }
}

Set-EnvValue 'LLM_PROVIDER' $Provider
Set-EnvValue 'LLM_MODEL' $Model
Set-EnvValue 'LLM_API_KEY' $plain
Set-EnvValue 'LLM_BASE_URL' $BaseUrl
[IO.File]::WriteAllLines($envFile, $lines, (New-Object System.Text.UTF8Encoding -ArgumentList $false))
$plain = $null
Write-Host "Saved in $envFile (git-ignored; the key was not shown)."
Write-Host 'Next, in the server folder: npm run check'
