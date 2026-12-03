"""Regression coverage for internal observations and the unchanged release policy."""
from argparse import Namespace
from contextlib import redirect_stderr
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

import apk_signer
import delta_artifact as artifact
import delta_diagnostics as diag


class DeltaDiagnosticsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.sidecar = self.root / "report.json"
        env = patch.dict(os.environ, {"DELTA_DIAGNOSTICS": str(self.sidecar), "DELTA_PHASE": "stage"})
        env.start()
        self.addCleanup(env.stop)
        self.patch = b"\xd6\xc3\xc4\0\0" + bytes(5)
        self.target = self.root / "target.apk"
        self.target.write_bytes(bytes(100))
        base = self.root / "base.apk"
        base.write_bytes(b"base")
        manifest = self.root / "manifest.json"
        manifest.write_text(json.dumps({"latestVersionCode": 4000000, "sha256": artifact.digest(base)}))
        self.args = Namespace(target=str(self.target), target_sha=artifact.digest(self.target), target_code=4000001,
                              base_manifest=str(manifest), base_file=str(base), output_dir=temp.name,
                              output=str(self.root / "metadata.json"), xdelta="test-xdelta", measurements={})
        diag.update(lambda r: diag.record(r, "stage", "started"))

    def report(self):
        return json.loads(self.sidecar.read_bytes())

    def build(self, fault=None):
        def command(cmd, check, timeout):
            self.assertTrue(check)
            self.assertGreater(timeout, 0)
            encode = "-e" in cmd
            operation = "encode" if encode else "decode"
            if fault == operation + "_missing_output":
                return
            if fault == operation + "_failed":
                raise subprocess.CalledProcessError(7, cmd)
            if fault == operation + "_timeout":
                raise subprocess.TimeoutExpired(cmd, timeout)
            data = self.patch if encode else self.target.read_bytes()
            if fault == "reconstruction_mismatch" and not encode:
                data = bytes([1]) * len(data)
            Path(cmd[-1]).write_bytes(data)
        with patch.object(artifact.subprocess, "run", command):
            artifact.build(self.args)

    def test_exact_boundary_and_rejected_byte_remain_measured(self):
        self.build()
        self.assertEqual(json.loads(Path(self.args.output).read_text())["patches"][0]["size"], 10)
        self.assertTrue(self.args.measurements["reconstructionVerified"])
        self.patch += b"x"
        self.build()
        self.assertEqual(json.loads(Path(self.args.output).read_text())["patches"], [])
        observed = self.report()["candidate"]
        self.assertEqual((observed["reason"], observed["patchBytes"]), ("patch_too_large", 11))
        self.assertEqual(observed["patchSha256"], hashlib.sha256(self.patch).hexdigest())
        self.assertIsNone(observed["decodeMs"])
        self.assertEqual(observed["decodeStatus"], "not_run")

    def test_encoder_decoder_and_reconstruction_failures(self):
        for reason in ("encode_failed", "encode_timeout", "decode_failed", "decode_timeout",
                       "reconstruction_mismatch", "unsupported_header"):
            with self.subTest(reason=reason):
                if reason == "unsupported_header":
                    self.patch = b"\xd6\xc3\xc4\0\x04"
                with self.assertRaises(ValueError):
                    self.build(reason)
                self.assertEqual(self.report()["candidate"]["reason"], reason)
                self.assertFalse(Path(self.args.output).exists())
                self.assertFalse(list(self.root.glob("android-delta-*")))
                self.assertFalse(list(self.root.glob("*.vcdiff")))

    def test_successful_process_without_output_records_failed_operation(self):
        for operation in ("encode", "decode"):
            with self.subTest(operation=operation):
                with self.assertRaisesRegex(ValueError, operation + "_failed"):
                    self.build(operation + "_missing_output")
                self.assertEqual(self.report()["candidate"]["reason"], operation + "_failed")
                self.assertFalse(Path(self.args.output).exists())

    def test_apksigner_identity_requires_a_successful_verification_and_one_signer(self):
        sha = "a" * 64
        legacy = f"Signer #1 certificate SHA-256 digest: {sha}"
        modern = f"V2 Signer: certificate SHA-256 digest: {sha.upper()}"
        self.assertEqual(apk_signer.signer_fingerprint(legacy), sha)
        self.assertEqual(apk_signer.signer_fingerprint(modern), sha)
        self.assertEqual(apk_signer.signer_fingerprint(modern + "\n" + modern.replace("V2", "V3")), sha)
        for invalid in ("", modern.replace("certificate", "public key"), legacy + "\n" + legacy.replace("#1", "#2"),
                        modern + "\n" + modern.replace(sha.upper(), "b" * 64), modern + "suffix"):
            with self.assertRaises(ValueError):
                apk_signer.signer_fingerprint(invalid)
        with patch.object(apk_signer.subprocess, "run", side_effect=subprocess.CalledProcessError(1, "tool", modern)):
            with self.assertRaises(subprocess.CalledProcessError):
                apk_signer.check_signature("tool", "unsigned.apk")

    def test_expired_cumulative_deadline_does_not_launch_encoder(self):
        self.args.deadline = time.monotonic() - 1
        with patch.object(artifact.subprocess, "run", side_effect=AssertionError("started after deadline")):
            with self.assertRaisesRegex(ValueError, "encode_timeout"):
                artifact.build(self.args)
        self.assertIsNone(self.report()["candidate"]["decodeMs"])

    def test_snapshot_is_whitelisted_and_not_the_immutable_base(self):
        snap = self.root / "snapshot"
        secret = "https://files.invalid/?credential=fixture"
        snap.write_text(json.dumps({"latestVersionCode": 4500000, "sha256": "a"*64, "injected": secret}))
        diag.update(lambda r: diag.observe_snapshot(r, snap))
        self.assertNotIn(secret, self.sidecar.read_text())
        self.assertIsNone(self.report()["effectivePatchBase"])
        self.assertEqual(self.report()["preflightSnapshot"]["rawSha256"], artifact.digest(snap))
        self.build()
        diag.update(lambda r: diag.set_base(r, Namespace(source="immutable_patch_reuse", evidence=self.args.output)))
        self.assertEqual(self.report()["effectivePatchBase"]["versionCode"], 4000000)
        self.assertFalse(self.report()["effectivePatchBase"]["generationSnapshotKnown"])

    def test_all_replica_outcomes_and_candidate_survive_full_only(self):
        self.build()
        final = self.root / "final"
        final.write_text('{"patches":[]}')
        for failed in diag.REPLICAS:
            for outcome in ("failure", "skipped"):
                report = self.report()
                for name in diag.REPLICAS:
                    diag.record(report, name, outcome if name == failed else "success")
                diag.finish(report, "staged_full_only", "offload_unavailable", final)
                self.assertEqual(report["steps"][failed]["outcome"], outcome)
                self.assertEqual(report["result"]["patches"], [])
                self.assertEqual(report["candidate"]["patchBytes"], 10)
                self.assertFalse(report["result"]["productionReadbackVerified"])

    def test_terminal_refresh_preserves_duration_and_cancelled_is_incomplete(self):
        report = self.report()
        diag.record(report, "delta_public", "started")
        diag.record(report, "delta_public", "success")
        finished = report["steps"]["delta_public"].copy()
        self.assertIsNotNone(finished["durationMs"])
        diag.record(report, "delta_public", "success")
        self.assertEqual(report["steps"]["delta_public"], finished)
        diag.record(report, "prepare", "cancelled", "interrupted_unknown", 137)
        diag.finish(report, "staged_full_only", None)
        self.assertEqual(report["result"]["completeness"], "incomplete")
        self.assertEqual(report["result"]["reason"], "interrupted_unknown")

    def test_missing_and_interrupted_checkpoints_remain_incomplete(self):
        self.sidecar.unlink()
        diag.update(lambda r: diag.finish(r, "failed", "mandatory_gate_failed"))
        self.assertEqual(self.report()["result"]["completeness"], "incomplete")
        diag.update(lambda r: diag.record(r, "stage", "started"))
        diag.update(lambda r: diag.record(r, "base_fetch", "started"))
        diag.update(lambda r: diag.finish(r, "staged_full_only", None))
        self.assertEqual(self.report()["result"]["reason"], "interrupted_unknown")
        self.assertEqual(self.report()["result"]["failedStep"], "base_fetch")
        self.assertIsNone(self.report()["candidate"])

    def test_unwritable_diagnostics_do_not_change_artifact_or_log_payload(self):
        os.environ["DELTA_DIAGNOSTICS"] = str(self.root / "absent-parent" / "private-token")
        with redirect_stderr(io.StringIO()) as warnings:
            self.build()
        self.assertIn("diagnostics checkpoint unavailable", warnings.getvalue())
        self.assertNotIn("private-token", warnings.getvalue())
        self.assertTrue(json.loads(Path(self.args.output).read_text())["patches"])


if __name__ == "__main__":
    unittest.main()
