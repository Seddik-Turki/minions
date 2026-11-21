#Requires -Version 7.4
param([Parameter(Mandatory)][string]$RouterScript, [Parameter(Mandatory)][string]$LogDirectory,
    [ValidateSet('free','free-guided','direct','inline','inline-numbered')][string]$Arm='free',
    [ValidateSet('retry-edit','utf8-limit')][string]$Case='retry-edit',
    [ValidateRange(1,600)][int]$TimeoutSeconds=120)
$ErrorActionPreference='Stop'
$router=(Resolve-Path -LiteralPath $RouterScript).Path
$logs=(New-Item -ItemType Directory -Force $LogDirectory).FullName
$run=New-Item -ItemType Directory (Join-Path $logs ("$Case-$Arm-"+[guid]::NewGuid()))
$work=New-Item -ItemType Directory (Join-Path $run.FullName 'fixture')
$files=if ($Case -eq 'utf8-limit') { 'quota.cjs','text.cjs' } else { 'retry.cjs','units.cjs' }
foreach ($file in $files) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot "../demo/$file") -Destination $work.FullName
}
. $router
$credentials=Get-ClaudeRouterCredentials
$null=Start-ClaudeRouter $credentials
if (([uri]$ClaudeRouterUrl).Host -ne '127.0.0.1') { throw 'Expected a local FreeLLMAPI gateway' }
$launcher=Join-Path $PSScriptRoot 'Start-Worker.ps1'
$workerArgs=@('-NoProfile','-File',$launcher,'-Workspace',$work.FullName,'-RouterScript',$router)
$opts=@('-c','model_provider="freegateway"','-c','model_providers.freegateway.name="FreeLLMAPI"',
    '-c',('model_providers.freegateway.base_url='+(ConvertTo-Json "$ClaudeRouterUrl/v1" -Compress)),
    '-c','model_providers.freegateway.env_key="SIDEKICK_PARENT_TOKEN"','-c','model_providers.freegateway.wire_api="responses"',
    '-c','features.apps=false','-c','features.plugins=false',
    '-c',('mcp_servers.free-sidekick.command='+(ConvertTo-Json (Get-Process -Id $PID).Path -Compress)),
    '-c',('mcp_servers.free-sidekick.args='+(ConvertTo-Json -InputObject $workerArgs -Compress)),
    '-c','mcp_servers.free-sidekick.tools.delegate.approval_mode="approve"')
$task='Inspect retry.cjs and units.cjs. Propose one line replacement to make the timer receive the requested milliseconds and preserve the exported conversion helper. Return a JSON object with file, one-based line, before and after. Include indentation.'
if ($Case -eq 'utf8-limit') {
    $task='Inspect quota.cjs and text.cjs. Propose one line replacement that enforces the UTF-8 byte limit for non-ASCII messages while preserving the exported code-point counter. Return a JSON object with file, one-based line, before and after. Include indentation.'
}
$method=if ($Arm -in 'free','free-guided') {
    if ($Arm -eq 'free-guided') { Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../skills/free-sidekick/SKILL.md') }
    'Call the free-sidekick delegate tool with both files, proposeEdit true and nativeFallback false. Relay its proposedEdit.'
} else {
    $opts+=@('-c','features.multi_agent=false','-c','features.multi_agent_v2=false','-c','mcp_servers.free-sidekick.enabled=false')
    if ($Arm -like 'inline*') {
        $sources=foreach ($file in $files) {
            $sourcePath=Join-Path $work.FullName $file
            if ($Arm -eq 'inline-numbered') {
                $line=0
                $lines=foreach ($content in [IO.File]::ReadAllLines($sourcePath)) {
                    [ordered]@{line=(++$line);text=$content}
                }
                [ordered]@{file=$file;lines=@($lines)}
            } else {
                [ordered]@{file=$file;content=[IO.File]::ReadAllText($sourcePath)}
            }
        }
        'Answer directly using the supplied source snapshots. Use no tools. '+(ConvertTo-Json -InputObject @($sources) -Depth 5 -Compress)
    } else {
        "Your first action is to read both files in this directory with one shell call. On PowerShell use Get-Content $($files -join ','). Answer yourself. If the shell is blocked, report the error and end the run."
    }
}
$trace=Join-Path $run.FullName 'trace.jsonl'
Write-Host "Saving Codex trace to $trace"
$start=[Diagnostics.ProcessStartInfo]::new((Get-Command codex -CommandType Application | Select-Object -First 1).Source)
$start.UseShellExecute=$false
$start.CreateNoWindow=$true
$start.RedirectStandardInput=$true
$start.RedirectStandardOutput=$true
$start.RedirectStandardError=$true
$start.Environment['SIDEKICK_PARENT_TOKEN']=$credentials.unifiedKey
foreach($arg in @('exec','--ignore-user-config','--ephemeral','--skip-git-repo-check','--cd',$work.FullName,'--sandbox','read-only','-m',$ClaudeRouterModel)+$opts+@('--json','--',"$method $task")) {
    $start.ArgumentList.Add($arg)
}
$stdout=[IO.File]::Create($trace)
$stderr=[IO.File]::Create((Join-Path $run.FullName 'stderr.txt'))
try {
    $child=[Diagnostics.Process]::Start($start)
    $child.StandardInput.Close()
    $outputCopy=$child.StandardOutput.BaseStream.CopyToAsync($stdout)
    $errorCopy=$child.StandardError.BaseStream.CopyToAsync($stderr)
    if (!$child.WaitForExit($TimeoutSeconds*1000)) {
        if (!$child.HasExited) { $child.Kill($true) }
        $child.WaitForExit()
        Write-Warning "Codex benchmark exceeded $TimeoutSeconds seconds. Partial trace saved."
        $code=124
    } else { $code=$child.ExitCode }
    [Threading.Tasks.Task]::WaitAll(@($outputCopy,$errorCopy))
} finally {
    $stdout.Dispose()
    $stderr.Dispose()
    if ($child) { $child.Dispose() }
}
exit $code
