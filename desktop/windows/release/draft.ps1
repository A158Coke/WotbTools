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
    gh release create $tag --repo $repo --draft --target $Source --title "Windows $Track $($r.version) staging" --notes 'Private staging for verified Windows distribution. Keep this release in draft.' @files
}
Write-Output "Verified $($r.file) from $Source, SHA-256 $($r.sha256)"
