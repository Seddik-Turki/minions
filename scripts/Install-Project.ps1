#Requires -Version 7.4
# Legacy entry point. Prefer: node bin/free-sidekick.mjs install --workspace <dir>
param([string]$Workspace=(Get-Location).Path, [string]$RouterScript, [ValidateSet('Nvidia','Groq','OpenRouter')][string[]]$Providers,
    [ValidateSet('FreeOnly','AllowNative')][string]$FallbackPolicy)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'ProviderKeys.ps1')
if ($Providers) { Set-SidekickKeys $Providers }
if ($RouterScript) { Write-Warning 'The registered server no longer launches a gateway script. Set FREELLMAPI_URL, FREELLMAPI_ADMIN_TOKEN and FREELLMAPI_API_KEY to use a running FreeLLMAPI gateway.' }
$cli=Join-Path (Split-Path $PSScriptRoot) 'bin/free-sidekick.mjs'
$argv=@($cli,'install','--workspace',(Resolve-Path -LiteralPath $Workspace).Path)
if ($FallbackPolicy) { $argv+=@('--fallback',$FallbackPolicy) }
& node @argv
exit $LASTEXITCODE
