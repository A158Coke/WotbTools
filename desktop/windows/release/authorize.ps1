$ErrorActionPreference = 'Stop'
foreach ($login in @($env:GITHUB_ACTOR, $env:GITHUB_TRIGGERING_ACTOR) | Select-Object -Unique) {
    if ($login -notmatch '^[a-zA-Z0-9-]{1,39}$') { throw 'Invalid release login' }
    $permission = gh api "repos/$env:GITHUB_REPOSITORY/collaborators/$login/permission" --jq .permission
    if ($permission -notin 'admin','maintain','write') { throw 'Current repository write access required' }
}
$operators = $env:OPERATORS -split '[,\s]+' | Where-Object { $_ }
if ($env:GITHUB_ACTOR -notin $operators -or $env:GITHUB_TRIGGERING_ACTOR -notin $operators) { throw 'Unauthorized operator' }
if ($env:OPERATION -in 'preview','sign') {
    if ($env:BUILD_COMMIT -ne $env:GITHUB_SHA -or (git rev-parse HEAD) -ne $env:BUILD_COMMIT) { throw 'Wrong source' }
    if ((Get-Content desktop/windows/package.json -Raw | ConvertFrom-Json).version -ne $env:VERSION) { throw 'Wrong release version' }
}
