"""Daily WG job. Only publish and explicit recovery use a write-capable forced command."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import uuid

from wg_asset_candidate import digest, generator_identity, json_bytes, pin_tools, sha_file, verify_candidate
from wg_asset_source import CHANNEL, ContractError, measure_tree
from wg_official import GIB, LANG, acquire, fetch, probe, unpack
from wg_policy import LANGUAGES, authorize, fingerprint, gate, policy, validate_diff, verify_isolation
from wg_update_state import (REPO, baseline, decide, historical, implementation, load, reserve, store,
                             target_key, validate_reuse)

CONFIG = Path("/etc/wotb-wg")
TOOL = REPO / "tools/wg-assets.py"


def remote(action, fields, archive=None):
    command = ["timeout", "-k", "30", "100m", "ssh", "-F", "/etc/wotb-wg/ssh_config", "-T",
               "-oBatchMode=yes", "-oIdentitiesOnly=yes", "-oIdentityAgent=none",
               "-oStrictHostKeyChecking=yes", "-oUserKnownHostsFile=/etc/wotb-wg/known_hosts",
               "-oConnectTimeout=15", "-oServerAliveInterval=20", "-i", os.environ["WG_" + action.upper() + "_KEY"],
               "wg-origin"]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as child:
        try:
            child.stdin.write(json_bytes({"action": action, **fields}))
            if archive:
                with archive.open("rb") as src:
                    shutil.copyfileobj(src, child.stdin, 1024 ** 2)
            child.stdin.close()
            response = child.stdout.read(8193)
            gate(child.wait(timeout=120) == 0 and 0 < len(response) <= 8192, "receiver " + action)
            return json.loads(response)
        except BaseException:
            child.kill()
            raise


def snapshot(root, work, manifest, key, tools):
    dest = root / "snapshots" / key
    if not dest.exists():
        partial = root / "downloads" / key
        partial.parent.mkdir(exist_ok=True)
        acquire(manifest, partial)
        stage = work / "freeze"
        stage.mkdir()
        unpack(partial, stage, manifest["expanded"])
        inputs = measure_tree(stage / "Data")
        store(stage / "inputs.json", inputs)
        dest.parent.mkdir(exist_ok=True)
        stage.rename(dest)
        partial.unlink()
    else:
        inputs = measure_tree(dest / "Data")
        gate(inputs == load(dest / "inputs.json"), "snapshot modified")
    pin_tools(tools, work / "decoder")
    from wotb_sc2 import decode_dvpl
    version = decode_dvpl((dest / "Data/version.txt.dvpl").read_bytes()).decode().strip()
    return dest / "Data", fingerprint(inputs), version


def source(work, build, version, manifest, inputs, supplements, old, grant):
    p = policy()
    base = baseline(old)
    proof = {"schema": "wgc-acquisition-v1", "method": "official-7z", "manifest": manifest,
             "input": inputs, "channel": CHANNEL, "build": build, "supplements": supplements}
    store(work / "acquisition.json", proof)
    records = [{"kind": "wgc-acquisition", "path": "acquisition.json", "sha256": fingerprint(proof)}]
    if grant:
        shutil.copyfile(CONFIG / "distribution.json", work / "distribution.json")
        records.append({"kind": "distribution-authorization", "path": "distribution.json", "sha256": grant["sha256"]})
    cfg = {"schema": "wg-source-v1", "provider": "wg", "platform": "windows", "profile": p["profile"],
           "channel": p["channel"], "source_records": records, "overlays": [], "baseline": base,
           "package": {"state": "not_provided"}, "distribution": "approved" if grant else "private",
           "selection": {"wgc_build": build, "profile": p["profile"], "channel": p["channel"],
                         "documented_client_version": version, "overlays": []},
           "visualRefresh": p["visualRefresh"], "exclusions": p["exclusions"], "approvedRemovals": p["approvedRemovals"],
           "retrieval": {"locator": manifest, "acquisition": "WGC official full install"},
           "supplements": [{"purpose": "mechanic-localization", "language": lang, "path": lang + ".yaml",
                            "allowed_fields": ["title", "description"], "sha256": sha}
                           for lang, sha in sorted(supplements.items())]}
    store(work / "source.json", cfg)


def cli(work, tools, command, *args):
    proc = subprocess.run([sys.executable, TOOL, command, "--tool-lock", TOOL.with_name("wg_assets.lock.json"),
                           "--tool-root", tools, "--out", work / "output", *args],
                          timeout=7200, capture_output=True)
    result = json.loads(proc.stdout.splitlines()[-1])
    if proc.returncode:
        raise ContractError(13, result["errors"][0]["code"], result["stage"])
    return result


def isolated_install(work, candidate, tools, base):
    """Use the real install transaction and versioned HTTP verifier on loopback only."""
    with tempfile.TemporaryDirectory(dir=work) as folder:
        op = Path(folder) / "installed.json"
        env = {k: os.environ[k] for k in ("PATH", "LANG", "CADDY") if k in os.environ}
        env.update(TMPDIR=folder, HOME=folder)
        with (work / "isolation.log").open("ab") as log:
            subprocess.run(["timeout", "-k", "30s", "1800s", "bash", REPO / "deploy/assets/rehearse-wg-candidate.sh",
                            "--http-only", candidate, tools, base, op], stdout=log, stderr=subprocess.STDOUT,
                           env=env, check=True)
        result = load(op)
        gate(re.fullmatch(r"http://127[.]0[.]0[.]1:[0-9]+", result["origin"]), "isolated origin")
        return {k: result[k] for k in ("operation", "command", "status", "target", "default")}


def run(args, report, root, work, config):
    try:
        status = remote("status", {})
    except Exception:
        if args.mode != "check":
            raise ContractError(13, "PRODUCTION_STATUS_UNKNOWN", "status")
        status = {}
    report["status_known"] = bool(status)
    if status.get("pending"):
        report.update(operation=status["pending"], phase=status["phase"])
        raise ContractError(13, "RECOVERY_REQUIRED", status["pending"])
    impl = implementation()
    manifest, raw = probe()
    build = manifest["build"]
    manifest_id = fingerprint(manifest)
    previous = root / "observed.json"
    unchanged = previous.is_file() and load(previous)["manifest"] == manifest_id
    report["source_state"] = "NO_UPDATE" if unchanged else "OBSERVED"
    store(previous, {"manifest": manifest_id, "build": build, "response": raw})
    store(root / "sources" / (build + ".json"), {"manifest": manifest, "sha256": manifest_id, "response": raw})
    replay = args.official_build and args.official_build != build
    if replay:
        gate(args.mode == "dry-run" and re.fullmatch(r"\d+\.\d+\.\d+\.\d+", args.official_build),
             "only cached dry-run can select an older build")
        build = args.official_build
        archive = load(root / "sources" / (build + ".json"))
        manifest, manifest_id, raw = archive["manifest"], archive["sha256"], archive["response"]
        gate(fingerprint(manifest) == manifest_id and manifest["build"] == build
             and (root / "snapshots" / manifest_id).is_dir(), "archived build unavailable")
    report.update(build=build, manifest=manifest_id, response=raw, implementation=impl)
    gate(not status.get("hold"), "publish hold")
    if args.mode == "check":
        if not status:
            raise ContractError(13, "PRODUCTION_STATUS_UNKNOWN", "source observed only")
        return report["source_state"]
    grant = authorize(CONFIG / "distribution.json", build) if config["distribution"] == "approved" else None
    if args.mode == "publish":
        report["generation"] = status["generation"]
        gate(status["enabled"] is True and grant is not None, "publish disabled or private")
    import yaml
    supplements = {}
    for lang in sorted(LANGUAGES):
        cached = root / "sources" / manifest_id / (lang + ".yaml")
        if replay:
            data = cached.read_bytes()
            gate(digest(data) == load(cached.parent / "hashes.json")[lang], "archived supplement")
        else:
            data = fetch(LANG + lang + ".yaml", 8 * 1024 ** 2)
            gate(isinstance(yaml.safe_load(data), dict), "localization format")
            cached.parent.mkdir(parents=True, exist_ok=True)
            cached.write_bytes(data)
        supplements[lang] = digest(data)
        (work / (lang + ".yaml")).write_bytes(data)
    if not replay:
        store(root / "sources" / manifest_id / "hashes.json", supplements)
    if grant:
        gate(status["grant"] == grant and status["policy"] == fingerprint(policy()) and status["plan"] == config["plan"],
             "origin approval mismatch")
    key = target_key(manifest_id, supplements, impl, grant, config["plan"])
    report.update(key=key, supplements=supplements, policy=fingerprint(policy()), grant=grant)
    index = root / "state" / (key + ".json")
    saved = load(index) if index.exists() else None
    if replay:
        # A historical check can never be used as a new forward plan.
        gate(saved and saved.get("candidate"), "historical candidate unavailable")
        path = root / "candidates" / saved["candidate"]
        gate(re.fullmatch("wg-[a-f0-9]{32}", path.name) and path.parent == root / "candidates", "cache index")
        receipt = verify_candidate(path)
        validate_reuse(receipt, saved["approval"], generator_identity(REPO), saved["old"])
        cli(work, root / "agent", "verify", "--candidate", path)
        report["candidate"] = path.name
        return "VERIFIED_CACHED"
    action = decide(status, key, saved)
    if action == "ALREADY_CURRENT":
        report["published"] = status["published"]
        gate(implementation(latest=True) == impl, "main changed")
        if saved and not saved.get("published"):
            store(index, {**saved, "published": status["published"]})
        return action
    old = status["current"]
    report["old"] = old
    gate(re.fullmatch("[a-f0-9]{64}", old["manifest"]), "manifest")
    if not saved:
        saved = {"old": old, "link": status["link"], "snapshot": manifest_id}
        store(index, saved)
    gate(saved["link"] == status["link"] and saved["snapshot"] == manifest_id, "stale target")
    tools = root / "agent"
    base = root / "baselines" / old["manifest"]
    if not base.exists() and re.fullmatch("wg-[a-f0-9]{32}", old["dataset"]):
        base = root / "candidates" / old["dataset"] / "pack"
    gate(base.is_dir() and sha_file(base / "manifest.json") == old["manifest"], "trusted baseline unavailable")
    path = root / "candidates" / saved["candidate"] if saved.get("candidate") else None
    report["cache"] = "reuse" if path else "build"
    reserve(root, (40 if path else 130) * GIB, config["quota_gib"] * GIB)
    if not path:
        data, inputs, version = snapshot(root, work, manifest, manifest_id, tools)
        source(work, build, version, manifest_id, inputs, supplements, old, grant)
        params = ["--source", work / "source.json", "--game-data", data]
        locked = cli(work, tools, "lock-source", *params)
        sample = load(Path(locked["sample_lock"]))
        built = cli(work, tools, "build", *params, "--sample-lock", locked["sample_lock"], "--baseline", base)
        candidate = Path(built["candidate"])
        path = root / "candidates" / candidate.name
        path.parent.mkdir(exist_ok=True)
        if path.exists():
            gate(verify_candidate(candidate) == verify_candidate(path), "candidate conflict")
        else:
            candidate.rename(path)
        saved.update(candidate=path.name, approval=sample["approval"], sample=fingerprint(sample), input=inputs)
        store(index, saved)
    gate(re.fullmatch("wg-[a-f0-9]{32}", path.name) and path.parent == root / "candidates", "cache index")
    receipt = verify_candidate(path)
    gate(receipt["candidate_id"] == path.name, "candidate directory")
    expected = saved["approval"]
    gate(expected["manifest"] == manifest_id and expected["supplements"] == supplements and expected["grant"] == grant
         and receipt["recipe"]["sampleSha256"] == saved["sample"]
         and receipt["recipe"]["source_identity"]["input_manifest_sha256"] == saved["input"], "cache proof")
    validate_reuse(receipt, expected, generator_identity(REPO), old)
    # diff calls validate_saved, including full byte verification and field coverage.
    diff = cli(work, tools, "diff", "--base", base, "--target", path)
    facts = load(Path(diff["result_path"]).with_name("diff.json"))
    validate_diff(facts)
    report.update(inputs=saved["input"], sample=saved["sample"], candidate=path.name,
                  recipe=receipt["recipe_digest"], outputs=receipt["outputs_manifest_sha256"],
                  pack=receipt["pack"]["manifest_sha256"], content=receipt["pack"]["content_digest"],
                  diff=fingerprint(facts), coverage=receipt["field_coverage"]["sha256"])
    isolation = isolated_install(work, path, tools, base)
    verify_isolation(isolation, receipt, old)
    report["isolation"] = isolation
    gate(implementation() == impl, "implementation changed")
    if args.mode == "dry-run":
        gate(implementation(latest=True) == impl, "main changed")
        return "VALIDATED"
    archive = work / "candidate.tar"
    with tarfile.open(archive, "w") as bundle:
        for file in sorted(path.rglob("*")):
            if file.is_file():
                bundle.add(file, arcname=file.relative_to(path).as_posix(), recursive=False)
    gate(implementation(latest=True) == impl and fingerprint(probe()[0]) == manifest_id
         and authorize(CONFIG / "distribution.json", build) == grant, "promotion eligibility")
    request = {"key": key, "old": old, "link": saved["link"], "generation": status["generation"],
               "isolation": isolation, "size": archive.stat().st_size, "sha256": sha_file(archive)}
    report["production_requested"] = True
    published = remote("publish", request, archive)
    gate(published["key"] == key and published["target"]["dataset"] == path.name, "publication receipt")
    report["published"] = published
    store(index, {**saved, "published": published})
    return "PUBLISHED"


def execute(args, report):
    if args.mode == "recover":
        gate(args.operation and args.reason, "recovery requires operation and reason")
        report["production_requested"] = True
        report["recovery"] = remote("recover", {"operation": args.operation, "reason": args.reason})
        return "RECOVERY_QUERIED"
    if args.mode == "historical":
        report["audit"] = historical(load(args.index), args.candidate)
        return "AUDITED"
    config = load(CONFIG / "runner.json")
    root = Path(config["root"]).resolve(strict=True)
    gate(config["distribution"] in ("approved", "private"), "distribution mode")
    gate(not root.is_relative_to(REPO) and not root.is_relative_to(Path("/srv/wotb-assets"))
         and root.stat().st_mode & 0o077 == 0 and root.stat().st_uid == os.getuid(), "private volume")
    with (root / "lease").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        work = root / "runs" / uuid.uuid4().hex
        work.mkdir(parents=True)
        report["attempt_id"] = work.name
        try:
            state = run(args, report, root, work, config)
        except Exception as error:
            report["state"] = "BLOCKED"
            report["error"] = error.entry["code"] if isinstance(error, ContractError) else type(error).__name__
            signature = fingerprint([report.get("manifest"), report["error"], fingerprint(policy())])
            prior = root / "alert.json"
            repeated = prior.is_file() and load(prior)["signature"] == signature
            report["notification"] = "repeated" if repeated else "actions-error"
            if not repeated:
                print("::error::WG update blocked, see sanitized run report", file=sys.stderr)
                store(prior, {"signature": signature})
            if report["production_requested"]:
                try:
                    observed = remote("status", {})
                    for field in ("pending", "phase", "current", "hold", "published"):
                        if field in observed:
                            report[field] = observed[field]
                except Exception:
                    report["outcome"] = "PRODUCTION_STATUS_UNKNOWN"
            raise
        else:
            report["state"] = state
            (root / "alert.json").unlink(missing_ok=True)
            shutil.rmtree(work)
            return state
        finally:
            store(root / "audit" / (work.name + ".json"), {**report, "finish": time.time()})


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("check", "dry-run", "publish", "recover", "historical"))
    parser.add_argument("--official-build", default="")
    parser.add_argument("--operation")
    parser.add_argument("--reason")
    parser.add_argument("--index", type=Path)
    parser.add_argument("--candidate", type=Path)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    report = {"run": os.getenv("GITHUB_RUN_ID"), "attempt": os.getenv("GITHUB_RUN_ATTEMPT"),
              "event": os.getenv("GITHUB_EVENT_NAME"), "revision": os.getenv("GITHUB_SHA"),
              "mode": args.mode, "start": time.time(), "production_requested": False}
    try:
        report["state"] = execute(args, report)
    except Exception as error:
        code = error.entry["code"] if isinstance(error, ContractError) else type(error).__name__
        if args.mode == "historical":
            code = "HISTORICAL_VERIFICATION_UNAVAILABLE"
        report.update(state="BLOCKED", error=code)
        if isinstance(error, ContractError) and error.entry["code"] == "POLICY_REVIEW_REQUIRED":
            report["reason"] = error.entry["actual"]
        print("WG update blocked", code, file=sys.stderr)
        return 1
    finally:
        report["finish"] = time.time()
        store(args.report, report)
    print(report["state"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
