# Disposable test identity only. Never upload this directory or use a release key here.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Disposable runner required' }
& "$PSScriptRoot/origin-identity.test.ps1"
$dir = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString())
[void](New-Item -ItemType Directory -Path $dir)
$fixture = Join-Path $dir 'fixture.exe'
$record = Get-Content "$env:WINDOWS_OUTPUT/artifacts/release.json" -Raw | ConvertFrom-Json
Copy-Item -LiteralPath "$env:WINDOWS_OUTPUT/artifacts/$($record.file)" -Destination $fixture
Write-Host 'Creating disposable fixture certificate'
. "$PSScriptRoot/create-certificate.ps1"
$subject = 'CN=Disposable Windows CI test, OU=Fixture, O=Fixture'
$password = [guid]::NewGuid().ToString('N')
$path = Join-Path $dir 'test.pfx'
[IO.File]::WriteAllBytes($path, (New-PreviewPfx $subject $password))
$secure = ConvertTo-SecureString $password -AsPlainText -Force
$cert = Import-PfxCertificate -FilePath $path -CertStoreLocation Cert:\CurrentUser\My -Password $secure
if (!$cert.HasPrivateKey -or $cert.Subject -cne $subject) { throw 'Wrong fixture identity' }
. "$PSScriptRoot/preview-verifier.ps1"
Initialize-PreviewVerifier $dir $cert
$sign = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10/bin/10.0.26100.0/x64/signtool.exe'
& $sign sign /fd SHA256 /sha1 $cert.Thumbprint $fixture
$pin = $cert.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256)
# Expose the incompatible pwsh modules through a distinct path so Windows
# PowerShell cannot silently filter its parent's known module directory.
$modules = Join-Path $dir 'pwsh-modules'
$originalPath = $env:PSModulePath
New-Item -ItemType Junction -Path $modules -Target "$PSHOME\Modules" | Out-Null
try {
    $env:PSModulePath = "$modules;$originalPath"
    $result = node -e 'require(process.argv[1]).inspect(process.argv[2]).then(s => console.log(JSON.stringify(s)))' "$PSScriptRoot/policy.cjs" $fixture
    if ($LASTEXITCODE) { throw 'Native signature inspection failed' }
    $identity = $result | ConvertFrom-Json
    if (!$identity.selfIssued -or $identity.publisher -cne $subject -or $identity.pin -ne $pin) {
        throw 'Wrong native signature identity'
    }
} finally {
    $env:PSModulePath = $originalPath
    [IO.Directory]::Delete($modules)
}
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
exit 0
