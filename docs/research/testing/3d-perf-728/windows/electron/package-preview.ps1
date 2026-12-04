[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ElectronArchive,
    [Parameter(Mandatory)][string]$FrontendDist,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$FrontendSource,
    [Parameter(Mandatory)][string]$Destination,
    [Parameter(Mandatory)][string]$RcEditPath,
    [switch]$Hosted,
    [switch]$WindowsLogin
)

$ErrorActionPreference = 'Stop'
$dist = (Resolve-Path -LiteralPath $FrontendDist).Path
$destinationPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
if (Test-Path -LiteralPath $destinationPath) { throw 'Use a new output directory' }

$verifyScript = Join-Path $PSScriptRoot '../../../../../../desktop/windows/verify-preview-dist.mjs'
$verifyArgs = @($dist, $FrontendSource)
if ($WindowsLogin) {
    if (!$Hosted) { throw 'Windows login requires -Hosted' }
    $head = & git -C $PSScriptRoot rev-parse HEAD
    if ($LASTEXITCODE -or $head -cne $FrontendSource) { throw 'Build the Windows host and UI from the same commit' }
    $dirty = & git -C $PSScriptRoot status --porcelain --untracked-files=normal -- . ../../../../../../desktop/windows ../../../../../../frontend ../../../../../../common
    if ($LASTEXITCODE -or $dirty) { throw 'Use a clean checkout for Windows packaging' }
    $verifyArgs += '--windows-login'
}
$buildDetails = & node $verifyScript @verifyArgs
if ($LASTEXITCODE -ne 0) { throw 'The preview frontend failed its build identity check' }
$build = $buildDetails | ConvertFrom-Json

$work = New-Item -ItemType Directory -Path $destinationPath
$packageName = if ($WindowsLogin) { 'WoTBTools-Windows-x64-Login-Preview' } elseif ($Hosted) { 'WoTBTools-Windows-x64-Online-Preview' } else { 'WoTBTools-Windows-x64-Integration-Preview' }
$packageDir = Join-Path $work.FullName $packageName
$archive = Join-Path $work.FullName ($packageName + '.zip')
$partialArchive = Join-Path $work.FullName ($packageName + '.partial.zip')
& (Join-Path $PSScriptRoot 'stage.ps1') -ElectronArchive $ElectronArchive -FrontendDist $dist -Destination $packageDir -RcEditPath $RcEditPath -Hosted:$Hosted -WindowsLogin:$WindowsLogin | Out-Null
if ($Hosted) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'ONLINE-NOTES.md') -Destination $packageDir
} else {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Start-WoTBTools.cmd'), (Join-Path $PSScriptRoot 'PREVIEW-NOTES.md') -Destination $packageDir
}

$exeName = if ($Hosted) { 'WoTBTools.exe' } else { 'electron.exe' }
$hostMain = if ($Hosted) { 'resources/app/hosted.cjs' } else { 'resources/app/main.cjs' }
if ($WindowsLogin) {
    $build | Add-Member -NotePropertyName hostSource -NotePropertyValue $head
    $appRoot = Join-Path $packageDir 'resources/app'
    $hashes = [ordered]@{}
    foreach ($file in (Get-ChildItem -LiteralPath $appRoot -File | Sort-Object Name)) {
        $hashes[$file.Name] = (Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()
    }
    $build | Add-Member -NotePropertyName hostFiles -NotePropertyValue $hashes
}
$build | Add-Member -NotePropertyName windowsLogin -NotePropertyValue ([bool]$WindowsLogin)
$build | Add-Member -NotePropertyName electronExeSha256 -NotePropertyValue (Get-FileHash -LiteralPath (Join-Path $packageDir $exeName)).Hash.ToLowerInvariant()
$build | Add-Member -NotePropertyName hostMainSha256 -NotePropertyValue (Get-FileHash -LiteralPath (Join-Path $packageDir $hostMain)).Hash.ToLowerInvariant()
$build | ConvertTo-Json | Out-File -FilePath (Join-Path $packageDir 'build.json') -Encoding utf8 -NoClobber
& tar.exe -a -cf $partialArchive -C $work.FullName $packageName
if ($LASTEXITCODE -ne 0) { throw 'Creating preview ZIP failed' }
Move-Item -LiteralPath $partialArchive -Destination $archive
$digest = (Get-FileHash -LiteralPath $archive).Hash.ToLowerInvariant()
"$digest  $packageName.zip" | Out-File -FilePath (Join-Path $work.FullName 'SHA256SUMS.txt') -Encoding ascii -NoClobber
Get-Item -LiteralPath $archive
