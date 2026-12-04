$ErrorActionPreference = 'Stop'
$operators = $env:OPERATORS -split '[,\s]+' | Where-Object { $_ }
if ($env:GITHUB_ACTOR -notin $operators -or $env:GITHUB_TRIGGERING_ACTOR -notin $operators) { throw 'Unauthorized operator' }
if ($env:OPERATION -in 'preview','sign') {
    if ($env:BUILD_COMMIT -ne $env:GITHUB_SHA -or (git rev-parse HEAD) -ne $env:BUILD_COMMIT) { throw 'Wrong source' }
    if ((Get-Content desktop/windows/package.json -Raw | ConvertFrom-Json).version -ne $env:VERSION) { throw 'Wrong release version' }
}
