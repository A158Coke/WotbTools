#!/usr/bin/env bash
# Android backfill job entry point.
# Dispatch inputs enter through environment variables.
set -euo pipefail
args=(run "${REQUESTED_VERSION:?}" "${BASELINE_VERSION:?}")
if [[ "$APPLY_BACKFILL" == true ]]; then args+=(--apply); fi
python3 scripts/android-release/delta_backfill.py "${args[@]}"
