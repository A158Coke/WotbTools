#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export RUNNER_TEMP=$scratch DELTA_PHASE=publish GITHUB_STEP_SUMMARY="$scratch/summary"
export GITHUB_RUN_ID=123 GITHUB_RUN_ATTEMPT=2
export GITHUB_ENV="$scratch/github-env"
bash scripts/android-release/steps/init-delta-diagnostics.sh
set -a
source "$GITHUB_ENV"
set +a
printf '{"apkSizeBytes":1000,"patches":[]}\n' > "$scratch/delta-publish.json"
jq -e '.schemaVersion == 2 and .run.phase == "publish" and .initObserved' "$DELTA_DIAGNOSTICS" >/dev/null
grep -Fq '/android-delta-diagnostics/' .github/actions/upload-delta-diagnostics/action.yml
[[ "$DELTA_DIAGNOSTICS" != "$scratch/delta-publish.json" ]]
step=scripts/android-release/steps
exercise() {
  local expected=$1 reason=$2 verified=$3
  shift 3
  # Each scenario starts with a new attempt. A failure during an upload cannot
  # borrow the verified readback which happens to exist in this fixture.
  rm -f "$DELTA_DIAGNOSTICS"
  python3 scripts/android-release/delta_diagnostics.py record publish started
  env ACTION=publish RESOLVE=success PREFLIGHT=success DISTRIBUTION=success \
    PREPARE_MANIFEST=success TX1=success TX2=success READBACK=success JOB_STATUS=success \
    "$@" bash "$step/publish-delta-summary.sh"
  jq -e --arg state "$expected" --arg reason "$reason" --argjson verified "$verified" \
    '.result.state == $state and .result.reason == $reason and .result.productionReadbackVerified == $verified' \
    "$DELTA_DIAGNOSTICS" >/dev/null
}
sha=$(printf '%064d' 0)
jq -n --arg sha "$sha" '{patches:[{fromVersionCode:5007001,fromSha256:$sha,sha256:$sha,size:1}],
  unknown:"UNTRUSTED_RESPONSE_FIELD"}' > "$scratch/prod-version-verify.json"
exercise published_delta published_delta true
if grep -Fq UNTRUSTED_RESPONSE_FIELD "$DELTA_DIAGNOSTICS"; then exit 1; fi
printf '{}\n' > "$scratch/prod-version-verify.json"
exercise published_full_only published_full_only true
cp "$scratch/prod-version-verify.json" "$scratch/prod-version.json"
exercise already_published already_published true ACTION=already-published READBACK=skipped TX1=skipped TX2=skipped DISTRIBUTION=skipped PREPARE_MANIFEST=skipped
exercise failed public_verify_failed false DISTRIBUTION=failure PREPARE_MANIFEST=skipped TX1=skipped TX2=skipped READBACK=skipped JOB_STATUS=failure
exercise failed manifest_write_failed false TX1=success TX2=failure READBACK=skipped JOB_STATUS=failure
jq -e '.result.jobFailureStep == "publish_tx2" and .steps.publish_tx1.outcome == "success"' "$DELTA_DIAGNOSTICS" >/dev/null
exercise failed manifest_readback_failed false READBACK=failure JOB_STATUS=failure
exercise incomplete interrupted_unknown false READBACK=cancelled JOB_STATUS=cancelled
rm "$scratch/prod-version-verify.json"
exercise incomplete interrupted_unknown false
echo 'Android publish diagnostics: PASS'
