#Requires -Version 7.4
param([string]$Workspace=(Get-Location).Path, [string]$Memory=$env:SIDEKICK_MEMORY,
    [ValidateRange(0,10000)][int]$Tail=0, [switch]$Once)
$ErrorActionPreference='Stop'
if (!$Memory) { $Memory=Join-Path (Resolve-Path -LiteralPath $Workspace).Path '.sidekick/observations.ndjson' }
$file=[IO.Path]::GetFullPath($Memory)
if (!(Test-Path -LiteralPath $file)) {
    if ($Once) { return }
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file)) | Out-Null
    [IO.File]::Open($file,'OpenOrCreate','Write','ReadWrite').Dispose()
}
$read=@{LiteralPath=$file;Tail=$Tail;Wait=!$Once}
if ($Once -and !$Tail) { $read.Remove('Tail') }
Get-Content @read | ForEach-Object {
    try { $event=ConvertFrom-Json -InputObject $_ -NoEnumerate } catch { return }
    if (!$event -or !$event.delegationId -or !$event.model) { return }
    $state=switch ($event.kind) {
        'route_start' { 'started' }
        'route_cancelled' { 'cancelled' }
        default { if (!$event.kind) { if ($event.error) { 'failed' } else { 'completed' } } }
    }
    if (!$state) { return }
    $usage=if ($null -ne $event.inputTokens -or $null -ne $event.outputTokens) {
        "  in=$($event.inputTokens) out=$($event.outputTokens)"
    }
    $reason=if ($event.reason) { "  $($event.reason)" }
    $time=([DateTimeOffset]$event.time).UtcDateTime.ToString('HH:mm:ss.fffZ')
    "$time  $($event.name) [$($event.delegationId)/$($event.turn)]  $state  $($event.platform) $($event.model)$reason$usage"
}
