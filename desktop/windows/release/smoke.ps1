# Disposable hosted runner only. Never install over a user's existing desktop app.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Requires a disposable GitHub runner' }
$record = Get-Content "$env:WINDOWS_OUTPUT/artifacts/release.json" -Raw | ConvertFrom-Json
$setup = Join-Path "$env:WINDOWS_OUTPUT/artifacts" $record.file
$data = Join-Path $env:APPDATA 'WoTBTools Desktop Candidate'
if ((Test-Path $data) -or (Get-FileHash $setup).Hash -ne $record.sha256 -or $record.channel -ne 'candidate') { throw 'Unexpected candidate or profile' }
$install = Start-Process -FilePath $setup -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
if ($install.ExitCode) { throw 'Installation failed' }
$apps = @(Get-ChildItem "$env:LOCALAPPDATA/Programs/*/WoTBTools Candidate.exe" -File)
if ($apps.Count -ne 1) { throw 'Missing unique per-user installation' }
$exe = $apps[0]
$uninstaller = Join-Path $exe.DirectoryName 'Uninstall WoTBTools Candidate.exe'
$process = Start-Process -FilePath $exe.FullName -WindowStyle Hidden -PassThru
try {
    $receipt = Join-Path $data 'started.json'
    for ($n = 0; $n -lt 90 -and !(Test-Path $receipt) -and !$process.HasExited; $n++) { Start-Sleep 1 }
    $actual = Get-Content $receipt -Raw | ConvertFrom-Json
    if ($actual.source -ne $env:BUILD_COMMIT -or $actual.version -ne $record.version -or
        $actual.arch -ne 'x64' -or $actual.electron -ne $record.electronVersion) { throw 'Incorrect installed runtime' }
    $actual | ConvertTo-Json
} finally {
    if (!$process.HasExited) {
        [void]$process.CloseMainWindow()
        if (!$process.WaitForExit(10000)) { $process.Kill($true); $process.WaitForExit() }
    }
}
$remove = Start-Process -FilePath $uninstaller -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
if ($remove.ExitCode -or (Test-Path $exe.FullName) -or !(Test-Path $receipt)) { throw 'Uninstall or profile retention failed' }
