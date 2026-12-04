# Manual dispatch only. Environment must restrict deployments to main.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:GITHUB_REF -ne 'refs/heads/main' -or $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch') { throw 'Protected main dispatch required' }
$operators = $env:OPERATORS -split '[,\s]+' | Where-Object { $_ }
if ($env:GITHUB_ACTOR -notin $operators -or $env:GITHUB_TRIGGERING_ACTOR -notin $operators) { throw 'Unauthorized release operator' }
$op = $env:OPERATION
$preview = $op -like 'preview*'
$build = $op -in 'preview','sign'
$seal = $build -or $op -eq 'preview-link'
$withdraw = $op -in 'withdraw','preview-withdraw'
if (!$withdraw -and $env:BUILD_COMMIT -cnotmatch '^[a-f0-9]{40}$') { throw 'Expected exact source' }
if ($build -and ($env:BUILD_COMMIT -ne $env:GITHUB_SHA -or (git rev-parse HEAD) -ne $env:BUILD_COMMIT)) { throw 'Wrong main SHA' }
$work = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString())
[void](New-Item -ItemType Directory -Path $work)
$env:ARCHIVE_ROOT = $work
$env:EXPECTED_VERSION = $env:VERSION
$archive = if ($preview) { Join-Path $work 'preview' } else { $work }
if ($preview) { [void](New-Item -ItemType Directory -Path $archive) }
$dest = if (!$withdraw) { Join-Path $archive $env:BUILD_COMMIT }
$bundle = Join-Path $work 'release.tar'
$sealed = Join-Path $env:RUNNER_TEMP 'release.tar.gpg'
$env:GNUPGHOME = Join-Path $work 'gnupg'
[void](New-Item -ItemType Directory -Path $env:GNUPGHOME)
$pass = $env:ARCHIVE_PASSWORD
$env:ARCHIVE_PASSWORD = $null
if (!$withdraw -and (!$pass -or $pass.Length -lt 32 -or $pass -notmatch '^[!-~]+$')) { throw 'Missing strong archive passphrase' }
. "$PSScriptRoot/archive-crypto.ps1"

function Import-Identity([string]$Encoded, [string]$Password, [string]$Pin, [string]$Label) {
    if (!$Encoded -or !$Password -or $Pin -cnotmatch '^[a-f0-9]{64}$') { throw "Missing $Label signing configuration" }
    $path = Join-Path $work "$Label.pfx"
    [IO.File]::WriteAllBytes($path, [Convert]::FromBase64String($Encoded))
    try {
        $secure = ConvertTo-SecureString $Password -AsPlainText -Force
        $certs = @(Import-PfxCertificate -FilePath $path -CertStoreLocation Cert:\CurrentUser\My -Password $secure)
        if ($certs.Count -ne 1) { throw "Expected one $Label certificate" }
        $cert = $certs[0]
        if (!$cert.HasPrivateKey -or $cert.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256) -ne $Pin -or
            $cert.NotBefore -gt (Get-Date) -or $cert.NotAfter -le (Get-Date)) { throw "Wrong or expired $Label identity" }
        return $cert
    } finally { Remove-Item -LiteralPath $path -Force }
}

