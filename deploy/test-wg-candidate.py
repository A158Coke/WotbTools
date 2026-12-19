"""Run the real helper, transaction and Caddy checks with small, distributable fixture packs."""

import argparse
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from wg_asset_candidate import AGENT_COMMIT, LOCK, digest, inventory, json_bytes, pin_tools, sha_file, write_json
from wg_candidate_pack import load, pack_vehicle_scope, refresh_manifest, restore_baseline, stage_baseline, verify_layout


def run(label, script, *args):
    subprocess.run([sys.executable, "-I", "-X", "utf8", script, *args], check=True)


def test_layout(work, agent):
    baseline, data = work / "baseline", work / "data"
    write_json(baseline / "index.json", {"maps": {"17": {"key": "baked"}}})
    for rel in ("attachments/a", "garage/hangar/scene.glb", "gun-effects/index.json", "camouflage/catalog.json",
                "data/equalizer.json", "glb/1/phase.json", "glb/1/track_damage.glb", "map/baked/ground.webp", "map2d/index.json", "cover/baked.webp", "sound/wpn/test",
                "glb/1/model.glb", "glb/1/collision.glb", "suspension/1.json", "tread/1.json",
                "tread/textures.json", "tread/textures/track.webp", "tank/2.json", "glb/2/model.glb",
                "tank_images/1.webp", "ui/flags/stale.webp"):
        write_json(baseline / rel, {"old": rel})
    write_json(baseline / "data/data_version.json", {"game_version": "release/1", "tank_count": 2})
    refresh_manifest(run, agent, baseline, False)
    before = inventory(baseline)
    expect = TestCase()
    with expect.assertRaisesRegex(ValueError, "尚未审核的车型移除"):
        stage_baseline(baseline, data, {"1"}, {}, set())
    reused, retained = stage_baseline(baseline, data, {"1"}, {}, {"2"})
    for rel in ("tanks.pb", "models.pb", "tank_data/1.json", "game_data/1.json", "gun_mask_slices.json",
                "shell_kinds.json", "tank_mechanics.json", "cache/tank_images/1.webp", "cache/ui/flags/a.webp",
                "research/modules/france.json", "research/icons/a.webp"):
        write_json(data / rel, {"new": rel})
    write_json(data / "research/meta.json", {"files": inventory(data / "research")})
    write_json(data / "cache/tank_icon_crops.json", {"icons": {"1": {}}})
    write_json(data / "tank_cache.json", {"1": {"name": "Test"}})
    write_json(data / "data_version.json", {"game_version": "release/1", "tank_count": 1})
    ui = [{"out": path, **entry} for path, entry in inventory(data / "cache/ui").items()]
    for pack in (work / "first", work / "second"):
        pack_vehicle_scope(run, agent, data, pack, "1")
        restore_baseline(pack, baseline, reused, retained)
        verify_layout(pack, data, {"1"}, ui)
        assert load(pack / "data/tank_names.json") == {"1": "Test"}
        assert load(pack / "tank_images/1.webp") == {"new": "cache/tank_images/1.webp"}
        assert not (pack / "glb/2").exists() and not (pack / "research/icons").exists()
        assert load(pack / "research/meta.json")["files"] == {
            "modules/france.json": inventory(data / "research/modules")["france.json"]}
        for rel in ("tank/1.json", "game_data/1.json", "data/shellKinds.json", "data/gunMaskSlices.json",
                    "data/tankMechanics.json", "glb/1/model.glb", "tread/textures/track.webp", "suspension/1.json"):
            assert (pack / rel).is_file(), rel
        write_json(pack / "provenance.json", {"fixture": True})
        refresh_manifest(run, agent, pack, False)
        manifest = load(pack / "manifest.json")
        assert manifest["upstream_commit"] == AGENT_COMMIT and manifest["generated"] == LOCK["normalization_epoch"]
        actual = inventory(pack)
        del actual["manifest.json"]
        assert manifest["files"] == [{"path": path, **entry} for path, entry in sorted(actual.items())]
    assert inventory(work / "first") == inventory(pack) and inventory(baseline) == before
    with expect.assertRaisesRegex(ValueError, "全新目录"):
        pack_vehicle_scope(run, agent, data, pack, "1")
    write_json(pack / "tank_images/crops.json", {"icons": {"2": {}}})
    with expect.assertRaisesRegex(ValueError, "tank_images/crops"):
        verify_layout(pack, data, {"1"}, ui)
    shutil.copyfile(data / "cache/tank_icon_crops.json", pack / "tank_images/crops.json")
    write_json(pack / "ui/flags/a.webp", {"stale": True})
    with expect.assertRaisesRegex(ValueError, "UI"):
        verify_layout(pack, data, {"1"}, ui)
    write_json(baseline / "new-namespace/index.json", {})
    refresh_manifest(run, agent, baseline, False)
    with expect.assertRaisesRegex(ValueError, "未审核的基线资源"):
        stage_baseline(baseline, data, {"1"}, {}, {"2"})


