"""Offline replay on original signed APKs, using the release encoder and trusted local records."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tarfile
import tempfile
from types import SimpleNamespace
import time

import android_contract
from apk_signer import signer_fingerprint
import delta_artifact as delta
from delta_zip_compare import compare_apks


class ReplayFailure(ValueError):
    """Stable failure code suitable for the evidence report."""


def require(ok, reason):
    if not ok:
        raise ReplayFailure(reason)


def read_record(path):
    with Path(path).open("rb") as stream:
        raw = stream.read(4 * 1024 * 1024 + 1)
    require(len(raw) <= 4 * 1024 * 1024, "oversized_record")
    result = json.loads(raw)
    require(isinstance(result, dict), "invalid_record")
    return result


def command_output(command, failure):
    try:
        return subprocess.check_output(command, stderr=subprocess.DEVNULL, text=True,
                                       errors="replace", timeout=120)
    except (OSError, subprocess.SubprocessError) as exc:
        raise ReplayFailure(failure) from exc


def verify_apk(apk, evidence_path, args, released=True):
    record = read_record(evidence_path)
    version, code = record.get("versionName"), record.get("versionCode")
    require(isinstance(version, str) and re.fullmatch(r"(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})", version),
            "invalid_version")
    require(delta.integer(code) and code == android_contract.version_code(tuple(map(int, version.split(".")))),
            "invalid_version")
    sha, size, source = record.get("sha256"), record.get("apkSizeBytes"), record.get("sourceSha")
    name, tag = f"wotbtools-android-v{version}.apk", f"android-v{version}"
    require(isinstance(sha, str) and delta.SHA.fullmatch(sha) and delta.integer(size), "invalid_apk_identity")
    require(isinstance(source, str) and re.fullmatch(r"[a-f0-9]{40}", source)
            and record.get("tag") == tag and record.get("apkName") == name
            and record.get("apkUrl") == delta.BASE_URL + name, "invalid_release_identity")
    if released:
        commit = command_output(["git", "-C", str(args.repository), "rev-parse", "--verify",
                                 f"refs/tags/{tag}^{{commit}}"], "release_tag_unavailable").strip()
        require(source == commit, "release_tag_mismatch")
    require(apk.stat().st_size == size and delta.digest(apk) == sha, "apk_identity_mismatch")
    badging = command_output([args.aapt, "dump", "badging", str(apk)], "apk_inspection_failed")
    try:
        android_contract.validate_apk_version(badging, version)
    except SystemExit as exc:
        raise ReplayFailure("apk_package_or_version_mismatch") from exc
    certs = command_output([args.apksigner, "verify", "--print-certs", str(apk)], "apk_signature_invalid")
    try:
        fingerprint = signer_fingerprint(certs)
    except ValueError as exc:
        raise ReplayFailure("apk_signer_unrecognized") from exc
    require(fingerprint == args.cert_sha256, "apk_signer_mismatch")
    return {"versionCode": code, "sha256": sha, "bytes": size, "versionName": version,
            "tag": tag, "sourceSha": source, "releaseTagVerified": released,
            "package": "com.wotbtools.app", "signerSha256": args.cert_sha256,
            "identityRecordSha256": delta.digest(evidence_path)}


def verify_generation(args, base, target):
    """Only evidence from the attempt that selected and actually encoded this base counts."""
    require(args.production_snapshot and args.stage_diagnostics and args.stage_run_id and args.stage_attempt,
            "generation_evidence_missing")
    raw = read_record(args.production_snapshot)
    diagnostic = read_record(args.stage_diagnostics)
    run, observed = diagnostic["run"], diagnostic["preflightSnapshot"]
    generated_target = diagnostic["target"]
    snapshot_sha = delta.digest(args.production_snapshot)
    require(all(isinstance(part, dict) for part in (run, observed, generated_target)) and run.get("phase") == "stage"
            and (run.get("runId"), run.get("attempt")) == (args.stage_run_id, args.stage_attempt)
            and (run.get("sourceSha"), run.get("tag")) == (target["sourceSha"], target["tag"])
            and observed.get("rawSha256") == snapshot_sha
            and (generated_target.get("versionCode"), generated_target.get("sha256")) == (target["versionCode"], target["sha256"]),
            "generation_evidence_mismatch")
    if diagnostic.get("schemaVersion") == 1:
        used = diagnostic["effectivePatchBase"]
        require(used.get("baseSource") == "fresh_preflight" and used.get("stagingVerified") is True
                and used.get("generationSnapshotKnown") is True
                and (observed.get("versionCode"), observed.get("sha256")) == (base["versionCode"], base["sha256"])
                and (used.get("versionCode"), used.get("sha256")) == (base["versionCode"], base["sha256"])
                and (raw.get("latestVersionCode"), raw.get("sha256")) == (base["versionCode"], base["sha256"])
                and diagnostic.get("steps", {}).get("encode", {}).get("outcome") in {"success", "failure"},
                "generation_evidence_mismatch")
    elif diagnostic.get("schemaVersion") == 2:
        selection = diagnostic["selectedBases"]
        candidate = diagnostic["candidates"][str(base["versionCode"])]
        require(selection.get("productionSnapshotSha256") == snapshot_sha
                and any(b.get("versionCode") == base["versionCode"] and b.get("sha256") == base["sha256"]
                        for b in selection["selected"])
                and candidate.get("source") in {"production", "priority", "history"}
                and candidate.get("baseSha256") == base["sha256"] and candidate.get("stagingVerified") is True
                and type(candidate.get("measurements", {}).get("encodeMs")) is int,
                "generation_evidence_mismatch")
    else:
        raise ReplayFailure("generation_evidence_mismatch")
    return snapshot_sha


@contextmanager
def release_encoder(archive_path, output):
    require(platform.system() == "Linux" and platform.machine() in {"x86_64", "amd64"}, "unsupported_encoder_host")
    require(delta.digest(archive_path) == delta.TOOL_ARCHIVE_SHA256, "encoder_archive_mismatch")
    with tempfile.TemporaryDirectory(dir=output) as temp, tarfile.open(archive_path, "r:gz") as archive:
        member = archive.getmember("xdelta3-3.2.2-linux-x86_64/xdelta3")
        require(member.isfile(), "invalid_encoder_archive")
        executable = Path(temp) / "xdelta3"
        with archive.extractfile(member) as source, executable.open("xb") as dest:
            shutil.copyfileobj(source, dest)
        executable.chmod(0o700)
        yield executable


def replay(args, report):
    require(re.fullmatch("[a-f0-9]{64}", args.cert_sha256), "invalid_signer_pin")
    report["base"] = verify_apk(args.base_apk, args.base_staging, args)
    report["target"] = verify_apk(args.target_apk, args.target_staging, args, args.pair_kind != "candidate")
    base, target = report["base"], report["target"]
    require(delta.MIN_BASE_CODE <= base["versionCode"] < target["versionCode"], "unsupported_base")
    if args.pair_kind == "historical_verified":
        report["productionSnapshotSha256"] = verify_generation(args, base, target)
        report["historicalBaseVerified"] = True
    elif args.production_snapshot or args.stage_diagnostics:
        raise ReplayFailure("snapshot_requires_historical_mode")
    require(1 <= args.timeout_seconds <= 3600, "invalid_timeout")
    measurements = report["measurements"]
    report["limitBytes"] = target["bytes"] // delta.MAX_DELTA_RATIO_DENOMINATOR
    report["tool"] = {"version": "3.2.2", "archiveSha256": delta.TOOL_ARCHIVE_SHA256,
                      "encodeOptions": list(delta.ENCODE_OPTIONS), "algorithm": delta.ALGORITHM}
    with release_encoder(args.tool_archive, args.out) as executable, tempfile.TemporaryDirectory(dir=args.out) as temp:
        manifest = Path(temp) / "base.json"
        manifest.write_text(json.dumps({"latestVersionCode": base["versionCode"], "sha256": base["sha256"]}))
        delta.build(SimpleNamespace(base_manifest=str(manifest), base_file=str(args.base_apk),
                                    target=str(args.target_apk), target_code=target["versionCode"],
                                    target_sha=target["sha256"], xdelta=str(executable),
                                    output_dir=str(args.out), output=str(args.out / "metadata.json"),
                                    deadline=time.monotonic() + args.timeout_seconds, measurements=measurements))
    if measurements["reason"] == "patch_too_large":
        analysis = compare_apks(args.base_apk, args.target_apk)
        (args.out / "zip-comparison.json").write_text(json.dumps(analysis, indent=2), encoding="utf-8")
    report["result"] = measurements["reason"]


def replay_pair(args):
    report = {"schemaVersion": 1, "pairKind": args.pair_kind, "historicalBaseVerified": False,
              "stageRunId": args.stage_run_id, "stageAttempt": args.stage_attempt,
              "host": {"os": platform.system(), "release": platform.release(), "arch": platform.machine()},
              "jni": "not_run", "measurements": {}, "result": "incomplete"}
    try:
        replay(args, report)
    except ReplayFailure as exc:
        report["result"] = str(exc)
    except (OSError, KeyError, TypeError, AttributeError, ValueError, tarfile.TarError, subprocess.SubprocessError):
        reason = report["measurements"].get("reason")
        report["result"] = reason if reason and reason not in {"patch_too_large", "candidate_ready"} else "invalid_input_or_tool_failure"
    delta.atomic_json(args.out / "report.json", report)
    return report


def batch(args):
    manifest = read_record(args.base_list)
    rows = manifest.get("bases")
    require(isinstance(rows, list) and 1 <= len(rows) <= delta.MAX_PATCHES, "invalid_batch")
    results = []
    for index, row in enumerate(rows, 1):
        output = args.out / f"pair-{index}"
        output.mkdir()
        pair = SimpleNamespace(**(vars(args) | {"base_apk": Path(row["apk"]),
                                              "base_staging": Path(row["staging"]), "out": output}))
        report = replay_pair(pair)
        results.append({"index": index, "baseVersionCode": (report.get("base") or {}).get("versionCode"),
                        "result": report["result"], "measurements": report["measurements"],
                        "report": f"{output.name}/report.json"})
    delta.atomic_json(args.out / "summary.json", {"pairs": results})
    return all(result["result"] in {"candidate_ready", "patch_too_large"} for result in results)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("target-apk", "target-staging", "tool-archive", "out"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--base-apk", type=Path)
    parser.add_argument("--base-staging", type=Path)
    parser.add_argument("--base-list", type=Path, help="JSON object with a bases array of up to four {apk, staging} pairs")
    parser.add_argument("--repository", type=Path, default=Path(__file__).resolve().parents[2],
                        help="Offline repository containing the trusted original release tags")
    parser.add_argument("--pair-kind", required=True, choices=("historical_verified", "candidate", "exploratory"))
    parser.add_argument("--cert-sha256", required=True, type=str.lower, help="Independently trusted production certificate digest")
    parser.add_argument("--production-snapshot", type=Path)
    parser.add_argument("--stage-diagnostics", type=Path)
    parser.add_argument("--stage-run-id", type=int)
    parser.add_argument("--stage-attempt", type=int)
    parser.add_argument("--aapt", default="aapt")
    parser.add_argument("--apksigner", default="apksigner")
    parser.add_argument("--timeout-seconds", type=int, default=1200)
    args = parser.parse_args()
    if args.base_list and (args.base_apk or args.base_staging) or not args.base_list and not (args.base_apk and args.base_staging):
        parser.error("specify --base-list or both --base-apk and --base-staging")
    os.environ.pop("DELTA_DIAGNOSTICS", None)  # Replay evidence belongs only to this output.
    try:
        args.out.mkdir(exist_ok=False)
    except OSError:
        parser.exit(2, "Output must be a new directory under an existing writable parent.\n")
    if args.base_list:
        try:
            return 0 if batch(args) else 1
        except (KeyError, TypeError, OSError, ValueError):
            parser.exit(2, "Invalid replay batch.\n")
    report = replay_pair(args)
    print(report["result"])
    return 0 if report["result"] in {"candidate_ready", "patch_too_large"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
