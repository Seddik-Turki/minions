#Requires -Version 7.4
param([Parameter(Mandatory)][string]$Workspace, [string]$RouterScript, [switch]$Configure, [switch]$Probe,
    [ValidateNotNullOrEmpty()][string]$ProbeRoute, [ValidateNotNullOrEmpty()][string]$ProbeOpenRouterModel)
$ErrorActionPreference = 'Stop'
$package = Split-Path $PSScriptRoot
if ($Configure -and ($Probe -or $ProbeRoute)) { throw 'Use configuration and probing separately.' }
if (!$RouterScript) { $RouterScript = $env:SIDEKICK_ROUTER_SCRIPT }
if (!$RouterScript) { $RouterScript = Join-Path $package 'session-artifacts/work/ClaudeRouter.ps1' }

. (Join-Path $PSScriptRoot 'ProviderKeys.ps1')
Import-SidekickKeys
if ($ProbeOpenRouterModel) {
    if ($Configure -or $Probe -or $ProbeRoute) { throw 'Select a single probe mode' }
    $env:SIDEKICK_ROOT=(Resolve-Path -LiteralPath $Workspace).Path
    if (!$env:SIDEKICK_MEMORY) { $env:SIDEKICK_MEMORY=Join-Path $env:SIDEKICK_ROOT '.sidekick/observations.ndjson' }
    & node (Join-Path $package 'src' 'server.mjs') --probe-openrouter $ProbeOpenRouterModel
    exit $LASTEXITCODE
}
$routeCatalog = Get-Content -Raw -LiteralPath (Join-Path $package 'routes.json') | ConvertFrom-Json
$direct = @(foreach ($entry in $routeCatalog) {
    if ($entry.transport -in 'direct','direct-or-gateway') {
        $keyVariable = 'SIDEKICK_' + $entry.platform.ToUpperInvariant() + '_FREE_KEY'
        if ([Environment]::GetEnvironmentVariable($keyVariable)) { $entry.id }
    }
})
$ready = @()
try {
    if (Test-Path -LiteralPath $RouterScript) {
        . (Resolve-Path -LiteralPath $RouterScript)
        $c = Get-ClaudeRouterCredentials
        $null = Start-ClaudeRouter $c
        $headers = Get-ClaudeRouterAdminHeaders $c
        $workerKey=$c.unifiedKey
    } elseif ($env:FREELLMAPI_URL) {
        $ClaudeRouterUrl=$env:FREELLMAPI_URL
        $uri=[uri]$ClaudeRouterUrl
        if ($uri.Scheme -ne 'http' -or $uri.Host -ne '127.0.0.1') { throw 'Set FREELLMAPI_URL to your loopback server' }
        $headers=@{Authorization="Bearer $env:FREELLMAPI_ADMIN_TOKEN"}
        $workerKey=$env:FREELLMAPI_API_KEY
        if (!$workerKey -or !$env:FREELLMAPI_ADMIN_TOKEN) { throw 'Missing FreeLLMAPI credentials' }
    }
    function Invoke-Gateway($Path, $Method='GET', $Body) {
        $params = @{Uri="$ClaudeRouterUrl/api/$Path"; Headers=$headers; Method=$Method; TimeoutSec=10; MaximumRedirection=0}
        if ($null -ne $Body) {
            $params.ContentType='application/json'
            $params.Body=ConvertTo-Json -InputObject $Body -Compress -Depth 6
        }
        Invoke-RestMethod @params
    }
    if ($headers) {
        $keys = Invoke-Gateway keys
        $profiles = Invoke-Gateway profiles
        $models = Invoke-Gateway models
        foreach ($route in $routeCatalog) {
            if ($route.transport -eq 'direct') { continue }
            $pool = @($keys | Where-Object { $_.enabled -and $_.platform -ceq $route.platform })
            if (!$pool.Count -or @($pool | Where-Object { $_.baseUrl -or ($route.platform -eq 'ovh' -and !$_.keyless) }).Count) { continue }
            $row = @($models | Where-Object { $_.enabled -and $_.platform -ceq $route.platform -and $_.modelId -ceq $route.model })
            if (!$row.Count -and $Configure -and $route.platform -eq 'ovh' -and !($models | Where-Object { $_.modelId -ceq $route.model -and $_.platform -ceq 'ovh' })) {
                $null=Invoke-Gateway models POST @{platform='ovh';modelId=$route.model;displayName=$route.model;supportsTools=$true;rpmLimit=2}
                $row=@((Invoke-Gateway models) | Where-Object { $_.enabled -and $_.modelId -ceq $route.model -and $_.platform -ceq 'ovh' })
            }
            if ($row.Count -ne 1) { continue }
            $profile = $profiles | Where-Object name -CEQ $route.profile
            if (!$profile -and $Configure) {
                $profile = Invoke-Gateway profiles POST @{name=$route.profile; empty=$true}
                $null = Invoke-Gateway "profiles/$($profile.id)" PUT @{routing_strategy='priority';auto_include_new_models=$false}
                $null = Invoke-Gateway "profiles/$($profile.id)/reorder" PUT @(@{modelDbId=$row[0].id; priority=1; enabled=$true})
                $profile = (Invoke-Gateway profiles) | Where-Object name -CEQ $route.profile
            }
            if (!$profile -or $profile.auto_include_new_models -ne 0 -or $profile.routing_strategy -ne 'priority') { continue }
            $members = @(Invoke-Gateway "profiles/$($profile.id)/models" | ForEach-Object { $_ } | Where-Object enabled)
            if ($members.Count -eq 1 -and $members[0].model_db_id -eq $row[0].id) { $ready += $route.id }
        }
    }
} catch {
    if ($Configure -and !$direct.Count) { throw }
    [Console]::Error.WriteLine('FreeLLMAPI setup failed. Direct providers with configured keys remain available to try.')
}
if ($Configure -and !($direct.Count + $ready.Count)) { throw 'Supply a free provider key with -Providers Groq, Nvidia or OpenRouter, or configure FreeLLMAPI.' }
if ($Configure) {
    if ($ready.Count) { Write-Output "Verified gateway profiles: $($ready -join ', ')" }
    if ($direct.Count) { Write-Output "Direct routes with configured keys: $($direct -join ', '). Provider requests and billing tier were not tested." }
    return
}
$env:SIDEKICK_ROUTES = $ready -join ','
$env:SIDEKICK_AUTH_CHECK = $headers.Authorization
$env:SIDEKICK_KEY = $workerKey
Remove-Item Env:FREELLMAPI_ADMIN_TOKEN -ErrorAction SilentlyContinue
$env:SIDEKICK_GATEWAY = $ClaudeRouterUrl
$env:SIDEKICK_ROOT = (Resolve-Path -LiteralPath $Workspace).Path
if (!$env:SIDEKICK_MEMORY) { $env:SIDEKICK_MEMORY = Join-Path $env:SIDEKICK_ROOT '.sidekick/observations.ndjson' }
if ($ProbeRoute) { & node (Join-Path $package 'src' 'server.mjs') --probe $ProbeRoute }
elseif ($Probe) { & node (Join-Path $package 'src' 'server.mjs') --probe }
else { & node (Join-Path $package 'src' 'server.mjs') }
exit $LASTEXITCODE



