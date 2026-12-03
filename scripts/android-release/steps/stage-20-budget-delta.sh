#!/usr/bin/env bash
# Classify immutable evidence before admitting optional work.
# Leave a usable full-only record even if fresh delta preparation times out.
set -euo pipefail
TARGET="android/app/build/outputs/apk/release/app-release.apk"
TARGET_CODE="$STEP_VERSION_VERSIONCODE"
TARGET_SHA="$STEP_ARTIFACT_SHA256"
APK_NAME="$STEP_ARTIFACT_APKNAME"
STAGING_NAME="${APK_NAME%.apk}.staging.json"
EXISTING="$RUNNER_TEMP/delta-existing-staging.json"
META="$RUNNER_TEMP/delta-metadata.json"
source scripts/android-release/delta-observe.sh
delta_diag identity --target-code "$TARGET_CODE" --target-sha "$TARGET_SHA" --target-bytes "$(stat -c %s "$TARGET")"
delta_diag record budget started
if STATUS="$(bash scripts/android-release/staging-evidence.sh collect "$STAGING_NAME" "$EXISTING")"; then
  :
else
  rc=$?
  reason=staging_unreadable
  if [[ $rc == 3 ]]; then reason=immutable_conflict; fi
  delta_diag record budget failure --reason "$reason" --exit-code "$rc"
  exit "$rc"
fi
if [ "$STATUS" = 200 ]; then
  trap 'delta_diag record budget failure --reason staging_identity_failed' ERR
  python3 scripts/android-release/android_contract.py bundle \
    --badging "$RUNNER_TEMP/apk-badging.txt" --apk "$TARGET" --contract contracts/android-native-bridge.json \
    --pin deploy/agent/source.json --source "$STEP_VERSION_COMMIT" \
    --version "$STEP_VERSION_VERSIONNAME" --evidence "$EXISTING" >/dev/null
  python3 scripts/android-release/delta_artifact.py verify --target "$TARGET" --target-sha "$TARGET_SHA" --target-code "$TARGET_CODE" --evidence "$EXISTING" > "$META"
  delta_diag base immutable_patch_reuse "$EXISTING"
elif [ "$STATUS" = 404 ]; then
  delta_diag record immutable_fetch skipped --reason staging_absent
  BASE_MANIFEST="$RUNNER_TEMP/prod-version.json"
  if [ -s "$BASE_MANIFEST" ] && jq -e --argjson target "$TARGET_CODE" '.latestVersionCode == $target' "$BASE_MANIFEST" >/dev/null; then
    delta_diag record budget failure --reason immutable_conflict
    echo "::error::Production already advertises this version but both staging evidence files are missing" >&2
    exit 1
  fi
  trap 'delta_diag record budget failure --reason target_identity_failed' ERR
  python3 scripts/android-release/delta_artifact.py build --target "$TARGET" --target-sha "$TARGET_SHA" \
    --target-code "$TARGET_CODE" --xdelta unused --output-dir release-staging --output "$META"
else
  delta_diag record budget failure --reason staging_unreadable
  echo "::error::Cannot check immutable staging evidence (HTTP $STATUS)" >&2
  exit 1
fi
echo "existingEvidence=$STATUS" >> "$GITHUB_OUTPUT"
if [[ $STATUS == 200 ]] && jq -e '.patches | length == 0' "$META" >/dev/null; then
  delta_diag record budget success --reason existing_full_only
  exit 0
fi
trap - ERR

# The clock starts after checkout (bounded to 5m). Leave 15m for resolution,
# evidence, handoff and diagnostics (1m summary + 2m artifact), plus 2m for runner transitions and cancellation.
now=$(date +%s)
[[ $JOB_START_EPOCH =~ ^[0-9]+$ && $JOB_TIMEOUT_SECONDS =~ ^[0-9]+$ && $now -ge $JOB_START_EPOCH ]]
remaining=$((JOB_START_EPOCH + JOB_TIMEOUT_SECONDS - now - (5 + 15 + 2) * 60))
# Two units for preparation, four per cloud upload, one for each of six TX
# operations and the public readback. All ten step timeouts fit in this sum.
unit=$((remaining / (17 * 60)))
if (( unit > 10 )); then unit=10; fi
delta_diag budget "$((remaining + 17 * 60))" "$((17 * 60))" "$((unit < 1 ? 0 : unit))"
if (( unit < 1 )); then
  if [[ $STATUS == 200 ]]; then
    delta_diag record budget failure --reason time_budget_exhausted
    echo "::error::Insufficient Stage time for the immutable staged patch" >&2
    exit 1
  fi
  delta_diag record budget success --reason time_budget_exhausted
  echo "::notice::Insufficient Stage time for an optional patch; keeping full-only metadata."
  exit 0
fi
delta_diag record budget success
{
  echo "tryDelta=true"
  echo "prepareMinutes=$((2 * unit))"
  echo "uploadMinutes=$((4 * unit))"
  echo "replicaMinutes=$unit"
} >> "$GITHUB_OUTPUT"
