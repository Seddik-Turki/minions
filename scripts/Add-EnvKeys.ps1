# Adds or replaces provider keys in Free Sidekick's .env without echoing them.
# Usage: ./scripts/Add-EnvKeys.ps1   (press Enter on a prompt to skip that key)
param([string[]]$Names = @('MISTRAL_API_KEY', 'ZAI_API_KEY', 'OLLAMA_API_KEY', 'CEREBRAS_API_KEY', 'COHERE_API_KEY',
    'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'))
$ErrorActionPreference = 'Stop'
$envFile = Join-Path (Split-Path $PSScriptRoot) '.env'
$lines = if (Test-Path -LiteralPath $envFile) { [IO.File]::ReadAllLines($envFile) } else { @() }
$changed = @()
foreach ($name in $Names) {
    if ($name -in @('CEREBRAS_API_KEY', 'SIDEKICK_CEREBRAS_FREE_KEY')) {
        $catalog = Get-Content -Raw -LiteralPath (Join-Path (Split-Path $PSScriptRoot) 'providers.json') | ConvertFrom-Json
        Write-Host (($catalog | Where-Object id -eq 'cerebras').freeTier)
    }
    $secure = Read-Host "Paste $name (input hidden, Enter to skip)" -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    if (!$value) { Write-Host "  skipped $name"; continue }
    if ($value -match '[\r\n"]') { Write-Host "  $name contains a newline or quote; skipped" -ForegroundColor Yellow; continue }
    $lines = @($lines | Where-Object { $_ -notmatch "^\s*$([regex]::Escape($name))\s*=" }) + "$name=$value"
    $changed += $name
    $value = $null
}
if ($changed.Count) {
    [IO.File]::WriteAllLines($envFile, [string[]]$lines, (New-Object Text.UTF8Encoding $false))
    Write-Host "Saved to .env: $($changed -join ', ')" -ForegroundColor Green
} else { Write-Host 'Nothing changed.' }
Write-Host 'You can close this tab and tell Claude the keys are in.'
