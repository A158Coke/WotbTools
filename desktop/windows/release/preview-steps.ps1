# Keep PowerShell in a native script so it can be parsed and tested independently.
param([Parameter(Mandatory)][ValidateSet('check','reserve','record','identity')][string]$Action)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
switch ($Action) {
    'check' {
        if ($env:CLOUD_READY -ne 'true' -or $env:ORIGIN_READY -ne 'true' -or !$env:DOWNLOAD_URL -or !$env:PREVIEW_PIN) {
          throw 'Missing Windows Preview configuration. Run setup-repository.ps1 for the inventory.'
        }
    }
    'reserve' {
        gh release create "windows-preview-$env:BUILD_COMMIT" --repo $env:GITHUB_REPOSITORY --draft --target $env:BUILD_COMMIT --title "Windows preview $env:VERSION staging" --notes 'Reserved signed Preview. Keep in draft. Never replace missing bytes by signing again.'
    }
    'record' {
        $r = Get-Content "$env:RUNNER_TEMP/windows-signed/release.json" -Raw | ConvertFrom-Json
        "Original $env:ARTIFACT_ID ($env:ARTIFACT_DIGEST), run $env:GITHUB_RUN_ID attempt $env:GITHUB_RUN_ATTEMPT. EXE $($r.sha256), $($r.size) bytes." >> $env:GITHUB_STEP_SUMMARY
    }
    'identity' {
        $dir = if ($env:REUSE -eq 'true') {
          "$env:RUNNER_TEMP/windows-input/preview/$env:BUILD_COMMIT"
        } else { "$env:RUNNER_TEMP/windows-signed" }
        $record = Get-Content "$dir/release.json" -Raw | ConvertFrom-Json
        if ($record.sha256 -cnotmatch '^[0-9a-f]{64}$') { throw 'Missing original digest' }
        "sha=$($record.sha256)" >> $env:GITHUB_OUTPUT
    }
}
