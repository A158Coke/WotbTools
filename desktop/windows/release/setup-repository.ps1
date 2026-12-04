# Read-only by default. Only public/non-secret configuration may be supplied here.
[CmdletBinding()]
param([string]$VariablesFile, [switch]$Apply)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = 'A158Coke/WotbTools'
$api = "repos/$repo"
$info = gh api $api | ConvertFrom-Json
if ($info.default_branch -ne 'main' -or !$info.permissions.push) { throw 'Expected main and repository write access' }
$rules = gh api "$api/rules/branches/main" | ConvertFrom-Json
if (!($rules | Where-Object { $_.type -eq 'pull_request' -and $_.parameters.required_approving_review_count -ge 1 })) {
    throw 'Review main branch protections before configuring signing'
}
$required = @('WINDOWS_OPERATORS','WINDOWS_PREVIEW_SHARE_URL','WINDOWS_PREVIEW_CERT_SHA256',
    'WINDOWS_RECORD_CERT_SHA256','WINDOWS_ORIGIN_HOST','WINDOWS_ORIGIN_PORT','WINDOWS_ORIGIN_USER','WINDOWS_ORIGIN_HOST_KEY')
$secretNames = @('WINDOWS_PREVIEW_PFX_BASE64','WINDOWS_PREVIEW_PFX_PASSWORD','WINDOWS_RECORD_PFX_BASE64',
    'WINDOWS_RECORD_PFX_PASSWORD','WINDOWS_ARCHIVE_PASSWORD','WINDOWS_ORIGIN_KEY')
$existing = @(gh api "$api/actions/variables?per_page=100" --paginate --jq '.variables[].name')
$secrets = @(gh api "$api/actions/secrets?per_page=100" --paginate --jq '.secrets[].name')
if ($VariablesFile) {
    $values = Get-Content -LiteralPath $VariablesFile -Raw | ConvertFrom-Json -AsHashtable
    foreach ($name in $values.Keys) {
        if ($name -cnotin $required) { throw 'Unexpected variable. Do not include secrets.' }
        $value = [string]$values[$name]
        if (!$value -or $value -match '[\r\n]') { throw "Invalid $name" }
        if ($name.EndsWith('_SHA256') -and $value -cnotmatch '^[0-9a-f]{64}$') { throw "Invalid $name" }
        if ($name -eq 'WINDOWS_PREVIEW_SHARE_URL' -and $value -cnotmatch '^https://cloud\.tsinghua\.edu\.cn/d/[a-zA-Z0-9]+/$') { throw 'Expected public share directory' }
        if ($name -eq 'WINDOWS_OPERATORS') {
            foreach ($user in ($value -split '[,\s]+')) {
                if ($user -notmatch '^[a-zA-Z0-9-]{1,39}$') { throw 'Invalid operator' }
                $permission = gh api "$api/collaborators/$user/permission" --jq .permission
                if ($permission -notin 'admin','write','maintain') { throw 'Operator lacks repository write access' }
            }
        }
        if ($name -in $existing) {
            $actual = gh variable get $name -R $repo
            if ($actual -cne $value) { throw "Existing $name differs. Review any rotation separately." }
        }
    }
    if ($Apply) {
        foreach ($name in $values.Keys) {
            if ($name -in $existing) { continue }
            gh variable set $name -R $repo --body ([string]$values[$name])
            if ((gh variable get $name -R $repo) -cne $values[$name]) { throw "Failed readback for $name" }
            $existing += $name
        }
    }
}
foreach ($name in $required) { if ($name -notin $existing) { Write-Output "Missing repository variable $name" } }
foreach ($name in $secretNames) { if ($name -notin $secrets) { Write-Output "Missing repository secret $name" } }
Write-Output 'Inventory checks names only. Validate actual values in the separately authorized release job.'
