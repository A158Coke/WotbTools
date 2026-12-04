# Run once from a trusted administrator session. Default is read-only.
[CmdletBinding()]
param([switch]$Apply, [string[]]$Operators)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = 'repos/A158Coke/WotbTools'
$path = "$repo/environments/windows-release"
function Request([string]$Method, [string]$Endpoint, $Body) {
    if ($null -eq $Body) { return gh api --method $Method $Endpoint | ConvertFrom-Json }
    $Body | ConvertTo-Json -Depth 6 -Compress | gh api --method $Method $Endpoint --input - | ConvertFrom-Json
}
$info = Request GET $repo
if ($info.full_name -ne 'A158Coke/WotbTools' -or $info.default_branch -ne 'main') { throw 'Unexpected repository' }
$list = Request GET "$repo/environments?per_page=100"
if ($list.total_count -ne @($list.environments).Count) { throw 'Incomplete environment inventory' }
if ('windows-release' -notin $list.environments.name) {
    if (!$Apply) { Write-Output 'Missing windows-release. No changes made.'; return }
    $null = Request PUT $path @{ deployment_branch_policy = @{ protected_branches = $false; custom_branch_policies = $true } }
}
$environment = Request GET $path
if (!$environment.deployment_branch_policy.custom_branch_policies) { throw 'Existing environment is not restricted to selected branches. Review before proceeding.' }
$policies = Request GET "$path/deployment-branch-policies"
if ($policies.total_count -eq 0 -and $Apply) {
    $null = Request POST "$path/deployment-branch-policies" @{ name = 'main'; type = 'branch' }
    $policies = Request GET "$path/deployment-branch-policies"
}
$rule = $policies.branch_policies[0]
if ($policies.total_count -ne 1 -or $rule.name -cne 'main' -or $rule.type -ne 'branch') {
    throw 'Expected only the exact main branch, no tags. No signing material should be added.'
}
Write-Output 'Verified windows-release is limited to main. Existing additional approvals are preserved.'
$vars = Request GET "$path/variables?per_page=100"
if ($Operators -and $Apply) {
    foreach ($user in $Operators) {
        if ($user -notmatch '^[a-zA-Z0-9-]{1,39}$') { throw 'Invalid operator login' }
        $access = Request GET "$repo/collaborators/$user/permission"
        if ($access.permission -notin 'admin','write','maintain') { throw 'Operator lacks write access' }
    }
    $existing = $vars.variables | Where-Object name -eq WINDOWS_OPERATORS
    $value = $Operators -join ','
    if ($existing -and $existing.value -ne $value) { throw 'Operator list already exists. Review it separately.' }
    if (!$existing) { $null = Request POST "$path/variables" @{name='WINDOWS_OPERATORS'; value=$value} }
    $vars = Request GET "$path/variables?per_page=100"
}
$secrets = Request GET "$path/secrets?per_page=100"
foreach ($name in 'WINDOWS_OPERATORS','WINDOWS_PREVIEW_CERT_SHA256','WINDOWS_RECORD_CERT_SHA256','WINDOWS_ORIGIN_HOST','WINDOWS_ORIGIN_PORT','WINDOWS_ORIGIN_USER','WINDOWS_ORIGIN_HOST_KEY') {
    if ($name -notin $vars.variables.name) { Write-Output "Missing variable $name" }
}
foreach ($name in 'WINDOWS_PREVIEW_PFX_BASE64','WINDOWS_PREVIEW_PFX_PASSWORD','WINDOWS_RECORD_PFX_BASE64','WINDOWS_RECORD_PFX_PASSWORD','WINDOWS_ARCHIVE_PASSWORD','WINDOWS_ORIGIN_KEY') {
    if ($name -notin $secrets.secrets.name) { Write-Output "Missing environment secret $name" }
}
