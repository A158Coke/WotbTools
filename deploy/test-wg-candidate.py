"""Run the real helper, transaction and Caddy checks with small, distributable fixture packs."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from wg_asset_candidate import AGENT_COMMIT, LOCK, digest, inventory, json_bytes, sha_file, write_json


def test(repo):
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        helper = work / "asset_release.py"
        helper.write_bytes(subprocess.check_output(["git", "-C", str(repo), "cat-file", "blob",
                                                     AGENT_COMMIT + ":tools/asset_release.py"]))
        assert sha_file(helper) == next(r["sha256"] for r in LOCK["files"] if r["path"] == "tools/asset_release.py")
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
            content = inventory(pack)
            write_json(pack / "manifest.json", {"version": 1, "generated": LOCK["normalization_epoch"],
                       "data_version": {"game_version": "release/1", "tank_count": 0},
                       "files": [{"path": k, **v} for k, v in content.items()]})
            subprocess.run([sys.executable, str(helper), "stamp", "--pack", str(pack), "--dataset-id", name,
                            "--release", release_id if name == candidate_id else name], check=True)
        (candidate / "inputs.manifest.json").write_bytes(inp)
        for filename in ("target-roster", "source-roster", "exclusions"):
            write_json(candidate / "evidence" / (filename + ".json"), [])
        write_json(candidate / "evidence/input-source-proof.json", {"fixture": True})
        write_json(candidate / "evidence/field-coverage.json", {"fixture": True})
        from wg_asset_candidate import seal_candidate
        seal_candidate(candidate, recipe, json.loads((pack / "version.json").read_bytes()), {"fixture": True})
        subprocess.run(["bash", str(ROOT / "deploy/assets/rehearse-wg-candidate.sh"), str(candidate), str(repo),
                        str(work / "previous"), str(work / "supertest")], env={**os.environ, "TMPDIR": str(work)}, check=True)
        # A second internally consistent pack with the same recipe must not rebind the first release.
        conflict = work / "incoming" / candidate_id
        shutil.copytree(candidate, conflict)
        pack = conflict / "pack"
        write_json(pack / "index.json", {"fixture": "changed"})
        manifest = json.loads((pack / "manifest.json").read_bytes())
        for row in manifest["files"]:
            if row["path"] == "index.json":
                row.update(bytes=(pack / row["path"]).stat().st_size, sha256=sha_file(pack / row["path"]))
        write_json(pack / "manifest.json", manifest)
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
        legacy = next(r for r in receipts if r.get("status") == "recovered")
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
