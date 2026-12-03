# 从独立采集浏览器的进程树取样。每条记录附最近完成的选场序号，采样可能落在下一场加载中。
param(
  [Parameter(Mandatory)] [int] $RunnerPid,
  [Parameter(Mandatory)] [string] $RunDirectory
)
$ErrorActionPreference = 'Stop'
$out = Join-Path (Resolve-Path -LiteralPath $RunDirectory) 'process-memory.jsonl'
while (Get-Process -Id $RunnerPid -ErrorAction SilentlyContinue) {
  $processes = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe' OR Name='chromium.exe'")
  $children = @($processes | Where-Object ParentProcessId -eq $RunnerPid)
  $owned = @()
  while ($children.Count) {
    $owned += $children
    $parents = $children.ProcessId
    $children = @($processes | Where-Object { $_.ParentProcessId -in $parents })
  }
  if ($owned.Count) {
    $graphics = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory -ErrorAction SilentlyContinue)
    $sample = foreach ($proc in $owned) {
      $role = if ($proc.CommandLine -match '--type=([^\s]+)') { $Matches[1] } else { 'browser' }
      if ($role -notin @('renderer', 'gpu-process', 'browser')) { continue }
      $counter = @($graphics | Where-Object Name -like "pid_$($proc.ProcessId)_*")
      [ordered]@{
        pid = $proc.ProcessId
        role = $role
        workingSetBytes = [long]$proc.WorkingSetSize
        privateBytes = [long]$proc.PrivatePageCount
        gpuDedicatedBytes = if ($counter.Count) { ($counter | Measure-Object DedicatedUsage -Sum).Sum } else { $null }
        gpuSharedBytes = if ($counter.Count) { ($counter | Measure-Object SharedUsage -Sum).Sum } else { $null }
      }
    }
    $csv = Join-Path $RunDirectory 'per-load.csv'
    $last = if (Test-Path -LiteralPath $csv) { Import-Csv -LiteralPath $csv | Select-Object -Last 1 }
    [ordered]@{ utc = [DateTimeOffset]::UtcNow.ToString('o'); lastCompletedSelection = $last.selectionId; samples = @($sample) } |
      ConvertTo-Json -Compress -Depth 4 | Add-Content -LiteralPath $out -Encoding utf8
  }
  Start-Sleep -Seconds 30
}
