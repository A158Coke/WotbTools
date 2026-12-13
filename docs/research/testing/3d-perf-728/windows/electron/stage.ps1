[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ElectronArchive,
    [Parameter(Mandatory)][string]$FrontendDist,
    [Parameter(Mandatory)][string]$Destination,
    [string]$RcEditPath,
    [switch]$Hosted,
    [switch]$WindowsLogin
)
$ErrorActionPreference = 'Stop'
if ($WindowsLogin -and !$Hosted) { throw 'Windows login requires the online host' }
# Electron v45.5.0 SHASUMS256.txt，文件 electron-v45.5.0-win32-x64.zip。
$expectedHash = '20155c8b8aa5b1f575f3757bdf21490e0bac2f19a65a26ce9ba99bcf9f2c69bd'
# The hosted preview tracks the pinned 45.6.1 Windows x64 patch.
if ($Hosted) { $expectedHash = 'e7677a96d51a3c6f4eb6b3d9fc68600f50720e31b9d9ce2f5afab1bbe091348d' }
if ((Get-FileHash -LiteralPath $ElectronArchive).Hash -ne $expectedHash) { throw 'Electron archive hash mismatch' }
$dist = (Resolve-Path -LiteralPath $FrontendDist).Path
foreach ($file in 'index.html', 'version.json', 'assets', 'wasm') {
    if (!(Test-Path -LiteralPath (Join-Path $dist $file))) { throw "Missing frontend bundle input: $file" }
}
if (Test-Path -LiteralPath (Join-Path $dist 'map-3d-local')) { throw 'Research-only maps cannot be distributed' }
if (Test-Path -LiteralPath $Destination) { throw 'Stage into a new directory' }
$destinationPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
$parent = [IO.Path]::GetDirectoryName($destinationPath)
$stageName = '.wotb-electron-' + [guid]::NewGuid()
$stagePath = Join-Path $parent $stageName
$staging = $null
$icon = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../../../../../common/assets/icon.ico')).Path
$temporaryTool = !$RcEditPath
if ($temporaryTool) {
    $RcEditPath = Join-Path ([IO.Path]::GetTempPath()) ('wotb-rcedit-' + [guid]::NewGuid() + '.exe')
}
try {
    if ($temporaryTool) {
        Invoke-WebRequest -Uri 'https://github.com/electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe' -OutFile $RcEditPath
    }
    if ((Get-FileHash -LiteralPath $RcEditPath -Algorithm SHA256).Hash -ne '3e7801db1a5edbec91b49a24a094aad776cb4515488ea5a4ca2289c400eade2a') {
        throw 'Unexpected Electron rcedit v2.0.0 x64 tool'
    }
    [void][IO.Directory]::CreateDirectory($parent)
    $staging = New-Item -Path $stagePath -ItemType Directory
    Expand-Archive -LiteralPath $ElectronArchive -DestinationPath $staging.FullName
    $exe = Join-Path $staging.FullName 'electron.exe'
    & (Resolve-Path -LiteralPath $RcEditPath).Path $exe --set-icon $icon
    if ($LASTEXITCODE -ne 0) { throw "Writing the Electron executable icon failed ($LASTEXITCODE)" }
    $app = (New-Item -ItemType Directory -Path (Join-Path $staging.FullName 'resources/app')).FullName
    Copy-Item -LiteralPath $icon -Destination (Join-Path $app 'icon.ico')
    $hostRoot = Join-Path $PSScriptRoot '../../../../../../desktop/windows'
    $appFiles = if ($Hosted) { 'hosted-entry.cjs', 'hosted.cjs', 'hosted-policy.cjs', 'protocol.cjs' } else { 'main.cjs', 'protocol.cjs', 'package.json' }
    if ($WindowsLogin) {
        $appFiles += 'desktop-config.cjs', 'desktop-auth.cjs', 'desktop-callback.cjs', 'desktop-store.cjs',
            'desktop-print.cjs', 'desktop-return.cjs', 'desktop-ipc.cjs', 'desktop-preload.cjs', 'desktop-transport.cjs'
        $modules = New-Item -ItemType Directory -Path (Join-Path $app 'node_modules')
        $jose = Join-Path $hostRoot 'node_modules/jose'
        $lock = Get-Content -Raw (Join-Path $hostRoot 'package-lock.json') | ConvertFrom-Json -AsHashtable
        if ((Get-Content -Raw (Join-Path $jose 'package.json') | ConvertFrom-Json).version -ne $lock.packages.'node_modules/jose'.version) {
            throw 'Run npm ci --ignore-scripts in the Electron directory before staging'
        }
        Copy-Item -LiteralPath $jose -Destination $modules.FullName -Recurse
    }
    foreach ($file in $appFiles) {
        $source = if ($file -in 'main.cjs','package.json') { $PSScriptRoot } else { $hostRoot }
        Copy-Item -LiteralPath (Join-Path $source $file) -Destination $app
    }
    if ($Hosted) {
        @{name = 'wotbtools-windows-preview'; productName = 'WoTBTools Windows Preview'; version = '0.1.0'; main = 'hosted-entry.cjs'; private = $true; windowsLogin = [bool]$WindowsLogin} |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $app 'package.json') -Encoding utf8NoBOM
        Rename-Item -LiteralPath $exe -NewName 'WoTBTools.exe'
    }
    Copy-Item -LiteralPath $dist -Destination (Join-Path $app 'ui') -Recurse
    $profileName = if ($WindowsLogin) { 'windows-login' } elseif ($Hosted) { 'hosted' } else { 'offline' }
    & node (Join-Path $hostRoot 'build-security-manifest.mjs') $dist $app $profileName
    if ($LASTEXITCODE -ne 0) { throw 'Windows security staging failed' }
    if ($staging.Parent.FullName -ne $parent -or $staging.Name -ne $stageName) { throw 'Unexpected staging directory' }
    [IO.Directory]::Move($staging.FullName, $destinationPath)
    $staging = $null
} finally {
    if ($temporaryTool -and (Test-Path -LiteralPath $RcEditPath)) { Remove-Item -LiteralPath $RcEditPath }
    if ($staging -and (Test-Path -LiteralPath $stagePath)) {
        $remaining = Get-Item -LiteralPath $stagePath -Force
        if ($remaining.Parent.FullName -eq $parent -and $remaining.Name -eq $stageName -and !$remaining.LinkType) {
            Remove-Item -LiteralPath $remaining.FullName -Recurse -Force
        }
    }
}
$exeName = if ($Hosted) { 'WoTBTools.exe' } else { 'electron.exe' }
Get-FileHash -LiteralPath (Join-Path $destinationPath $exeName), (Join-Path $destinationPath 'resources/app/ui/index.html')
