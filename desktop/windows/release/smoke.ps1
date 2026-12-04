# Disposable hosted runner only. Never install over a user's existing desktop app.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Requires a disposable GitHub runner' }
$data = Join-Path $env:APPDATA 'WoTBTools Desktop Candidate'
if (Test-Path $data) { throw 'Expected a clean runner' }
foreach ($output in @("$env:WINDOWS_OUTPUT-baseline", $env:WINDOWS_OUTPUT)) {
    $record = Get-Content "$output/artifacts/release.json" -Raw | ConvertFrom-Json
    $setup = Join-Path "$output/artifacts" $record.file
    if ((Get-FileHash $setup).Hash -ne $record.sha256 -or $record.channel -ne 'candidate') { throw 'Unexpected candidate or profile' }
    $install = Start-Process -FilePath $setup -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
    if ($install.ExitCode) { throw 'Installation failed' }
    $apps = @(Get-ChildItem "$env:LOCALAPPDATA/Programs/*/WoTBTools Candidate.exe" -File)
    if ($apps.Count -ne 1) { throw 'Missing unique per-user installation' }
    $exe = $apps[0]
    $uninstaller = Join-Path $exe.DirectoryName 'Uninstall WoTBTools Candidate.exe'
    $process = Start-Process -FilePath $exe.FullName -WindowStyle Hidden -PassThru
    try {
        $receipt = Join-Path $data 'started.json'
        for ($n = 0; $n -lt 90 -and (!(Test-Path $receipt) -or (Get-Content $receipt -Raw | ConvertFrom-Json).version -ne $record.version) -and !$process.HasExited; $n++) { Start-Sleep 1 }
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
    if ($output -ne $env:WINDOWS_OUTPUT) {
        $oldPath = $exe.FullName
        $oldVersion = [version]$record.version
        $marker = Join-Path $data 'upgrade-marker.txt'
        Set-Content -LiteralPath $marker -Value 'retained'
    } elseif ($exe.FullName -ne $oldPath -or [version]$record.version -le $oldVersion -or
              (Get-Content -LiteralPath $marker) -ne 'retained') {
        throw 'Upgrade did not preserve the installation and user profile'
    }
}
$remove = Start-Process -FilePath $uninstaller -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
if ($remove.ExitCode -or (Test-Path $exe.FullName) -or !(Test-Path $receipt)) { throw 'Uninstall or profile retention failed' }
