#!/usr/bin/env bash
# Extracted from .github/workflows/android-release.yml (stage step 46: Write release summary).
# Behavior is preserved; edit this script, not the workflow YAML.
{
  echo "# Android Release (stage) $STEP_VERSION_VERSIONNAME"
  echo ""
  echo "Status: $JOB_STATUS"
  echo "Stage Action: $STEP_PREFLIGHT_RELEASEACTION_OR_NA"
  echo ""
  echo "Version Name: $STEP_VERSION_VERSIONNAME"
  echo "Version Code: $STEP_VERSION_VERSIONCODE"
  echo "Native Bridge: $STEP_VERSION_NATIVEBRIDGEVERSION"
  echo "Tag: $STEP_VERSION_TAGNAME"
  echo "Source Commit: $STEP_VERSION_COMMIT"
  echo "APK: $STEP_ARTIFACT_APKNAME"
  echo "APK SHA-256: $STEP_ARTIFACT_SHA256"
  echo "Staging evidence: $STEP_STAGING_STAGINGNAME"
  echo "Signing Certificate SHA-256: $ANDROID_SIGNING_CERT_SHA256"
  echo ""
  echo "Local-first bundle files: $STEP_BUNDLE_BUNDLEFILES"
  echo "Agent WASM: $STEP_BUNDLE_AGENTWASMRELEASE @ $STEP_BUNDLE_AGENTWASMCOMMIT"
  echo "Bundle manifest SHA-256: $STEP_BUNDLE_BUNDLEMANIFESTSHA256"
  echo ""
  echo "production version.json is NOT modified by this job."
} >> "$GITHUB_STEP_SUMMARY"

source scripts/android-release/delta-observe.sh
staging_failure() {
  local step=$1 outcome=$2 reason=$3
  case "$outcome" in
    failure)
      delta_diag record "$step" failure --reason "$reason"
      delta_diag job-failure "$step" "$reason"
      return 0 ;;
    cancelled)
      delta_diag record "$step" cancelled --reason interrupted_unknown
      delta_diag job-failure "$step" interrupted_unknown
      return 0 ;;
    *) return 1 ;;
  esac
}
if staging_failure tx_config "${CONFIG_OUTCOME:-}" tx_host_key_missing ||
   staging_failure budget "${BUDGET_OUTCOME:-}" staging_identity_failed ||
   staging_failure prepare "${DELTA_OUTCOME:-}" prepare_failed ||
   staging_failure distribution "${RESOLVE_OUTCOME:-}" immutable_unavailable ||
   staging_failure staging_write "${STAGING_WRITE_OUTCOME:-}" staging_write_failed ||
   staging_failure staging_tx1 "${TX1_OUTCOME:-}" staging_transfer_failed ||
   staging_failure staging_tx2 "${TX2_OUTCOME:-}" staging_transfer_failed ||
   staging_failure staging_readback "${READBACK_OUTCOME:-}" staging_readback_failed ||
   staging_failure staging_handoff "${HANDOFF_OUTCOME:-}" handoff_failed; then
  if [[ $JOB_STATUS == cancelled ]]; then
    delta_diag finish incomplete interrupted_unknown --incomplete
  else
    delta_diag finish failed
  fi
elif [[ ${STEP_PREFLIGHT_RELEASEACTION_OR_NA:-} == already-published && $JOB_STATUS == success ]]; then
  delta_diag finish already_published already_published --evidence "$RUNNER_TEMP/prod-version.json"
elif [[ ${READBACK_OUTCOME:-} == success && $JOB_STATUS == success ]]; then
  evidence="$RUNNER_TEMP/prod-staging-verify.json"
  if jq -e '(.patches // []) | length > 0' "$evidence" >/dev/null; then state=staged_delta; else state=staged_full_only; fi
  delta_diag finish "$state" "$state" --evidence "$evidence"
elif [[ ${JOB_STATUS:-} == cancelled ]]; then
  delta_diag finish incomplete interrupted_unknown --incomplete
else
  delta_diag job-failure stage mandatory_gate_failed
  delta_diag finish failed mandatory_gate_failed
fi
delta_diag summary >> "$GITHUB_STEP_SUMMARY"
