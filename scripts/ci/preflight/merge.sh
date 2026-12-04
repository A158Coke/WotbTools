#!/usr/bin/env bash
set -euo pipefail
merge_tree="$(git merge-tree --write-tree "$BASE_SHA" "$HEAD_SHA")" || {
  printf '%s\n' "$merge_tree"
  echo "base and candidate do not merge cleanly" >&2
  exit 1
}
merge_sha="$(git -c user.name=zero-debt-gate -c user.email=zero-debt-gate@users.noreply.github.com commit-tree "$merge_tree" -p "$BASE_SHA" -p "$HEAD_SHA" -m "zero-debt merge candidate")"
echo "merge_sha=$merge_sha" >> "$GITHUB_OUTPUT"
