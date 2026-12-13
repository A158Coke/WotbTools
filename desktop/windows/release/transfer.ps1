param([ValidateSet('read','save')][string]$Action)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$dir = Join-Path $env:RUNNER_TEMP 'windows-signed'
if ($Action -eq 'read') {
    $dir = Join-Path $env:RUNNER_TEMP 'windows-input'
    if ($env:TRACK -eq 'preview') { $dir = Join-Path $dir 'preview' }
    $dir = Join-Path $dir $env:BUILD_COMMIT
}
& "$PSScriptRoot/draft.ps1" $Action $env:BUILD_COMMIT $env:TRACK $dir
