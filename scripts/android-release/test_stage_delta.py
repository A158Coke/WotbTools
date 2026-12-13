"""Release selection, complete-set promotion and isolated replica transport."""
import copy
import hashlib
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

from delta_artifact import BASE_URL, ReleaseIdentityError, atomic_json, validate
from delta_baselines import CATALOG_PATH, freeze
import stage_delta
import tx_artifact_transfer as tx


class Baselines(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.prod = self.root / "production.json"
        self.catalog = json.loads(CATALOG_PATH.read_bytes())

    def snapshot(self, index, **fields):
        base = self.catalog["baselines"][index]
        version = base["versionName"]
        manifest = {"latestVersionCode": base["versionCode"], "latestVersionName": version,
                    "sha256": base["sha256"], "apkSizeBytes": base["apkSizeBytes"],
                    "apkUrl": BASE_URL + f"wotbtools-android-v{version}.apk", "minSupportedVersionCode": 6_000_000}
        atomic_json(self.prod, manifest | fields)

    def test_current_then_priority_then_ranked_history_and_deduplication(self):
        for current, expected in (
            (3, [5014000, 5012000, 5013000, 5012002]),
            (0, [5012000, 5014000, 5013000, 5012002]),
        ):
            self.snapshot(current)
            frozen = freeze(6001000, self.prod, "200")
            self.assertEqual([base["versionCode"] for base in frozen["selected"]], expected)
            self.assertEqual(frozen["productionSnapshotSha256"], hashlib.sha256(self.prod.read_bytes()).hexdigest())

    def test_conflicting_production_identity_fails(self):
        self.snapshot(0, sha256="f" * 64)
        with self.assertRaises(ReleaseIdentityError):
            freeze(6001000, self.prod, "200")

    def test_evidence_unavailable_does_not_manufacture_release(self):
        self.snapshot(3)
        unproven = self.root / "catalog.json"
        atomic_json(unproven, self.catalog)
        frozen = freeze(6001000, self.prod, "200", unproven)
        self.assertEqual([entry["versionCode"] for entry in frozen["selected"]], [5014000])
        self.assertTrue(frozen["historyReviewRequired"])
        self.assertIn({"versionCode": 5012000, "reason": "publish_evidence_unavailable"}, frozen["rejected"])


def patch_for(code, target=6000000):
    base_sha = "a" * 64
    sha = hashlib.sha256(str(code).encode()).hexdigest()
    return {"fromVersionCode": code, "fromSha256": base_sha, "sha256": sha, "size": 10,
            "algorithm": "xdelta3-vcdiff", "url": BASE_URL + f"wotbtools-android-delta-{code}-{target}-{sha}.vcdiff"}


class Promotion(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.target = self.root / "target.apk"
        self.target.write_bytes(b"a" * 1000)
        self.patches = [patch_for(version) for version in (5012000, 5012002, 5013000, 5014000)]
        self.meta = self.root / "delta-metadata.json"
        bases = [{"versionCode": p["fromVersionCode"], "sha256": p["fromSha256"]} for p in self.patches]
        atomic_json(self.root / "selected-bases.json", {"selected": list(reversed(bases))})

    def resolve(self, immutable=False):
        with patch.object(stage_delta, "TARGET", self.target):
            stage_delta.resolve(self.root, immutable, 6000000, "b" * 64)
        return json.loads(self.meta.read_bytes())["patches"]

    def save_results(self, exclusions):
        for index, candidate in enumerate(self.patches):
            code = candidate["fromVersionCode"]
            atomic_json(self.root / f"delta-result-{code}.json", {"patch": candidate, "outcome": "success",
                "distribution": {replica: {"outcome": "failure" if index in exclusions and replica == "tx1" else "success"}
                                 for replica in stage_delta.REQUIRED}})

    def test_only_complete_results_advance_in_sorted_order(self):
        for exclusions in (set(), {0}, {1}, {3}, {0, 1, 2, 3}):
            atomic_json(self.meta, {"apkSizeBytes": 1000, "patches": []})
            self.save_results(exclusions)
            self.assertEqual(self.resolve(), [p for i, p in enumerate(self.patches) if i not in exclusions])
        missing = self.root / "delta-result-5013000.json"
        self.save_results({2})
        missing.unlink()
        self.assertNotIn(self.patches[2], self.resolve())

    def test_immutable_reads_only_the_original_complete_set(self):
        locked = {"apkSizeBytes": 1000, "patches": list(reversed(self.patches))}
        atomic_json(self.meta, locked)
        original = self.meta.read_bytes()
        self.save_results({1})
        with self.assertRaises(ReleaseIdentityError):
            self.resolve(immutable=True)
        self.assertEqual(self.meta.read_bytes(), original)
        self.save_results(set())
        self.assertEqual(self.resolve(immutable=True), locked["patches"])
        self.assertEqual(self.meta.read_bytes(), original)

    def test_all_positions_and_server_limit(self):
        for index in (0, 1, 3):
            for fields in ({"sha256": "bad"}, {"url": "https://other.test/patch"},
                           {"algorithm": "unknown"}, {"size": 101}, {"fromVersionCode": 3999000}):
                candidate = copy.deepcopy(self.patches)
                candidate[index].update(fields)
                with self.assertRaises(ValueError):
                    validate({"apkSizeBytes": 1000, "patches": candidate}, 6000000, "b" * 64, 1000)
        for invalid in (self.patches + [patch_for(5015000)], self.patches[:3] + [self.patches[0]]):
            with self.assertRaises(ValueError):
                validate({"apkSizeBytes": 1000, "patches": invalid}, 6000000, "b" * 64, 1000)

    def test_reserves_full_path_for_second_priority(self):
        now = time.monotonic()
        cutoff = stage_delta.budget_for(now + 1200, stage_delta.MIN_PATH_SECONDS)
        self.assertLessEqual(cutoff, now + 1200 - stage_delta.MIN_PATH_SECONDS + 0.1)
        self.assertIsNone(stage_delta.budget_for(now + 600, stage_delta.MIN_PATH_SECONDS))


@unittest.skipUnless(os.name == "posix", "requires GNU timeout and POSIX process groups")
class Transport(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.ssh = self.root / "ssh"
        self.ssh.write_text("""#!/usr/bin/env python3
import os, shlex, subprocess, sys, time
args = sys.argv[1:]
assert 'StrictHostKeyChecking=yes' in args and 'GlobalKnownHostsFile=/dev/null' in args
host, command = args[-2:]
stalled_download = os.getenv("FIXTURE_STALL_DOWNLOAD") and "curl" in command
if host == 'test-tx1' and '.vcdiff' in command and ('android-upload' in command or stalled_download):
    print('simulated transfer interruption https://private.invalid/download?token=hidden', file=sys.stderr, flush=True)
    time.sleep(60)
sys.exit(subprocess.call(shlex.split(command), stdin=sys.stdin.buffer))
""")
        self.ssh.chmod(0o700)
        self.replicas = {}
        self.env = dict(PATH=str(self.root) + os.pathsep + os.environ["PATH"], GITHUB_RUN_ID="12",
                        GITHUB_RUN_ATTEMPT="3", RUNNER_TEMP=str(self.root))
        for node in ("tx1", "tx2"):
            root = self.root / node
            dir = root / "served"
            dir.mkdir(parents=True)
            (root / ".deploy.lock").touch()
            self.replicas[node] = (str(root), str(dir))
            self.env.update({node.upper() + "_SSH_" + key: value for key, value in
                             {"HOST": "test-" + node, "PORT": "22", "USER": "uploader",
                              "HOST_KEY": "ssh-ed25519 YWJj", "KEY": "fixture"}.items()})
        self.sha = hashlib.sha256(b"immutable patch").hexdigest()
        self.patch = self.root / f"wotbtools-android-delta-5012000-6000000-{self.sha}.vcdiff"
        self.patch.write_bytes(b"immutable patch")
        curl = self.root / "curl"
        curl.write_text("""#!/usr/bin/env python3
import os, pathlib, sys
args = sys.argv[1:]
fixture = pathlib.Path(os.environ["FIXTURE_PATCH"])
assert args[-1] == "https://cloud.tsinghua.edu.cn/d/909496de42424204ae11/files/?p=/" + fixture.name + "&dl=1"
assert args[args.index("--max-filesize") + 1] == str(fixture.stat().st_size)
data = fixture.read_bytes()
if os.getenv("FIXTURE_CORRUPT_DOWNLOAD"):
    data = b"x" + data[1:]
pathlib.Path(args[args.index("-o") + 1]).write_bytes(data)
""")
        curl.chmod(0o700)
        self.env["FIXTURE_PATCH"] = str(self.patch)

    def test_stage_delta_distributes_when_runner_to_tx_payload_stalls(self):
        result = {"distribution": {}}
        patch_entry = {"url": BASE_URL + self.patch.name, "size": self.patch.stat().st_size, "sha256": self.sha}
        ok = tx.CommandResult(0, "", "", False, "", "")
        with (patch.dict(os.environ, self.env), patch.object(tx, "REPLICAS", self.replicas),
              patch.object(stage_delta, "STAGING", self.root),
              patch.object(stage_delta, "event", return_value=(ok, {"outcome": "success"}))):
            stage_delta.install_patch(patch_entry, time.monotonic() + 55, result, self.root)
        self.assertTrue(stage_delta.distributed(result), result["distribution"])
        for _, served in self.replicas.values():
            self.assertEqual((Path(served) / self.patch.name).read_bytes(), self.patch.read_bytes())

    def test_download_timeout_blocks_install_then_tx2_and_evidence_succeed(self):
        env = self.env | {"FIXTURE_STALL_DOWNLOAD": "1"}
        with patch.dict(os.environ, env), patch.object(tx, "REPLICAS", self.replicas):
            first = tx.transfer("tx1", self.patch, self.sha, self.patch.stat().st_size, time.monotonic() + 16)
            self.assertEqual(first["install"]["reason"], "blocked_by_download")
            attempt = first["download"]["attempts"][0]
            self.assertTrue(attempt["timedOut"])
            self.assertIn("simulated transfer interruption", attempt["stderr"])
            self.assertNotIn("hidden", attempt["stderr"])
            second = tx.transfer("tx2", self.patch, self.sha, self.patch.stat().st_size, time.monotonic() + 16)
            self.assertEqual(second["install"]["outcome"], "success")
            evidence = self.root / "wotbtools-android-v6.0.0.staging.json"
            evidence.write_bytes(b"{}")
            third = tx.transfer("tx1", evidence, hashlib.sha256(b"{}").hexdigest(), 2, time.monotonic() + 15)
            self.assertEqual(third["install"]["outcome"], "success")
            self.assertEqual((Path(self.replicas["tx1"][1]) / evidence.name).read_bytes(), b"{}")
        self.assertFalse((Path(self.replicas["tx1"][1]) / self.patch.name).exists())
        for root, _ in self.replicas.values():
            self.assertEqual(list((Path(root) / "android-evidence.incoming").iterdir()), [])

    def test_pulled_delta_with_wrong_bytes_is_never_installed(self):
        env = self.env | {"FIXTURE_CORRUPT_DOWNLOAD": "1"}
        with patch.dict(os.environ, env), patch.object(tx, "REPLICAS", self.replicas):
            result = tx.transfer("tx1", self.patch, self.sha, self.patch.stat().st_size, time.monotonic() + 16)
        self.assertEqual(result["download"]["outcome"], "success")
        self.assertEqual(result["install"]["outcome"], "failure")
        self.assertIn("wrong SHA-256", result["install"]["attempts"][0]["stderr"])
        self.assertFalse((Path(self.replicas["tx1"][1]) / self.patch.name).exists())

    def test_capacity_preflight_cannot_override_the_lock_held_recheck(self):
        import subprocess
        root, dest = self.replicas["tx2"]
        args = ["bash", str(tx.INSTALLER), "--source", str(self.patch), "--dest-dir", dest,
                "--lock", str(Path(root) / ".deploy.lock"), "--expect-sha", self.sha,
                "--expect-size", str(self.patch.stat().st_size)]
        subprocess.run([*args, "--preflight"], check=True)
        other = Path(dest, f"wotbtools-android-delta-5012002-6000000-{'a' * 64}.vcdiff")
        with other.open("wb") as stream:
            stream.truncate(1_073_741_824)
        result = subprocess.run(args, capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("storage limit exceeded", result.stderr)
        self.assertTrue(self.patch.exists())
        self.assertFalse(Path(dest, self.patch.name).exists())


if __name__ == "__main__":
    unittest.main()
