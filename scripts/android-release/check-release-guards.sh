#!/usr/bin/env bash
set -euo pipefail

guard_error() {
  echo "::error::$1" >&2
}

guard_staged_release_identity() {
  local tag_target="$1" staged_source="$2" evidence_source="$3" evidence_apk_sha="$4" actual_apk_sha="$5"

  case "$tag_target" in
    ''|*[!0-9a-f]*) guard_error "the release tag does not resolve to a commit ($tag_target)"; return 1 ;;
  esac
  [ "${#tag_target}" = 40 ] || { guard_error "the release tag target is not a full commit SHA: $tag_target"; return 1; }

  case "$staged_source" in
    ''|*[!0-9a-f]*) guard_error "the staged release source is not a commit SHA ($staged_source)"; return 1 ;;
  esac
  [ "${#staged_source}" = 40 ] || { guard_error "the staged release source is not a full commit SHA: $staged_source"; return 1; }

  [ "$tag_target" = "$staged_source" ] || {
    guard_error "the release tag points at $tag_target but the staged release source is $staged_source; refusing to publish a different commit"
    return 1
  }
  [ "$evidence_source" = "$staged_source" ] || {
    guard_error "staging evidence sourceSha=$evidence_source does not match the staged release source $staged_source"
    return 1
  }

  case "$evidence_apk_sha" in
    ''|*[!0-9a-f]*) guard_error "staging evidence carries no usable APK SHA-256 ($evidence_apk_sha)"; return 1 ;;
  esac
  [ "${#evidence_apk_sha}" = 64 ] || {
    guard_error "staging evidence APK SHA-256 is not 64 hex characters: $evidence_apk_sha"
    return 1
  }
  [ "$evidence_apk_sha" = "$actual_apk_sha" ] || {
    guard_error "the staged APK SHA-256 ($actual_apk_sha) does not match the staging evidence ($evidence_apk_sha)"
    return 1
  }
}

guard_min_supported() {
  local min_supported="$1" new_code="$2"
  if [ "$new_code" -ge "$min_supported" ]; then
    return 0
  fi
  echo "::error::versionCode $new_code is below ANDROID_MIN_SUPPORTED_VERSION_CODE=$min_supported" >&2
  return 1
}

guard_local_first_cutover() {
  local min_supported="$1" new_code="$2"
  [[ "$min_supported" =~ ^[1-9][0-9]*$ && "$new_code" =~ ^[1-9][0-9]*$ ]] || {
    guard_error "minSupported/versionCode must be positive integers"; return 1
  }
  if [ "$new_code" -ge 2000001 ] && [ "$min_supported" -lt 2000001 ]; then
    guard_error "Local-first cutover requires ANDROID_MIN_SUPPORTED_VERSION_CODE >= 2000001; old remote-WebView clients must update"
    return 1
  fi
}

guard_client_compare_cutover() {
  local min_supported="$1" new_code="$2"
  if [ "$new_code" -ge 6000000 ] && [ "$min_supported" -lt 6000000 ]; then
    guard_error "On-device version comparison requires ANDROID_MIN_SUPPORTED_VERSION_CODE >= 6000000 before the asset origin retires compare/v1"
    return 1
  fi
}

guard_bridge_covered() {
  local prod_bridge="$1" head_bridge="$2" fe_versions="$3" min_supported="$4" new_code="$5"
  case "$prod_bridge" in
    ''|*[!0-9]*) return 0 ;;
  esac
  case "$head_bridge" in
    ''|*[!0-9]*) return 0 ;;
  esac
  [ "$prod_bridge" -lt "$head_bridge" ] || return 0
  case ",$fe_versions," in
    *",$prod_bridge,"*) return 0 ;;
  esac
  if [ "$min_supported" -ge "$new_code" ]; then
    return 0
  fi
  echo "::error::Native Bridge $prod_bridge is no longer supported by the frontend (supports: ${fe_versions:-none}) but ANDROID_MIN_SUPPORTED_VERSION_CODE=$min_supported does not force those clients to update to versionCode $new_code. Set the GitHub Actions variable ANDROID_MIN_SUPPORTED_VERSION_CODE=$new_code (versionCode of $new_code) before this release; otherwise old clients keep using a wire contract this frontend can no longer serve." >&2
  return 1
}

