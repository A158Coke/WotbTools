# Use only a disposable fixture. Exercise the same OpenSSH build as publication.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
. "$PSScriptRoot/origin-identity.ps1"
$dir = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
[void](New-Item -ItemType Directory -Path $dir)
$tool = Join-Path $env:SystemRoot 'System32/OpenSSH/ssh-keygen.exe'
try {
    $fixture = Join-Path $dir 'fixture'
    & $tool -q -t ed25519 -N '' -f $fixture
    $shared = New-Item -ItemType Directory -Path (Join-Path $dir 'shared')
    $acl = Get-Acl $shared.FullName
    $users = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($users, 'Read', 'ObjectInherit', 'None', 'Allow'))
    Set-Acl $shared.FullName $acl
    $path = Join-Path $shared.FullName 'origin'
    $key = [IO.File]::ReadAllText($fixture).ReplaceLineEndings("`r`n")
    New-OriginIdentityFile $path $key
    $security = Get-Acl $path
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $rules = $security.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (!$security.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid) {
        throw 'Origin identity inherited unexpected access'
    }
    $collision = $false
    try { New-OriginIdentityFile $path 'replacement' } catch { $collision = $true }
    if (!$collision -or (& $tool -y -P '' -f $path) -cne (& $tool -y -P '' -f $fixture)) {
        throw 'Expected the original disposable identity'
    }
    Write-Output 'Private ACL, collision rejection and native OpenSSH identity load passed'
} finally {
    foreach ($name in 'fixture', 'fixture.pub', 'shared/origin') {
        [IO.File]::Delete((Join-Path $dir $name))
    }
    if ([IO.Directory]::Exists((Join-Path $dir 'shared'))) { [IO.Directory]::Delete((Join-Path $dir 'shared')) }
    [IO.Directory]::Delete($dir)
}
