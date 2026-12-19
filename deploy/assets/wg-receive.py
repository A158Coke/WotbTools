"""Linux forced command. Role and all filesystem locations come from the host."""
import argparse
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "tools"))
from wg_asset_candidate import LOCK, digest, generator_identity, sha_file
from wg_asset_cli import validate_saved
from wg_asset_source import safe_path
from wg_official import GIB, LANG, fetch, probe
from wg_policy import authorize, fingerprint, gate, policy, validate_diff, verify_isolation, verify_policy
from wg_update_state import REPO, implementation, load, store, target_key, validate_reuse

spec = importlib.util.spec_from_file_location("release", HERE / "wg-candidate-release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)

ROOT = Path("/srv/wotb-assets")
PRIVATE = Path("/srv/wotb-wg-receiver")
HELPER = ROOT / "bin/asset_release.py"
ORIGIN = "https://assets.wotbtools.com"
JOURNAL = ROOT / ".wg-operation.json"
RECEIPTS = ROOT / ".wg-receipts"
CONTROL = Path("/etc/wotb-wg/publish-policy.json")
GRANT = CONTROL.with_name("distribution.json")


def capabilities(role, action):
    gate(action in {"status": {"status"}, "publish": {"publish"}, "recover": {"recover"}}[role],
         "unauthorized action")


def unpack(bundle, dest):
    seen = set()
    total = 0
    with tarfile.open(bundle, mode="r|") as stream:
        for member in stream:
            rel = member.name
            path = safe_path(dest, rel)
            total += member.size
            gate(member.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not member.sparse
                 and 0 <= member.size <= 4 * GIB and total <= 32 * GIB and len(seen) < 100000
                 and rel.casefold() not in seen, "archive entry")
            seen.add(rel.casefold())
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as out:
                shutil.copyfileobj(stream.extractfile(member), out, 1024 ** 2)
                gate(out.tell() == member.size, "incomplete archive")


def receive(req, stream, temp):
    size = req["size"]
    gate(type(size) is int and 0 < size <= 32 * GIB and shutil.disk_usage(temp).free > size * 3 + GIB,
         "upload budget")
    partial = temp / "upload.partial"
    with partial.open("xb") as f:
        while f.tell() < size:
            block = stream.read(min(1024 ** 2, size - f.tell()))
            gate(block, "short upload")
            f.write(block)
        f.flush()
        os.fsync(f.fileno())
    gate(sha_file(partial) == req["sha256"], "upload hash")
    stage = temp / "unpack"
    stage.mkdir()
    unpack(partial, stage)
    receipt = validate_saved(stage, temp / "verify", PRIVATE / "agent")
    gate(receipt["distribution"] == "approved" and "approval" in receipt["recipe"], "automatic approval required")
    validate_diff(load(stage / "evidence/diff.json"))
    verify_isolation(req["isolation"], receipt, req["old"])
    candidate = temp / receipt["candidate_id"]
    # The enclosing temporary directory and evidence remain private. Only pack/
    # is copied into the Caddy tree, and copytree preserves the source modes.
    (stage / "pack").chmod(0o755)
    for path in (stage / "pack").rglob("*"):
        path.chmod(0o755 if path.is_dir() else 0o644)
    stage.rename(candidate)
    release.sync_directory(temp)
    return candidate, receipt


def status():
    control = load(CONTROL)
    if JOURNAL.is_file():
        op = load(JOURNAL)
        receipt = RECEIPTS / (op["operation"] + ".json")
        return {"pending": op["operation"], "phase": load(receipt)["status"] if receipt.exists() else "pending"}
    link, current = release.default(ROOT)
    if control["grant"] is not None:
        gate(sha_file(GRANT) == control["grant"]["sha256"], "origin grant changed")
    result = {"current": current, "link": link, "generation": control["generation"],
              "policy": control["policy"], "grant": control["grant"], "plan": control["plan"],
              "enabled": control["enabled"], "hold": (PRIVATE / "hold.json").exists()}
    # A verified receipt is authoritative even when the SSH response was lost.
    published = []
    for path in RECEIPTS.glob("*.json"):
        op = load(path)
        if "automation" in op and op["command"] == "default" and op["status"] == "verified":
            published.append((path.stat().st_mtime_ns, op))
    if published:
        _, op = max(published, key=lambda row: row[0])
        if op["target"] != current or link != "datasets/" + op["name"]:
            result["hold"] = True
        else:
            subprocess.run([sys.executable, HELPER, "verify", "--pack", ROOT / "releases" / current["release"], "--full"],
                           check=True, timeout=900)
            release.check_public(ORIGIN, ROOT, (link, current), op["protected"])
            recipe = load(ROOT / "current/provenance.json")["recipe"]
            gate(fingerprint(recipe) == op["automation"]["recipe"]
                 and fingerprint(recipe["approval"]) == op["automation"]["approval"], "publication evidence")
            gate(control["deployed_consumers"] == fingerprint(LOCK["consumer_contract"]), "frontend contract")
            result["published"] = {**op["automation"], "operation": op["operation"], "target": current,
                                   "verified": True}
    return result


def forward(control, request):
    gate(control["enabled"] is True and type(request["generation"]) is int
         and request["generation"] == control["generation"], "disabled or generation changed")


def publish(req, candidate, receipt, lock):
    recipe = receipt["recipe"]
    name = receipt["candidate_id"]
    old = req["old"]
    proof = load(candidate / "evidence/input-source-proof.json")
    approval = recipe["approval"]
    observed = status()
    gate(not observed.get("pending") and not observed.get("hold"), "pending or hold")
    if observed.get("published", {}).get("key") == req["key"]:
        gate(observed["current"]["dataset"] == name, "target conflict")
        return observed["published"]
    gate(old == observed["current"] and req["link"] == observed["link"], "stale default")
    implementation(latest=True)
    validate_reuse(receipt, approval, generator_identity(REPO), old, "FETCH_HEAD")

    def guard(current, target):
        control = load(CONTROL)
        forward(control, req)
        gate(not (PRIVATE / "hold.json").exists() and current == old and release.default(ROOT)[0] == req["link"]
             and target["manifest"] == receipt["pack"]["manifest_sha256"]
             and target["content"] == receipt["pack"]["content_digest"], "CAS")
        verify_policy(recipe, proof["records"], GRANT)
        gate(control["policy"] == fingerprint(policy()) and control["grant"] == approval["grant"]
             and control["deployed_consumers"] == fingerprint(LOCK["consumer_contract"]), "deployment mismatch")
        impl = implementation(latest=True)
        manifest, _ = probe()
        key = target_key(fingerprint(manifest), approval["supplements"], impl, approval["grant"], control["plan"])
        gate(key == req["key"] and approval["manifest"] == fingerprint(manifest)
             and manifest["build"] == recipe["source"]["wgcBuild"], "superseded")
        for lang, sha in approval["supplements"].items():
            gate(digest(fetch(LANG + lang + ".yaml", 8 * 1024 ** 2)) == sha, "supplement")
        return {"key": key, "generation": control["generation"], "approval": fingerprint(approval),
                "isolation": req["isolation"]["operation"], "recipe": receipt["recipe_digest"],
                "outputs": receipt["outputs_manifest_sha256"]}

    base = dict(origin=ORIGIN, guard=guard)
    installed = RECEIPTS / (name + ".verified.json")
    if installed.exists():
        saved = load(installed)
        install_op = load(RECEIPTS / (saved["operation"] + ".json"))
        gate(saved["origin"] == ORIGIN and saved["target"] == release.identity(ROOT, name) == install_op["target"]
             and install_op["status"] == "verified" and install_op["command"] == "install-candidate"
             and install_op["automation"]["recipe"] == receipt["recipe_digest"], "install receipt")
        release.check_public(ORIGIN, ROOT, release.default(ROOT), {name: saved["target"]})
    else:
        install = argparse.Namespace(**base, command="install-candidate", candidate=candidate, private_rehearsal=False)
        release.execute(install, ROOT, HELPER, lock)
    switch = argparse.Namespace(**base, command="default", dataset=name, expected_release=receipt["release_id"],
                                expected_manifest_sha256=receipt["pack"]["manifest_sha256"],
                                expected_old_dataset=old["dataset"], expected_old_release=old["release"],
                                expected_old_manifest_sha256=old["manifest"])
    op = release.execute(switch, ROOT, HELPER, lock)
    return {**op["automation"], "operation": op["operation"], "target": op["target"]}


def recover(req, lock):
    operation = req["operation"]
    gate(re.fullmatch("[a-f0-9]{32}", operation) and 0 < len(req["reason"].strip()) <= 256, "operation or reason")
    if JOURNAL.exists():
        pending = load(JOURNAL)
        gate(pending["operation"] == operation, "operation mismatch")
        if pending.get("automation") and not (RECEIPTS / (operation + ".json")).exists():
            store(PRIVATE / "hold.json", {"operation": operation, "reason": "interrupted"})
        release.execute(argparse.Namespace(command="recover-candidate", operation=operation), ROOT, HELPER, lock)
        store(PRIVATE / "audit" / (operation + ".json"), req)
    saved = load(RECEIPTS / (operation + ".json"))
    gate(saved["operation"] == operation, "receipt")
    return {"operation": operation, "status": saved["status"]}


def serve(role, req, stream):
    capabilities(role, req["action"])
    gate(all(p.is_dir() and not p.is_symlink() for p in (ROOT / "datasets", ROOT / "releases")), "origin paths")
    gate(sha_file(HELPER) == next(v["sha256"] for v in LOCK["files"] if v["path"] == "tools/asset_release.py"),
         "helper")
    if role == "status":
        with (ROOT / ".publish.lock").open("rb") as lock:
            fcntl.flock(lock, fcntl.LOCK_SH)
            return status()
    if role == "recover":
        with (ROOT / ".publish.lock").open("r+b") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            return recover(req, lock.fileno())
    with (PRIVATE / "incoming.lock").open("a") as incoming:
        fcntl.flock(incoming, fcntl.LOCK_EX)
        forward(load(CONTROL), req)
        with tempfile.TemporaryDirectory(dir=PRIVATE) as temp:
            candidate, receipt = receive(req, stream, Path(temp))
            with (ROOT / ".publish.lock").open("r+b") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                try:
                    return publish(req, candidate, receipt, lock.fileno())
                except Exception:
                    store(PRIVATE / "hold.json", {"candidate": receipt["candidate_id"], "key": req["key"]})
                    raise


def control(action, reason):
    # Installed as a separate local administrator command. No SSH role can invoke this.
    gate(os.geteuid() == 0 and "SSH_ORIGINAL_COMMAND" not in os.environ and reason.strip(), "local admin")
    with (ROOT / ".publish.lock").open("r+b") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        current = load(CONTROL)
        gate(action in ("disable", "enable", "clear-hold"), "control action")
        if action != "disable":
            gate(not JOURNAL.exists(), "recovery required")
            gate(current["policy"] == fingerprint(policy())
                 and current["deployed_consumers"] == fingerprint(LOCK["consumer_contract"]), "deployment mismatch")
            gate(implementation(latest=True), "main")
            gate(authorize(GRANT, probe()[0]["build"]) == current["grant"], "grant")
        if action == "enable":
            gate(not status().get("hold"), "hold")
        updated = {**current, "generation": current["generation"] + 1, "enabled": action == "enable"}
        store(PRIVATE / "audit" / ("control-" + str(updated["generation"]) + ".json"),
              {"action": action, "reason": reason, "old": current, "new": updated})
        gid = CONTROL.stat().st_gid
        store(CONTROL, updated)
        os.chown(CONTROL, 0, gid)
        os.chmod(CONTROL, 0o640)
        if action == "clear-hold":
            (PRIVATE / "hold.json").unlink(missing_ok=True)


if __name__ == "__main__":
    # Release metadata must be readable by Caddy. Private incoming and receipt
    # directories have explicit 0700 permissions.
    os.umask(0o022)
    if sys.argv[1:] and sys.argv[1] == "control":
        control(*sys.argv[2:])
        sys.exit(0)
    request = sys.stdin.buffer.readline(8193)
    gate(len(request) <= 8192 and request.endswith(b"\n"), "request")
    # Keep helper stdout away from the SSH response channel.
    reply = os.dup(1)
    os.dup2(2, 1)
    result = serve(sys.argv[1], json.loads(request), sys.stdin.buffer)
    os.write(reply, json.dumps(result).encode() + b"\n")
