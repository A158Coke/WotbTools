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
if [[ -n ${DELTA_RESULTS:-} ]]; then delta_diag replicas "$DELTA_RESULTS"; fi
if [[ ${STEP_PREFLIGHT_RELEASEACTION_OR_NA:-} == already-published ]]; then
  delta_diag finish already_published already_published --evidence "$RUNNER_TEMP/prod-version.json"
elif [[ ${READBACK_OUTCOME:-} == success ]]; then
  evidence="$RUNNER_TEMP/prod-staging-verify.json"
  if jq -e '(.patches // []) | length > 0' "$evidence" >/dev/null; then state=staged_delta; else state=staged_full_only; fi
  delta_diag finish "$state" --evidence "$evidence"
elif [[ ${JOB_STATUS:-} == cancelled ]]; then
  delta_diag finish incomplete interrupted_unknown --incomplete
elif [[ ${BUDGET_OUTCOME:-} == failure || ${READBACK_OUTCOME:-} == failure || ${RESOLVE_OUTCOME:-} == failure ]]; then
  delta_diag finish failed
elif [[ ${STAGING_WRITE_OUTCOME:-} == failure ]]; then
  delta_diag record staging_write failure --reason staging_write_failed
  delta_diag finish failed
else
  delta_diag finish failed mandatory_gate_failed
fi
delta_diag summary >> "$GITHUB_STEP_SUMMARY"