classify_candidate_freshness() {
  local staged_version="$1" main_properties="$2"
  CANDIDATE_STATE=""
  MAIN_CANDIDATE_VERSION=""

  if [ ! -f "$main_properties" ]; then
    guard_error "candidate freshness needs main android/gradle.properties (missing: $main_properties)"
    return 1
  fi

  local helper_dir output
  helper_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if ! output="$(python3 - "$staged_version" "$main_properties" "$helper_dir" <<'PY'
import sys
from pathlib import Path

sys.path.insert(0, sys.argv[3])
from android_contract import parse_version, properties, version_code

staged_version = sys.argv[1]
main_properties = properties(Path(sys.argv[2]).read_text(encoding="utf-8"))
main_version = main_properties.get("wotbVersion", "")
if not main_version:
    raise SystemExit("main android/gradle.properties has no wotbVersion")
staged_code = version_code(parse_version(staged_version))
main_code = version_code(parse_version(main_version))
print(f"mainVersion={main_version}")
print(f"stagedVersionCode={staged_code}")
print(f"mainVersionCode={main_code}")
print("state=" + ("candidate_superseded" if main_code > staged_code else "candidate_latest"))
PY
  )"; then
    guard_error "candidate freshness could not be resolved (staged='$staged_version', main properties='$main_properties')"
    return 1
  fi

  MAIN_CANDIDATE_VERSION="$(printf '%s\n' "$output" | sed -n 's/^mainVersion=//p' | head -n1)"
  CANDIDATE_STATE="$(printf '%s\n' "$output" | sed -n 's/^state=//p' | head -n1)"
  case "$CANDIDATE_STATE" in
    candidate_latest|candidate_superseded) return 0 ;;
  esac
  guard_error "candidate freshness returned no usable state"
  return 1
}

# classify_prod <path_to_prod_version.json> <version_code> <version_name> <apk_name> <min_supported> [bridge_version] [source_sha]
# Sets PROD_STATE:
#   prod_older            prod latestVersionCode < new    -> proceed to publish
#   prod_equal_ok         prod latest == new AND full metadata coherent -> already published (safe success)
#   prod_equal_conflict   prod latest == new AND metadata incoherent     -> fail
#   prod_newer            prod latestVersionCode > new    -> rollback -> fail
# Also sets PROD_PUBLISHED_SHA to the sha256 recorded in production version.json
# (used later to verify the already-published APK still matches).
classify_prod() {
  local json="$1" code="$2" name="$3" apk="$4" min="$5" expected_bridge="${6:-}" expected_source="${7:-}"
  local latest latest_name apk_url sha min_pub schema published_bridge published_source
  PROD_STATE=""
  PROD_PUBLISHED_SHA=""
  latest="$(jq -r '.latestVersionCode // empty' "$json" 2>/dev/null)" \
    || { echo "::error::Cannot parse production version.json" >&2; return 1; }
  if [ -z "$latest" ]; then
    echo "::error::Production version.json is missing latestVersionCode" >&2
    return 1
  fi
  if [ "$latest" -gt "$code" ]; then
    PROD_STATE="prod_newer"; return 0
  fi
  if [ "$latest" -lt "$code" ]; then
    PROD_STATE="prod_older"; return 0
  fi
  # latest == new: verify full metadata coherence before declaring "already published".
  latest_name="$(jq -r '.latestVersionName // empty' "$json" 2>/dev/null)"
  apk_url="$(jq -r '.apkUrl // empty' "$json" 2>/dev/null)"
  sha="$(jq -r '.sha256 // empty' "$json" 2>/dev/null)"
  PROD_PUBLISHED_SHA="$sha"
  min_pub="$(jq -r '.minSupportedVersionCode // empty' "$json" 2>/dev/null)"
  schema="$(jq -r '.schemaVersion // empty' "$json" 2>/dev/null)"
  published_bridge="$(jq -r '.nativeBridgeVersion // empty' "$json" 2>/dev/null)"
  published_source="$(jq -r '.sourceSha // empty' "$json" 2>/dev/null)"
  local expected_url="https://wotbtools.com/download/android/$apk"
  if [ "$latest_name" = "$name" ] \
     && [ "$apk_url" = "$expected_url" ] \
     && [ -n "$sha" ] \
     && [ "$min_pub" = "$min" ] \
     && [ "$schema" = "1" ] \
     && { [ -z "$expected_bridge" ] || [ "$published_bridge" = "$expected_bridge" ]; } \
     && { [ -z "$expected_source" ] || [ "$published_source" = "$expected_source" ]; }; then
    PROD_STATE="prod_equal_ok"
  else
    PROD_STATE="prod_equal_conflict"
  fi
  return 0
}

