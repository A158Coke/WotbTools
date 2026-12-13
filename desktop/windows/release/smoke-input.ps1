$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
function Restore-Checked {
    & "$PSScriptRoot/transfer.ps1" read
    & "$PSScriptRoot/hosted.ps1"
}
Restore-Checked
if ($env:SCENARIO -eq 'clean') { return }
$current = Invoke-RestMethod 'https://assets.wotbtools.com/windows/preview/x64/download.json' -MaximumRedirection 0
if (!$current.enabled) {
    if (!$current.publication.high) { throw 'Missing migration baseline' }
    return
}
if ([version]$current.version -ge [version]$env:VERSION) { return }
$env:BUILD_COMMIT = $current.source
$env:VERSION = $current.version
Restore-Checked
$r = Get-Content "$env:RUNNER_TEMP/windows-input/preview/$env:BUILD_COMMIT/release.json" -Raw | ConvertFrom-Json
if ($r.sha256 -cne $current.sha256) { throw 'Baseline differs from public record' }
"BASE_SOURCE=$env:BUILD_COMMIT" >> $env:GITHUB_ENV
