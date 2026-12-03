#!/usr/bin/env bash
# Extracted from .github/workflows/android-release.yml (publish step 9: Write version.json (commit point, LAST)).
# Behavior is preserved; edit this script, not the workflow YAML.
set -euo pipefail
source scripts/android-release/delta-observe.sh
delta_diag_step publish_prepare_manifest manifest_write_failed
NOTE_PATH="docs/android/releases/$STEP_STAGED_VERSIONNAME.md"
if ! git cat-file -e "$TAG_TARGET:$NOTE_PATH" 2>/dev/null; then
  echo "::error::Immutable tag target $TAG_TARGET has no release record $NOTE_PATH; add the record to the version commit and re-stage." >&2
  exit 1
fi
RELEASE_NOTES="$(git show "$TAG_TARGET:$NOTE_PATH" | python3 scripts/android-release/release_notes.py -)" \
  || { echo "::error::Release record $NOTE_PATH at $TAG_TARGET has no publishable「## 更新内容」section" >&2; exit 1; }
jq -n \
  --argjson code "$STEP_STAGED_VERSIONCODE" \
  --arg name "$STEP_STAGED_VERSIONNAME" \
  --argjson min "$ANDROID_MIN_SUPPORTED_VERSION_CODE" \
  --argjson bridge "$STEP_STAGED_NATIVEBRIDGEVERSION" \
  --arg source "$STEP_STAGED_STAGEDSOURCE" \
  --arg apk "https://wotbtools.com/download/android/$STEP_STAGEDREF_APKNAME" \
  --arg sha "$STEP_STAGED_APKSHA" \
  --arg published "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg notes "$RELEASE_NOTES" \
  '{schemaVersion: 1, latestVersionCode: $code, latestVersionName: $name, minSupportedVersionCode: $min, nativeBridgeVersion: $bridge, sourceSha: $source, apkUrl: $apk, sha256: $sha, publishedAt: $published, releaseNotes: $notes}' \
  > "release-staging/version.json"
jq --slurpfile delta "$RUNNER_TEMP/delta-publish.json" \
  'if $delta[0].apkSizeBytes == null then . else . + {apkSizeBytes: $delta[0].apkSizeBytes, patches: $delta[0].patches} end' \
  "release-staging/version.json" > "release-staging/version.json.tmp"
mv "release-staging/version.json.tmp" "release-staging/version.json"
cat "release-staging/version.json"
