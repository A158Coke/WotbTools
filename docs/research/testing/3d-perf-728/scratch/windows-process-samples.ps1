# Sample a dedicated browser or desktop host and all of its descendants.
# Start the observer outside the measured tree. CSV values are bytes and cumulative CPU milliseconds.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$RootProcessId,
    [Parameter(Mandatory)][string]$OutputPath,
    [string]$StopPath,
    [ValidateRange(1, 86400)][int]$DurationSeconds = 2400,
    [ValidateRange(250, 60000)][int]$IntervalMs = 1000
)

$ErrorActionPreference = 'Stop'
$invariant = [Globalization.CultureInfo]::InvariantCulture
$properties = 'ProcessId', 'ParentProcessId', 'CreationDate', 'Name', 'PrivatePageCount', 'KernelModeTime', 'UserModeTime'
$root = Get-CimInstance Win32_Process -Filter "ProcessId=$RootProcessId" -Property CreationDate
if (!$root) { throw "The dedicated root PID $RootProcessId does not exist." }
$path = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
if ($StopPath -and (Test-Path -LiteralPath $StopPath)) { throw 'The stop marker already exists.' }
$stream = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
$writer = [IO.StreamWriter]::new($stream, [Text.UTF8Encoding]::new($false))
$clock = [Diagnostics.Stopwatch]::StartNew()
$observer = [Diagnostics.Process]::GetCurrentProcess()
$originCpu = $observer.TotalProcessorTime.TotalMilliseconds
$roles = @{}
$sample = 0
try {
    $writer.WriteLine('sample,utc,elapsedMs,rootPid,pid,parentPid,processCreatedUtc,role,privateCommittedBytes,privateWorkingSetBytes,cpuMs,observerCpuMs,status')
    while ($clock.Elapsed.TotalSeconds -lt $DurationSeconds -and !($StopPath -and (Test-Path -LiteralPath $StopPath))) {
        $start = $clock.ElapsedMilliseconds
        $utc = [DateTime]::UtcNow.ToString('o', $invariant)
        $processes = @(Get-CimInstance Win32_Process -Property $properties)
        $liveRoot = $processes | Where-Object ProcessId -eq $RootProcessId
        # A reused PID, including a child's old parent, is not this experiment's process.
        if (!$liveRoot -or $liveRoot.CreationDate -ne $root.CreationDate) { break }
        $children = @{}
        foreach ($proc in $processes) {
            $parentId = [int]$proc.ParentProcessId
            if (!$children.ContainsKey($parentId)) { $children[$parentId] = [Collections.Generic.List[object]]::new() }
            $children[$parentId].Add($proc)
        }
        $tree = [Collections.Generic.Queue[object]]::new()
        $tree.Enqueue($liveRoot)
        $owned = @{}
        while ($tree.Count) {
            $proc = $tree.Dequeue()
            $id = [int]$proc.ProcessId
            if ($owned.ContainsKey($id)) { continue }
            $owned[$id] = $proc
            foreach ($child in $children[$id]) {
                if ($child.CreationDate -ge $proc.CreationDate) { $tree.Enqueue($child) }
            }
        }
        if ($owned.ContainsKey($PID)) { throw 'Start the observer outside the measured process tree.' }
        # Read flags only for previously unseen owned processes. Persist only the Chromium role.
        $new = @($owned.Values | Where-Object { !$roles.ContainsKey($_.ProcessId) -or $roles[$_.ProcessId].time -ne $_.CreationDate })
        if ($new.Count) {
            $filter = ($new | ForEach-Object { "ProcessId=$($_.ProcessId)" }) -join ' OR '
            foreach ($detail in Get-CimInstance Win32_Process -Filter $filter -Property ProcessId,CreationDate,CommandLine) {
                $id = [int]$detail.ProcessId
                if ($detail.CreationDate -ne $owned[$id].CreationDate) { continue }
                $role = if ($id -eq $RootProcessId) { 'root' }
                    elseif ($detail.CommandLine -match '(?:^|\s)--type=([a-zA-Z0-9_-]+)') { $Matches[1] }
                    elseif ($owned[$id].Name -match '^(chrome|msedge|msedgewebview2|chromium)\.exe$') { 'browser' }
                    else { 'child' }
                $roles[$detail.ProcessId] = @{ time = $detail.CreationDate; role = $role }
            }
        }
        # The private working set excludes shared resident pages. PrivatePageCount is private commit in bytes.
        $filter = ($owned.Keys | ForEach-Object { "IDProcess=$_" }) -join ' OR '
        $privateWs = @{}
        foreach ($counter in Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter $filter -Property IDProcess,WorkingSetPrivate) {
            $privateWs[[int]$counter.IDProcess] = $counter.WorkingSetPrivate
        }
        $observer.Refresh()
        $observerMs = ($observer.TotalProcessorTime.TotalMilliseconds - $originCpu).ToString('F1', $invariant)
        foreach ($proc in $owned.Values) {
            $id = [int]$proc.ProcessId
            $creation = $proc.CreationDate.ToUniversalTime().ToString('o', $invariant)
            $role = 'unavailable'
            if ($roles.ContainsKey($proc.ProcessId) -and $roles[$proc.ProcessId].time -eq $proc.CreationDate) { $role = $roles[$proc.ProcessId].role }
            $cpuMs = (([double]$proc.KernelModeTime + [double]$proc.UserModeTime) / 10000).ToString('F1', $invariant)
            $status = if ($null -eq $privateWs[$id]) { 'private-working-set-unavailable' } else { 'sampled' }
            $writer.WriteLine((@($sample,$utc,$start,$RootProcessId,$id,$proc.ParentProcessId,$creation,$role,$proc.PrivatePageCount,$privateWs[$id],$cpuMs,$observerMs,$status) -join ','))
        }
        $writer.Flush()
        foreach ($key in @($roles.Keys)) { if (!$owned.ContainsKey([int]$key)) { $roles.Remove($key) } }
        $sample++
        $remaining = $IntervalMs - ($clock.ElapsedMilliseconds - $start)
        if ($remaining -gt 0) { Start-Sleep -Milliseconds $remaining }
    }
    if (!$sample) { throw 'The dedicated root exited before its first process sample.' }
} finally {
    $writer.Dispose()
    $observer.Dispose()
}
