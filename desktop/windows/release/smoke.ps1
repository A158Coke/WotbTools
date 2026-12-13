# Disposable hosted runner only. Never install over a user's existing desktop app.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Requires a disposable GitHub runner' }
$preview = $env:OPERATION -eq 'preview-check'
$product = if ($preview) { 'WoTBTools' } else { 'WoTBTools Candidate' }
$channel = if ($preview) { 'preview' } else { 'candidate' }
$data = Join-Path $env:APPDATA $(if ($preview) { 'WoTBTools' } else { 'WoTBTools Desktop Candidate' })
if (Test-Path $data) { throw 'Expected a clean runner' }
$inputsToTest = @("$env:WINDOWS_OUTPUT-baseline/artifacts", "$env:WINDOWS_OUTPUT/artifacts")
if ($preview) {
    $root = Join-Path $env:RUNNER_TEMP 'windows-input/preview'
    $inputsToTest = @("$root/$env:BUILD_COMMIT")
    if ($env:BASE_SOURCE) { $inputsToTest = @("$root/$env:BASE_SOURCE") + $inputsToTest }
}

function Test-InstallCycle([string]$CustomDirectory) {
    foreach ($output in $inputsToTest) {
        $record = Get-Content "$output/release.json" -Raw | ConvertFrom-Json
        $setup = Join-Path $output $record.file
        if ((Get-FileHash $setup).Hash -ne $record.sha256 -or $record.channel -ne $channel) { throw 'Unexpected candidate or profile' }
        $arguments = '/S'
        if ($CustomDirectory -and $output -eq $inputsToTest[0]) {
            $occupied = Join-Path $env:RUNNER_TEMP 'occupied-install-folder'
            $sentinel = Join-Path (New-Item -ItemType Directory -Path $occupied).FullName 'keep.txt'
            Set-Content -LiteralPath $sentinel -Value 'unrelated'
            $blocked = Start-Process -FilePath $setup -ArgumentList "/S /D=$occupied" -WindowStyle Hidden -PassThru -Wait
            if ($blocked.ExitCode -ne 2 -or (Get-Content -LiteralPath $sentinel) -ne 'unrelated') {
                throw 'Expected the installer to refuse an unrelated non-empty folder'
            }
            # Only the first install specifies a path. NSIS takes the unquoted remainder after /D=.
            $arguments += " /D=$CustomDirectory"
        }
        $install = Start-Process -FilePath $setup -ArgumentList $arguments -WindowStyle Hidden -PassThru -Wait
        if ($install.ExitCode) { throw 'Installation failed' }
        $defaults = @(Get-ChildItem "$env:LOCALAPPDATA/Programs/*/$product.exe" -File)
        if ($CustomDirectory) {
            if ($defaults.Count) { throw 'Unexpected duplicate installation in Programs' }
            $exe = Get-Item -LiteralPath (Join-Path $CustomDirectory "$product.exe")
        } else {
            if ($defaults.Count -ne 1) { throw 'Missing unique per-user installation' }
            $exe = $defaults[0]
        }
        Write-Host "Checking $($record.version) at $($exe.FullName)"
        $uninstaller = Join-Path $exe.DirectoryName "Uninstall $product.exe"
        $process = Start-Process -FilePath $exe.FullName -WindowStyle Hidden -PassThru
        try {
            $receipt = Join-Path $data 'started.json'
            for ($n = 0; $n -lt 90 -and (!(Test-Path $receipt) -or (Get-Content $receipt -Raw | ConvertFrom-Json).version -ne $record.version) -and !$process.HasExited; $n++) { Start-Sleep 1 }
            $actual = Get-Content $receipt -Raw | ConvertFrom-Json
            if ($actual.source -ne $record.source -or (!$preview -and $actual.source -ne $env:BUILD_COMMIT) -or $actual.version -ne $record.version -or
                $actual.arch -ne 'x64' -or $actual.electron -ne $record.electronVersion) { throw 'Incorrect installed runtime' }
            $actual | ConvertTo-Json
        } finally {
            if (!$process.HasExited) {
                [void]$process.CloseMainWindow()
                if (!$process.WaitForExit(10000)) { $process.Kill($true); $process.WaitForExit() }
            }
        }
        if ($output -ne $inputsToTest[-1]) {
            $oldPath = $exe.FullName
            $oldVersion = [version]$record.version
            $marker = Join-Path $data 'upgrade-marker.txt'
            Set-Content -LiteralPath $marker -Value 'retained'
        } elseif ($inputsToTest.Count -gt 1 -and ($exe.FullName -ne $oldPath -or [version]$record.version -le $oldVersion -or
                  (Get-Content -LiteralPath $marker) -ne 'retained')) {
            throw 'Upgrade did not preserve the installation and user profile'
        }
    }
    $remove = Start-Process -FilePath $uninstaller -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
    if ($remove.ExitCode -or (Test-Path $exe.FullName) -or !(Test-Path $receipt)) { throw 'Uninstall or profile retention failed' }

    if ($preview) {
        "$env:SCENARIO=$($record.sha256)" >> $env:GITHUB_OUTPUT
        "Installation, startup and uninstall passed for $($record.sha256). Upgrade baseline (if applicable) $env:BASE_SOURCE" >> $env:GITHUB_STEP_SUMMARY
    }
}

Test-InstallCycle
if (!$preview) {
    # Reinstall into a different path. The upgrade must remember it without /D=.
    $custom = Join-Path $env:RUNNER_TEMP '自定义 安装目录'
    if (Test-Path -LiteralPath $custom) { throw 'Expected unused custom path' }
    Test-InstallCycle -CustomDirectory $custom
}
