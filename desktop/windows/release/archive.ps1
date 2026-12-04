$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$version = (Get-Content desktop/windows/package.json -Raw | ConvertFrom-Json).version
if ($version -cne $env:EXPECTED_VERSION -or !(Test-Path $env:ARCHIVE_ROOT)) { throw 'Unconfigured archive or version mismatch' }
$preview = $env:OPERATION -eq 'preview'
$archive = if ($preview) { Join-Path $env:ARCHIVE_ROOT 'preview' } else { $env:ARCHIVE_ROOT }
if (!(Test-Path $archive)) { throw 'Missing dedicated archive' }
$dest = Join-Path $archive $env:BUILD_COMMIT
if (Test-Path $dest) { throw 'Source already archived' }
$env:WINDOWS_OUTPUT = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString())
$mode = if ($preview) { 'preview' } else { 'signed' }
node desktop/windows/release/build.cjs $mode $env:WINDOWS_OUTPUT "$env:RUNNER_TEMP/electron-v45.6.1-win32-x64.zip"
Copy-Item -LiteralPath "$env:WINDOWS_OUTPUT/artifacts" -Destination $dest -Recurse
