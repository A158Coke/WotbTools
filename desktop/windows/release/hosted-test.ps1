# Disposable test identity only. Never upload this directory or use a release key here.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Disposable runner required' }
. "$PSScriptRoot/archive-crypto.ps1"
$dir = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString())
[void](New-Item -ItemType Directory -Path $dir)
$env:GNUPGHOME = $dir
$fixture = Join-Path $dir 'fixture.exe'
$record = Get-Content "$env:WINDOWS_OUTPUT/artifacts/release.json" -Raw | ConvertFrom-Json
Copy-Item -LiteralPath "$env:WINDOWS_OUTPUT/artifacts/$($record.file)" -Destination $fixture
Write-Host 'Creating disposable fixture certificate'
$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Disposable Windows CI test' -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddDays(1)
. "$PSScriptRoot/preview-verifier.ps1"
Initialize-PreviewVerifier $dir $cert
$sign = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10/bin/10.0.26100.0/x64/signtool.exe'
& $sign sign /fd SHA256 /sha1 $cert.Thumbprint $fixture
$pin = $cert.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256)
$verify = @('verify','-CAfile',$env:WINDOWS_PREVIEW_LEAF,'-require-leaf-hash',"sha256:$pin",'-in',$fixture)
& $env:WINDOWS_PREVIEW_VERIFIER @verify
$stream = [IO.File]::Open($fixture, 'Open', 'ReadWrite')
try {
    $stream.Position = 1024
    $changed = $stream.ReadByte() -bxor 1
    $stream.Position = 1024
    $stream.WriteByte($changed)
} finally { $stream.Dispose() }
$PSNativeCommandUseErrorActionPreference = $false
& $env:WINDOWS_PREVIEW_VERIFIER @verify
if (!$LASTEXITCODE) { throw 'Changed bytes accepted' }
$PSNativeCommandUseErrorActionPreference = $true
Write-Host 'Checking archive round trip'
$pass = [guid]::NewGuid().ToString('N')
Invoke-ArchiveCrypto seal "$env:WINDOWS_OUTPUT/artifacts/release.json" "$dir/test.gpg" $pass
Invoke-ArchiveCrypto open "$dir/test.gpg" "$dir/restored.json" $pass
if ((Get-FileHash "$env:WINDOWS_OUTPUT/artifacts/release.json").Hash -ne (Get-FileHash "$dir/restored.json").Hash) {
    throw 'Archive mismatch'
}
exit 0
