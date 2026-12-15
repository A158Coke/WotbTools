param(
  [Parameter(Mandatory)][string]$TaskFile,
  [Parameter(Mandatory)][int]$RootId,
  [Parameter(Mandatory)][string]$RootCreated
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\process-topology.ps1"
$clock = [Diagnostics.Stopwatch]::StartNew()
$dir = Split-Path -Parent $TaskFile
$task = Get-Content -LiteralPath $TaskFile -Encoding UTF8 -Raw | ConvertFrom-Json
$pipe = [IO.Pipes.NamedPipeClientStream]::new('.', $task.pipe, [IO.Pipes.PipeDirection]::Out)
$pipe.Connect(15000)
$writer = [IO.StreamWriter]::new($pipe, [Text.UTF8Encoding]::new($false))
$writer.AutoFlush = $true
$writer.WriteLine((@{producer='windows'; key=$task.key; pid=$PID} | ConvertTo-Json -Compress))
$seq = 0
function Send-Observation($Name, $Data, $Time, $Owner) {
  $script:seq++
  $writer.WriteLine((@{
    event=$Name; producerSeq=$seq; producerMonoMs=$Time; utc=[DateTime]::UtcNow.ToString('o')
    payload=$Data; owner=$Owner
  } | ConvertTo-Json -Compress -Depth 8))
}

function Get-RunMembers {
  Get-SampledMembers ([ReplayJob]::Members()) $RootId $active.clientPid ($task.interaction -and $sample -gt 0)
}

function Measure-RunTree {
  $then = $clock.Elapsed.TotalMilliseconds
  $members = @(Get-RunMembers)
  $software = [bool]$task.interaction.software
  $layout = Get-RunTopology $members ([bool]$task.interaction) $software
  $topology = $layout.Rows
  $clientId = if ($active.clientPid) { [int]$active.clientPid } else { $RootId }
  $tree = @{}
  $tree[$clientId] = $topology | Where-Object ProcessId -eq $clientId
  if (-not $tree[$clientId] -or $clientId -notin $members) {
    # The client can exit between the Job and process snapshots.
    $null = Get-RunMembers
    throw 'unknown-client'
  }
  do {
    $size = $tree.Count
    foreach ($p in $topology) {
      $parent = $tree[[int]$p.ParentProcessId]
      if ($parent -and $p.CreationDate -ge $parent.CreationDate) { $tree[[int]$p.ProcessId] = $p }
    }
  } while ($size -ne $tree.Count)
  $ids = @($members | Where-Object { $tree.ContainsKey($_) })
  $complete = $members.Count -eq $topology.Count
  $privateBytes = [long]0
  $workingBytes = [long]0
  $processes = foreach ($id in $ids) {
    $process = $null
    try {
      if ($software) {
        $usage = [ReplayJob]::MeasureMember($id)
        $creation = $usage.CreationTime.ToString()
        if ($usage.CreationTime -ne $tree[$id].CreationDate.ToFileTimeUtc()) { throw 'identity' }
        $private = $usage.PrivateBytes
        $working = $usage.WorkingSetBytes
      } else {
        $process = [Diagnostics.Process]::GetProcessById($id)
        $creation = $process.StartTime.ToUniversalTime().ToFileTimeUtc().ToString()
        $private = $process.PrivateMemorySize64
        $working = $process.WorkingSet64
      }
      if ($id -eq $RootId -and $creation -ne $RootCreated) { throw 'identity' }
      $role = if ($id -eq $clientId) { 'browser' }
        elseif ($software) { Get-ElectronRole $active.processes $id $creation }
        else { $tree[$id].Role }
      $item = [ordered]@{
        pid=$id; role=$role; creationTime=$creation; privateCommitBytes=$private
        workingSetBytes=$working; gpu=$null; gpuReason=$null
      }
      $privateBytes += $item.privateCommitBytes
      $workingBytes += $item.workingSetBytes
      $item
    } catch {
      $complete = $false
      [ordered]@{pid=$id; creationTime=$null; reason='exited-or-unreadable'}
    } finally {
      if ($process) { $process.Dispose() }
    }
  }
  $missing = 'no-instance'
  $counters = @{}
  if ($task.task.fault.kind -eq 'missing-metric' -and
      $active.owner.selectionId -eq $task.task.fault.selectionId -and $active.owner.attempt -eq $task.task.fault.attempt) {
    $missing = 'injected'
  } elseif ($task.interaction.software -and 'gpuMemory' -notin $task.task.requiredCapabilities) {
    # SwiftShader UI checks use the actual canvas renderer identity, not physical GPU counters.
    $missing = 'software-requested'
  } else {
    try {
      $rows = Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory -OperationTimeoutSec 3
      foreach ($row in $rows) {
        if ($row.Name -notmatch '^pid_(\d+)_luid_(0x\w+?_0x\w+?)_phys_(\d+)$') { continue }
        $id = [int]$Matches[1]
        if ($id -notin $ids) { continue }
        if ($null -eq $row.DedicatedUsage -or $null -eq $row.SharedUsage) { $missing = 'invalid-counter'; continue }
        $counters[$id] = @($counters[$id] | Where-Object { $_ }) + @([ordered]@{
          luid=$Matches[2]; physical=[int]$Matches[3]; dedicatedBytes=[long]$row.DedicatedUsage
          sharedBytes=[long]$row.SharedUsage; instance=$row.Name
        })
      }
    } catch {
      $missing = if ($_.Exception.HResult -eq -2147024891) { 'access-denied' } else { 'counter-unavailable' }
    }
  }
  $after = @(Get-RunMembers)
  if (($after -join ',') -ne ($members -join ',') -or
      ($task.interaction -and (!$layout.Stamp -or $layout.Stamp -cne (Get-MemberStamp $after)))) {
    $complete = $false
    $script:previousTopology = $null
  }
  foreach ($item in $processes) {
    $check = $null
    try {
      $check = [Diagnostics.Process]::GetProcessById($item.pid)
      if ($check.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -ne $item.creationTime) { throw 'pid-reused' }
      if ($counters.ContainsKey($item.pid)) { $item.gpu = $counters[$item.pid] } else { $item.gpuReason = $missing }
    } catch {
      $complete = $false
      $item.gpuReason = 'exited-or-reused'
    } finally {
      if ($check) { $check.Dispose() }
    }
  }
  $known = @{privateCommitBytes=$privateBytes; workingSetBytes=$workingBytes}
  $self = [Diagnostics.Process]::GetCurrentProcess()
  try {
    return [ordered]@{
      topologyObservedAt=$then; topologySource=$layout.Source; durationMs=($clock.Elapsed.TotalMilliseconds - $then); processes=@($processes)
      treeTotal=$(if ($complete) { $known } else { $null }); knownSubtotal=$known; complete=$complete
      samplerPrivateBytes=$(if ($software) { [ReplayJob]::MeasureMember($PID).PrivateBytes } else { $self.PrivateMemorySize64 })
      samplerCpuMs=$self.TotalProcessorTime.TotalMilliseconds
    }
  } finally { $self.Dispose() }
}

try {
  Send-Observation 'clock.sync' @{} $clock.Elapsed.TotalMilliseconds $null
  Add-Type -Path "$PSScriptRoot\..\ReplayJob.cs"
  $drivers = @(Get-CimInstance Win32_VideoController -OperationTimeoutSec 4 -ErrorAction SilentlyContinue |
    ForEach-Object { @{name=$_.Name; driver=$_.DriverVersion} })
  $environment = @{drivers=$drivers}
  if ($task.interaction.software) {
    # Keep the short-lived telemetry work schedulable during SwiftShader loads.
    # Only this isolated sampler changes priority, never Electron or its workers.
    $sampler = [Diagnostics.Process]::GetCurrentProcess()
    try {
      $sampler.PriorityClass = [Diagnostics.ProcessPriorityClass]::AboveNormal
      $sampler.Refresh()
      $environment.samplerPriority = $sampler.PriorityClass.ToString()
    } finally { $sampler.Dispose() }
  }
  Send-Observation 'windows.environment' $environment $clock.Elapsed.TotalMilliseconds $null
  $next = 0
  $pulse = ''
  $sample = 0
  while ($pipe.IsConnected) {
    $file = [IO.File]::Open((Join-Path $dir 'sampling.json'), 'Open', 'Read', 'ReadWrite,Delete')
    try {
      $reader = [IO.StreamReader]::new($file)
      try { $snapshot = $reader.ReadToEnd() } finally { $reader.Dispose() }
    } finally { $file.Dispose() }
    if ($snapshot -eq $pulse -and $clock.ElapsedMilliseconds -lt $next) { Start-Sleep -Milliseconds 150; continue }
    $pulse = $snapshot
    $active = $snapshot | ConvertFrom-Json
    if ($active.stop) { break }
    if ($task.interaction -and !$active.clientPid) { Start-Sleep -Milliseconds 150; continue }
    $started = $clock.Elapsed.TotalMilliseconds
    $next = $started + $task.task.sampleMs
    try {
      $data = Measure-RunTree
      $sample++
      $data.sampleId = $sample
      $data.missedSamples = [math]::Floor($data.durationMs / $task.task.sampleMs)
      $data.boundary = $active.boundary
      Send-Observation 'process.sample' $data $started $active.owner
    } catch {
      $failure = $_.Exception.Message
      if ($failure -eq 'target-exited') {
        Send-Observation 'sampler.targetExited' @{} $started $active.owner
        break
      }
      if ($failure -notin @('topology', 'unknown-client', 'process-query')) { $failure = 'failed' }
      Send-Observation 'diagnostic.gap' @{reason=('sampler-' + $failure)} $started $active.owner
    }
  }
  Send-Observation 'sampler.finished' @{} $clock.Elapsed.TotalMilliseconds $null
} finally {
  $writer.Dispose()
  $pipe.Dispose()
}
