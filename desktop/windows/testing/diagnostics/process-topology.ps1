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

function Get-RunTopology([int[]]$Members, [bool]$Reuse) {
  $stamp = if ($Reuse) { Get-MemberStamp $Members }
  if ($stamp -and $stamp -ceq $script:previousTopology.Stamp) {
    return @{Rows=$script:previousTopology.Rows; Stamp=$stamp; Source='verified-members'}
  }
  $script:previousTopology = $null
  $where = ($Members | ForEach-Object { "ProcessId=$_" }) -join ' OR '
  $timeout = if ($Reuse) { 8 } else { 3 }
  try {
    $rows = @(Get-CimInstance Win32_Process -Filter $where -Property ProcessId,ParentProcessId,CreationDate,CommandLine -OperationTimeoutSec $timeout |
      ForEach-Object {
        $role = if ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'other' }
        [pscustomobject]@{ProcessId=$_.ProcessId; ParentProcessId=$_.ParentProcessId; CreationDate=$_.CreationDate; Role=$role}
      })
  } catch { throw 'process-query' }
  # Keep only stable relationships and roles. Never retain command lines or measurements.
  if ($stamp -and $rows.Count -eq $Members.Count -and $stamp -ceq (Get-MemberStamp $Members)) {
    $script:previousTopology = @{Rows=$rows; Stamp=$stamp}
  }
  return @{Rows=$rows; Stamp=$stamp; Source='cim'}
}
