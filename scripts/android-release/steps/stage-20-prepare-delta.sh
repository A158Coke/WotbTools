#!/usr/bin/env bash
# Evaluate only the production identity frozen by preflight, or reuse immutable evidence.
# An optional failure leaves the full-only metadata created by the budget gate.
set -euo pipefail
source scripts/android-release/delta-observe.sh
delta_diag record prepare started
trap 'delta_diag_exit prepare "$?"' EXIT
TARGET="android/app/build/outputs/apk/release/app-release.apk"
TARGET_CODE="$STEP_VERSION_VERSIONCODE"
TARGET_SHA="$STEP_ARTIFACT_SHA256"
EXISTING="$RUNNER_TEMP/delta-existing-staging.json"
META="$RUNNER_TEMP/delta-metadata.json"
BASE_MANIFEST="$RUNNER_TEMP/prod-version.json"
BASE_APK="$RUNNER_TEMP/delta-base.apk"
BASE_STAGING="$RUNNER_TEMP/delta-base-staging.json"
XDELTA="$RUNNER_TEMP/xdelta3-3.2.2-linux-x86_64/xdelta3"
# Leave a few seconds for publishing the command outcome and metadata.
DEADLINE="$(python3 -c 'import sys,time; print(time.monotonic()+int(sys.argv[1])*60-5)' "${PREPARE_MINUTES:-2}")"

fetch() {
  local step="$1" reason="$2" attempts="$3" limit="$4" dest="$5" url="$6" left rc http
  local -a status_args=()
  delta_diag record "$step" started
  left="$(python3 -c 'import sys,time;print(int(float(sys.argv[1])-time.monotonic()))' "$DEADLINE")"
  if (( left < 1 )); then
    delta_diag record "$step" failure --reason time_budget_exhausted
    return 1
  fi
  rc=0
  http="$(timeout -k 1 "$left" curl -fsSL --retry "$attempts" --connect-timeout 10 --max-time "$limit" \
    -o "$dest" -w '%{http_code}' "$url")" || rc=$?
  if [[ $http =~ ^[1-5][0-9]{2}$ ]]; then status_args=(--http-status "$http"); fi
  if (( rc )); then
    if [[ $rc == 124 || $rc == 137 ]]; then reason=time_budget_exhausted; fi
    delta_diag record "$step" failure --reason "$reason" --exit-code "$rc" "${status_args[@]}"
    return 1
  fi
  delta_diag record "$step" success "${status_args[@]}"
}

