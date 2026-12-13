#!/usr/bin/env bash
set -euo pipefail
case "$DELTA_PHASE" in stage|publish) ;; *) exit 1 ;; esac
export DELTA_DIAGNOSTICS="$RUNNER_TEMP/android-delta-diagnostics/$DELTA_PHASE-report.json"
mkdir -p -- "$RUNNER_TEMP/android-delta-diagnostics"
export DELTA_POLICY_SHA
DELTA_POLICY_SHA=$(git rev-parse HEAD)
printf 'DELTA_PHASE=%s\nDELTA_DIAGNOSTICS=%s\nDELTA_POLICY_SHA=%s\n' \
  "$DELTA_PHASE" "$DELTA_DIAGNOSTICS" "$DELTA_POLICY_SHA" >> "$GITHUB_ENV"
python3 scripts/android-release/delta_diagnostics.py record "$DELTA_PHASE" started
