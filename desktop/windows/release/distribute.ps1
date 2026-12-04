$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($env:BUILD_COMMIT -cnotmatch '^[0-9a-f]{40}$') { throw 'Expected full source SHA' }
$env:WINDOWS_SIGNED_ARTIFACTS = Join-Path $env:ARCHIVE_ROOT $env:BUILD_COMMIT
node desktop/windows/release/publish.cjs $env:OPERATION $env:VERSION "$env:WINDOWS_SIGNED_ARTIFACTS/acceptance.json"
