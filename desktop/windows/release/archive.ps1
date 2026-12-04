$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$version = (Get-Content desktop/windows/package.json -Raw | ConvertFrom-Json).version
if ($version -cne $env:EXPECTED_VERSION -or !(Test-Path $env:ARCHIVE_ROOT)) { throw 'Unconfigured archive or version mismatch' }
$dest = Join-Path $env:ARCHIVE_ROOT $env:BUILD_COMMIT
if (Test-Path $dest) { throw 'Source already archived' }
$env:WINDOWS_OUTPUT = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString())
./desktop/windows/release/prepare.ps1 signed
Copy-Item -LiteralPath "$env:WINDOWS_OUTPUT/artifacts" -Destination $dest -Recurse
