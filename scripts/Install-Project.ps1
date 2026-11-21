#Requires -Version 7.4
param([string]$Workspace=(Get-Location).Path, [string]$RouterScript, [ValidateSet('Nvidia','Groq','OpenRouter')][string[]]$Providers,
    [ValidateSet('FreeOnly','AllowNative')][string]$FallbackPolicy)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'ProviderKeys.ps1')
if ($Providers) { Set-SidekickKeys $Providers }
$root=(Resolve-Path -LiteralPath $Workspace).Path
$package=Split-Path $PSScriptRoot
if (!$RouterScript) { $RouterScript=$env:SIDEKICK_ROUTER_SCRIPT }
if (!$RouterScript) { $RouterScript=Join-Path $package 'session-artifacts/work/ClaudeRouter.ps1' }
$router=[IO.Path]::GetFullPath($RouterScript)
$launcher=Join-Path $PSScriptRoot 'Start-Worker.ps1'
$argv=@('-NoLogo','-NoProfile','-File',$launcher,'-Workspace',$root,'-RouterScript',$router)
$exe=(Get-Process -Id $PID).Path
$memory=Join-Path $root '.sidekick/observations.ndjson'
$server=@{command=$exe;args=$argv;env=@{SIDEKICK_MEMORY=$memory}}
$mcp=Join-Path $root '.mcp.json'
$config=if(Test-Path -LiteralPath $mcp){Get-Content -Raw -LiteralPath $mcp | ConvertFrom-Json -AsHashtable}else{@{}}
if (!$config.Contains('mcpServers')) {$config.mcpServers=@{}}
if ($config.mcpServers.Contains('free-sidekick') -and ($config.mcpServers.'free-sidekick'.args -join '|') -ne ($argv -join '|')) { throw 'Existing Claude registration points elsewhere' }
$config.mcpServers['free-sidekick']=$server
$tomlFile=Join-Path $root '.codex/config.toml'
$marker='[mcp_servers.free-sidekick]'
$toml=if(Test-Path -LiteralPath $tomlFile){Get-Content -Raw -LiteralPath $tomlFile}else{''}
$oldBlock=@($marker, ('command = '+(ConvertTo-Json $exe -Compress)), ('args = '+(ConvertTo-Json -InputObject $argv -Compress)), 'startup_timeout_sec = 35','tool_timeout_sec = 360','[mcp_servers.free-sidekick.env]',('SIDEKICK_MEMORY = '+(ConvertTo-Json $memory -Compress))) -join [Environment]::NewLine
$forwardKeys='env_vars = ["SIDEKICK_NVIDIA_FREE_KEY", "SIDEKICK_GROQ_FREE_KEY", "FREELLMAPI_URL", "FREELLMAPI_ADMIN_TOKEN", "FREELLMAPI_API_KEY"]'
$previousBlock=$oldBlock.Replace('startup_timeout_sec = 35',$forwardKeys+[Environment]::NewLine+'startup_timeout_sec = 35')
$block=$previousBlock.Replace('"SIDEKICK_GROQ_FREE_KEY",','"SIDEKICK_GROQ_FREE_KEY", "SIDEKICK_OPENROUTER_FREE_KEY",')
$upgradeToml=$toml -and ($toml.Contains($oldBlock) -or $toml.Contains($previousBlock))
if ($upgradeToml) { $toml=$toml.Replace($oldBlock,$block).Replace($previousBlock,$block) }
if ($toml -match '(?m)^\s*\[mcp_servers\.(?:"free-sidekick"|free-sidekick)\]' -and !$toml.Contains($block)) { throw 'Existing Codex registration differs' }
$source=Join-Path $package 'skills/free-sidekick/SKILL.md'
$targets=@('.claude/skills/free-sidekick','.agents/skills/free-sidekick')
$manifest=Join-Path $root '.sidekick/installed-skill.sha256'
$knownHashes=@('776FE0E45C84FCBC6621FACA09F2283BFE7B8DB7FE52F9E85771D8349143E9F8','4B75BE30249EEC53E4F3680E2AAB4AB9B80E2B3A9080213BB76FDDA9BE64BA47',(Get-FileHash $source).Hash)
if(Test-Path -LiteralPath $manifest){ $knownHashes+=([IO.File]::ReadAllText($manifest)).Trim() }
foreach ($target in $targets) {
    $dest=Join-Path $root "$target/SKILL.md"
    if ((Test-Path -LiteralPath $dest) -and (Get-FileHash $dest).Hash -notin $knownHashes){ throw "Existing skill differs at $dest" }
}
& $exe -NoProfile -File $launcher -Configure -Workspace $root -RouterScript $router
if ($LASTEXITCODE -ne 0) { throw 'Sidekick provider setup failed' }
New-Item -ItemType Directory -Force (Join-Path $root '.codex') | Out-Null
if (!$toml.Contains($block)) { Add-Content -LiteralPath $tomlFile -Value ([Environment]::NewLine+$block) }
elseif ($upgradeToml) { [IO.File]::WriteAllText($tomlFile,$toml) }
ConvertTo-Json $config -Depth 12 | Set-Content -LiteralPath $mcp
foreach($target in $targets){
    $dir=New-Item -ItemType Directory -Force (Join-Path $root $target)
    Copy-Item -LiteralPath $source -Destination (Join-Path $dir 'SKILL.md')
}
$oldInstruction=@'
<!-- free-sidekick:start -->
For bounded independent work, proactively delegate source summaries, captured terminal output, and screenshot questions to the free-sidekick MCP tool. Follow the free-sidekick skill. The worker selects the model and handles retries. Keep the parent focused on decisions and integration. Use native fallback only when permitted by the user's cost preference.
<!-- free-sidekick:end -->
'@
$instruction=@'
<!-- free-sidekick:start -->
Delegate independent code, terminal, screenshot and public GitHub documentation questions to free-sidekick. Follow the free-sidekick skill for inputs, verification and retries. For worker token usage and observed quota, call session_usage. Use native fallback only when permitted by the user's cost preference.
<!-- free-sidekick:end -->
'@
foreach ($name in 'AGENTS.md','CLAUDE.md') {
    $file=Join-Path $root $name
    $current=if(Test-Path -LiteralPath $file){[IO.File]::ReadAllText($file)}else{''}
    if (!$current.Contains('<!-- free-sidekick:start -->')) {
        [IO.File]::AppendAllText($file,[Environment]::NewLine+[Environment]::NewLine+$instruction+[Environment]::NewLine)
    } else {
        # Only upgrade the exact managed text. Preserve custom guidance and line endings.
        $oldBlock=$oldInstruction.Replace("`r`n","`n")
        $newBlock=$instruction.Replace("`r`n","`n")
        $updated=$current.Replace($oldBlock,$newBlock).Replace($oldBlock.Replace("`n","`r`n"),$newBlock.Replace("`n","`r`n"))
        if ($updated -cne $current) { [IO.File]::WriteAllText($file,$updated) }
    }
}
New-Item -ItemType Directory -Force (Split-Path $manifest) | Out-Null
[IO.File]::WriteAllText($manifest,(Get-FileHash $source).Hash)
if ($PSBoundParameters.ContainsKey('FallbackPolicy')) {
    $policyPath=Join-Path $root '.sidekick/fallback-policy'
    $temp="$policyPath.$([guid]::NewGuid()).tmp"
    $value=if ($FallbackPolicy -eq 'FreeOnly') {'FreeOnly'} else {'AllowNative'}
    [IO.File]::WriteAllText($temp,$value)
    [IO.File]::Move($temp,$policyPath,$true)
}

