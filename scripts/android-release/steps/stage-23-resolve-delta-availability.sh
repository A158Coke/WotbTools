#!/usr/bin/env bash
# Finalize only complete distribution results.
# Preserve all original patches for immutable retries.
set -euo pipefail
python3 scripts/android-release/stage_delta.py resolve
