param([Parameter(Mandatory)][string]$Claude, [Parameter(Mandatory)][string]$RouterScript,
  [Parameter(Mandatory)][string]$LogDirectory, [ValidateSet('free','native','fallback','direct')]$Arm='free',
  [ValidateSet('units','build-log','retry-delay','retry-edit')]$Case='units')
$ErrorActionPreference='Stop'
$cli=(Resolve-Path -LiteralPath $Claude).Path
$resultsRoot=(New-Item -ItemType Directory -Force $LogDirectory).FullName
$runName='{0}-{1}-{2}-{3}' -f [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ'),$Case,$Arm,[guid]::NewGuid().ToString('N')
$logs=(New-Item -ItemType Directory -Path (Join-Path $resultsRoot $runName)).FullName
$streamPath=Join-Path $logs "sidekick-controlled-$Arm.jsonl"
Write-Host "Benchmark stream will be saved to $streamPath"
. (Resolve-Path -LiteralPath $RouterScript)
$c=Get-ClaudeRouterCredentials
$env:CLAUDE_CONFIG_DIR=Join-Path $logs 'claude-home'
$env:ANTHROPIC_BASE_URL=$ClaudeRouterUrl
$env:ANTHROPIC_AUTH_TOKEN=$c.unifiedKey
$env:CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1'
$env:CLAUDE_CODE_SUBAGENT_MODEL=$ClaudeRouterModel
$env:ANTHROPIC_DEFAULT_HAIKU_MODEL=$ClaudeRouterModel
$env:ENABLE_TOOL_SEARCH='false'

Set-Location (Join-Path $PSScriptRoot '../demo')
if ($Case -eq 'build-log') {
  $fixture='asset-build.log'
  $task="Inspect $fixture. Identify the first unrecovered failure, the underlying missing file and the later stage it prevented. Cite log line numbers for each."
} elseif ($Case -in 'retry-delay','retry-edit') {
  $fixture=@('retry.cjs','units.cjs')
  $task='Inspect retry.cjs and units.cjs. For scheduleRetry(callback, 25), what delay does the default timer receive in milliseconds, why, and what one-line change restores the requested delay? Cite the relevant line in each file.'
  if ($Case -eq 'retry-edit') {
    $task='Inspect retry.cjs and units.cjs. Propose one line replacement to make the timer receive the requested milliseconds and preserve the exported conversion helper. Return a JSON object with file, one-based line, before and after. Include indentation in the original and replacement text.'
  }
} else {
  $fixture='units.cjs'
  $task='Inspect units.cjs. Which unit does delayMicroseconds return and what is its multiplier? Cite the line.'
}
$fileList=ConvertTo-Json -InputObject @($fixture) -Compress
$prompt=switch ($Arm){
 direct {"Use Read on $fixture yourself, then answer. $task"}
 free {"Call mcp__free-sidekick__delegate with task '$task', files $fileList, prefer deepseek. Relay its returned answer and model."}
 native {"Your first action is Agent with subagent_type source-reader, once for this task. Child should Read the file directly. Wait and return the answer. $task"}
 fallback {"First call mcp__free-sidekick__delegate for '$task' with files $fileList, requires ['shell'] and nativeFallback true. If it returns native_fallback call Agent once. Child should Read directly. Wait and report the answer."}
}
if ($Case -eq 'retry-edit' -and $Arm -eq 'free') {
  $prompt="Call mcp__free-sidekick__delegate once with task '$task', files $fileList, proposeEdit true and nativeFallback false. Return its proposedEdit JSON object."
}
$rule='For this benchmark you are the parent dispatcher. Make exactly the requested delegation before doing anything else. Do not read, search or inspect source yourself. In a native child, inspect source directly with Read. Return the child answer with no additional tool calls.'
if ($Arm -eq 'direct') { $rule='For this benchmark, answer directly in the parent using Read on the named file. Use the file as your evidence.' }
$agents='{"source-reader":{"description":"Reads the specified source file directly and reports evidence.","tools":["Read"],"prompt":"Use Read to inspect the requested file and return the answer with line evidence."}}'
& $cli --agents $agents --append-system-prompt $rule --print --no-session-persistence --model $ClaudeRouterModel --setting-sources project --strict-mcp-config --mcp-config .mcp.json --allowedTools 'mcp__free-sidekick__delegate,mcp__free-sidekick__review_answer,Agent,Read' --max-turns 10 --verbose --output-format stream-json -- $prompt > $streamPath
exit $LASTEXITCODE


