#!/usr/bin/env bash
# Extracted from .github/workflows/android-release.yml (stage step 36: Resolve optional Android delta availability).
# Behavior is preserved; edit this script, not the workflow YAML.
set -euo pipefail
source scripts/android-release/delta-observe.sh
delta_diag replicas "$DELTA_RESULTS"
if [[ -f "$RUNNER_TEMP/delta-identity-fatal" ]]; then
  echo "::error::Target identity or immutable candidate conflict during delta preparation." >&2
  exit 1
fi
if [[ $DELTA_RESULTS =~ ^success(,success){8}$ ]]; then exit 0; fi
# A failed or killed prepare has no distribution results. Preserve its last checkpoint.
if [[ ${PREPARE_OUTCOME:-success} == success ]]; then
  if [[ $DELTA_RESULTS == success,success,success,success,success,success,success,success,* ]]; then
    delta_diag record distribution failure --reason public_verify_failed
  else
    delta_diag record distribution failure --reason offload_unavailable
  fi
else
  delta_diag record distribution skipped
fi
if [ "$EXISTING_EVIDENCE" = 200 ]; then
  echo "::error::Existing immutable delta cannot be verified or restored" >&2
  exit 1
fi
echo "::notice::Optional delta unavailable; stage the full APK only. Orphaned content-addressed files are retained."
jq '.patches = []' "$RUNNER_TEMP/delta-metadata.json" > "$RUNNER_TEMP/delta-metadata.json.tmp"
mv "$RUNNER_TEMP/delta-metadata.json.tmp" "$RUNNER_TEMP/delta-metadata.json"