def test_late_rejection(work, helper, candidate, receipt):
    spec = importlib.util.spec_from_file_location("release", ROOT / "deploy/assets/wg-candidate-release.py")
    release = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(release)
    origin = work / "rejected"
    (origin / "datasets").mkdir(parents=True)
    (origin / "releases").mkdir()
    (origin / ".private-rehearsal").touch()
    shutil.copytree(work / "previous", origin / "releases/previous")
    (origin / "datasets/previous").symlink_to("../releases/previous")
    (origin / "current").symlink_to("datasets/previous")
    write_json(origin / "versions.json", {"default": "previous"})
    initial = release.default(origin)
    prior = inventory(origin / "releases")
    def reject(old, target):
        assert old == initial[1] and target["dataset"] == receipt["candidate_id"]
        assert list(origin.glob(".wg-stage-*/*/manifest.json"))
        assert not (origin / "releases" / target["release"]).exists()
        raise ValueError("source changed before installation")
    args = argparse.Namespace(command="install-candidate", candidate=candidate, private_rehearsal=True,
                              origin="http://127.0.0.1:1", guard=reject)
    with (origin / ".publish.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        with TestCase().assertRaisesRegex(ValueError, "source changed"):
            release.execute(args, origin, helper, lock.fileno())
    assert release.default(origin) == initial and release.links(origin) == {"previous": "../releases/previous"}
    assert inventory(origin / "releases") == prior
    assert not list(origin.glob(".wg-*"))


def test(repo):
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        agent = work / "agent"
        pin_tools(repo, agent)
        test_layout(work / "layout", agent)
        helper = agent / "tools/asset_release.py"
        inp = json_bytes({"schema": "wg-input-manifest-v1", "files": []})
        roster_sha = digest(json_bytes([]))
        recipe = {"source_identity": {"input_manifest_sha256": digest(inp), "roster": {
                      k: roster_sha for k in ("source_sha256", "target_sha256", "exclusions_sha256")}},
                  "tools": {"commit": AGENT_COMMIT, "lockSha256": digest(json_bytes(LOCK)),
                            "binary": {"sha256": LOCK["runtime"]["agent_binary"]["sha256"]}}, "baseline": {"fixture": True},
                  "generator": {"dirty": True}, "distribution": "private"}
        sha = digest(json_bytes(recipe))
        candidate_id = "wg-" + sha[:32]
        release_id = "wg-" + sha
        candidate = work / candidate_id
        for name, pack in (("previous", work / "previous"), ("supertest", work / "supertest"),
                           (candidate_id, candidate / "pack")):
            write_json(pack / "index.json", {"fixture": name})
            write_json(pack / "research/modules/france.json", {"fixture": name})
            if name == candidate_id:
                write_json(pack / "provenance.json", {"recipe": recipe, "recipe_digest": sha})
            write_json(pack / "data/data_version.json", {"game_version": "release/1", "tank_count": 0})
            refresh_manifest(run, agent, pack, True)
            subprocess.run([sys.executable, str(helper), "stamp", "--pack", str(pack), "--dataset-id", name,
                            "--release", release_id if name == candidate_id else name], check=True)
        (candidate / "inputs.manifest.json").write_bytes(inp)
        for filename in ("target-roster", "source-roster", "exclusions"):
            write_json(candidate / "evidence" / (filename + ".json"), [])
        write_json(candidate / "evidence/input-source-proof.json", {"fixture": True})
        write_json(candidate / "evidence/field-coverage.json", {"fixture": True})
        from wg_asset_candidate import seal_candidate
        receipt = seal_candidate(candidate, recipe, json.loads((pack / "version.json").read_bytes()), {"fixture": True})
        test_late_rejection(work, helper, candidate, receipt)
        from wg_update import isolated_install
        from wg_policy import verify_isolation
        op = isolated_install(work, candidate, repo, work / "previous")
        previous = load(work / "previous/version.json")
        verify_isolation(op, receipt, {"dataset": "previous", "release": "previous",
                                      "manifest": previous["manifest_sha256"], "content": previous["content_digest"]})
        subprocess.run(["bash", str(ROOT / "deploy/assets/rehearse-wg-candidate.sh"), str(candidate), str(repo),
                        str(work / "previous"), str(work / "supertest")], env={**os.environ, "TMPDIR": str(work)}, check=True)
        # A second internally consistent pack with the same recipe must not rebind the first release.
        conflict = work / "incoming" / candidate_id
        shutil.copytree(candidate, conflict)
        pack = conflict / "pack"
        write_json(pack / "index.json", {"fixture": "changed"})
        (pack / "version.json").unlink()
        refresh_manifest(run, agent, pack, True)
        subprocess.run([sys.executable, str(helper), "stamp", "--pack", str(pack), "--dataset-id", candidate_id,
                        "--release", release_id], check=True)
        seal_candidate(conflict, recipe, json.loads((pack / "version.json").read_bytes()), {"fixture": True})
        origin = next(work.glob("tmp.*/origin"))
        first = sha_file(origin / "releases" / release_id / "manifest.json")
        rejected = subprocess.run(["bash", str(ROOT / "deploy/assets/dataset.sh"), "install-candidate",
                                   "--origin", "http://127.0.0.1:1", "--candidate", str(conflict), "--private-rehearsal"],
                                   env={**os.environ, "WOTB_ASSET_ROOT": str(origin), "ASSET_RELEASE_TOOL": str(helper)},
                                   capture_output=True, encoding="utf-8")
        assert rejected.returncode and "同 ID release 内容冲突" in rejected.stderr, rejected.stderr
        assert first == sha_file(origin / "releases" / release_id / "manifest.json")

        # An interrupted pre-upgrade promotion had no literal current link in its journal.
        receipts = (json.loads(f.read_bytes()) for f in (origin / ".wg-receipts").glob("*.json"))
        legacy = next(r for r in receipts if r.get("status") == "recovered" and r["command"] == "default")
        del legacy["oldCurrent"]
        legacy["status"] = "pending"
        journal = origin / ".wg-operation.json"
        write_json(journal, legacy)
        switched = "datasets/" + candidate_id
        link = origin / "current.new"
        link.symlink_to(switched)
        link.replace(origin / "current")
        rejected = subprocess.run(["bash", str(ROOT / "deploy/assets/dataset.sh"), "recover-candidate",
                                   "--operation", legacy["operation"]], capture_output=True, encoding="utf-8",
                                  env={**os.environ, "WOTB_ASSET_ROOT": str(origin), "ASSET_RELEASE_TOOL": str(helper)})
        assert rejected.returncode and "rollback_conflict" in rejected.stderr, rejected.stderr
        assert os.readlink(origin / "current") == switched and journal.exists()


if __name__ == "__main__":
    test(Path(sys.argv[1]).resolve())
