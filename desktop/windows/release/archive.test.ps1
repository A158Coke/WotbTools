# Offline draft repair exercise. Never calls the GitHub CLI.
$ErrorActionPreference = 'Stop'
$dir = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))
$previousVersion = $env:VERSION
try {
    $env:VERSION = '0.9.2'
    $source = 'a' * 40
    $file = 'WoTBTools-preview-0.9.2-x64-Setup.exe'
    $exe = Join-Path $dir.FullName $file
    Set-Content $exe fixture
    Set-Content (Join-Path $dir.FullName 'NOTICE.txt') fixture
    $metadata = Join-Path $dir.FullName 'release.json'
    @{ source=$source; frontendSource=$source; channel='preview'; version=$env:VERSION; file=$file
       sha256=(Get-FileHash $exe).Hash; size=(Get-Item $exe).Length } | ConvertTo-Json | Set-Content $metadata
    $fixture = @{ id=1; draft=$true; tag_name="windows-preview-$source"; target_commitish=$source; assets=@() }
    $log = [Collections.Generic.List[string]]::new()
    function gh {
        if ($args[0] -eq 'attestation') {
            if ($args -notcontains '--signer-workflow' -or $args -notcontains $source) { throw 'Missing provenance binding' }
            return
        }
        if ($args[0] -ne 'api') { throw 'Unexpected write' }
        if ($args[1] -like 'repos/*/releases?per_page=*') { return ($fixture | ConvertTo-Json -Depth 5) }
        throw 'Unexpected API call'
    }
    function Invoke-RestMethod {
        $path = $args[[array]::IndexOf($args, '-InFile') + 1]
        $name = [IO.Path]::GetFileName($path)
        $log.Add($name)
        $fixture.assets += @{ name=$name; size=(Get-Item $path).Length; state='uploaded'; digest="sha256:$((Get-FileHash $path).Hash)" }
        return $fixture.assets[-1]
    }
    function Save { & "$PSScriptRoot/draft.ps1" save $source preview $dir.FullName }
    Save
    if ($log.Count -ne 3) { throw 'Missing initial assets' }
    $log.Clear()
    Save
    if ($log.Count) { throw 'Duplicate upload' }
    $fixture.assets = @($fixture.assets | Where-Object name -ne 'NOTICE.txt')
    Save
    if ($log.Count -ne 1 -or $log[0] -ne 'NOTICE.txt') { throw 'Repair must only fill missing assets' }
    $fixture.assets[0].digest = 'different'
    try { Save; throw 'Conflict accepted' } catch { if ($_.Exception.Message -notlike 'Archive conflict*') { throw } }
} finally {
    $env:VERSION = $previousVersion
    foreach ($name in @('release.json','NOTICE.txt','WoTBTools-preview-0.9.2-x64-Setup.exe')) {
        $path = Join-Path $dir.FullName $name
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
    }
    [IO.Directory]::Delete($dir.FullName)
}
