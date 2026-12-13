"""Small persistent runner indexes. Origin receipts are authoritative for publication."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

from wg_asset_candidate import LOCK, digest, generator_identity, inventory, json_bytes, sha_file
from wg_asset_contract import check
from wg_asset_source import ContractError
from wg_policy import fingerprint, gate, policy

REPO = Path(__file__).resolve().parents[1]


def load(path):
    return json.loads(path.read_bytes())


def store(path, data):
    path.parent.mkdir(exist_ok=True, parents=True)
    tmp = path.with_suffix(".tmp")
    with tmp.open("wb") as f:
        f.write(json_bytes(data))
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(path)
    fd = os.open(path.parent, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", "-C", str(REPO), *args],
                                   timeout=90, env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})


def implementation(latest=False):
    check(REPO, LOCK)
    wrapper = generator_identity(REPO)
    gate(not wrapper["dirty"], "dirty generator")
    gate(git("remote", "get-url", "origin").decode().strip().removesuffix(".git").lower() in
         ("https://github.com/a158coke/wotbtools", "git@github.com:a158coke/wotbtools"), "untrusted main")
    icons = inventory(REPO / "common/research/icons")
    gate(fingerprint(icons) == LOCK["icon_inventory_sha256"], "icon inventory")
    files = {**wrapper["files"], **LOCK["consumer_contract"]}
    for rel in ("tools/wg-assets/automation-policy.json", "tools/wg-assets/linux-requirements.txt",
                "tools/wg-assets/acquisition-requirements.txt",
                "deploy/assets/wg-candidate-release.py", "deploy/assets/wg-receive.py",
                "deploy/assets/rehearse-wg-candidate.sh", "deploy/assets/Caddyfile", "deploy/assets/verify-wg-dataset.py",
                "deploy/assets/dataset.sh", "deploy/assets/verify.sh", ".github/workflows/wg-assets-update.yml"):
        files[rel] = digest((REPO / rel).read_bytes().replace(b"\r\n", b"\n"))
    if latest:
        git("fetch", "--quiet", "--no-tags", "origin", "refs/heads/main")
        head = git("rev-parse", "FETCH_HEAD").decode().strip()
        paths = set(git("ls-tree", "-r", "--name-only", head, "tools").decode().splitlines())
        gate({k for k in paths if re.fullmatch(r"tools/wg_.*\.py", k) and k.count("/") == 1}
             == {k for k in files if k.startswith("tools/wg_") and k.endswith(".py")}, "generator inventory")
        gate(not git("diff", "--name-only", "HEAD", head, "--", *files, "common/research/icons"),
             "main contract changed")
    gate(not git("status", "--porcelain", "--", *files, "common/research/icons"), "unclean checkout")
    return fingerprint({"files": files, "icons": fingerprint(icons)})


def target_key(manifest, supplements, implementation_sha, grant, plan):
    # Neither the mutable default nor the workflow run/generation is a recipe input.
    return fingerprint({"manifest": manifest, "supplements": supplements, "implementation": implementation_sha,
                        "policy": fingerprint(policy()), "grant": grant, "plan": plan})


def decide(status, target, saved):
    if status.get("pending"):
        raise ContractError(13, "RECOVERY_REQUIRED", status["pending"])
    if status.get("hold"):
        raise ContractError(13, "PUBLISH_HOLD", "maintainer review")
    published = status.get("published")
    if published and published["key"] == target:
        gate(published["target"] == status["current"] and published["verified"], "default changed")
        return "ALREADY_CURRENT"
    if saved:
        gate(not saved.get("published") and saved["old"] == status["current"], "candidate superseded")
        return "RESUME"
    return "BUILD"


def reserve(root, required, quota):
    """Called under an exclusive runner lease. Never collect an outstanding candidate."""
    pins = set()
    published = []
    for path in (root / "state").glob("*.json"):
        item = load(path)
        if item.get("published"):
            published.append((path.stat().st_mtime_ns, item["candidate"]))
        else:
            pins.update((item["snapshot"], item.get("candidate"), item["old"]["manifest"], item["old"]["dataset"]))
    pins.update(candidate for _, candidate in sorted(published)[-2:])
    eligible = []
    now = time.time()
    for name, days in (("downloads", 3), ("snapshots", 7), ("candidates", 14), ("runs", 3)):
        for entry in (root / name).glob("*"):
            age = entry.stat().st_mtime
            if (entry.name not in pins or name == "downloads") and now - age > days * 86400:
                eligible.append((age, entry))
    usage = int(subprocess.check_output(["du", "-sx", "-B1", str(root)], timeout=120).split()[0])
    for _, entry in sorted(eligible):
        if (entry.parent.name not in ("runs", "downloads") and usage + required <= quota
                and shutil.disk_usage(root).free >= required):
            continue
        gate(not entry.is_symlink() and entry.resolve().parent.parent == root, "cache path")
        size = int(subprocess.check_output(["du", "-sx", "-B1", str(entry)], timeout=120).split()[0])
        shutil.rmtree(entry) if entry.is_dir() else entry.unlink()
        usage -= size
    if usage + required > quota or shutil.disk_usage(root).free < required:
        raise ContractError(15, "DISK_BUDGET_EXCEEDED", required)


def validate_reuse(receipt, expected, wrapper, old, trusted_head="HEAD"):
    recipe = receipt["recipe"]
    gate(recipe["generator"]["files"] == wrapper["files"] and not recipe["generator"]["dirty"]
         and recipe["iconsSha256"] == LOCK["icon_inventory_sha256"] and recipe["approval"] == expected
         and recipe["baseline"] == baseline(old) and recipe["comparison"] == baseline(old),
         "stale recipe")
    revision = recipe["generator"]["revision"]
    gate(re.fullmatch("[0-9a-f]{40}", revision), "generator revision")
    git("merge-base", "--is-ancestor", revision, trusted_head)
    for rel, sha in wrapper["files"].items():
        gate(digest(git("show", revision + ":" + rel).replace(b"\r\n", b"\n")) == sha, "generator blob")


def baseline(old):
    return {"dataset": old["dataset"], "release": old["release"],
            "manifestSha256": old["manifest"], "contentDigest": old["content"]}


def historical(index, candidate):
    """Operator-supplied offline archive index. The candidate never selects executable code."""
    checkout = Path(index["checkout"]).resolve(strict=True)
    revision = index["revision"]
    gate(re.fullmatch(r"[0-9a-f]{40}", revision) and index["repository"] == "A158Coke/WotbTools",
         "historical index")
    with tempfile.TemporaryDirectory() as temp:
        out = Path(temp)
        env = {"HOME": temp, "PATH": "/usr/bin:/bin", "GIT_NO_LAZY_FETCH": "1"}
        def trusted(*args):
            return subprocess.check_output(["git", "--no-replace-objects", "-C", str(checkout), *args],
                                           env=env, timeout=60).strip()
        lock = checkout / "tools/wg_assets.lock.json"
        if (trusted("rev-parse", "HEAD").decode() != revision or trusted("status", "--porcelain", "--ignored", "tools")
                or sha_file(lock) != index["lock"] or sha_file(candidate / "candidate.json") != index["receipt"]):
            raise ContractError(13, "HISTORICAL_VERIFICATION_UNAVAILABLE", revision)
        # Only the trusted index supplies the private evidence and observation time.
        recipe = load(candidate / "candidate.json").get("recipe", {})
        automatic = recipe.get("distribution") == "approved" and "approval" in recipe
        command = ["verify"]
        if automatic:
            grant = Path(index["archived_grant"]).resolve(strict=True)
            gate(sha_file(grant) == recipe["approval"]["grant"]["sha256"], "archived grant changed")
            command = ["audit-archive", "--archived-grant", grant, "--validated-at", index["validated_at"]]
        result = subprocess.check_output([index["python"], "-B", checkout / "tools/wg-assets.py", *command,
                                          "--candidate", candidate.resolve(), "--tool-root", index["tool_root"],
                                          "--tool-lock", lock, "--out", out / "audit"],
                                         env=env, cwd=checkout, timeout=1800)
        verified = json.loads(result.splitlines()[-1])
        if automatic:
            gate(verified["state"] == "audited" and verified["audit_mode"] == "historical"
                 and verified["current_promotion_eligible"] is False and verified["publishable"] is False,
                 "historical authorization verification")
        else:
            gate(verified["state"] == "verified", "historical verification")
        return {"audit_mode": "historical", "current_promotion_eligible": False,
                "original_wg_bytes": "not_run", "revision": revision, "receipt": index["receipt"]}
