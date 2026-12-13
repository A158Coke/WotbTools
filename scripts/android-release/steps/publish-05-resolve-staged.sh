#!/usr/bin/env bash
# Extracted from .github/workflows/android-release.yml (publish step 5: Resolve the staged release identity from the immutable tag (no rebuild)).
# Behavior is preserved; edit this script, not the workflow YAML.
set -euo pipefail
source scripts/android-release/delta-observe.sh
delta_diag_step publish_resolve staged_identity_failed
. scripts/android-release/check-release-guards.sh

APK_NAME="$STEP_STAGEDREF_APKNAME"
STAGING_NAME="$STEP_STAGEDREF_STAGINGNAME"
TAG="$STEP_STAGEDREF_TAGNAME"
BASE="https://wotbtools.com/download/android"

STAGING="$RUNNER_TEMP/staging.json"
bash scripts/android-release/staging-evidence.sh collect-required "$STAGING_NAME" "$RUNNER_TEMP/staging-origins.json" >/dev/null
if ! curl -fsSL -o "$STAGING" "$BASE/$STAGING_NAME"; then
  echo "::error::No staging evidence at $BASE/$STAGING_NAME; stage version $REQUESTED_VERSION first." >&2
  exit 1
fi
cmp "$STAGING" "$RUNNER_TEMP/staging-origins.json" || { echo "::error::Public staging evidence differs from origins" >&2; exit 1; }
git show "$TAG_TARGET:contracts/android-native-bridge.json" > "$RUNNER_TEMP/staged-contract.json"
git show "$TAG_TARGET:deploy/agent/source.json" > "$RUNNER_TEMP/staged-agent.json"
grep -Fxq "wotbVersion=$REQUESTED_VERSION" "$RUNNER_TEMP/android/gradle.properties"
STAGED_BRIDGE="$(jq -r '.bridgeVersion' "$RUNNER_TEMP/staged-contract.json")"
grep -Fxq "wotbNativeBridgeVersion=$STAGED_BRIDGE" "$RUNNER_TEMP/android/gradle.properties"
curl -fsSL -o "$RUNNER_TEMP/staged.apk" "$BASE/$APK_NAME"
test -s "$RUNNER_TEMP/staged.apk" || { echo "::error::Staged APK is empty" >&2; exit 1; }
ACTUAL_APK_SHA="$(sha256sum "$RUNNER_TEMP/staged.apk" | awk '{print $1}')"

guard_staged_release_identity \
  "$TAG_TARGET" "$TAG_TARGET" "$(jq -r '.sourceSha' "$STAGING")" \
  "$(jq -r '.sha256' "$STAGING")" "$ACTUAL_APK_SHA"

AAPT="$(find "$ANDROID_HOME/build-tools" -name aapt -type f | sort -V | tail -n 1)"
test -x "$AAPT"
"$AAPT" dump badging "$RUNNER_TEMP/staged.apk" > "$RUNNER_TEMP/apk-badging.txt"
python3 - "$RUNNER_TEMP/apk-badging.txt" "$STAGED_VERSION_CODE" <<'PY'
import re
import sys

badging = open(sys.argv[1], encoding="utf-8").read()
expected = sys.argv[2]
match = re.search(r"versionCode='([0-9]+)'", badging)
if not match:
    raise SystemExit("APK badging has no versionCode")
if match.group(1) != expected:
    raise SystemExit(f"Staged APK versionCode {match.group(1)} does not match the staged source versionCode {expected}")
print(f"Staged APK versionCode matches the staged source: {expected}")
PY
python3 scripts/android-release/android_contract.py bundle \
  --badging "$RUNNER_TEMP/apk-badging.txt" --apk "$RUNNER_TEMP/staged.apk" --contract "$RUNNER_TEMP/staged-contract.json" \
  --pin "$RUNNER_TEMP/staged-agent.json" --source "$TAG_TARGET" \
  --version "$REQUESTED_VERSION" --evidence "$STAGING"
python3 scripts/android-release/delta_artifact.py verify --target "$RUNNER_TEMP/staged.apk" \
  --target-sha "$ACTUAL_APK_SHA" --target-code "$STAGED_VERSION_CODE" --evidence "$STAGING" > "$RUNNER_TEMP/delta-publish.json"
PATCH_DIR="$(mktemp -d "$RUNNER_TEMP/publish-patches.XXXXXXXX")"
patches=$(jq -r '.patches[] | [.url, .fromVersionCode, .fromSha256] | @tsv' "$RUNNER_TEMP/delta-publish.json")
if [[ -n $patches ]]; then
  while IFS=$'\t' read -r patch_url base_code base_sha; do
    curl -fsSL --proto "=https" --proto-redir "=https" --max-redirs 3 \
      --retry 3 --retry-max-time 300 --connect-timeout 10 --max-time 120 \
      -o "$PATCH_DIR/${patch_url##*/}" "$patch_url"
    base_version="$(python3 -c 'import sys; v=int(sys.argv[1]); print(f"{v//1000000}.{v//1000%1000}.{v%1000}")' "$base_code")"
    curl -fsSL --connect-timeout 10 --max-time 30 -o "$PATCH_DIR/base-$base_code.json" \
      "$BASE/wotbtools-android-v$base_version.staging.json"
    jq -e --argjson code "$base_code" --arg sha "$base_sha" \
      '.versionCode == $code and .sha256 == $sha' "$PATCH_DIR/base-$base_code.json" >/dev/null \
      || { echo "::error::Delta base staging identity differs for $base_code" >&2; exit 1; }
  done <<< "$patches"
fi
python3 scripts/android-release/delta_artifact.py verify --target "$RUNNER_TEMP/staged.apk" \
  --target-sha "$ACTUAL_APK_SHA" --target-code "$STAGED_VERSION_CODE" --evidence "$STAGING" --patch-dir "$PATCH_DIR" >/dev/null
git merge-base --is-ancestor "$TAG_TARGET" origin/main || {
  echo "::error::The staged Android source is outside current main history" >&2
  exit 1
}
echo "Staged release identity verified: $APK_NAME tag=$TAG source=$TAG_TARGET sha256=$ACTUAL_APK_SHA"
echo "versionName=$REQUESTED_VERSION" >> "$GITHUB_OUTPUT"
echo "versionCode=$STAGED_VERSION_CODE" >> "$GITHUB_OUTPUT"
echo "nativeBridgeVersion=$STAGED_BRIDGE" >> "$GITHUB_OUTPUT"
echo "stagedSource=$TAG_TARGET" >> "$GITHUB_OUTPUT"
ASSET_ORIGIN="$(python3 scripts/android-release/android_contract.py asset-origin \
  --native-source "$RUNNER_TEMP/android/app/src/main/java/com/wotbtools/app/AgentAssetProxy.kt")"
echo "assetOrigin=$ASSET_ORIGIN" >> "$GITHUB_OUTPUT"
echo "apkSha=$ACTUAL_APK_SHA" >> "$GITHUB_OUTPUT"
delta_diag identity --source "$TAG_TARGET" --tag "$TAG" \
  --target-code "$STAGED_VERSION_CODE" --target-sha "$ACTUAL_APK_SHA" --target-bytes "$(stat -c %s "$RUNNER_TEMP/staged.apk")"
if [[ -n $patches ]]; then
  delta_diag base immutable_patch_reuse "$STAGING"
fi
