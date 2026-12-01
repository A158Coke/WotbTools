[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ElectronArchive,
    [Parameter(Mandatory)][string]$FrontendDist,
    [Parameter(Mandatory)][string]$Destination
)
$ErrorActionPreference = 'Stop'
# Electron v45.5.0 SHASUMS256.txt，文件 electron-v45.5.0-win32-x64.zip。
$expectedHash = '20155c8b8aa5b1f575f3757bdf21490e0bac2f19a65a26ce9ba99bcf9f2c69bd'
if ((Get-FileHash -LiteralPath $ElectronArchive).Hash -ne $expectedHash) { throw 'Electron archive hash mismatch' }
$dist = (Resolve-Path -LiteralPath $FrontendDist).Path
foreach ($file in 'index.html', 'version.json', 'assets', 'wasm') {
    if (!(Test-Path -LiteralPath (Join-Path $dist $file))) { throw "Missing frontend bundle input: $file" }
}
if (Test-Path -LiteralPath (Join-Path $dist 'map-3d-local')) { throw 'Research-only maps cannot be distributed' }
if (Test-Path -LiteralPath $Destination) { throw 'Stage into a new directory' }
$target = (New-Item -Path $Destination -ItemType Directory).FullName
Expand-Archive -LiteralPath $ElectronArchive -DestinationPath $target
$app = (New-Item -ItemType Directory -Path (Join-Path $target 'resources/app')).FullName
foreach ($file in 'main.cjs', 'protocol.cjs', 'package.json') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $app
}
Copy-Item -LiteralPath $dist -Destination (Join-Path $app 'ui') -Recurse
Get-FileHash -LiteralPath (Join-Path $target 'electron.exe'), (Join-Path $app 'ui/index.html')
