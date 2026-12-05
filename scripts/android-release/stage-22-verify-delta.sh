#!/usr/bin/env bash
# Run inside the per-patch Stage budget and scratch directory.
set -euo pipefail
if [[ -n ${DELTA_DIAGNOSTICS:-} ]]; then
  source scripts/android-release/delta-observe.sh
  delta_diag record delta_public started
  trap 'delta_diag_exit delta_public "$?"' EXIT
fi
PATCH_NAME="$STEP_DELTA_PATCHNAME"
bash deploy/assets/verify-android-download.sh --replica stable "$PATCH_NAME" \
  "${STEP_DELTA_PATCHSIZE:?}" "${STEP_DELTA_PATCHSHA:?}"
