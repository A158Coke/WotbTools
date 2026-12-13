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

function Test-InstallCycle([string[]]$Packages, [string]$CustomDirectory, [switch]$Wizard) {
    foreach ($output in $Packages) {
        $record = Get-Content "$output/release.json" -Raw | ConvertFrom-Json
        $setup = Join-Path $output $record.file
        if ((Get-FileHash $setup).Hash -ne $record.sha256 -or $record.channel -ne $channel) { throw 'Unexpected candidate or profile' }
        if ($Wizard -and $output -eq $Packages[-1]) {
            $wizardArgs = @("$PSScriptRoot/test-install-wizard.py", $setup)
            if ($CustomDirectory) { $wizardArgs += $CustomDirectory }
            python -X utf8 @wizardArgs
            if ($LASTEXITCODE) { throw 'Interactive installation failed' }
        } else {
            $arguments = '/S'
            if ($CustomDirectory -and $output -eq $Packages[0]) {
                $arguments += " /D=$CustomDirectory"
            }
            $install = Start-Process -FilePath $setup -ArgumentList $arguments -WindowStyle Hidden -PassThru -Wait
            if ($install.ExitCode) { throw 'Installation failed' }
        }
        if ($Wizard -and $CustomDirectory) {
            $occupied = Join-Path $env:RUNNER_TEMP 'occupied-install-folder'
            $sentinel = Join-Path (New-Item -ItemType Directory -Path $occupied).FullName 'keep.txt'
            Set-Content -LiteralPath $sentinel -Value 'unrelated'
            $blocked = Start-Process -FilePath $setup -ArgumentList "/S /D=$occupied" -WindowStyle Hidden -PassThru -Wait
            if ($blocked.ExitCode -ne 2 -or (Get-Content -LiteralPath $sentinel) -ne 'unrelated') {
                throw 'Expected the installer to refuse an unrelated non-empty folder'
            }
        }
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
        $receipt = Join-Path $data 'started.json'
        $previousWrite = [IO.File]::GetLastWriteTimeUtc($receipt)
        $process = Start-Process -FilePath $exe.FullName -WindowStyle Hidden -PassThru
        try {
            for ($n = 0; $n -lt 90 -and [IO.File]::GetLastWriteTimeUtc($receipt) -le $previousWrite -and !$process.HasExited; $n++) { Start-Sleep 1 }
            if ([IO.File]::GetLastWriteTimeUtc($receipt) -le $previousWrite -or $process.Path -ne $exe.FullName) {
                throw 'No fresh startup receipt from the expected location'
            }
            $actual = Get-Content $receipt -Raw | ConvertFrom-Json
            if ($actual.source -ne $record.source -or (!$preview -and $actual.source -ne $env:BUILD_COMMIT) -or $actual.version -ne $record.version -or
                $actual.arch -ne 'x64' -or $actual.electron -ne $record.electronVersion) { throw 'Incorrect installed runtime' }
            # Check the installed client after ordinary startup, before any explicit OAuth callback.
            $instances = @(Get-Process -Name $exe.BaseName | Where-Object { $_.Path -eq $exe.FullName })
            if ($process.Id -notin $instances.Id) { throw 'Installed process ended before isolation check' }
            $listeners = @(Get-NetTCPConnection -State Listen | Where-Object OwningProcess -in $instances.Id)
            if ($listeners.Count) { throw 'Unexpected listening socket in the installed Windows client' }
            $actual | ConvertTo-Json
        } finally {
            if (!$process.HasExited) {
                [void]$process.CloseMainWindow()
                if (!$process.WaitForExit(10000)) { $process.Kill($true); $process.WaitForExit() }
            }
        }
        if ($output -ne $Packages[-1]) {
            $oldPath = $exe.FullName
            $oldVersion = [version]$record.version
            $marker = Join-Path $data 'upgrade-marker.txt'
            Set-Content -LiteralPath $marker -Value 'retained'
        } elseif ($Packages.Count -gt 1 -and ($exe.FullName -ne $oldPath -or [version]$record.version -le $oldVersion -or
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

if ($preview) {
    Test-InstallCycle -Packages $inputsToTest
} else {
    Test-InstallCycle -Packages $inputsToTest -Wizard
    $custom = Join-Path $env:RUNNER_TEMP '自定义 安装目录'
    if (Test-Path -LiteralPath $custom) { throw 'Expected unused custom path' }
    Test-InstallCycle -Packages $inputsToTest[-1] -CustomDirectory $custom -Wizard
    Test-InstallCycle -Packages $inputsToTest -CustomDirectory (Join-Path $env:RUNNER_TEMP '静默 安装目录')
}
