#!/usr/bin/env bash
# Extracted from .github/workflows/android-release.yml (stage step 17: Verify APK signature and signing certificate fingerprint).
# Behavior is preserved; edit this script, not the workflow YAML.
set -euo pipefail
APK="android/app/build/outputs/apk/release/app-release.apk"
test -f "$APK" || { echo "::error::APK not found" >&2; exit 1; }
test -s "$APK" || { echo "::error::APK is empty" >&2; exit 1; }

APKSIGNER="$(find "$ANDROID_HOME/build-tools" -name apksigner | sort -V | tail -n 1)"
"$APKSIGNER" verify --verbose --print-certs "$APK"

CERT_FP="$(python3 scripts/android-release/apk_signer.py "$APKSIGNER" "$APK" | tr 'a-f' 'A-F')"
EXPECTED_FP="$(printf '%s' "$ANDROID_SIGNING_CERT_SHA256" | tr -d ':' | tr 'a-f' 'A-F')"

if [ -z "$EXPECTED_FP" ]; then
  echo "::error::ANDROID_SIGNING_CERT_SHA256 is not configured. Extract the fingerprint from the known production signing certificate and configure it as a GitHub Actions Variable." >&2
  exit 1
fi
if [ -z "$CERT_FP" ]; then
  echo "::error::Could not extract signing certificate SHA-256 fingerprint from APK." >&2
  exit 1
fi
if [ "$CERT_FP" != "$EXPECTED_FP" ]; then
  echo "::error::Android signing certificate mismatch: expected $ANDROID_SIGNING_CERT_SHA256, got $CERT_FP" >&2
  exit 1
fi
source scripts/android-release/delta-observe.sh
delta_diag identity --cert-sha "$CERT_FP"
echo "Signing certificate SHA-256 verified (public fingerprint)."
