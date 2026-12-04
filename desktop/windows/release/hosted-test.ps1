# Disposable test identity only. Never upload this directory or use a release key here.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Disposable runner required' }
. "$PSScriptRoot/archive-crypto.ps1"
$dir = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString())
[void](New-Item -ItemType Directory -Path $dir)
$env:GNUPGHOME = $dir
$fixture = Join-Path $dir 'fixture.ps1'
Set-Content $fixture "Write-Output 'CI test fixture'" -Encoding ascii
$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Disposable Windows CI test' -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddDays(1)
$leaf = [Security.Cryptography.X509Certificates.X509Certificate2]::new($cert.RawData)
$store = [Security.Cryptography.X509Certificates.X509Store]::new('Root','CurrentUser')
$store.Open('ReadWrite')
try {
    $store.Add($leaf)
    $result = Set-AuthenticodeSignature -FilePath $fixture -Certificate $cert -HashAlgorithm SHA256
    if ($result.Status -ne 'Valid' -or $result.SignerCertificate.Thumbprint -ne $cert.Thumbprint) { throw 'Temporary signature verification failed' }
    $pass = [guid]::NewGuid().ToString('N')
    Invoke-ArchiveCrypto seal $fixture "$dir/test.gpg" $pass
    Invoke-ArchiveCrypto open "$dir/test.gpg" "$dir/restored.ps1" $pass
    if ((Get-FileHash $fixture).Hash -ne (Get-FileHash "$dir/restored.ps1").Hash) { throw 'Archive mismatch' }
    Add-Content "$dir/restored.ps1" '# changed'
    if ((Get-AuthenticodeSignature "$dir/restored.ps1").Status -eq 'Valid') { throw 'Changed bytes accepted' }
} finally {
    $store.Remove($leaf)
    $store.Close()
}
