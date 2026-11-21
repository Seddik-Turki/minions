function Get-SidekickKeyFile([string]$Provider) {
    Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) "FreeSidekick/keys/$Provider.dpapi"
}
function Import-SidekickKeys {
    if (!$IsWindows) { return }
    foreach ($provider in 'Nvidia','Groq','OpenRouter') {
        $variable = 'SIDEKICK_' + $provider.ToUpperInvariant() + '_FREE_KEY'
        $file = Get-SidekickKeyFile $provider
        if (![Environment]::GetEnvironmentVariable($variable) -and (Test-Path -LiteralPath $file)) {
            $value = Get-Content -Raw -LiteralPath $file | ConvertTo-SecureString | ConvertFrom-SecureString -AsPlainText
            [Environment]::SetEnvironmentVariable($variable, $value)
        }
    }
}
function Set-SidekickKeys([string[]]$Providers) {
    foreach ($provider in $Providers) {
        $variable = 'SIDEKICK_' + $provider.ToUpperInvariant() + '_FREE_KEY'
        $existing = [Environment]::GetEnvironmentVariable($variable)
        if (!$IsWindows -and $existing) { continue }
        if (!$IsWindows) { throw "Set $variable in the host launch environment" }
        $file = Get-SidekickKeyFile $provider
        if (!$existing -and (Test-Path -LiteralPath $file)) { continue }
        $secret = if ($existing) { ConvertTo-SecureString $existing -AsPlainText -Force } else {
            Read-Host "Enter your $provider free-tier key (use a free account with billing disabled)" -AsSecureString
        }
        if (!$secret.Length) { throw "Missing $provider key" }
        New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
        $temp = "$file.$([guid]::NewGuid()).tmp"
        $secret | ConvertFrom-SecureString | Set-Content -LiteralPath $temp -NoNewline
        [IO.File]::Move($temp,$file,$true)
    }
}