# guard_release_notes <tag_target> <note_path> <manifest_json>
# The already-published no-op path must prove production carries the exact notes
# recorded at the immutable tag. A schema-coherent manifest with missing, empty
# or stale releaseNotes would otherwise pass preflight and leave the download
# page without update notes.
guard_release_notes() {
  local target="$1" note_path="$2" manifest="$3" notes guard_dir
  guard_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  git cat-file -e "$target:$note_path" 2>/dev/null \
    || { guard_error "Immutable tag target $target has no release record $note_path."; return 1; }
  notes="$(git show "$target:$note_path" | python3 "$guard_dir/release_notes.py" -)" \
    || { guard_error "Release record $note_path at $target has no publishable「## 更新内容」section"; return 1; }
  # Compare inside jq: command substitution strips trailing newlines, so reading
  # production releaseNotes into a shell variable could hide a byte-level mismatch.
  jq -e '(.releaseNotes | type) == "string"' "$manifest" >/dev/null 2>&1 \
    || { guard_error "Production version.json has no string releaseNotes; refusing to report already-published."; return 1; }
  jq -e '(.releaseNotes | length) > 0' "$manifest" >/dev/null 2>&1 \
    || { guard_error "Production version.json releaseNotes is empty; refusing to report already-published."; return 1; }
  jq -e --arg notes "$notes" '.releaseNotes == $notes' "$manifest" >/dev/null 2>&1 \
    || { guard_error "Production releaseNotes differ from the「## 更新内容」section at $target; refusing to report already-published."; return 1; }
}

# classify_prod_apk <prod_apk_sha> <build_sha>
# Sets APK_STATE:
#   apk_absent      no production APK            -> upload
#   apk_equal       prod APK SHA == build SHA    -> skip upload (resume)
#   apk_conflict    prod APK exists w/ diff SHA  -> immutable conflict -> fail
classify_prod_apk() {
  local prod_sha="$1" build_sha="$2"
  APK_STATE=""
  if [ -z "$prod_sha" ]; then
    APK_STATE="apk_absent"; return 0
  fi
  if [ "$prod_sha" = "$build_sha" ]; then
    APK_STATE="apk_equal"; return 0
  fi
  APK_STATE="apk_conflict"
  echo "::error::Production APK exists but SHA-256 differs from this build; immutable release conflict." >&2
  return 0
}

# classify_tag <refs_text> <tag_name> <target_commit>
# refs_text is the output of `git ls-remote --tags origin refs/tags/<tag>`,
# i.e. lines "<sha>\trefs/tags/<tag>" (plus an optional "<peeled>\trefs/tags/<tag>^{}").
# For an annotated tag the ^{} line carries the resolved COMMIT SHA; the plain
# "<sha>\trefs/tags/<tag>" line is the tag OBJECT SHA, which we must not compare.
# Sets TAG_STATE:
#   tag_absent      tag does not exist                        -> create
#   tag_equal       tag exists and points to the target commit -> resume
#   tag_conflict    tag exists but points elsewhere            -> fail (never repoint)
classify_tag() {
  local refs="$1" tag="$2" target="$3"
  local want="refs/tags/$tag"
  local sha
  TAG_STATE=""
  # Prefer the peeled ^{} COMMIT SHA (annotated tag); fall back to the tag ref
  # SHA for a lightweight tag (which points directly at a commit).
  sha="$(printf '%s\n' "$refs" | awk -F'\t' -v want="$want" '
    $2 == want       { obj = $1 }
    $2 == want "^{}" { peeled = $1 }
    END              { if (peeled != "") print peeled; else print obj }
  ')"
  if [ -z "$sha" ]; then
    TAG_STATE="tag_absent"; return 0
  fi
  if [ "$sha" = "$target" ]; then
    TAG_STATE="tag_equal"; return 0
  fi
  TAG_STATE="tag_conflict"
  echo "::error::Release tag $tag already exists but points to commit $sha (expected $target); refusing to repoint." >&2
  return 0
}
