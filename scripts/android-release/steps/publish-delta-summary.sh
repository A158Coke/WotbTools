#!/usr/bin/env bash
# Read CI outcomes and the manifest already verified by the release gates.
# This step only writes the diagnostic report and the Actions summary.
set -euo pipefail
diag() { python3 scripts/android-release/delta_diagnostics.py "$@"; }
state=incomplete
reason=not_reached
evidence=()
incomplete=()
record_outcome() {
  local step=$1 outcome=$2 failure=$3
  case "$outcome" in
    success|skipped) diag record "$step" "$outcome" ;;
    failure)
      diag record "$step" failure --reason "$failure"
      if [[ $state != failed ]]; then
        state=failed; reason=$failure; diag job-failure "$step" "$failure"
      fi ;;
    cancelled)
      diag record "$step" cancelled --reason interrupted_unknown
      diag job-failure "$step" interrupted_unknown
      incomplete=(--incomplete)
      if [[ $state != failed ]]; then reason=interrupted_unknown; fi ;;
  esac
}
record_outcome publish_resolve "$RESOLVE" staged_identity_failed
record_outcome publish_preflight "$PREFLIGHT" publish_preflight_failed
record_outcome publish_keycloak "${KEYCLOAK:-skipped}" mandatory_gate_failed
record_outcome publish_readiness "${READINESS:-skipped}" mandatory_gate_failed
record_outcome publish_distribution "$DISTRIBUTION" public_verify_failed
record_outcome publish_prepare_manifest "$PREPARE_MANIFEST" manifest_write_failed
record_outcome publish_tx1 "$TX1" manifest_write_failed
record_outcome publish_tx2 "$TX2" manifest_write_failed
record_outcome publish_readback "$READBACK" manifest_readback_failed

verified=
if [[ $READBACK == success && $ACTION == publish ]]; then
  verified="$RUNNER_TEMP/prod-version-verify.json"
elif [[ $PREFLIGHT == success && $ACTION == already-published ]]; then
  verified="$RUNNER_TEMP/prod-version.json"
fi
if [[ -n $verified && $state != failed ]]; then
  # The no-op guard and the readback guard both compared identity and patch metadata.
  if count=$(jq -er '(.patches // []) | length' "$verified"); then
    state=published_full_only
    if [[ $ACTION == already-published ]]; then state=already_published
    elif (( count > 0 )); then state=published_delta; fi
    reason=$state
    evidence=(--evidence "$verified" --production-verified)
  else
    state=incomplete; reason=interrupted_unknown; incomplete=(--incomplete)
  fi
elif [[ $state != failed ]]; then
  case "$JOB_STATUS" in
    failure) state=failed; reason=mandatory_gate_failed; diag record publish_guard failure --reason "$reason"; diag job-failure publish_guard "$reason" ;;
    cancelled) reason=interrupted_unknown; incomplete=(--incomplete) ;;
    *) incomplete=(--incomplete) ;;
  esac
fi
diag finish "$state" "$reason" "${evidence[@]}" "${incomplete[@]}"
diag summary >> "$GITHUB_STEP_SUMMARY"
