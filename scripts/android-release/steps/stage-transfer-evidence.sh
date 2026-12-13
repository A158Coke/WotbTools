#!/usr/bin/env bash
# Transfer mandatory staging evidence as its own isolated task.
# GitHub records each replica's raw outcome.
set -euo pipefail
python3 scripts/android-release/stage_delta.py "${STAGING_REPLICA:?}"