prepare_fresh() {
  local code sha url size badging aapt signer cert base_cert build_rc
  delta_diag record base_manifest started
  if [[ ${BASE_STATUS:-} == 404 || ! -s "$BASE_MANIFEST" ]]; then
    delta_diag record base_manifest skipped --reason no_base
    return
  fi
  if ! jq -e '(.latestVersionCode | type == "number" and . == floor and . > 0 and . <= 2100000000)
      and (.sha256 | type == "string" and test("^[0-9a-f]{64}$"))
      and (.apkUrl | type == "string" and test("^https://wotbtools[.]com/download/android/wotbtools-android-v[0-9]+[.][0-9]+[.][0-9]+[.]apk$"))' "$BASE_MANIFEST" >/dev/null; then
    delta_diag record base_manifest failure --reason base_manifest_invalid
    return
  fi
  code="$(jq -r '.latestVersionCode' "$BASE_MANIFEST")"
  sha="$(jq -r '.sha256' "$BASE_MANIFEST")"
  url="$(jq -r '.apkUrl' "$BASE_MANIFEST")"
  if (( code < 4000000 )); then delta_diag record base_manifest skipped --reason base_too_old; return; fi
  if (( code >= TARGET_CODE )); then delta_diag record base_manifest skipped --reason base_not_older; return; fi
  delta_diag record base_manifest success
  fetch base_staging_fetch base_staging_fetch_failed 2 30 "$BASE_STAGING" "${url%.apk}.staging.json" || return 0
  if ! jq -e --argjson code "$code" --arg sha "$sha" '.versionCode == $code and .sha256 == $sha' "$BASE_STAGING" >/dev/null; then
    delta_diag record base_staging_identity failure --reason base_staging_identity_failed
    return
  fi
  delta_diag record base_staging_identity success
  fetch base_fetch base_fetch_failed 2 300 "$BASE_APK" "$url" || return 0
  if [[ "$(sha256sum "$BASE_APK" | awk '{print $1}')" != "$sha" ]]; then
    delta_diag record base_sha failure --reason base_sha_mismatch
    return
  fi
  size="$(stat -c %s "$BASE_APK")"
  for evidence in "$BASE_MANIFEST" "$BASE_STAGING"; do
    if ! jq -e --argjson size "$size" '.apkSizeBytes == null or .apkSizeBytes == $size' "$evidence" >/dev/null; then
      delta_diag record base_sha failure --reason base_size_mismatch
      return
    fi
  done
  delta_diag record base_sha success
  local archive_url archive_sha
  read -r archive_url archive_sha < <(PYTHONPATH=scripts/android-release python3 -c \
    'from delta_artifact import TOOL_ARCHIVE_URL, TOOL_ARCHIVE_SHA256; print(TOOL_ARCHIVE_URL, TOOL_ARCHIVE_SHA256)')
  fetch tool_fetch tool_fetch_failed 2 60 "$RUNNER_TEMP/xdelta3.tar.gz" "$archive_url" || return 0
  if ! echo "$archive_sha  $RUNNER_TEMP/xdelta3.tar.gz" | sha256sum -c -; then
    delta_diag record tool_sha failure --reason tool_sha_mismatch
    return
  fi
  if ! tar -xzf "$RUNNER_TEMP/xdelta3.tar.gz" -C "$RUNNER_TEMP" || [[ ! -x "$XDELTA" ]]; then
    delta_diag record tool_unpack failure --reason tool_unpack_failed
    return
  fi
  aapt="$(find "$ANDROID_HOME/build-tools" -name aapt -type f | sort -V | tail -n 1)"
  signer="$(find "$ANDROID_HOME/build-tools" -name apksigner -type f | sort -V | tail -n 1)"
  if ! badging="$("$aapt" dump badging "$BASE_APK")"; then
    delta_diag record base_package failure --reason base_inspection_failed
    return
  fi
  if [[ $badging != "package: name='com.wotbtools.app' "* ]]; then
    delta_diag record base_package failure --reason base_package_mismatch
    return
  fi
  if [[ $badging != "package: name='com.wotbtools.app' versionCode='$code' "* ]]; then
    delta_diag record base_version failure --reason base_version_mismatch
    return
  fi
  if ! cert="$(python3 scripts/android-release/apk_signer.py "$signer" "$TARGET")" || [[ -z $cert ]]; then
    delta_diag record target_cert failure --reason target_identity_failed
    echo target_identity_failed > "$RUNNER_TEMP/delta-identity-fatal"
    return 1
  fi
  if ! base_cert="$(python3 scripts/android-release/apk_signer.py "$signer" "$BASE_APK")" || [[ -z $base_cert ]]; then
    delta_diag record base_cert failure --reason base_signature_invalid
    return
  fi
  if [[ $base_cert != "$cert" ]]; then
    delta_diag record base_cert failure --reason base_certificate_mismatch
    return
  fi
  delta_diag base fresh_preflight "$BASE_MANIFEST" --bytes "$size"
  if python3 scripts/android-release/delta_artifact.py build --target "$TARGET" --target-sha "$TARGET_SHA" \
      --target-code "$TARGET_CODE" --xdelta "$XDELTA" --output-dir release-staging --output "$META.tmp" \
      --base-manifest "$BASE_MANIFEST" --base-file "$BASE_APK" --deadline "$DEADLINE"; then
    mv "$META.tmp" "$META"
  else
    build_rc=$?
    if [[ $build_rc == 65 ]]; then echo identity > "$RUNNER_TEMP/delta-identity-fatal"; return 1; fi
    # A bounded encoder/decoder failure has already recorded its own exact reason.
    return 0
  fi
}

if [[ $EXISTING_EVIDENCE == 200 ]]; then
  patch_url="$(jq -r '.patches[0].url // empty' "$META")"
  if [[ -n $patch_url ]]; then
    fetch immutable_fetch immutable_unavailable 3 300 "release-staging/${patch_url##*/}" "$patch_url"
    if ! python3 scripts/android-release/delta_artifact.py verify --target "$TARGET" --target-sha "$TARGET_SHA" \
        --target-code "$TARGET_CODE" --evidence "$EXISTING" --patch-dir release-staging >/dev/null; then
      delta_diag record immutable_verify failure --reason immutable_conflict
      exit 1
    fi
    delta_diag record immutable_verify success --reason existing_patch_reused
  fi
else
  prepare_fresh
fi
PATCH_NAME="$(jq -r '.patches[0].url // empty | split("/") | last' "$META")"
echo "patchSha=$(jq -r '.patches[0].sha256 // empty' "$META")" >> "$GITHUB_OUTPUT"
echo "patchName=$PATCH_NAME" >> "$GITHUB_OUTPUT"
cat "$META"