if (!$build -and !$withdraw) {
    [void](New-Item -ItemType Directory -Path $dest)
        Invoke-ArchiveCrypto open "$env:RUNNER_TEMP/incoming/release.tar.gpg" $bundle $pass
    $members = @(tar.exe -tf $bundle)
    $count = if ($preview) { 4 } else { 2 }
    if ($members.Count -ne $count -or @($members | Where-Object { $_ -cnotmatch '^(release\.json|announcement\.json|NOTICE\.txt|WoTBTools-(preview-)?[0-9.]+-x64-Setup\.exe)$' }).Count) {
        throw 'Unexpected archive contents'
    }
    tar.exe -xf $bundle -C $dest
    $release = Get-Content "$dest/release.json" -Raw | ConvertFrom-Json
    if ($release.source -ne $env:BUILD_COMMIT -or $release.version -ne $env:VERSION -or
        $release.file -cnotmatch '^WoTBTools-(preview-)?[0-9.]+-x64-Setup\.exe$') { throw 'Wrong archived release' }
    if ($preview) {
        $code = [Security.Cryptography.X509Certificates.X509Certificate2]::new(
            [Security.Cryptography.X509Certificates.X509Certificate]::CreateFromSignedFile((Join-Path $dest $release.file)))
    }
}
if ($build) {
    $code = if ($preview) {
        Import-Identity $env:PREVIEW_PFX $env:PREVIEW_PASSWORD $env:WINDOWS_CERT_SHA256 'preview'
    } else {
        Import-Identity $env:STABLE_PFX $env:STABLE_PASSWORD $env:WINDOWS_CERT_SHA256 'stable'
    }
    $env:WINDOWS_CERT_SHA1 = $code.Thumbprint
}
if ($seal) {
    $record = Import-Identity $env:RECORD_PFX $env:RECORD_PASSWORD $env:WINDOWS_RECORD_CERT_SHA256 'record'
    if ($code.Thumbprint -eq $record.Thumbprint) { throw 'Use independent signing identities' }
    $env:WINDOWS_RECORD_CERT_SHA1 = $record.Thumbprint
}
$env:PREVIEW_PFX = $env:PREVIEW_PASSWORD = $env:STABLE_PFX = $env:STABLE_PASSWORD = $env:RECORD_PFX = $env:RECORD_PASSWORD = $null
$readbackOnly = $op -eq 'preview-stage' -and $env:DELIVERY -eq 'share'
if (!$seal -and !$readbackOnly) {
    if (!$env:ORIGIN_KEY -or $env:ORIGIN_HOST_KEY -notmatch '^ssh-ed25519 [A-Za-z0-9+/]+=*$') { throw 'Missing dedicated origin identity' }
    $env:WINDOWS_IDENTITY_FILE = Join-Path $work 'origin'
    $env:WINDOWS_KNOWN_HOSTS = Join-Path $work 'known_hosts'
    [IO.File]::WriteAllText($env:WINDOWS_IDENTITY_FILE, $env:ORIGIN_KEY.TrimEnd() + [Environment]::NewLine)
    [IO.File]::WriteAllText($env:WINDOWS_KNOWN_HOSTS, "windows-origin $env:ORIGIN_HOST_KEY")
    $env:ORIGIN_KEY = $null
}
$added = $false
try {
    if ($preview -and !$withdraw) {
        if ($code.Subject -cne 'CN=WotBTools, OU=WotBTools, O=WotBTools' -or $code.Issuer -cne $code.Subject -or
            $code.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256) -ne $env:WINDOWS_CERT_SHA256) {
            throw 'Unexpected preview certificate'
        }
        # Temporary verification trust only on the disposable hosted runner, never in the installer.
        $store = [Security.Cryptography.X509Certificates.X509Store]::new('Root','CurrentUser')
        $leaf = [Security.Cryptography.X509Certificates.X509Certificate2]::new($code.RawData)
        $store.Open('ReadWrite')
        if ($store.Certificates.Contains($leaf)) { throw 'Expected clean runner trust' }
        $store.Add($leaf)
        $added = $true
    }
    if ($build) { ./desktop/windows/release/archive.ps1 }
    if ($preview) {
        if ($build) { $env:OPERATION = 'preview-link' }
        node desktop/windows/release/preview.cjs
    } elseif (!$build) { node desktop/windows/release/publish.cjs }
    if ($seal) {
        $release = Get-Content "$dest/release.json" -Raw | ConvertFrom-Json
        $files = @('release.json', $release.file)
        if ($preview) { $files += 'announcement.json','NOTICE.txt' }
        tar.exe -cf $bundle -C $dest @files
        Invoke-ArchiveCrypto seal $bundle $sealed $pass
        Write-Host "Archived $($release.channel) $($release.version) source $($release.source) SHA-256 $($release.sha256)"
    }
} finally {
    if ($added) { $store.Remove($leaf) }
    if ($store) { $store.Close() }
    if ($env:WINDOWS_IDENTITY_FILE -and !$seal -and !$readbackOnly) { Remove-Item -LiteralPath (Join-Path $work 'origin') -Force }
}
