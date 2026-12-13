#!/usr/bin/env bash
# Freeze the attempt and process each candidate within its complete-path budget.
# The resolver accepts only complete per-candidate distribution results.
set -euo pipefail
python3 scripts/android-release/stage_delta.py
