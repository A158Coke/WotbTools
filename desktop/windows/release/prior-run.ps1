$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($env:PRIOR_RUN -notmatch '^[0-9]+$' -or $env:BUILD_COMMIT -cnotmatch '^[a-f0-9]{40}$') { throw 'Expected run ID and full source SHA' }
$run = gh api "repos/$env:GITHUB_REPOSITORY/actions/runs/$env:PRIOR_RUN" | ConvertFrom-Json
if ($run.event -ne 'workflow_dispatch' -or $run.head_branch -ne 'main' -or
    $run.path -ne '.github/workflows/windows-release.yml' -or $run.conclusion -ne 'success' -or
    $run.head_repository.full_name -ne $env:GITHUB_REPOSITORY) { throw 'Unapproved archive provenance' }
