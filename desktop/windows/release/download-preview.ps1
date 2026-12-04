# Maintainer workstation. GnuPG prompts locally. Never pass the archive password on the command line.
param([Parameter(Mandatory)][long]$Run,
      [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$Source,
      [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$CertificatePin,
      [Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (Test-Path $Destination) { throw 'Use a fresh private directory' }
$dir = (New-Item -ItemType Directory -Path $Destination).FullName
$repo = 'A158Coke/WotbTools'
$runInfo = gh api "repos/$repo/actions/runs/$Run" | ConvertFrom-Json
if ($runInfo.event -ne 'workflow_dispatch' -or $runInfo.head_branch -ne 'main' -or
    $runInfo.path -ne '.github/workflows/windows-release.yml' -or $runInfo.conclusion -ne 'success') { throw 'Wrong workflow' }
gh run download $Run -R $repo -n "sealed-windows-$Source" -D $dir
$gpg = Join-Path (Split-Path (Split-Path (Get-Command git.exe).Source)) 'usr/bin/gpg.exe'
if (!(Test-Path $gpg)) { $gpg = (Get-Command gpg.exe).Source }
$convert = Join-Path (Split-Path $gpg) 'cygpath.exe'
$archiveDir = if (Test-Path $convert) { & $convert -u $dir } else { $dir }
& $gpg --output "$archiveDir/release.tar" --decrypt "$archiveDir/release.tar.gpg"

$members = @(tar.exe -tf "$dir/release.tar")
if ($members.Count -ne 4 -or @($members | Where-Object { $_ -cnotmatch '^(release\.json|announcement\.json|NOTICE\.txt|WoTBTools-preview-[0-9.]+-x64-Setup\.exe)$' }).Count) {
    throw 'Unexpected archive contents'
}
tar.exe -xf "$dir/release.tar" -C $dir
$r = Get-Content "$dir/release.json" -Raw | ConvertFrom-Json
if ($r.source -ne $Source -or $r.channel -ne 'preview' -or $r.file -cnotmatch '^WoTBTools-preview-[0-9.]+-x64-Setup\.exe$') { throw 'Wrong release' }
$file = Join-Path $dir $r.file
$cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new(
    [Security.Cryptography.X509Certificates.X509Certificate]::CreateFromSignedFile($file))
if ($cert.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256) -ne $CertificatePin -or
    $r.pin -ne $CertificatePin -or (Get-FileHash $file).Hash -ne $r.sha256 -or (Get-Item $file).Length -ne $r.size) {
    throw 'Wrong signing identity or file'
}
Write-Output "Verified preview hash and embedded certificate fingerprint. Keep the archive private. Upload only approved public files after authorization."
Get-Item $file
