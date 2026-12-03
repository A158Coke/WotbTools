"""Regression coverage for evidence identity, classification and offline ZIP diagnosis."""
import argparse
import hashlib
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import sys
import unittest
from unittest.mock import patch
import zipfile

import delta_artifact as delta
from delta_zip_compare import compare_apks, signing_region
import replay_delta as replay


def real_encoder_test(archive):
    """Opt-in fixed-tool integration; always executes or fails when a path was supplied."""
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        base, target = root / "base", root / "target"
        original = hashlib.shake_256(b"fixed-xdelta-integration").digest(1024 * 1024)
        base.write_bytes(original)
        target.write_bytes(b"new" + original[3:])
        manifest, metadata = root / "base.json", root / "metadata.json"
        manifest.write_text(json.dumps({"latestVersionCode": 4_000_000, "sha256": delta.digest(base)}))
        measured = {}
        with replay.release_encoder(archive, root) as tool:
            delta.build(SimpleNamespace(base_file=str(base), target=str(target), target_code=4_000_001,
                                        target_sha=delta.digest(target), base_manifest=str(manifest),
                                        output_dir=temp, output=str(metadata), xdelta=str(tool), measurements=measured))
        assert measured["reason"] == "candidate_ready" and measured["reconstructionVerified"]
        assert measured["rebuiltSha256"] == delta.digest(target)
        assert json.loads(metadata.read_text())["patches"][0]["size"] == measured["patchBytes"]


class ReplayTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.base = {"versionCode": 4_000_001, "sha256": "a" * 64}
        self.target = {"versionCode": 4_000_002, "sha256": "b" * 64, "sourceSha": "c" * 40, "tag": "android-v4.0.2"}
        self.snapshot = self.write("production.json", {"latestVersionCode": self.base["versionCode"], "sha256": self.base["sha256"]})
        self.record = {
            "schemaVersion": 1,
            "run": {"runId": 10, "attempt": 2, "phase": "stage", "sourceSha": self.target["sourceSha"], "tag": self.target["tag"]},
            "preflightSnapshot": {**self.base, "rawSha256": delta.digest(self.snapshot)},
            "effectivePatchBase": {**self.base, "baseSource": "fresh_preflight", "stagingVerified": True, "generationSnapshotKnown": True},
            "target": self.target, "steps": {"encode": {"outcome": "success"}},
        }
        self.args = SimpleNamespace(production_snapshot=self.snapshot, stage_diagnostics=self.write("stage.json", self.record),
                                    stage_run_id=10, stage_attempt=2)

    def write(self, name, data):
        path = self.directory / name
        path.write_text(json.dumps(data), encoding="utf-8")
        return path

    def test_historical_replay_requires_actual_generation_attempt_and_raw_snapshot(self):
        self.assertEqual(replay.verify_generation(self.args, self.base, self.target), delta.digest(self.snapshot))
        for key, changes in [
            ("run", {"attempt": 3}), ("run", {"tag": "android-v4.0.3"}),
            ("target", {"sha256": "d" * 64}), ("effectivePatchBase", {"baseSource": "immutable_patch_reuse"}),
            ("preflightSnapshot", {"rawSha256": "b" * 64}), ("steps", {"encode": {"outcome": "skipped"}}),
        ]:
            with self.subTest(key=key, changes=changes):
                self.args.stage_diagnostics = self.write("changed.json", {**self.record, key: {**self.record[key], **changes}})
                with self.assertRaisesRegex(replay.ReplayFailure, "generation_evidence_mismatch"):
                    replay.verify_generation(self.args, self.base, self.target)
        self.args.stage_diagnostics = None
        with self.assertRaisesRegex(replay.ReplayFailure, "generation_evidence_missing"):
            replay.verify_generation(self.args, self.base, self.target)

    def test_verify_requires_original_bytes_tag_manifest_and_signer(self):
        apk = self.directory / "original.apk"
        apk.write_bytes(b"original signed file")
        digest = delta.digest(apk)
        name = "wotbtools-android-v4.0.1.apk"
        source = "f" * 40
        record = {"versionName": "4.0.1", "tag": "android-v4.0.1", "sha256": digest,
                  "apkUrl": delta.BASE_URL + name, "apkName": name, "apkSizeBytes": apk.stat().st_size,
                  "sourceSha": source, "versionCode": 4_000_001}
        evidence = self.write("identity.json", record)
        args = SimpleNamespace(repository=self.directory, aapt="aapt", apksigner="apksigner", cert_sha256="b" * 64)
        good_badging = "package: name='com.wotbtools.app' versionCode='4000001' versionName='4.0.1'"
        cert = "V2 Signer: certificate SHA-256 digest: " + args.cert_sha256
        with patch.object(replay, "command_output", side_effect=[source, good_badging, cert]):
            self.assertEqual(replay.verify_apk(apk, evidence, args)["sha256"], digest)
        for responses, failure in [(["e" * 40], "release_tag_mismatch"),
                                   ([source, good_badging.replace("com.wotbtools.app", "org.other")], "apk_package_or_version_mismatch"),
                                   ([source, good_badging, cert.replace("b" * 64, "c" * 64)], "apk_signer_mismatch")]:
            with patch.object(replay, "command_output", side_effect=responses), self.assertRaisesRegex(replay.ReplayFailure, failure):
                replay.verify_apk(apk, evidence, args)
        apk.write_bytes(b"corrupt")
        with patch.object(replay, "command_output", return_value=source), self.assertRaisesRegex(replay.ReplayFailure, "apk_identity_mismatch"):
            replay.verify_apk(apk, evidence, args)

    def test_unpinned_encoder_rejected_before_extraction(self):
        archive = self.directory / "fake.tar.gz"
        archive.write_bytes(b"untrusted")
        with patch("platform.system", return_value="Linux"), patch("platform.machine", return_value="x86_64"):
            with self.assertRaisesRegex(replay.ReplayFailure, "encoder_archive_mismatch"):
                with replay.release_encoder(archive, self.directory):
                    self.fail("untrusted tool became executable")

    def test_zip_distinguishes_content_recompression_layout_and_signing_regions(self):
        base, target = self.directory / "a.apk", self.directory / "b.apk"
        for path, deflate, changed in [(base, False, b"old"), (target, True, b"new")]:
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("classes.dex", changed)
                archive.writestr("assets/web/a.js", b"constant" * 1024, zipfile.ZIP_DEFLATED if deflate else zipfile.ZIP_STORED)
                archive.writestr("resources.arsc", b"same")
        result = compare_apks(base, target)
        changes = {row["name"]: row for row in result["changedEntries"]}
        self.assertEqual(changes["classes.dex"]["change"], "content")
        self.assertEqual(changes["assets/web/a.js"]["change"], "recompressed")
        self.assertEqual(changes["resources.arsc"]["change"], "layout_or_metadata")
        self.assertEqual(changes["assets/web/a.js"]["base"]["sha256"], hashlib.sha256(b"constant" * 1024).hexdigest())
        self.assertIsNone(result["baseRegions"]["signingBlock"])
        block = (24).to_bytes(8, "little") * 2 + b"APK Sig Block 42"
        path = self.directory / "signed-region"
        path.write_bytes(b"prefix" + block)
        with path.open("rb") as stream:
            self.assertEqual(signing_region(stream, path.stat().st_size),
                             {"offset": 6, "bytes": len(block), "sha256": hashlib.sha256(block).hexdigest()})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--tool-archive", type=Path)
    flags, rest = parser.parse_known_args()
    if flags.tool_archive is not None:
        real_encoder_test(flags.tool_archive)
        print("Pinned production xdelta encode/decode verified")
    unittest.main(argv=[sys.argv[0], *rest])
