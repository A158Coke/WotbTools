"""Exercise the real Stage shell with isolated manifest, APK, signer and network fixtures."""
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest

from delta_artifact import TOOL_ARCHIVE_SHA256

SCRIPTS = Path(__file__).resolve().parent


@unittest.skipUnless(os.name == "posix" and shutil.which("jq"), "requires the Linux release shell and jq")
class PrepareTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)
        self.bin = self.work / "bin"
        self.bin.mkdir()
        self.runner = self.work / "runner"
        self.runner.mkdir()
        self.target = self.work / "android/app/build/outputs/apk/release/app-release.apk"
        self.target.parent.mkdir(parents=True)
        self.target.write_bytes(b"target" * 1000)
        self.sha = hashlib.sha256(self.target.read_bytes()).hexdigest()
        self.source = self.work / "base.apk"
        self.source.write_bytes(b"base" * 1000)
        base_sha = hashlib.sha256(self.source.read_bytes()).hexdigest()
        self.code = 4000000
        self.manifest = {"latestVersionCode": self.code, "sha256": base_sha,
                         "apkUrl": "https://wotbtools.com/download/android/wotbtools-android-v4.0.0.apk"}
        (self.runner / "prod-version.json").write_text(json.dumps(self.manifest))
        self.staging = self.work / "base-staging"
        self.staging.write_text(json.dumps({"versionCode": self.code, "sha256": base_sha}))
        self.tools = self.work / "sdk/build-tools/37.0.0"
        self.tools.mkdir(parents=True)
        (self.work / "release-staging").mkdir()
        self.report = self.runner / "diag"
        self.meta = self.runner / "delta-metadata.json"
        self.env = dict(os.environ, RUNNER_TEMP=str(self.runner), GITHUB_OUTPUT=str(self.runner / "output"),
                        PATH=str(self.bin) + os.pathsep + os.environ["PATH"], FIXTURE=str(self.work),
                        EXISTING_EVIDENCE="404", STEP_ARTIFACT_SHA256=self.sha, STEP_VERSION_VERSIONCODE="4000001",
                        DELTA_DIAGNOSTICS=str(self.report), DELTA_PHASE="stage", ANDROID_HOME=str(self.work / "sdk"))
        self.script(self.tools / "aapt", """case "$CASE" in
  base_package_mismatch) pkg=other ;;
  *) pkg=com.wotbtools.app ;;
esac
code=4000000
[[ "$CASE" != base_version_mismatch ]] || code=4001000
echo "package: name='$pkg' versionCode='$code' versionName='4.0.0' platformBuildVersionName='17'" """)
        self.script(self.tools / "apksigner", """cert=$(printf 'a%.0s' {1..64})
if [[ "$3" == *delta-base.apk ]]; then
  [[ "$CASE" != base_signature_invalid ]] || exit 1
  [[ "$CASE" != base_certificate_mismatch ]] || cert=$(printf 'b%.0s' {1..64})
else
  [[ "$CASE" != target_identity_failed ]] || exit 1
fi
if [[ "$CASE" == legacy ]]; then echo "Signer #1 certificate SHA-256 digest: $cert"
else echo "V2 Signer: certificate SHA-256 digest: $cert"; fi""")
        self.script(self.bin / "curl", """out=''
while (( $# )); do
  case "$1" in -o) out="$2"; shift 2 ;; *) url="$1"; shift ;; esac
done
case "$url" in
  *.staging.json) [[ "$CASE" != base_staging_fetch_failed ]] && cp "$FIXTURE/base-staging" "$out" ;;
  *.apk) [[ "$CASE" != base_fetch_failed ]] && cp "$FIXTURE/base.apk" "$out" ;;
  *.tar.gz) [[ "$CASE" != tool_fetch_failed ]] && cp "$FIXTURE/tool.tar.gz" "$out" ;;
  *) exit 1 ;;
esac""")
        with tarfile.open(self.work / "tool.tar.gz", "w:gz") as archive:
            command = (b"#!/bin/bash\nif [[ $1 == -e ]]; then printf '\\xd6\\xc3\\xc4\\x00\\x00' > \"${!#}\"; "
                       b'else cp android/app/build/outputs/apk/release/app-release.apk "${!#}"; fi\n')
            entry = tarfile.TarInfo("xdelta3-3.2.2-linux-x86_64/xdelta3")
            entry.size, entry.mode = len(command), 0o755
            archive.addfile(entry, io.BytesIO(command))
        local = self.work / "scripts/android-release"
        local.mkdir(parents=True)
        for name in ("delta_artifact.py", "delta_diagnostics.py", "apk_signer.py", "delta-observe.sh"):
            shutil.copy(SCRIPTS / name, local / name)
        # Only this disposable fixture trusts the mock encoder archive.
        gen = local / "delta_artifact.py"
        fixture_sha = hashlib.sha256((self.work / "tool.tar.gz").read_bytes()).hexdigest()
        gen.write_text(gen.read_text().replace(TOOL_ARCHIVE_SHA256, fixture_sha))

    def script(self, path, body):
        path.write_text("#!/usr/bin/env bash\nset -eu\n" + body.strip() + "\n")
        path.chmod(0o755)

    def prepare(self, case, fatal=False):
        self.meta.write_text(json.dumps({"apkSizeBytes": self.target.stat().st_size, "patches": []}))
        self.report.unlink(missing_ok=True)
        result = subprocess.run(["bash", str(SCRIPTS / "steps/stage-20-prepare-delta.sh")],
                                cwd=self.work, env=self.env | {"CASE": case}, capture_output=True, text=True)
        self.assertEqual(result.returncode != 0, fatal, (case, result.stderr))
        report = json.loads(self.report.read_text())
        patches = json.loads(self.meta.read_text())["patches"]
        self.assertEqual(bool(patches), case in {"modern", "legacy"})
        return report["result"]["reason"]

    def test_both_build_tools_formats_reach_reconstruction(self):
        for case in ("modern", "legacy"):
            self.assertEqual(self.prepare(case), "candidate_ready")

    def test_optional_identity_and_fetch_failures_preserve_full(self):
        for case in ("base_package_mismatch", "base_version_mismatch", "base_signature_invalid",
                     "base_certificate_mismatch", "base_staging_fetch_failed", "base_fetch_failed", "tool_fetch_failed"):
            with self.subTest(reason=case):
                self.assertEqual(self.prepare(case), case)
        self.staging.write_text(json.dumps({"versionCode": self.code + 1, "sha256": self.manifest["sha256"]}))
        self.assertEqual(self.prepare("bad_staging"), "base_staging_identity_failed")

    def test_unverified_candidate_or_tool_and_base_bytes(self):
        tool = self.work / "tool.tar.gz"
        original = tool.read_bytes()
        tool.write_bytes(b"wrong download")
        self.assertEqual(self.prepare("tool_sha_mismatch"), "tool_sha_mismatch")
        tool.write_bytes(original)
        self.assertEqual(self.prepare("target_identity_failed", fatal=True), "target_identity_failed")
        self.assertTrue((self.runner / "delta-identity-fatal").exists())
        self.source.write_bytes(b"other base")
        self.assertEqual(self.prepare("base_sha_mismatch"), "base_sha_mismatch")


if __name__ == "__main__":
    unittest.main()
