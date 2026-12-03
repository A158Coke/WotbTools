[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$RootProcessId,
    [Parameter(Mandatory)][string]$ElectronExe,
    [ValidateRange(1, 2147483647)][int]$ExpectedMiB = 8
)
$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path -LiteralPath $ElectronExe).Path
$root = Get-Process -Id $RootProcessId
if ($root.Path -ne $exe) { throw 'The root PID does not belong to the supplied Electron executable' }

$renderers = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$RootProcessId" | Where-Object {
    $_.ExecutablePath -eq $exe -and $_.CommandLine -match '(?:^|\s)--type=renderer(?:\s|$)'
})
if (!$renderers.Count) { throw 'The research window has no live renderer' }

foreach ($renderer in $renderers) {
    $option = [regex]::Match($renderer.CommandLine, '--max[-_]semi[-_]space[-_]size=(\d+)(?=[\s"'']|$)')
    if (!$option.Success -or [int]$option.Groups[1].Value -ne $ExpectedMiB) {
        throw "Renderer PID $($renderer.ProcessId) did not receive a $ExpectedMiB MiB V8 semispace limit"
    }
    [pscustomobject]@{ RootPid = $RootProcessId; RendererPid = $renderer.ProcessId; SemispaceMiB = $ExpectedMiB }
}
