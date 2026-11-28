#!/usr/bin/env bash
# The idempotent already-published path must verify production releaseNotes
# against the immutable tag, not just schema/APK metadata.
set -euo pipefail
source "$ROOT/scripts/android-release/test-release-common.sh"
. "$GUARDS"

if ! command -v git >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
  echo "git/jq/python3 unavailable; release-notes guard cases are CI-only"
  exit 0
fi

grep -q 'guard_release_notes "$TAG_TARGET"' "$ROOT/scripts/android-release/steps/publish-06-preflight.sh" \
  || fail "preflight must call guard_release_notes on the already-published path"
grep -q 'guard_release_notes "$COMMIT_SHA"' "$ROOT/scripts/android-release/steps/stage-04-preflight.sh" \
  || fail "stage preflight must call guard_release_notes on the equal-version path"

REPO="$TMP/release-notes-guard"
git init -q "$REPO"
git -C "$REPO" config user.email release-tests@example.com
git -C "$REPO" config user.name release-tests
mkdir -p "$REPO/docs/android/releases"
printf '# Android 9.9.9\n\n- versionName：9.9.9\n- versionCode：9099009\n\n## 更新内容\n\n- 修复回放列表的排序问题\n' \
  > "$REPO/docs/android/releases/9.9.9.md"
git -C "$REPO" add .
git -C "$REPO" commit -qm base
git -C "$REPO" tag android-v9.9.9
TARGET="$(git -C "$REPO" rev-parse HEAD)"
NOTE="docs/android/releases/9.9.9.md"
NOTES="$(python3 "$ROOT/scripts/android-release/release_notes.py" "$REPO/$NOTE")"
[ -n "$NOTES" ] || fail "fixture 9.9.9 note must parse to non-empty notes"

jq -n --arg notes "$NOTES" '{releaseNotes: $notes}' > "$TMP/manifest-ok.json"
( cd "$REPO" && guard_release_notes "$TARGET" "$NOTE" "$TMP/manifest-ok.json" ) \
  || fail "matching releaseNotes must allow already-published"

jq 'del(.releaseNotes)' "$TMP/manifest-ok.json" > "$TMP/manifest-missing.json"
if ( cd "$REPO" && guard_release_notes "$TARGET" "$NOTE" "$TMP/manifest-missing.json" ); then
  fail "missing releaseNotes must fail closed"
fi
jq '.releaseNotes = ""' "$TMP/manifest-ok.json" > "$TMP/manifest-empty.json"
if ( cd "$REPO" && guard_release_notes "$TARGET" "$NOTE" "$TMP/manifest-empty.json" ); then
  fail "empty releaseNotes must fail closed"
fi
jq '.releaseNotes = "旧内容"' "$TMP/manifest-ok.json" > "$TMP/manifest-stale.json"
if ( cd "$REPO" && guard_release_notes "$TARGET" "$NOTE" "$TMP/manifest-stale.json" ); then
  fail "stale releaseNotes must fail closed"
fi
jq -n --arg notes "$NOTES" '{releaseNotes: ($notes + "\n")}' > "$TMP/manifest-trailing-newline.json"
if ( cd "$REPO" && guard_release_notes "$TARGET" "$NOTE" "$TMP/manifest-trailing-newline.json" ); then
  fail "a trailing newline in releaseNotes must fail closed"
fi
jq -n --arg notes "$NOTES" '{releaseNotes: ("\n" + $notes)}' > "$TMP/manifest-leading-newline.json"
if ( cd "$REPO" && guard_release_notes "$TARGET" "$NOTE" "$TMP/manifest-leading-newline.json" ); then
  fail "a leading newline in releaseNotes must fail closed"
fi
jq -n --arg notes "$NOTES" '{releaseNotes: ($notes + "x")}' > "$TMP/manifest-extra-char.json"
if ( cd "$REPO" && guard_release_notes "$TARGET" "$NOTE" "$TMP/manifest-extra-char.json" ); then
  fail "an extra character in releaseNotes must fail closed"
fi
if ( cd "$REPO" && guard_release_notes "$TARGET" docs/android/releases/9.9.8.md "$TMP/manifest-ok.json" ); then
  fail "missing release record at the tag must fail closed"
fi
if ( cd "$REPO" && guard_release_notes deadbeef "$NOTE" "$TMP/manifest-ok.json" ); then
  fail "unknown tag target must fail closed"
fi

printf '# Android 9.9.7\n\n- versionName：9.9.7\n' > "$REPO/docs/android/releases/9.9.7.md"
git -C "$REPO" add .
git -C "$REPO" commit -qm no-section
git -C "$REPO" tag android-v9.9.7
NO_SECTION_TARGET="$(git -C "$REPO" rev-parse HEAD)"
if ( cd "$REPO" && guard_release_notes "$NO_SECTION_TARGET" docs/android/releases/9.9.7.md "$TMP/manifest-ok.json" ); then
  fail "release record without「## 更新内容」must fail closed"
fi

echo "releaseNotes guard: PASS (match allows no-op; missing/empty/stale/newline/extra-char/absent-section fail closed)"
