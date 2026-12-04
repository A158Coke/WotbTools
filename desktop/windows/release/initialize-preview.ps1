#Requires -Version 7.5
# Run on the trusted home PC only. No release, signing or deployment is triggered.
using namespace System.Security.Cryptography
using namespace System.Security.Cryptography.X509Certificates
param([Parameter(Mandatory)][string]$BackupDirectory, [switch]$Create, [switch]$ConfigureGitHub)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (!$IsWindows -or $env:CI) { throw 'Use an interactive trusted Windows workstation' }
$repo = 'A158Coke/WotbTools'
$root = [IO.Path]::GetFullPath((git -C $PSScriptRoot rev-parse --show-toplevel))
$dir = [IO.Path]::GetFullPath($BackupDirectory)
if ($dir -eq $root -or $dir.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Choose a private offline backup location outside the repository'
}
$file = Join-Path $dir 'WoTBTools-preview.pfx'
$subject = 'CN=WotBTools, OU=WotBTools, O=WotBTools'
if ($Create -and (Test-Path $dir)) { throw 'Use a new directory. Omit -Create to resume with your existing backup.' }
if (!$Create -and !(Test-Path $file)) { throw 'Missing PFX. Use -Create only for first initialization.' }
function Read-Password([string]$Prompt) {
    $secure = Read-Host $Prompt -AsSecureString
    return [Net.NetworkCredential]::new('', $secure).Password
}
$password = Read-Password 'Preview PFX password (save separately in a password manager)'
if ($Create) {
    if ($password -cnotmatch '^[!-~]{20,}$' -or $password -cne (Read-Password 'Repeat PFX password')) {
        throw 'Use a matching strong password of at least 20 printable ASCII characters without spaces'
    }
    . "$PSScriptRoot/create-certificate.ps1"
    $bytes = New-PreviewPfx $subject $password
    [void](New-Item -ItemType Directory -Path $dir)
    $stream = [IO.File]::Open($file, 'CreateNew', 'Write', 'None')
    try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
}
$bytes = [IO.File]::ReadAllBytes($file)
$cert = [X509CertificateLoader]::LoadPkcs12($bytes, $password, [X509KeyStorageFlags]::EphemeralKeySet, $null)
try {
    if (!$cert.HasPrivateKey -or $cert.Subject -cne $subject -or $cert.Issuer -cne $subject -or $cert.NotAfter -le (Get-Date)) {
        throw 'Unexpected preview identity'
    }
    $pin = $cert.GetCertHashString([HashAlgorithmName]::SHA256).ToLowerInvariant()
} finally { $cert.Dispose() }
@{ enabled=$false; channel='preview'; publisher=$subject; pin=$pin } | ConvertTo-Json |
    Set-Content -Encoding utf8NoBOM (Join-Path $dir 'windows-trust.disabled.json')
Write-Output "Verified password-protected PFX backup. Public SHA-256 $pin. Keep an offline copy. Website remains disabled."
if (!$ConfigureGitHub) { return }
$access = gh api "repos/$repo" | ConvertFrom-Json
if (!$access.permissions.push -or $access.default_branch -ne 'main') { throw 'Expected main and repository write access' }
$vars = @(gh api "repos/$repo/actions/variables?per_page=100" --paginate --jq '.variables[].name')
$present = @(gh api "repos/$repo/actions/secrets?per_page=100" --paginate --jq '.secrets[].name')
$names = @('WINDOWS_PREVIEW_PFX_BASE64','WINDOWS_PREVIEW_PFX_PASSWORD')
if ('WINDOWS_PREVIEW_CERT_SHA256' -notin $vars) {
    if (@($names | Where-Object { $_ -in $present }).Count) { throw 'Existing secrets without matching public pin. Review separately.' }
    gh variable set WINDOWS_PREVIEW_CERT_SHA256 -R $repo --body $pin
}
if ((gh variable get WINDOWS_PREVIEW_CERT_SHA256 -R $repo) -cne $pin) { throw 'Refusing to change an existing signing identity' }
# Use standard input only. Do not expose either value in process arguments or logs.
if ($names[0] -notin $present) { [Convert]::ToBase64String($bytes) | gh secret set WINDOWS_PREVIEW_PFX_BASE64 -R $repo }
if ($names[1] -notin $present) { $password | gh secret set WINDOWS_PREVIEW_PFX_PASSWORD -R $repo }
$after = @(gh api "repos/$repo/actions/secrets?per_page=100" --paginate --jq '.secrets[].name')
foreach ($name in $names) { if ($name -notin $after) { throw "Missing $name" } }
Write-Output 'Verified pin and both secret names. Stored values are write-only. The release job checks them before signing.'
