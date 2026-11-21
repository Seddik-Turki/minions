# Hard round, sidekick arm with an explicit "use the sidekicks" instruction in the prompt.
param([Parameter(Mandatory)][ValidateSet('claude','codex')][string]$BenchHost, [int]$StartDelaySeconds = 0)
$ErrorActionPreference = 'Continue'
Set-Location (Split-Path $PSScriptRoot)
Start-Sleep -Seconds $StartDelaySeconds
$hard = 'pylint-dev__pylint-4551','pydata__xarray-3993','pytest-dev__pytest-10356','sphinx-doc__sphinx-11510','django__django-10554','sympy__sympy-12489'
foreach ($task in $hard) {
  & node bench/run.mjs --host $BenchHost --arm free --explicit --task $task --concurrency 1 --timeout 40 --budget 15 `
    --subset subset-hard.json --specs test-specs-hard.json --tag hard-explicit 2>&1 | Where-Object { "$_" -match '__|FAILED' } | ForEach-Object { "$(Get-Date -Format HH:mm:ss) $_" }
}
'chain done'
