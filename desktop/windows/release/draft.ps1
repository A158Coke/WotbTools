#Requires -Version 7.4
param([ValidateSet('save','read')][string]$Action, [string]$Source, [string]$Track, [string]$Directory)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = 'A158Coke/WotbTools'
if ($Source -cnotmatch '^[0-9a-f]{40}$' -or $Track -notin 'preview','stable') { throw 'Invalid build identity' }
$tag = "windows-$Track-$Source"
function Verify-Provenance([string]$File) {
    gh attestation verify $File -R $repo --source-digest $Source --source-ref refs/heads/main --signer-workflow "$repo/.github/workflows/windows-release.yml" --deny-self-hosted-runners
}
if ($Action -eq 'read') {
    $pages = gh api "repos/$repo/releases?per_page=100" --paginate --slurp | ConvertFrom-Json
    $matchesByTag = @($pages | ForEach-Object { $_ } | Where-Object tag_name -ceq $tag)
    if ($matchesByTag.Count -ne 1) { throw 'Expected one accessible draft for this source' }
    $draft = $matchesByTag[0]
    if (!$draft.draft -or $draft.target_commitish -cne $Source) { throw 'Wrong draft source' }
    if (Test-Path $Directory) { throw 'Use a fresh private directory' }
    [void](New-Item -ItemType Directory -Path $Directory)
    foreach ($asset in $draft.assets) {
        if ($asset.name -cnotmatch '^(release\.json|NOTICE\.txt|WoTBTools-(preview-)?[0-9.]+-x64-Setup\.exe)$') { throw 'Unexpected asset' }
        $path = Join-Path $Directory $asset.name
        gh api "repos/$repo/releases/assets/$($asset.id)" -H 'Accept: application/octet-stream' > $path
    }
}
$metadata = Join-Path $Directory 'release.json'
Verify-Provenance $metadata
$r = Get-Content $metadata -Raw | ConvertFrom-Json
if ($r.source -cne $Source -or $r.frontendSource -cne $Source -or $r.channel -cne $Track -or
    $r.file -cnotmatch '^WoTBTools-(preview-)?[0-9.]+-x64-Setup\.exe$') { throw 'Release identity mismatch' }
$file = Join-Path $Directory $r.file
Verify-Provenance $file
if ($Track -eq 'preview') { Verify-Provenance (Join-Path $Directory 'NOTICE.txt') }
if ((Get-FileHash $file).Hash -ne $r.sha256 -or (Get-Item $file).Length -ne $r.size) { throw 'Installer mismatch' }
if ($Action -eq 'save') {
    $files = @($metadata, $file)
    if ($Track -eq 'preview') { $files += Join-Path $Directory 'NOTICE.txt' }
    if ($Track -eq 'stable') {
        gh release create $tag --repo $repo --draft --target $Source --title "Windows $Track $($r.version) staging" --notes 'Private staging for verified Windows distribution. Keep this release in draft.' @files
    } else {
        if ($r.version -cne $env:VERSION -or $r.file -cne "WoTBTools-preview-$env:VERSION-x64-Setup.exe") { throw 'Wrong Preview version' }
        $pages = gh api "repos/$repo/releases?per_page=100" --paginate --slurp | ConvertFrom-Json
        $matchesByTag = @($pages | ForEach-Object { $_ } | Where-Object tag_name -ceq $tag)
        $draft = $matchesByTag[0]
        if ($matchesByTag.Count -ne 1 -or !$draft.draft -or $draft.target_commitish -cne $Source) { throw 'Wrong draft' }
        $missing = @{}
        foreach ($path in $files) { $missing[[IO.Path]::GetFileName($path)] = $path }
        foreach ($asset in $draft.assets) {
            if (!$missing.ContainsKey($asset.name) -or $asset.state -ne 'uploaded') { throw 'Unexpected or unfinished asset' }
            $path = $missing[$asset.name]
            if ($asset.digest -ne "sha256:$((Get-FileHash $path).Hash)" -or $asset.size -ne (Get-Item $path).Length) {
                throw 'Archive conflict. Never overwrite an existing asset.'
            }
            $missing.Remove($asset.name)
        }
        foreach ($name in $missing.Keys) {
            $path = $missing[$name]
            $uri = "https://uploads.github.com/repos/$repo/releases/$($draft.id)/assets?name=$name"
            $headers = @{ Authorization = "Bearer $env:GH_TOKEN" }
            $saved = Invoke-RestMethod -Method Post -Uri $uri -Headers $headers -MaximumRedirection 0 -TimeoutSec 600 -ContentType 'application/octet-stream' -InFile $path
            if ($saved.name -cne $name -or $saved.digest -ne "sha256:$((Get-FileHash $path).Hash)") { throw 'Wrong saved asset' }
        }
    }
}
Write-Output "Verified $($r.file) from $Source, SHA-256 $($r.sha256)"
