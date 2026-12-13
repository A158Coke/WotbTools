param(
  [Parameter(Mandatory)][int]$Supervisor,
  [Parameter(Mandatory)][string]$Executable,
  [Parameter(Mandatory)][string]$Entry,
  [Parameter(Mandatory)][string]$TaskFile
)
$ErrorActionPreference = 'Stop'
$owner = [Diagnostics.Process]::GetProcessById($Supervisor)
$null = $owner.Handle
Add-Type -Path "$PSScriptRoot\ReplayJob.cs"
$watch = [ReplayJob]::WatchPipe()
$job = [ReplayJob]::Create()
try {
  if ($owner.HasExited -or $watch.IsCompleted) { throw 'Supervisor ended before launch' }
  $child = [ReplayJob]::Start($job, $Executable, @($Entry, '--task', $TaskFile))
  $client = [Diagnostics.Process]::GetProcessById($child)
  $null = $client.Handle
  $created = $client.StartTime.ToUniversalTime().ToFileTimeUtc().ToString()
  $sampler = [ReplayJob]::Start($job, "$PSHOME\powershell.exe", @(
    '-NoProfile', '-NonInteractive', '-File', "$PSScriptRoot\diagnostics\windows-metrics.ps1",
    '-TaskFile', $TaskFile, '-RootId', $child.ToString(), '-RootCreated', $created))
  [Console]::WriteLine((@{kind='started'; pid=$child; creationTime=$created; samplerPid=$sampler} | ConvertTo-Json -Compress))
  while (-not $watch.IsCompleted -and -not $owner.HasExited) {
    if ($client.WaitForExit(100)) {
      [Console]::WriteLine((@{kind='exited'; exitCode=$client.ExitCode} | ConvertTo-Json -Compress))
      break
    }
  }
} finally {
  [void][ReplayJob]::CloseHandle($job)
  $owner.Dispose()
  if ($client) { $client.Dispose() }
}
