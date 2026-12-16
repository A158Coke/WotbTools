param(
  [Parameter(Mandatory)][int]$Supervisor,
  [Parameter(Mandatory)][string]$Executable,
  [Parameter(Mandatory)][string]$Entry,
  [Parameter(Mandatory)][string]$TaskFile,
  [switch]$Playwright,
  [switch]$WaitForExitAck
)
$ErrorActionPreference = 'Stop'
$owner = [Diagnostics.Process]::GetProcessById($Supervisor)
$null = $owner.Handle
Add-Type -Path "$PSScriptRoot\ReplayJob.cs"
$watch = [ReplayJob]::WatchPipe()
$job = [ReplayJob]::Create()
try {
  if ($owner.HasExited -or $watch.IsCompleted) { throw 'Supervisor ended before launch' }
  $arguments = @($Entry, '--task', $TaskFile)
  if ($Playwright) {
    $env:WOTB_E2E_TASK = $TaskFile
    $arguments = @($Entry, 'test', '--config', "$PSScriptRoot\playwright.config.mjs")
  }
  $child = [ReplayJob]::Start($job, $Executable, $arguments)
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
      # Closing a kill-on-close Job also tears down the sampler pipe. The
      # controlled exit must reach the supervisor first, on a separate pipe.
      if ($WaitForExitAck) {
        [Console]::Out.Flush()
        if (!$watch.Wait(5000) -or $watch.Result -ne 'close') { throw 'Missing worker exit acknowledgment' }
        [Console]::WriteLine((@{kind='exit-acknowledged'; exitCode=$client.ExitCode} | ConvertTo-Json -Compress))
      }
      break
    }
  }
} finally {
  [void][ReplayJob]::CloseHandle($job)
  $owner.Dispose()
  if ($client) { $client.Dispose() }
}
