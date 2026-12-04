#!/usr/bin/env bash
set -euo pipefail
test -z "$(git ls-tree --name-only "$MERGE_SHA" -- scripts/ci/source-line-allowlist.txt)"
test -z "$(git ls-tree --name-only "$HEAD_SHA" -- scripts/ci/source-line-allowlist.txt)"
