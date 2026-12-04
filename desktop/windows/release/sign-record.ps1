param([ValidateSet('certificate','sign')][string]$Action)
$ErrorActionPreference = 'Stop'
$cert = Get-Item -LiteralPath ("Cert:\CurrentUser\My\" + $env:WINDOWS_CERT_SHA1)
$pin = $cert.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256)
if ($pin -ne $env:WINDOWS_CERT_SHA256 -or !$cert.HasPrivateKey -or $cert.Subject -cne 'CN=WotBTools, OU=WotBTools, O=WotBTools') {
    throw 'Unexpected Windows signing identity'
}
if ($Action -eq 'certificate') { [Convert]::ToBase64String($cert.RawData); return }
$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$key = [Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)
try {
    [Convert]::ToBase64String($key.SignData($bytes, [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1))
} finally { $key.Dispose() }
