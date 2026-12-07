#!/usr/bin/env bash
# publish-05 resolved the explicit tag, byte-checked both origins' staging
# evidence, validated the full APK and normalized the existing patch list.
set -Eeuo pipefail
source scripts/android-release/delta-observe.sh
delta_diag_step publish_distribution public_verify_failed
meta="$RUNNER_TEMP/delta-publish.json"
verify_both() {
  local name=$1 size=$2 sha=$3 code="${4:-}" base_sha="${5:-}" replica rc
  for replica in aliyun stable; do
    if [[ -n $code ]]; then
      delta_diag publish-patch "$replica" "$code" "$base_sha" "$sha" started
    else
      delta_diag record "publish_$replica" started
    fi
    rc=0
    bash deploy/assets/verify-android-download.sh --replica "$replica" "$name" "$size" "$sha" || rc=$?
    outcome=success
    if (( rc )); then outcome=failure; fi
    if [[ -n $code ]]; then
      delta_diag publish-patch "$replica" "$code" "$base_sha" "$sha" "$outcome" --exit-code "$rc"
    elif (( rc )); then
      delta_diag record "publish_$replica" failure --reason public_verify_failed --exit-code "$rc"
    else
      delta_diag record "publish_$replica" success
    fi
    if (( rc )); then return "$rc"; fi
  done
}
# Older full-only evidence can omit apkSizeBytes.
size=$(stat -c %s "$RUNNER_TEMP/staged.apk")
verify_both "$STEP_STAGEDREF_APKNAME" "$size" "$STEP_STAGED_APKSHA"
rows=$(jq -r '.patches[] | [(.url | split("/") | last), .size, .sha256, .fromVersionCode, .fromSha256] | @tsv' "$meta")
if [[ -n $rows ]]; then
  while IFS=$'\t' read -r name size sha code base_sha; do
    verify_both "$name" "$size" "$sha" "$code" "$base_sha"
  done <<< "$rows"
fi
