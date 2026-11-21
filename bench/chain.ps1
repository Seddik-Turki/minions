# Runs one host's benchmark queue sequentially. Usage: bench/chain.ps1 -BenchHost claude|codex
param([Parameter(Mandatory)][ValidateSet('claude','codex')][string]$BenchHost, [int]$StartDelaySeconds = 0)
$ErrorActionPreference = 'Continue'
Set-Location (Split-Path $PSScriptRoot)
Start-Sleep -Seconds $StartDelaySeconds
$hard = 'sympy__sympy-12489','django__django-10554','sphinx-doc__sphinx-11510','pytest-dev__pytest-10356','pydata__xarray-3993','pylint-dev__pylint-4551'
$easy = 'sympy__sympy-11618','django__django-10973','sphinx-doc__sphinx-10466','pytest-dev__pytest-10051','scikit-learn__scikit-learn-10297','pydata__xarray-2905'
function Invoke-Run($arm, $task, [switch]$Hard, [string]$Tag) {
  $runArgs = @('bench/run.mjs', '--host', $BenchHost, '--arm', $arm, '--task', $task, '--concurrency', '1', '--timeout', '40', '--budget', '15')
  if ($Hard) { $runArgs += @('--subset', 'subset-hard.json', '--specs', 'test-specs-hard.json') }
  if ($Tag) { $runArgs += @('--tag', $Tag) }
  & node @runArgs 2>&1 | Where-Object { "$_" -match '__|FAILED' } | ForEach-Object { "$(Get-Date -Format HH:mm:ss) $_" }
}
# Hard round: alternate arms per task so prompt-cache warmth does not favour one arm.
$i = 0
foreach ($task in $hard) {
  $arms = if ($i++ % 2) { 'free','native' } else { 'native','free' }
  foreach ($arm in $arms) {
    if ($arm -eq 'native' -and $task -eq 'sympy__sympy-12489' -and (Test-Path "bench/runs/$BenchHost-native-hard/$task/metrics.json")) { continue }
    Invoke-Run $arm $task -Hard -Tag 'hard'
  }
}
# Easy round, sidekick arm only, with the lean tool surface.
foreach ($task in $easy) { Invoke-Run 'free' $task -Tag 'lean' }
'chain done'
