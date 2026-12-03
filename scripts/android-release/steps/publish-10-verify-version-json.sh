#!/usr/bin/env bash
# Extracted from .github/workflows/android-release.yml (publish step 12: Verify production version.json matches the staged artifact).
# Behavior is preserved; edit this script, not the workflow YAML.
set -euo pipefail
source scripts/android-release/delta-observe.sh
delta_diag_step publish_readback manifest_readback_failed
NOTE_PATH="docs/android/releases/$STEP_STAGED_VERSIONNAME.md"
if ! git cat-file -e "$TAG_TARGET:$NOTE_PATH" 2>/dev/null; then
  echo "::error::Immutable tag target $TAG_TARGET has no release record $NOTE_PATH." >&2
  exit 1
fi
RELEASE_NOTES="$(git show "$TAG_TARGET:$NOTE_PATH" | python3 scripts/android-release/release_notes.py -)" \
  || { echo "::error::Release record $NOTE_PATH at $TAG_TARGET has no publishable「## 更新内容」section" >&2; exit 1; }
URL="https://wotbtools.com/download/android/version.json"
TMP_JSON="$RUNNER_TEMP/prod-version-verify.json"
curl -fsSL -H 'Cache-Control: no-cache' -o "$TMP_JSON" "$URL?cb=$(date +%s%N)"
jq -e --argjson code "$STEP_STAGED_VERSIONCODE" \
      --arg name "$STEP_STAGED_VERSIONNAME" \
      --argjson min "$ANDROID_MIN_SUPPORTED_VERSION_CODE" \
      --arg url "https://wotbtools.com/download/android/$STEP_STAGEDREF_APKNAME" \
      --arg sha "$STEP_STAGED_APKSHA" \
      --argjson bridge "$STEP_STAGED_NATIVEBRIDGEVERSION" \
      --arg source "$STEP_STAGED_STAGEDSOURCE" \
      --arg notes "$RELEASE_NOTES" \
  '.schemaVersion == 1 and .latestVersionCode == $code and .latestVersionName == $name
   and .minSupportedVersionCode == $min and .nativeBridgeVersion == $bridge
   and .sourceSha == $source and .apkUrl == $url and .sha256 == $sha
   and .releaseNotes == $notes' "$TMP_JSON" \
  || { echo "::error::Production version.json content does not match the staged artifact" >&2; exit 1; }
jq -e --slurpfile delta "$RUNNER_TEMP/delta-publish.json" \
  'if $delta[0].apkSizeBytes == null then ((has("apkSizeBytes") | not) and (has("patches") | not)) else (.apkSizeBytes == $delta[0].apkSizeBytes and .patches == $delta[0].patches) end' "$TMP_JSON" >/dev/null \
  || { echo "::error::Production delta metadata differs from immutable staging evidence" >&2; exit 1; }
echo "Production version.json verified; mandatory update to $STEP_STAGED_VERSIONNAME is live."
