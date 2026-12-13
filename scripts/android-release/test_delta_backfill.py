"""Exercise append-only publication, recovery after a single write and origin compare-and-swap."""
import base64
import json
import os
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import delta_backfill as backfill
from delta_artifact import BASE_URL


def delta_for(code, digest):
    return {"fromVersionCode": code, "fromSha256": "a" * 64, "algorithm": "xdelta3-vcdiff",
            "url": BASE_URL + f"wotbtools-android-delta-{code}-6001000-{digest}.vcdiff",
            "sha256": digest, "size": 100}


class Append(unittest.TestCase):
    def setUp(self):
        self.old = delta_for(5012002, "b" * 64)
        self.addition = delta_for(5012000, "c" * 64)
        self.staged = {"versionCode": 6001000, "versionName": "6.1.0", "sha256": "d" * 64,
                       "sourceSha": "e" * 40, "apkSizeBytes": 2000, "nativeBridgeVersion": 4,
                       "apkUrl": BASE_URL + "wotbtools-android-v6.1.0.apk", "patches": [self.old]}
        self.original = {key: self.staged[key] for key in
                         ("sha256", "sourceSha", "apkSizeBytes", "nativeBridgeVersion", "apkUrl", "patches")}
        self.original.update(schemaVersion=1, latestVersionCode=6001000, latestVersionName="6.1.0",
                             minSupportedVersionCode=6000000, publishedAt="2026-12-07T09:18:01Z",
                             releaseNotes="正式发布说明")
        self.extended = {**self.original, "patches": [self.old, self.addition]}

    def plan(self, first, second=None, public=None):
        return backfill.plan_append({"tx1": first, "tx2": first if second is None else second},
                                    first if public is None else public, self.staged, self.addition)

    def test_appends_once_without_changing_other_fields_and_recovers_partial_write(self):
        self.assertEqual(self.plan(self.original), self.extended)
        self.assertEqual(self.plan(self.extended, self.original, self.original), self.extended)
        self.assertEqual(self.plan(self.original, self.extended, self.extended), self.extended)
        self.assertEqual(self.plan(self.extended), self.extended)
        self.assertEqual(self.staged["patches"], [self.old])

    def test_rejects_conflicts_and_unsupported_production_changes(self):
        wrong_patch = delta_for(self.addition["fromVersionCode"], "f" * 64)
        invalid = [
            self.extended | {"sourceSha": "f" * 40},
            self.extended | {"latestVersionCode": 6002000},
            self.extended | {"patches": [self.addition, self.old]},
            self.extended | {"patches": [self.old, wrong_patch]},
            self.extended | {"minSupportedVersionCode": 6001000},
            self.extended | {"releaseNotes": "改动"},
        ]
        for manifest in invalid:
            with self.subTest(manifest=manifest), self.assertRaises(ValueError):
                self.plan(self.original, manifest)
        with self.assertRaisesRegex(ValueError, "Public manifest differs"):
            self.plan(self.original, public=self.extended)
        at_limit = self.original | {
            "patches": [self.old, *[delta_for(code, "d" * 64) for code in (5013000, 5014000, 5014001)]]
        }
        with self.assertRaises(ValueError):
            self.plan(at_limit)

    def test_publish_noop_requires_matching_evidence_and_patch_bytes_on_both_origins(self):
        raw = json.dumps(self.staged).encode()
        record = json.dumps(backfill.record_for(self.staged, raw, self.addition)).encode()
        with (patch.object(backfill, "read_origin", return_value=record) as read,
              patch.object(backfill, "verify_patch_origin") as verify):
            backfill.verify_published(self.original, self.staged, raw)
            read.assert_not_called()
            backfill.verify_published(self.extended, self.staged, raw)
            self.assertEqual({call.args[0] for call in verify.call_args_list}, {"tx1", "tx2"})
            self.assertTrue(all(call.args[1] == self.addition for call in verify.call_args_list))
            read.side_effect = [record, record + b" "]
            with self.assertRaisesRegex(ValueError, "supplement evidence differs"):
                backfill.verify_published(self.extended, self.staged, raw)
        with (patch.object(backfill, "read_origin", return_value=b"{}"),
              self.assertRaisesRegex(ValueError, "supplement evidence differs")):
            backfill.verify_published(self.extended, self.staged, raw)

    def test_publish_noop_rejects_split_origins_even_when_backfill_evidence_is_valid(self):
        raw = json.dumps(self.staged).encode()
        record = json.dumps(backfill.record_for(self.staged, raw, self.addition)).encode()
        origins = {"tx1": self.extended, "tx2": self.original}

        def read(replica, name):
            if name == "version.json":
                return json.dumps(origins[replica]).encode()
            return record

        with patch.object(backfill, "read_origin", side_effect=read), patch.object(backfill, "verify_patch_origin"):
            for public in (self.original, self.extended):
                with self.subTest(public=public):
                    backfill.verify_published(public, self.staged, raw)
                    with self.assertRaisesRegex(ValueError, "rerun it with the same target and baseline"):
                        backfill.verify_origin_manifests(public)
            origins["tx2"] = self.extended
            backfill.verify_origin_manifests(self.extended)

    def test_backfill_normalizes_signing_pin_for_both_apks(self):
        expected = "ab" * 32
        configured = ":".join(["AB"] * 32)
        base = {"versionCode": 5012000, "sha256": self.addition["fromSha256"]}
        staged = self.staged | {"apkName": "wotbtools-android-v6.1.0.apk"}
        with tempfile.TemporaryDirectory() as tmp:
            scratch = Path(tmp)
            with (patch.dict(os.environ, {"ANDROID_SIGNING_CERT_SHA256": configured}),
                  patch.object(backfill, "fetch", return_value=(SimpleNamespace(exit_code=0), {})),
                  patch.object(backfill, "latest_tool", side_effect=lambda name: name),
                  patch.object(backfill, "verify_apk") as target, patch.object(backfill, "subprocess"),
                  patch.object(backfill, "prepare_base", return_value=scratch / "source.apk") as source,
                  patch.object(backfill, "get_tool", return_value="xdelta3"),
                  patch.object(backfill.Path, "mkdir"),
                  patch.object(backfill.delta, "build_for_target", return_value={"patches": [self.addition]})):
                self.assertEqual(backfill.build_patch(base, staged, scratch / "staging.json", scratch), self.addition)
            self.assertEqual(target.call_args.args[2].cert_sha256, expected)
            self.assertEqual(source.call_args.args[4], expected)

    def test_failed_distribution_stops_before_receipts_and_manifest_writes(self):
        with tempfile.TemporaryDirectory() as tmp:
            with (patch.dict(os.environ, {"RUNNER_TEMP": tmp}), patch.object(backfill, "fresh"),
                  patch.object(backfill, "install_patch"), patch.object(backfill, "transfer") as transfer,
                  patch.object(backfill, "origin_call") as write,
                  self.assertRaisesRegex(ValueError, "Patch distribution failed")):
                backfill.apply_backfill(self.addition, self.staged, b"{}", {}, self.extended, Path(tmp))
            transfer.assert_not_called()
            write.assert_not_called()


@unittest.skipUnless(os.name == "posix", "requires POSIX flock and coreutils")
class Origin(unittest.TestCase):
    def test_write_is_atomic_and_rejects_a_stale_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            lock = root / "lock"
            lock.touch()
            manifest = root / "version.json"
            before, after = b'{"original":true}\n', '{"正式":true}\n'.encode()
            manifest.write_bytes(before)

            def write(expected, desired, payload):
                return subprocess.run(
                    ["bash", str(backfill.HOST_SCRIPT), "write", str(root), str(lock), manifest.name, "1",
                     backfill.sha(expected), backfill.sha(desired), base64.b64encode(payload).decode()],
                    capture_output=True, check=False,
                )

            self.assertEqual(write(b"unrelated", after, after).returncode, 65)
            self.assertEqual(manifest.read_bytes(), before)
            self.assertNotEqual(write(before, after, b"invalid bytes").returncode, 0)
            self.assertEqual(manifest.read_bytes(), before)
            self.assertEqual(write(before, after, after).returncode, 0)
            self.assertEqual(write(before, after, after).returncode, 0)
            self.assertEqual(manifest.read_bytes(), after)
            self.assertEqual(list(root.glob(".android-manifest.*")), [])


if __name__ == "__main__":
    unittest.main()
