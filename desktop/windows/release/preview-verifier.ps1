# An isolated trust file is sufficient for preview verification. Never change OS root trust.
function Initialize-PreviewVerifier([string]$Directory, [Security.Cryptography.X509Certificates.X509Certificate2]$Certificate) {
    $ErrorActionPreference = 'Stop'
    $zip = Join-Path $Directory 'verifier.zip'
    curl.exe -fsSL --retry 2 --proto '=https' --proto-redir '=https' -o $zip 'https://github.com/mtrojnar/osslsigncode/releases/download/2.16/osslsigncode-2.16-windows-amd64.zip'
    if ($LASTEXITCODE -or (Get-FileHash $zip).Hash -ne '125903750deb7b633c57a81fe3c6ae945a271c30e382b9413a2af4e4d6248ee3') {
        throw 'Unexpected preview verifier'
    }
    Expand-Archive -LiteralPath $zip -DestinationPath $Directory
    $env:WINDOWS_PREVIEW_VERIFIER = Join-Path $Directory 'osslsigncode-2.16-windows-amd64/osslsigncode.exe'
    $env:WINDOWS_PREVIEW_LEAF = Join-Path $Directory 'leaf.pem'
    $env:WINDOWS_TIMESTAMP_ROOTS = Join-Path $Directory 'timestamp-roots.pem'
    $Certificate.ExportCertificatePem() | Set-Content -Encoding ascii $env:WINDOWS_PREVIEW_LEAF
    Get-ChildItem Cert:\LocalMachine\Root | ForEach-Object { $_.ExportCertificatePem() } |
        Set-Content -Encoding ascii $env:WINDOWS_TIMESTAMP_ROOTS
}
