using namespace System.Security.Cryptography
using namespace System.Security.Cryptography.X509Certificates

function New-PreviewPfx([string]$Subject, [string]$Password) {
    $rsa = [RSA]::Create(3072)
    try {
        $request = [CertificateRequest]::new($subject, $rsa, [HashAlgorithmName]::SHA256, [RSASignaturePadding]::Pkcs1)
        $request.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($false, $false, 0, $true))
        $request.CertificateExtensions.Add([X509KeyUsageExtension]::new([X509KeyUsageFlags]::DigitalSignature, $true))
        $oids = [OidCollection]::new()
        [void]$oids.Add([Oid]::new('1.3.6.1.5.5.7.3.3'))
        $request.CertificateExtensions.Add([X509EnhancedKeyUsageExtension]::new($oids, $true))
        $now = [DateTimeOffset]::UtcNow
        $cert = $request.CreateSelfSigned($now.AddMinutes(-5), $now.AddYears(3))
        try {
            $pbe = [PbeParameters]::new([PbeEncryptionAlgorithm]::Aes256Cbc, [HashAlgorithmName]::SHA256, 100000)
            $bytes = $cert.ExportPkcs12($pbe, $password)
            return ,$bytes
        } finally { $cert.Dispose() }
    } finally { $rsa.Dispose() }
}
