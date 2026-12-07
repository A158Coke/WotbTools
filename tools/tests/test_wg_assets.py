import hashlib
import json
from pathlib import Path
import shutil
import sys
import subprocess
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from wg_asset_candidate import LOCK, json_bytes, write_json
from wg_asset_source import read_baseline, safe_path, wgc_identity
from wg_vehicle_audit import fields, index_tanks, m47_values, M47


class CandidateTests(unittest.TestCase):
    build = "11.22.0.30_7407179 release/11.22.0 WOTB_Win7_WGC"
    descriptor = b"""<protocol><game><id>WOTB.WW.PRODUCTION</id><installed>true</installed>
        <version_name>11.22.0</version_name><part_versions><version name="client" installed="11.22.0.6639"/>
        </part_versions></game></protocol>"""

    def test_wgc_build_and_channel(self):
        actual = wgc_identity(self.descriptor, self.build, "11.22.0.6639")
        self.assertEqual(actual["release"], "11.22.0")
        for descriptor, version, build in (
            (self.descriptor.replace(b"PRODUCTION", b"TEST"), self.build, None),
            (self.descriptor, self.build.replace("release/11.22", "release/11.21"), None),
            (self.descriptor, self.build, "11.22.0.123"),
            (self.descriptor, "region-config-11.22", None),
        ):
            with self.subTest(descriptor=descriptor, version=version, build=build), self.assertRaises(ValueError):
                wgc_identity(descriptor, version, build)

    def test_input_paths_are_canonical_and_confined(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for path in ("/v/1", "../a", "x/../a", "C:/a", "a\\b", "a//b"):
                with self.subTest(path=path), self.assertRaises(ValueError):
                    safe_path(root, path)
            self.assertEqual(safe_path(root, "a/b"), root / "a/b")

    def test_reference_lock_is_hashed_and_dirty_checked(self):
        source = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            for file in [*source.glob("wg_*.py"), source / "wg-assets.py", source / "wg_assets.lock.json",
                         source / "wg-assets/contracts.schema.json", source / "wg-assets/sample.lock.json"]:
                dest = repo / "tools" / file.relative_to(source)
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(file, dest)
            def git(*args):
                subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)
            def identity():
                code = ("import json,sys; from pathlib import Path; sys.path.insert(0,'tools'); "
                        "from wg_asset_candidate import generator_identity; print(json.dumps(generator_identity(Path.cwd())))")
                return json.loads(subprocess.check_output([sys.executable, "-c", code], cwd=repo))
            git("init", "-q")
            git("add", "tools")
            git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                "-c", "commit.gpgsign=false", "commit", "-qm", "reference")
            rel = "tools/wg-assets/sample.lock.json"
            reference = repo / rel
            clean = identity()
            self.assertFalse(clean["dirty"])
            self.assertEqual(clean["files"][rel], hashlib.sha256(reference.read_bytes().replace(b"\r\n", b"\n")).hexdigest())
            lock = json.loads(reference.read_bytes())
            lock["selection"]["steam_build_id"] = "changed"
            write_json(reference, lock)
            modified = identity()
            self.assertTrue(modified["dirty"])
            self.assertEqual(modified["revision"], clean["revision"])
            self.assertEqual(modified["files"][rel], hashlib.sha256(reference.read_bytes()).hexdigest())
            self.assertNotEqual(modified["files"][rel], clean["files"][rel])
            git("add", rel)
            self.assertEqual(identity(), modified)

    def test_immutable_baseline_detects_same_length_damage(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            rel = "research/modules/france.json"
            data = {"meta": {"nation": "france", "count": 1}, "tanks": {"x": {"tier": 11}}}
            write_json(root / rel, data)
            raw = (root / rel).read_bytes()
            write_json(root / "manifest.json", {"version": 1, "data_version": {"game_version": "release/1"},
                       "files": [{"path": rel, "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}]})
            pin = hashlib.sha256((root / "manifest.json").read_bytes()).hexdigest()
            write_json(root / "version.json", {"schema": 1, "dataset_id": "old", "release": "r1",
                       "game_version": "release/1", "manifest_sha256": pin})
            self.assertEqual(read_baseline(root, pin, ["france"])[1]["france"]["x"]["tier"], 11)
            (root / rel).write_bytes(raw.replace(b"11", b"10"))
            with self.assertRaisesRegex(ValueError, "固定的清单"):
                read_baseline(root, pin, ["france"])

    def test_zero_weight_and_radio_fuel_in_same_configuration(self):
        rows = {k: [{"stem": v, "stats": {"weight": 1}}] for k, v in M47.items()}
        rows["turrets"][0]["stats"]["weight"] = 0
        rows["engines"][0]["stats"]["power"] = 250
        rows["guns"][0]["stats"].update(reloadTime=5, aimingTime=1.5)
        rows["turrets"][0]["guns"] = rows.pop("guns")
        rows["hull"] = {"weight": 10}
        observed = m47_values(rows)
        self.assertEqual(observed["weightKg"], 15)
        self.assertEqual(observed["weightsKg"]["turrets"], 0)
        del rows["fuelTanks"][0]["stats"]["weight"]
        with self.assertRaises(KeyError):
            m47_values(rows)

    def test_array_order_and_duplicate_id(self):
        rows = [{"stem": "second", "weight": 0}, {"stem": "first", "weight": None}]
        self.assertEqual(dict(fields(rows))["/@order"], ["second", "first"])
        self.assertEqual(json.loads(json_bytes(rows)), rows)
        with self.assertRaises(ValueError):
            json_bytes({"v": float("nan")})
        with self.assertRaisesRegex(ValueError, "重复"):
            index_tanks({"de": {"a": {"tankId": 7}}, "uk": {"b": {"tankId": 7}}})

    def test_approved_exclusions_are_specific_to_the_build(self):
        records = {str(v["tankId"]): v for v in LOCK["exclusions"]["WOTB.WW.PRODUCTION/11.22.0.6639"]}
        self.assertEqual(len(records), 20)
        self.assertEqual(sum(x["reason"] == "tutorial-bot" for x in records.values()), 16)
        self.assertEqual(records["9265"]["stem"], "Type_58TU")
        self.assertNotIn("23105", records)

    def test_frozen_steam_sample_has_distinct_probe_and_candidate_failures(self):
        tools = Path(__file__).resolve().parents[1]
        sample = tools / "wg-assets/sample.lock.json"
        selected = json.loads(sample.read_bytes())["selection"]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            descriptor = root / "source.json"
            write_json(descriptor, {"schema": "wg-source-v1", "provider": "wg", "channel": selected["channel"],
                       "platform": "windows", "profile": selected["profile"], "selection": selected,
                       "source_records": [{"kind": "entitlement-result", "path": "record", "sha256": "1" * 64}],
                       "package": {"state": "not_provided"}, "overlays": [], "supplements": [], "distribution": "private",
                       "retrieval": {"locator": "unavailable", "acquisition": "test"},
                       "baseline": {"dataset": "old", "release": "r", "manifestSha256": "2" * 64, "contentDigest": "sha256:" + "2" * 64}})
            for mode, code in (("candidate", "SAMPLE_NOT_LOCKED"), ("probe", "SAMPLE_UNAVAILABLE")):
                output = root / mode
                proc = subprocess.run([sys.executable, str(tools / "wg-assets.py"), "build", "--mode", mode,
                                     "--source", str(descriptor), "--sample-lock", str(sample),
                                     "--tool-lock", str(tools / "wg_assets.lock.json"), "--tool-root", str(root / "agent"),
                                     "--game-data", str(root / "missing"), "--baseline", str(root / "old"),
                                     "--out", str(output)], capture_output=True)
                self.assertEqual(proc.returncode, 10, proc.stderr)
                result = json.loads(proc.stdout.splitlines()[-1])
                self.assertEqual(result["errors"][0]["code"], code)
                self.assertEqual(result["stage"], "source_preflight")
                self.assertIsNone(result["candidate"])
                self.assertFalse(result["publishable"])
                self.assertEqual(json.loads(Path(result["result_path"]).read_bytes()), result)
                self.assertFalse((output / "candidates").exists())


if __name__ == "__main__":
    unittest.main()
