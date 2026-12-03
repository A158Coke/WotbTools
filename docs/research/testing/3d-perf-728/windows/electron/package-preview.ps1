[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ElectronArchive,
    [Parameter(Mandatory)][string]$FrontendDist,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$FrontendSource,
    [Parameter(Mandatory)][string]$Destination,
    [Parameter(Mandatory)][string]$RcEditPath,
    [switch]$Hosted
)

$ErrorActionPreference = 'Stop'
$dist = (Resolve-Path -LiteralPath $FrontendDist).Path
$destinationPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
if (Test-Path -LiteralPath $destinationPath) { throw 'Use a new output directory' }

$verifyScript = Join-Path $PSScriptRoot 'verify-preview-dist.mjs'
$buildDetails = & node $verifyScript $dist $FrontendSource
if ($LASTEXITCODE -ne 0) { throw 'The preview frontend failed its build identity check' }
$build = $buildDetails | ConvertFrom-Json

$work = New-Item -ItemType Directory -Path $destinationPath
$packageName = if ($Hosted) { 'WoTBTools-Windows-x64-Online-Preview' } else { 'WoTBTools-Windows-x64-Integration-Preview' }
$packageDir = Join-Path $work.FullName $packageName
$archive = Join-Path $work.FullName ($packageName + '.zip')
$partialArchive = Join-Path $work.FullName ($packageName + '.partial.zip')
& (Join-Path $PSScriptRoot 'stage.ps1') -ElectronArchive $ElectronArchive -FrontendDist $dist -Destination $packageDir -RcEditPath $RcEditPath -Hosted:$Hosted | Out-Null
if ($Hosted) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'ONLINE-NOTES.md') -Destination $packageDir
} else {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Start-WoTBTools.cmd'), (Join-Path $PSScriptRoot 'PREVIEW-NOTES.md') -Destination $packageDir
}

$exeName = if ($Hosted) { 'WoTBTools.exe' } else { 'electron.exe' }
$hostMain = if ($Hosted) { 'resources/app/hosted.cjs' } else { 'resources/app/main.cjs' }
$build | Add-Member -NotePropertyName electronExeSha256 -NotePropertyValue (Get-FileHash -LiteralPath (Join-Path $packageDir $exeName)).Hash.ToLowerInvariant()
$build | Add-Member -NotePropertyName hostMainSha256 -NotePropertyValue (Get-FileHash -LiteralPath (Join-Path $packageDir $hostMain)).Hash.ToLowerInvariant()
$build | ConvertTo-Json | Out-File -FilePath (Join-Path $packageDir 'build.json') -Encoding utf8 -NoClobber
& tar.exe -a -cf $partialArchive -C $work.FullName $packageName
if ($LASTEXITCODE -ne 0) { throw 'Creating preview ZIP failed' }
Move-Item -LiteralPath $partialArchive -Destination $archive
$digest = (Get-FileHash -LiteralPath $archive).Hash.ToLowerInvariant()
"$digest  $packageName.zip" | Out-File -FilePath (Join-Path $work.FullName 'SHA256SUMS.txt') -Encoding ascii -NoClobber
Get-Item -LiteralPath $archive
