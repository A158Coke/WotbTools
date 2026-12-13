using namespace System.Security.AccessControl
using namespace System.Security.Principal

function New-OriginIdentityFile([string]$Path, [string]$Key) {
    # Hosted RUNNER_TEMP can grant BUILTIN\Users read access. Apply the private
    # descriptor at creation so no key bytes ever inherit that permission.
    $sid = [WindowsIdentity]::GetCurrent().User
    $acl = [FileSecurity]::new()
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule([FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
    $file = [IO.FileSystemAclExtensions]::Create(
        [IO.FileInfo]::new($Path), 'CreateNew', 'Write', 'None', 4096, 'None', $acl)
    try {
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes(($Key.TrimEnd() -replace "`r`n", "`n") + "`n")
            $file.Write($bytes, 0, $bytes.Length)
        } finally {
            $file.Dispose()
        }
    } catch {
        [IO.File]::Delete($Path)
        throw
    }
}
