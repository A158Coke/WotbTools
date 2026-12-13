$ErrorActionPreference = 'Stop'
if ($env:GITHUB_EVENT_NAME -eq 'push') {
    if ($env:OPERATION -ne 'preview' -or $env:BUILD_COMMIT -cne $env:GITHUB_SHA) { throw 'Invalid push plan' }
    node desktop/windows/release/gate.cjs
    if ($LASTEXITCODE) { throw 'Invalid push' }
} elseif ($env:GITHUB_EVENT_NAME -ne 'workflow_dispatch') { throw 'Unexpected event' }
foreach ($login in @($env:GITHUB_ACTOR, $env:GITHUB_TRIGGERING_ACTOR) | Select-Object -Unique) {
    if ($env:GITHUB_EVENT_NAME -eq 'push' -and $login -ceq $env:GITHUB_ACTOR) { continue }
    if ($login -notmatch '^[a-zA-Z0-9-]{1,39}$') { throw 'Invalid release login' }
    $permission = gh api "repos/$env:GITHUB_REPOSITORY/collaborators/$login/permission" --jq .permission
    if ($permission -notin 'admin','maintain','write') { throw 'Current repository write access required' }
}
if ($env:OPERATION -in 'preview','sign') {
    if ($env:BUILD_COMMIT -ne $env:GITHUB_SHA -or (git rev-parse HEAD) -ne $env:BUILD_COMMIT) { throw 'Wrong source' }
    if ((Get-Content desktop/windows/package.json -Raw | ConvertFrom-Json).version -ne $env:VERSION) { throw 'Wrong release version' }
}
