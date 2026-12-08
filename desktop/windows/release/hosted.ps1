# Protected main release. Repository secrets have no server-side branch restriction.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:GITHUB_REF -ne 'refs/heads/main' -or ($env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -and
    !($env:GITHUB_EVENT_NAME -eq 'push' -and $env:GITHUB_REF_PROTECTED -eq 'true' -and
      $env:GITHUB_REPOSITORY -ceq 'A158Coke/WotbTools' -and ($env:BUILD_COMMIT -ceq $env:GITHUB_SHA -or $env:OPERATION -eq 'preview-check') -and
      $env:OPERATION -in 'preview','preview-check','preview-auto','preview-status'))) { throw 'Protected main dispatch required' }
$op = $env:OPERATION
$plan = $env:RELEASE_PLAN | ConvertFrom-Json
$preview = $plan.preview -eq 'true'
if ($env:GITHUB_EVENT_NAME -eq 'push' -and (!$preview -or $env:DELIVERY -ne 'share')) { throw 'Preview only' }
$env:WINDOWS_CERT_SHA256 = if ($preview) { $env:PREVIEW_PIN } else { $env:STABLE_PIN }
$build = $plan.build -eq 'true'
$withdraw = $op -in 'withdraw','preview-withdraw','preview-status'
if (!$withdraw -and $env:BUILD_COMMIT -cnotmatch '^[a-f0-9]{40}$') { throw 'Expected exact source' }
$work = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString())
[void](New-Item -ItemType Directory -Path $work)
$env:ARCHIVE_ROOT = Join-Path $env:RUNNER_TEMP 'windows-input'
$archive = if ($preview) { Join-Path $env:ARCHIVE_ROOT 'preview' } else { $env:ARCHIVE_ROOT }
$dest = if (!$withdraw) { Join-Path $archive $env:BUILD_COMMIT }
$env:WINDOWS_OUTPUT = Join-Path $work 'build'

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

if ($build) {
    if ($env:BUILD_COMMIT -ne $env:GITHUB_SHA -or (git rev-parse HEAD) -ne $env:BUILD_COMMIT) { throw 'Wrong main SHA' }
    $mode = if ($preview) { 'preview' } else { 'signed' }
    $code = if ($preview) {
        Import-Identity $env:PREVIEW_PFX $env:PREVIEW_PASSWORD $env:WINDOWS_CERT_SHA256 $mode
    } else {
        Import-Identity $env:STABLE_PFX $env:STABLE_PASSWORD $env:WINDOWS_CERT_SHA256 $mode
    }
    $env:PREVIEW_PFX = $env:PREVIEW_PASSWORD = $env:STABLE_PFX = $env:STABLE_PASSWORD = $null
    $env:WINDOWS_CERT_SHA1 = $code.Thumbprint
} elseif (!$withdraw) {
    $release = Get-Content "$dest/release.json" -Raw | ConvertFrom-Json
    if ($release.source -ne $env:BUILD_COMMIT -or $release.version -ne $env:VERSION -or
        $release.file -cnotmatch '^WoTBTools-(preview-)?[0-9.]+-x64-Setup\.exe$') { throw 'Wrong archived release' }
    if ($preview) {
        $code = [Security.Cryptography.X509Certificates.X509Certificate2]::new(
            [Security.Cryptography.X509Certificates.X509Certificate]::CreateFromSignedFile((Join-Path $dest $release.file)))
    }
}
$identity = $null
try {
    if ($plan.write -eq 'true') {
        if (!$env:ORIGIN_KEY -or $env:ORIGIN_HOST_KEY -notmatch '^ssh-ed25519 [A-Za-z0-9+/]+=*$') { throw 'Missing dedicated origin identity' }
        . "$PSScriptRoot/origin-identity.ps1"
        $path = Join-Path $work 'origin'
        New-OriginIdentityFile $path $env:ORIGIN_KEY
        $identity = $path
        $env:ORIGIN_KEY = $null
        $env:WINDOWS_IDENTITY_FILE = $identity
        $env:WINDOWS_KNOWN_HOSTS = Join-Path $work 'known_hosts'
        [IO.File]::WriteAllText($env:WINDOWS_KNOWN_HOSTS, "windows-origin $env:ORIGIN_HOST_KEY")
    }
    if ($preview -and !$withdraw) {
        if ($code.Subject -cne 'CN=WotBTools, OU=WotBTools, O=WotBTools' -or $code.Issuer -cne $code.Subject -or
            $code.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256) -ne $env:WINDOWS_CERT_SHA256) {
            throw 'Unexpected preview certificate'
        }
        . "$PSScriptRoot/preview-verifier.ps1"
        Initialize-PreviewVerifier $work $code
    }
    if ($build) {
        node desktop/windows/release/build.cjs $mode $env:WINDOWS_OUTPUT "$env:RUNNER_TEMP/electron-v45.6.1-win32-x64.zip"
        $output = Join-Path $env:RUNNER_TEMP 'windows-signed'
        Copy-Item -LiteralPath "$env:WINDOWS_OUTPUT/artifacts" -Destination $output -Recurse
    } elseif ($preview) {
        node desktop/windows/release/preview.cjs
    } else {
        node desktop/windows/release/publish.cjs
    }
} finally {
    if ($identity) { Remove-Item -LiteralPath $identity -Force }
}
