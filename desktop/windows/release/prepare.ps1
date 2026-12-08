param([ValidateSet('candidate','preview','signed')][string]$Mode = 'candidate', [switch]$InputsOnly)
$ErrorActionPreference = 'Stop'
$env:PYTHONUTF8 = '1'
$env:PYTHONIOENCODING = 'utf-8'
$PSNativeCommandUseErrorActionPreference = $true
if ((git rev-parse HEAD) -ne $env:BUILD_COMMIT) { throw 'Wrong checkout' }
$env:SOURCE_DATE_EPOCH = git log -1 --format=%ct
$env:VITE_ASSET_BASE_URL = 'https://assets.wotbtools.com'
$env:VITE_BATTLE_DATA_COLLECTOR_ENABLED = 'true'
$pin = Get-Content deploy/agent/source.json -Raw | ConvertFrom-Json
$wasm = Join-Path $env:RUNNER_TEMP $pin.artifact.asset
curl.exe -fsSL --retry 2 --proto '=https' --proto-redir '=https' -o $wasm "$($pin.repo)/releases/download/$($pin.artifact.release)/$($pin.artifact.asset)"
if ((Get-FileHash $wasm).Hash -ne $pin.artifact.sha256) { throw 'Wrong WASM archive' }
python scripts/agent-wasm-artifact.py ingest $wasm $pin.ref $pin.artifact.release "common/assets/wasm/$($pin.ref)"
& "$PSScriptRoot/archive.test.ps1"
Push-Location desktop/windows
try {
    npm ci --ignore-scripts --no-audit
    node --test '*.test.cjs' '*.test.mjs' 'release/*.test.cjs'
} finally { Pop-Location }
Push-Location docs/research/testing/3d-perf-728/scratch
try { node --test '*.test.mjs' } finally { Pop-Location }
Push-Location frontend
try {
    pnpm install --frozen-lockfile
    pnpm exec vitest run assetBase.test windowsAuthProvider WindowsLoginDialog tournamentPointsExport TournamentPointsPage useAuth windowsDownload HomePage app/router.test
    pnpm run build
    node scripts/browser-downloads.mjs
    node ../desktop/windows/browser-security.mjs
} finally { Pop-Location }
$archive = Join-Path $env:RUNNER_TEMP 'electron-v45.6.1-win32-x64.zip'
curl.exe -fsSL --retry 2 --proto '=https' --proto-redir '=https' -o $archive 'https://github.com/electron/electron/releases/download/v45.6.1/electron-v45.6.1-win32-x64.zip'
if ($InputsOnly) { return }
if ($Mode -eq 'candidate') {
    node desktop/windows/release/build.cjs candidate "$env:WINDOWS_OUTPUT-baseline" $archive --test-baseline
}
node desktop/windows/release/build.cjs $Mode $env:WINDOWS_OUTPUT $archive
