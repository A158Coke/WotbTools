"""Append a verified delta to the current Android release without changing its staged identity."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import tempfile
import time
from types import SimpleNamespace

import delta_artifact as delta
from delta_baselines import CATALOG_PATH, archived_base
from replay_delta import verify_apk
from stage_delta import ALIYUN_DOWNLOAD, distributed, fetch, get_tool, install_patch, latest_tool, prepare_base
from tx_artifact_transfer import REPLICAS, pinned_ssh, run_bounded, transfer


SCRIPTS = Path("scripts/android-release")
HOST_SCRIPT = SCRIPTS / "backfill-origin.sh"
STAGING_SCRIPT = SCRIPTS / "staging-evidence.sh"
MAX_METADATA_BYTES = 32768
VERSION = re.compile(r"(0|[1-9][0-9]{0,3})[.](0|[1-9][0-9]{0,2})[.](0|[1-9][0-9]{0,2})")


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def origin_call(replica, script, arguments):
    with pinned_ssh(replica) as (ssh, redact), script.open("rb") as source:
        command = shlex.join(["timeout", "-k", "1", "40", "bash", "-s", "--", *arguments])
        result = run_bounded([*ssh, command], time.monotonic() + 45, stdin=source, redact=redact,
                             stdout_limit=2 * MAX_METADATA_BYTES)
    if result.exit_code:
        raise ValueError(f"{replica}: {arguments[0]} failed (exit {result.exit_code}) {result.stderr.strip()}")
    return result.stdout


def host_args(replica, action, name):
    root, served = REPLICAS[replica]
    return [action, served, root + "/.deploy.lock", name, "25"]


def read_origin(replica, name):
    return base64.b64decode(origin_call(replica, HOST_SCRIPT, host_args(replica, "read", name)), validate=True)


def verify_patch_origin(replica, patch):
    root, served = REPLICAS[replica]
    name = patch["url"].rsplit("/", 1)[-1]
    origin_call(replica, STAGING_SCRIPT,
                ["read-patch", served, root + "/.deploy.lock", name, patch["sha256"], str(patch["size"])])


def get_public(name, path):
    result, _ = fetch(delta.BASE_URL + name, path, time.monotonic() + 40, MAX_METADATA_BYTES)
    if result.exit_code:
        raise ValueError(f"Public download failed for {name} (exit {result.exit_code})")
    return path.read_bytes()


def staging_identity(target_version, scratch):
    name = f"wotbtools-android-v{target_version}.staging.json"
    path = scratch / "target-staging.json"
    raw = get_public(name, path)
    for replica in REPLICAS:
        if read_origin(replica, name) != raw:
            raise ValueError(f"{replica}: target staging evidence differs from public staging")
    staged = json.loads(raw)
    apk = f"wotbtools-android-v{target_version}.apk"
    if (staged["versionName"] != target_version or staged["apkName"] != apk
            or staged["apkUrl"] != delta.BASE_URL + apk or staged["tag"] != f"android-v{target_version}"):
        raise ValueError("Target staging filename, tag or version does not match the requested release")
    return path, raw, staged


def checked_patches(manifest, staged):
    expected = {
        "schemaVersion": 1, "latestVersionCode": staged["versionCode"], "latestVersionName": staged["versionName"],
        "sourceSha": staged["sourceSha"], "apkUrl": staged["apkUrl"], "nativeBridgeVersion": staged["nativeBridgeVersion"],
        "sha256": staged["sha256"], "apkSizeBytes": staged["apkSizeBytes"],
    }
    if type(manifest) is not dict or any(
            type(manifest.get(field)) is not type(value) or manifest[field] != value
            for field, value in expected.items()):
        raise ValueError("Requested target differs from the current production APK or staged identity")
    original = delta.validate(staged, staged["versionCode"], staged["sha256"], staged["apkSizeBytes"])
    published = delta.validate(manifest, staged["versionCode"], staged["sha256"], staged["apkSizeBytes"])
    if published[:len(original)] != original:
        raise ValueError("Production changed the original staging patch list")
    return original, published


def record_name(staged, patch):
    return f"wotbtools-android-v{staged['versionName']}.delta-{patch['fromVersionCode']}.staging.json"


def record_for(staged, staged_raw, patch):
    return {"schemaVersion": 1, "targetVersionCode": staged["versionCode"], "targetSha256": staged["sha256"],
            "stagingSha256": sha(staged_raw), "patch": patch}


def verify_published(manifest, staged, staged_raw):
    original, published = checked_patches(manifest, staged)
    for patch in published[len(original):]:
        expected = record_for(staged, staged_raw, patch)
        name = record_name(staged, patch)
        records = [read_origin(replica, name) for replica in REPLICAS]
        if records[0] != records[1] or json.loads(records[0]) != expected:
            raise ValueError(f"Origin supplement evidence differs for baseline {patch['fromVersionCode']}")
        for replica in REPLICAS:
            verify_patch_origin(replica, patch)


def verify_origin_manifests(public):
    origins = {replica: json.loads(read_origin(replica, "version.json")) for replica in REPLICAS}
    mismatches = [replica for replica, manifest in origins.items() if manifest != public]
    if mismatches:
        raise ValueError(
            f"Production manifest differs on {', '.join(mismatches)}. "
            "If a delta backfill partially committed, rerun it with the same target and baseline."
        )


def plan_append(origins, public, staged, patch):
    if public not in origins.values():
        raise ValueError("Public manifest differs from both origin manifests")
    plans = []
    for manifest in origins.values():
        _, patches = checked_patches(manifest, staged)
        existing = next((entry for entry in patches if entry["fromVersionCode"] == patch["fromVersionCode"]), None)
        if existing is not None and existing != patch:
            raise ValueError("The baseline already has different advertised patch bytes")
        planned = manifest if existing is not None else {**manifest, "patches": [*patches, patch]}
        checked_patches(planned, staged)
        plans.append(planned)
    if plans[0] != plans[1]:
        raise ValueError("Origin manifests differ beyond the requested addition")
    return plans[0]


def find_baseline(name):
    if not VERSION.fullmatch(name):
        raise ValueError("Specify an explicit X.Y.Z baseline")
    catalog = json.loads(CATALOG_PATH.read_bytes())
    entries = [entry for entry in catalog["baselines"] if entry["versionName"] == name]
    if len(entries) != 1:
        raise ValueError("Baseline must have one reviewed production release record in the delta catalog")
    return archived_base(entries[0], CATALOG_PATH.parent)


def build_patch(base, target, target_evidence, scratch):
    target_apk = scratch / target["apkName"]
    result, _ = fetch(ALIYUN_DOWNLOAD + target["apkName"], target_apk,
                      time.monotonic() + 300, target["apkSizeBytes"])
    if result.exit_code:
        raise ValueError("Verified target APK could not be read from Aliyun")
    cert = os.environ["ANDROID_SIGNING_CERT_SHA256"].replace(":", "").lower()
    aapt, signer = latest_tool("aapt"), latest_tool("apksigner")
    args = SimpleNamespace(repository=Path.cwd(), aapt=str(aapt), apksigner=str(signer), cert_sha256=cert)
    verify_apk(target_apk, target_evidence, args)
    subprocess.run(["git", "merge-base", "--is-ancestor", target["sourceSha"], "origin/main"], check=True)
    source = prepare_base(base, scratch, time.monotonic() + 300, target["apkSizeBytes"], cert, aapt, signer, {})
    base_doc = scratch / "delta-base.json"
    delta.atomic_json(base_doc, {"latestVersionCode": base["versionCode"], "sha256": base["sha256"]})
    output = Path("release-staging")
    output.mkdir(exist_ok=True)
    args = SimpleNamespace(target=str(target_apk), target_code=target["versionCode"], target_sha=target["sha256"],
                           base_file=str(source), base_manifest=base_doc, output_dir=output, output=None,
                           xdelta=get_tool(scratch, time.monotonic() + 90), measurements={}, deadline=time.monotonic() + 180)
    patches = delta.build_for_target(args, target["sha256"], target["apkSizeBytes"])["patches"]
    if not patches:
        raise ValueError("Rebuilt delta exceeds the Android release size limit")
    return patches[0]


def fresh():
    subprocess.run(["bash", "deploy/check-production-freshness.sh", os.environ["GITHUB_SHA"],
                    os.environ["GITHUB_EVENT_NAME"], os.environ["GITHUB_REF"], os.environ["GITHUB_SHA"]], check=True)


def apply_backfill(patch, staged, staged_raw, originals, planned, scratch):
    name = record_name(staged, patch)
    record = scratch / name
    delta.atomic_json(record, record_for(staged, staged_raw, patch))
    result = {"distribution": {}}
    fresh()
    install_patch(patch, time.monotonic() + 20 * 60, result, scratch)
    delta.atomic_json(Path(os.environ["RUNNER_TEMP"]) / "backfill-distribution.json", result)
    if not distributed(result):
        raise ValueError(f"Patch distribution failed in {result.get('firstFailure', 'an unknown step')}")
    for replica in REPLICAS:
        outcome = transfer(replica, record, delta.digest(record), record.stat().st_size, time.monotonic() + 180)
        if outcome.get("install", {}).get("outcome") != "success":
            raise ValueError(f"{replica}: supplement evidence was not installed")
    verify_published(planned, staged, staged_raw)
    fresh()
    current = json.loads(get_public("version.json", scratch / "before-write.json"))
    if current not in (json.loads(raw) for raw in originals.values()):
        raise ValueError("Public manifest changed before commit")
    raw = (json.dumps(planned, ensure_ascii=False, indent=2) + "\n").encode()
    if len(raw) > MAX_METADATA_BYTES:
        raise ValueError("Combined production manifest is too large")
    payload = base64.b64encode(raw).decode()
    for replica, original in originals.items():
        origin_call(replica, HOST_SCRIPT,
                    [*host_args(replica, "write", "version.json"), sha(original), sha(raw), payload])
    for replica in REPLICAS:
        if read_origin(replica, "version.json") != raw:
            raise ValueError(f"{replica}: production readback differs from prepared bytes")
    for attempt in range(4):
        if json.loads(get_public("version.json", scratch / "after-write.json")) == planned:
            return
        if attempt < 3:
            time.sleep(3)
    raise ValueError("Public manifest readback differs from the verified origin manifests")


def backfill(version, baseline, apply):
    if not VERSION.fullmatch(version) or os.environ.get("GITHUB_REF") != "refs/heads/main":
        raise ValueError("Dispatch from main with an explicit production target X.Y.Z")
    fresh()
    base = find_baseline(baseline)
    with tempfile.TemporaryDirectory(dir=os.environ["RUNNER_TEMP"], prefix="delta-backfill-") as directory:
        scratch = Path(directory)
        evidence, staged_raw, staged = staging_identity(version, scratch)
        if version != staged["versionName"] or base["versionCode"] >= staged["versionCode"]:
            raise ValueError("Baseline must precede the explicitly selected target")
        originals = {replica: read_origin(replica, "version.json") for replica in REPLICAS}
        origins = {replica: json.loads(raw) for replica, raw in originals.items()}
        public = json.loads(get_public("version.json", scratch / "production.json"))
        if public not in origins.values():
            raise ValueError("Public manifest differs from both origin manifests")
        first, second = origins.values()
        verify_published(first, staged, staged_raw)
        agreed = first == second
        if not agreed:
            verify_published(second, staged, staged_raw)
        present = next((patch for patch in public.get("patches", []) if patch["fromVersionCode"] == base["versionCode"]), None)
        if agreed and present:
            if present["fromSha256"] != base["sha256"]:
                raise ValueError("An advertised patch for this version uses a different baseline identity")
            print("Requested baseline is already advertised by both origins")
            return
        patch = build_patch(base, staged, evidence, scratch)
        planned = plan_append(origins, public, staged, patch)
        print(json.dumps({"mode": "apply" if apply else "dry-run", "target": version, "patch": patch}, indent=2))
        if apply:
            apply_backfill(patch, staged, staged_raw, originals, planned, scratch)
            print("Production delta addition verified")


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run")
    run.add_argument("version")
    run.add_argument("baseline")
    run.add_argument("--apply", action="store_true")
    check = commands.add_parser("verify-published")
    check.add_argument("production", type=Path)
    check.add_argument("staging", type=Path)
    origins = commands.add_parser("verify-origin-manifests")
    origins.add_argument("production", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "run":
            backfill(args.version, args.baseline, args.apply)
        elif args.command == "verify-published":
            raw = args.staging.read_bytes()
            verify_published(json.loads(args.production.read_bytes()), json.loads(raw), raw)
        else:
            verify_origin_manifests(json.loads(args.production.read_bytes()))
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Android delta backfill: {error}\n")


if __name__ == "__main__":
    main()
