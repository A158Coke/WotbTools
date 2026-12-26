"""The preview audit must not turn a cross-build review into switch approval."""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
from subprocess import CalledProcessError, CompletedProcess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import verify_preview_release as audit


def stamp(key="base"):
    return {"schema": 1, "dataset_id": key, "release": "r-" + key, "status": "active",
            "variant": None if key == "base" else "candidate", "game_version": "fixture",
            "label": key, "content_digest": key, "manifest_sha256": key}


def entry(version):
    return dict(version, id=version["dataset_id"])


def catalog(default):
    return {"schema": 1, "default": "base", "datasets": [entry(default), entry(stamp("prior"))]}


def routes(doc):
    return {"catalogSha256": audit.digest(audit.catalog_bytes(doc)),
        "datasets": [row["id"] for row in doc["datasets"]] + ["staged"],
        "aliases": ["retired"], "releases": [row["release"] for row in doc["datasets"]] + ["retained"],
    }


class PreviewCatalogTests(unittest.TestCase):
    def test_only_admits_a_new_preview_and_preserves_the_prior_catalog(self):
        before = stamp()
        current = catalog(before)
        copy = deepcopy(current)
        result = audit.simulate_catalog(current, before, entry(stamp("new")))
        self.assertEqual(copy, current)
        self.assertEqual((result["default"], result["entries"]), ("base", 3))
        for changes in ({"id": "base"}, {"id": "prior"}, {"variant": " "}, {"variant": None},
                        {"id": "r-base"}, {"release": "prior"}, {"release": "r-prior"}, {"status": "revoked"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                audit.simulate_catalog(current, before, {**entry(stamp("new")), **changes})

    def test_alias_or_retained_release_cannot_be_reused_for_either_route(self):
        before = stamp()
        doc = catalog(before)
        inventory = routes(doc)
        preview = entry(stamp("new"))
        for occupied in ("retired", "retained", "staged"):
            for field in ("id", "release"):
                with self.subTest(route=occupied, field=field), self.assertRaisesRegex(ValueError, "route"):
                    audit.simulate_catalog(doc, before, {**preview, field: occupied}, inventory)
        result = audit.simulate_catalog(doc, before, preview, inventory)
        self.assertEqual(result["routeEvidence"], "checked")
        self.assertEqual(result["entries"], 3)
        self.assertEqual(result["default"], "base")

    def test_catalog_only_is_not_evidence_of_unused_routes(self):
        before = stamp()
        doc = catalog(before)
        preview = entry(stamp("retired"))
        self.assertEqual(audit.simulate_catalog(doc, before, preview)["routeEvidence"], "missing")
        for key in ("datasets", "aliases", "releases"):
            incomplete = routes(doc)
            incomplete.pop(key)
            with self.subTest(field=key), self.assertRaises(ValueError):
                audit.simulate_catalog(doc, before, preview, incomplete)
        incomplete = routes(doc)
        incomplete["releases"] = []
        with self.assertRaisesRegex(ValueError, "omits"):
            audit.simulate_catalog(doc, before, preview, incomplete)
        wrong = routes(doc)
        doc["updated"] = "later"
        self.assertEqual(audit.simulate_catalog(doc, before, preview, wrong)["routeEvidence"], "missing")

    def test_wrong_default_or_stale_rollback_identity_fails(self):
        for key in ("dataset_id", "manifest_sha256", "release", "content_digest", "status"):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "rollback"):
                audit.simulate_catalog(catalog(stamp()), dict(stamp(), **{key: "other"}), entry(stamp("new")))

    def test_browser_flag_and_exit_codes(self):
        with patch.object(audit.subprocess, "run") as run:
            run.return_value = CompletedProcess([], 2, b'{"status":"review"}')
            audit.transition(Path("old"), Path("new"), "garage", True)
            self.assertIn("--browser", run.call_args.args[0])
            run.return_value = CompletedProcess([], 0, b'{"status":"review"}')
            with self.assertRaisesRegex(ValueError, "invalid verifier"):
                audit.transition(Path("old"), Path("new"), "garage", False)
            self.assertNotIn("--browser", run.call_args.args[0])
            run.return_value = CompletedProcess(["node"], 1)
            with self.assertRaises(CalledProcessError):
                audit.transition(Path("old"), Path("new"), "garage", False)


class PreviewReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.snapshot = root / "snapshot.json"
        self.snapshot.write_bytes(b"snapshot")
        self.old, self.new = root / "old", root / "new"
        self.before = self.release(self.old, "base")
        self.after = self.release(self.new, "new")
        self.agent = SimpleNamespace(catalog_entry=entry, verify_dataset=self.verify_dataset)

    def release(self, path, key):
        path.mkdir()
        paths = ["index.json"] + [name + "/" + file for name in audit.NAMESPACES
                                 for file in ("inventory.json", "index.json")]
        source = {"snapshot_sha256": sha256(self.snapshot.read_bytes()).hexdigest()}
        manifest = json.dumps({
            "version": 1, "data_version": {"game_version": "fixture", "client_build": "client",
                                         "export_source": source, "finalized": {"schema": 2}},
            "files": [{"path": p, "bytes": 3, "sha256": self.file_digest(key, p)} for p in paths],
        }).encode()
        (path / "manifest.json").write_bytes(manifest)
        version = dict(stamp(key), asset_contract=2, manifest_sha256=sha256(manifest).hexdigest())
        (path / "version.json").write_text(json.dumps(version), encoding="utf8")
        return version

    @staticmethod
    def file_digest(key, path):
        return sha256((key + path).encode()).hexdigest()

    def verify_dataset(self, root, *, full):
        self.assertEqual(root, self.new)
        self.assertTrue(full)
        return self.after

    def report(self, previous, candidate, name, browser):
        return {"status": "review" if name == "attachments" else "verified", "transition": {
            "namespace": name, "release": self.before["release"], "manifest": self.before["manifest_sha256"],
            "rollback": {"index": self.file_digest("base", name + "/index.json")},
            "candidate": {"client": "client", "index": self.file_digest("new", name + "/index.json"),
                          "inventory": self.file_digest("new", name + "/inventory.json")},
        }}

    def check(self, handler=None, others=()):
        with patch.dict(sys.modules, asset_release=self.agent), patch.object(
                audit, "transition", side_effect=handler or self.report):
            return audit.verify_preview(catalog(self.before), self.old, self.new, self.snapshot, additional_catalogs=others)

    def test_skipped_mount_is_reported_even_with_a_complete_state_flag(self):
        path = "camouflage/models/1/sample/model.json"
        dst = self.new / path
        dst.parent.mkdir(parents=True)
        raw = json.dumps({"partial": False, "attachments": [
            {"slot": "gun", "item": "example", "skipped": "no matching mount slot"}, {"slot": "turret"},
        ]}).encode()
        dst.write_bytes(raw)
        model = path.removesuffix(".json") + ".glb"
        files = {model: {}}
        self.assertEqual(audit.inspect_presets(self.new, files)["missing"], [model])
        files[path] = {"sha256": sha256(raw).hexdigest()}
        self.assertEqual(audit.inspect_presets(self.new, files)["skipped"], [{
            "model": model, "partial": False, "slot": "gun", "item": "example", "reason": "no matching mount slot",
        }])
        dst.write_bytes(b"{}")
        with self.assertRaisesRegex(ValueError, "changed preset evidence"):
            audit.inspect_presets(self.new, files)

    def test_review_propagates_across_all_three_namespaces(self):
        report = self.check()
        self.assertEqual(report["status"], "review")
        self.assertEqual(tuple(report["reports"]), audit.NAMESPACES)

    def test_each_origin_needs_evidence_even_with_clean_scene_reports(self):
        def clean(*args):
            return dict(self.report(*args), status="verified")
        doc = catalog(self.before)
        other = dict(doc, updated="other")
        with patch.dict(sys.modules, asset_release=self.agent), patch.object(audit, "transition", side_effect=clean):
            def run(evidence):
                return audit.verify_preview(doc, self.old, self.new, self.snapshot,
                                            additional_catalogs=[other], routes=evidence)
            self.assertEqual(run(None)["status"], "review")
            self.assertEqual(run([routes(doc), None])["status"], "review")
            self.assertEqual(run([routes(doc), routes(other)])["status"], "verified")
            duplicate = routes(other)
            duplicate["aliases"] = ["new"]
            with self.assertRaisesRegex(ValueError, "route"):
                run([routes(doc), duplicate])
            with self.assertRaisesRegex(ValueError, "one route"):
                run([routes(doc)])

    def test_existing_id_in_another_catalog_blocks_preview(self):
        other = catalog(self.before)
        other["datasets"].append(entry(self.after))
        with self.assertRaisesRegex(ValueError, "route already in use"):
            self.check(others=[other])

    def test_reject_unstamped_contract_even_if_historical_reader_accepts_it(self):
        self.after.pop("asset_contract")
        with self.assertRaisesRegex(ValueError, "finalized"):
            self.check()

    def test_reject_mixed_or_stale_evidence(self):
        for key in ("inventory", "client", "index"):
            def mixed(*args):
                report = self.report(*args)
                report["transition"]["candidate"][key] = "other"
                return report
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "candidate evidence"):
                self.check(mixed)
        self.snapshot.write_bytes(b"other")
        with self.assertRaisesRegex(ValueError, "snapshot"):
            self.check()

    def test_stale_default_and_swapped_namespaces_fail(self):
        for key in ("namespace", "release", "manifest"):
            def mixed(*args):
                report = self.report(*args)
                report["transition"][key] = "other"
                return report
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "rollback evidence"):
                self.check(mixed)

    def test_recheck_after_browser_work(self):
        def stale(*args):
            (self.old / "manifest.json").write_bytes(b"changed")
            return self.report(*args)
        with self.assertRaisesRegex(ValueError, "changed during"):
            self.check(stale)

    def test_reject_large_or_unverified_manifest(self):
        with patch.object(audit, "PROBE_LIMIT", 10), self.assertRaisesRegex(ValueError, "probe limit"):
            self.check()
        (self.new / "manifest.json").write_bytes(b"bad")
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            self.check()


if __name__ == "__main__":
    unittest.main()
