$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$source = $env:BUILD_COMMIT
$version = $env:VERSION
if ($source -cnotmatch '^[a-f0-9]{40}$' -or $version -cnotmatch '^0\.\d+\.\d+$') { throw 'Invalid Preview identity' }
$pages = gh api 'repos/A158Coke/WotbTools/releases?per_page=100' --paginate --slurp | ConvertFrom-Json
$found = 0
$complete = $false
foreach ($draft in ($pages | ForEach-Object { $_ })) {
    if ($draft.tag_name -ceq "windows-preview-$source") {
        if (!$draft.draft -or $draft.target_commitish -cne $source) { throw 'Unexpected archive identity' }
        $found++
        $complete = $draft.assets.Count -eq 3 -and $draft.assets.name -contains 'release.json' -and
            $draft.assets.name -contains 'NOTICE.txt' -and $draft.assets.name -contains "WoTBTools-preview-$version-x64-Setup.exe"
    } elseif ($draft.tag_name -like 'windows-preview-*') {
        if ($draft.name -eq "Windows preview $version staging" -or
            $draft.assets.name -contains "WoTBTools-preview-$version-x64-Setup.exe") { throw 'Version reserved by another source' }
        if ($draft.name -cnotmatch '^Windows preview 0\.\d+\.\d+ staging$') { throw 'Inspect unidentified Preview archive' }
    }
}
if ($found -gt 1) { throw 'Ambiguous Preview archive' }
if ($complete) {
    'reuse=true' >> $env:GITHUB_OUTPUT
    "Reusing complete Preview draft $version at $source. Provenance verification follows." >> $env:GITHUB_STEP_SUMMARY
    return
}
$repo = 'A158Coke/WotbTools'
$prefix = "windows-original-$version-"
# Names alone are untrusted. Ignore unrelated jobs and PR artifacts, including forks.
$workflow = gh api "repos/$repo/actions/workflows/windows-release.yml" --jq .id
$items = gh api "repos/$repo/actions/artifacts?per_page=100" --paginate --jq '.artifacts[] | select(.name | startswith("windows-original-")) | @base64'
$original = $null
foreach ($line in $items) {
    $item = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
    if (!$item.name.StartsWith($prefix) -or $item.workflow_run.head_branch -cne 'main') { continue }
    $run = gh api "repos/$repo/actions/runs/$($item.workflow_run.id)" | ConvertFrom-Json
    if ($run.workflow_id -ne $workflow -or $run.event -notin 'push','workflow_dispatch' -or
        $run.head_repository.full_name -cne $repo -or $run.head_branch -cne 'main') { continue }
    if ($run.head_sha -cne $source -or $item.name -cnotmatch "^windows-original-$([regex]::Escape($version))-$source-$($run.id)-[1-9][0-9]*$") {
        throw 'Another original exists for this version'
    }
    if ($original) { throw 'Multiple signed originals. Inspect before recovery.' }
    $original = $item
}
if ($original) {
    if ($original.expired -or $original.digest -cnotmatch '^sha256:[a-f0-9]{64}$') { throw 'Original unavailable. Do not re-sign.' }
    $zip = Join-Path $env:RUNNER_TEMP 'original.zip'
    gh api "repos/$repo/actions/artifacts/$($original.id)/zip" > $zip
    if ("sha256:$((Get-FileHash $zip).Hash)" -ne $original.digest) { throw 'Unexpected original digest' }
    $dir = New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP 'windows-signed')
    $archive = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
        $expected = @('release.json','NOTICE.txt',"WoTBTools-preview-$version-x64-Setup.exe")
        if ($archive.Entries.Count -ne 3) { throw 'Incomplete original' }
        foreach ($entry in $archive.Entries) {
            if ($entry.FullName -cnotin $expected -or $entry.Length -gt 1GB) { throw 'Unexpected original entry' }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $dir.FullName $entry.FullName))
        }
    } finally { $archive.Dispose() }
    & "$PSScriptRoot/draft.ps1" save $source preview $dir.FullName
    "Recovered verified original artifact $($original.id), $($original.digest)." >> $env:GITHUB_STEP_SUMMARY
    $complete = $true
}
if ($found -and !$complete) { throw 'Incomplete draft without recoverable original. Do not re-sign.' }
"reuse=$([bool]$complete)".ToLowerInvariant() >> $env:GITHUB_OUTPUT
"Preview $version at $source. Reusing archive: $([bool]$complete)." >> $env:GITHUB_STEP_SUMMARY
