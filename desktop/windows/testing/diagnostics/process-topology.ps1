# Only a complete Job list that includes this sampler can prove exit. The first
# measurement must establish ownership before absence becomes a terminal fact.
function Get-SampledMembers([int[]]$Ids, [int]$RootId, [int]$ClientId, [bool]$Observed) {
  if ($PID -notin $Ids) { throw 'topology' }
  if ($Observed -and ($RootId -notin $Ids -or $ClientId -notin $Ids)) { throw 'target-exited' }
  if ($RootId -notin $Ids) { throw 'topology' }
  $Ids | Where-Object { $_ -ne $PID }
}

# The job helper supplies sorted PIDs. A PID alone cannot identify a process instance.
function Get-MemberStamp([int[]]$Members) {
  # Buffer the whole key. A pipeline would emit earlier entries on an early return.
  $parts = [Collections.Generic.List[string]]::new()
  foreach ($memberId in $Members) {
    $process = $null
    try {
      $process = [Diagnostics.Process]::GetProcessById($memberId)
      $parts.Add("$memberId/$($process.StartTime.ToUniversalTime().ToFileTimeUtc())")
    } catch { return $null } finally {
      if ($process) { $process.Dispose() }
    }
  }
  return $parts -join ','
}

# The Job snapshot determines ancestry. Electron only labels processes already
# found in that tree, and only while the PID and creation time still match.
function Get-ElectronRole($Metrics, [int]$ProcessId, [long]$Created) {
  $millis = ($Created - 116444736000000000L) / 10000.0
  foreach ($metric in $Metrics) {
    if ($metric.pid -ne $ProcessId -or [Math]::Abs($metric.creationTime - $millis) -ge 0.01) { continue }
    switch ($metric.type) {
      'GPU' { return 'gpu-process' }
      'Tab' { return 'renderer' }
      'Utility' { return 'utility' }
      default { return 'other' }
    }
  }
  return 'unknown'
}

function Get-JobRows([int[]]$Members) {
  $parents = [ReplayJob]::ParentIds($Members)
  foreach ($memberId in $Members) {
    if (!$parents.ContainsKey($memberId)) { continue }
    $process = $null
    try {
      $process = [Diagnostics.Process]::GetProcessById($memberId)
      $created = $process.StartTime.ToUniversalTime()
    } catch { continue } finally {
      if ($process) { $process.Dispose() }
    }
    [pscustomobject]@{ProcessId=$memberId; ParentProcessId=$parents[$memberId]; CreationDate=$created}
  }
}

function Get-RunTopology([int[]]$Members, [bool]$Reuse, [bool]$Software = $false) {
  $stamp = if ($Reuse) { Get-MemberStamp $Members }
  if ($stamp -and $stamp -ceq $script:previousTopology.Stamp -and $Software -eq $script:previousTopology.Software) {
    return @{Rows=$script:previousTopology.Rows; Stamp=$stamp; Source='verified-members'}
  }
  $script:previousTopology = $null
  if ($Software) {
    $rows = @(Get-JobRows $Members)
    $source = 'job-snapshot'
  } else {
    $source = 'cim'
    $rows = @(Get-CimRows $Members $Reuse)
  }
  # Do not carry a partially observed or replaced process into the next sample.
  if ($stamp -and $rows.Count -eq $Members.Count -and $stamp -ceq (Get-MemberStamp $Members)) {
    $script:previousTopology = @{Rows=$rows; Stamp=$stamp; Software=$Software}
  }
  return @{Rows=$rows; Stamp=$stamp; Source=$source}
}

function Get-CimRows([int[]]$Members, [bool]$Reuse) {
  $where = ($Members | ForEach-Object { "ProcessId=$_" }) -join ' OR '
  $timeout = if ($Reuse) { 8 } else { 3 }
  try {
    Get-CimInstance Win32_Process -Filter $where -Property ProcessId,ParentProcessId,CreationDate,CommandLine -OperationTimeoutSec $timeout |
      ForEach-Object {
        $role = if ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'other' }
        [pscustomobject]@{ProcessId=$_.ProcessId; ParentProcessId=$_.ParentProcessId; CreationDate=$_.CreationDate; Role=$role}
      }
  } catch { throw 'process-query' }
}
