"""Best-effort private release observations. This file never writes release metadata."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time

REPLICAS = ("delta_aliyun", "delta_cloud", "delta_tx_prepare", "delta_tx_upload", "delta_tx_install",
            "delta_tx2_prepare", "delta_tx2_upload", "delta_tx2_install", "delta_public")
STEPS = set(REPLICAS) | set("""
    stage preflight budget prepare immutable_fetch immutable_verify base_manifest base_staging_fetch
    base_staging_identity base_fetch base_sha base_package base_version base_cert target_cert
    tool_fetch tool_sha tool_unpack encode header decode reconstruct candidate distribution
    staging_write staging_readback publish_resolve publish_preflight publish_aliyun publish_stable
    publish_write publish_readback publish
    publish_prepare_manifest publish_tx1 publish_tx2 publish_distribution publish_guard publish_keycloak publish_readiness
    staging_tx1 staging_tx2 staging_handoff tx_config
""".split())
REASONS = set("""
    already_published not_reached mandatory_gate_failed interrupted_unknown no_base base_too_old
    base_not_older base_manifest_invalid base_staging_fetch_failed base_staging_identity_failed
    base_fetch_failed base_sha_mismatch base_size_mismatch base_package_mismatch base_version_mismatch
    base_inspection_failed base_signature_invalid base_certificate_mismatch target_identity_failed
    tool_fetch_failed tool_sha_mismatch tool_unpack_failed encode_timeout encode_failed unsupported_header
    patch_too_large decode_timeout decode_failed reconstruction_mismatch candidate_ready immutable_conflict
    immutable_unavailable existing_full_only existing_patch_reused time_budget_exhausted
    staging_absent staging_unreadable staging_identity_failed staging_write_failed staging_readback_failed
    offload_unavailable public_verify_failed staged_delta staged_full_only staged_identity_failed
    publish_preflight_failed manifest_write_failed manifest_readback_failed published_delta
    published_full_only prepare_failed staging_transfer_failed handoff_failed tx_host_key_missing
""".split())
STATES = set("failed incomplete staged_delta staged_full_only published_delta published_full_only already_published".split())
OUTCOMES = {"started", "success", "failure", "skipped", "cancelled"}
SHA = re.compile(r"[0-9a-fA-F]{64}")
COMMIT = re.compile(r"[0-9a-f]{40}")
TAG = re.compile(r"android-v[0-9]+\.[0-9]+\.[0-9]+")
MAX_FILE = 4 * 1024 * 1024


def utc():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def matches(value, pattern):
    return value if isinstance(value, str) and pattern.fullmatch(value) else None


def number(value):
    return value if type(value) is int and 0 < value <= 2**63 - 1 else None


def read_bytes(path):
    with Path(path).open("rb") as source:
        raw = source.read(MAX_FILE + 1)
    if len(raw) > MAX_FILE:
        raise ValueError("file too large")
    return raw


def new_report():
    def run_id(key):
        value = os.getenv(key, "")
        return int(value) if re.fullmatch(r"[0-9]{1,18}", value) else None
    return {
        "schemaVersion": 2,
        "run": {"runId": run_id("GITHUB_RUN_ID"), "attempt": run_id("GITHUB_RUN_ATTEMPT"),
                "phase": os.getenv("DELTA_PHASE") if os.getenv("DELTA_PHASE") in {"stage", "publish"} else None,
                "workflowSha": matches(os.getenv("GITHUB_WORKFLOW_SHA") or os.getenv("DELTA_WORKFLOW_SHA"), COMMIT),
                "policySha": matches(os.getenv("DELTA_POLICY_SHA"), COMMIT),
                "sourceSha": None, "tag": None, "startedAt": utc(), "endedAt": None},
        "target": {}, "preflightSnapshot": None, "effectivePatchBase": None, "budget": None,
        "candidate": None, "steps": {},
        "result": {"state": "incomplete", "reason": "not_reached", "failedStep": None,
                   "jobFailureStep": None, "jobFailureReason": None,
                   "patches": None, "completeness": "incomplete", "productionReadbackVerified": False},
    }


def update(mutate):
    destination = os.getenv("DELTA_DIAGNOSTICS")
    if not destination:
        return
    try:
        path = Path(destination)
        fresh = not path.exists()
        report = new_report() if fresh else json.loads(read_bytes(path))
        if fresh:
            report["initObserved"] = False
        mutate(report)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w", encoding="utf-8") as stream:
            tmp = Path(stream.name)
            try:
                json.dump(report, stream, ensure_ascii=True, allow_nan=False, indent=2)
                stream.write("\n")
                stream.close()
                os.replace(tmp, path)
            finally:
                tmp.unlink(missing_ok=True)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        print("::warning::Android delta diagnostics checkpoint unavailable", file=sys.stderr)


def record(report, name, outcome, reason=None, exit_code=None, http_status=None):
    if name not in STEPS or outcome not in OUTCOMES or reason is not None and reason not in REASONS:
        raise ValueError("invalid checkpoint")
    step = report["steps"].setdefault(name, {})
    if outcome != "started" and step.get("outcome") == outcome:
        if reason is None or step.get("reason") == reason:
            return
    report["currentCheckpoint"] = name
    step["outcome"] = outcome
    if outcome == "started":
        if name in {"stage", "publish"}:
            report["initObserved"] = True
        step.update(startedAt=utc(), startMonotonic=time.monotonic())
    else:
        started = step.pop("startMonotonic", None)
        step.update(endedAt=utc(), durationMs=None if started is None else round((time.monotonic() - started) * 1000))
    if name == "prepare" and outcome == "failure" and reason is None and report["result"]["failedStep"] is None:
        reason = "prepare_failed"
    if reason:
        step["reason"] = reason
        report["result"]["reason"] = reason
    if type(http_status) is int and 100 <= http_status <= 599:
        step["httpStatus"] = http_status
    if exit_code is not None and 0 <= exit_code <= 255:
        step["exitCode"] = exit_code
    if outcome in {"failure", "cancelled"} and report["result"]["failedStep"] is None:
        report["result"]["failedStep"] = name


def observe_snapshot(report, path):
    raw = read_bytes(path)
    snapshot = {"rawSha256": hashlib.sha256(raw).hexdigest(), "versionCode": None, "sha256": None,
                "bytes": None}
    report["preflightSnapshot"] = snapshot
    try:
        data = json.loads(raw)
    except (ValueError, UnicodeError):
        return
    if isinstance(data, dict):
        snapshot.update(versionCode=number(data.get("latestVersionCode")), sha256=matches(data.get("sha256"), SHA),
                        bytes=number(data.get("apkSizeBytes")))


def patch_identities(path):
    data = json.loads(read_bytes(path))
    patches = data.get("patches", [])
    if not isinstance(patches, list):
        raise ValueError("invalid patch list")
    identities = []
    for p in patches:
        fields = {"fromVersionCode": number(p.get("fromVersionCode")), "fromSha256": matches(p.get("fromSha256"), SHA),
                  "sha256": matches(p.get("sha256"), SHA), "size": number(p.get("size"))}
        if None in fields.values():
            raise ValueError("invalid patch identity")
        identities.append(fields)
    return identities


def set_base(report, args):
    if args.source == "immutable_patch_reuse":
        patches = patch_identities(args.evidence)
        if not patches:
            return
        report["effectivePatchBases"] = [
            {"versionCode": patch["fromVersionCode"], "sha256": patch["fromSha256"],
             "baseSource": args.source, "stagingVerified": True, "generationSnapshotKnown": False}
            for patch in patches
        ]
        if len(patches) != 1:
            return
        [patch] = patches
        code, sha, size = patch["fromVersionCode"], patch["fromSha256"], None
    else:
        manifest = json.loads(read_bytes(args.evidence))
        code, sha = number(manifest.get("latestVersionCode")), matches(manifest.get("sha256"), SHA)
        size = number(args.bytes)
    if code and sha:
        snapshot = report.get("preflightSnapshot") or {}
        observed = (snapshot.get("versionCode"), snapshot.get("sha256")) == (code, sha) and bool(snapshot.get("rawSha256"))
        report["effectivePatchBase"] = {"baseSource": args.source, "versionCode": code, "sha256": sha,
                                        "bytes": size, "stagingVerified": True,
                                        "generationSnapshotKnown": args.source == "fresh_preflight" and observed}


def finish(report, state, reason, evidence=None, production_verified=False, incomplete=False):
    result = report["result"]
    if reason:
        result["reason"] = reason
    if evidence:
        result["patches"] = patch_identities(evidence)
    if result["reason"] == "candidate_ready" and state == "staged_delta":
        result["reason"] = "staged_delta"
    if state in {"published_delta", "published_full_only"}:
        if not production_verified or result["patches"] is None or bool(result["patches"]) != (state == "published_delta"):
            raise ValueError("unverified published state")
    unfinished = [name for name, step in report["steps"].items()
                  if name not in {"stage", "publish"} and step["outcome"] == "started"]
    if unfinished and result["failedStep"] is None:
        result["failedStep"] = unfinished[-1]
    cancelled = any(step.get("outcome") == "cancelled" or step.get("processOutcome") == "cancelled"
                    or step.get("interrupted") is True for step in report["steps"].values())
    if (unfinished or cancelled) and reason is None:
        result["reason"] = "interrupted_unknown"
    incomplete = (incomplete or state == "incomplete" or (state == "already_published" and not evidence)
                  or cancelled or bool(unfinished) or not report["initObserved"])
    phase = report["run"]["phase"]
    if phase in report["steps"] and report["steps"][phase]["outcome"] == "started":
        if state == "incomplete":
            record(report, phase, "cancelled" if cancelled else "failure")
        else:
            record(report, phase, "failure" if state == "failed" else "success")
    result.update(state=state, completeness="incomplete" if incomplete else "complete",
                  productionReadbackVerified=production_verified)
    report["run"]["endedAt"] = utc()


def summarize():
    report = json.loads(read_bytes(os.environ["DELTA_DIAGNOSTICS"]))
    result = report["result"]
    state = result["state"] if result["state"] in STATES else "incomplete"
    reason = result["reason"] if result["reason"] in REASONS else "interrupted_unknown"
    completeness = "complete" if result.get("completeness") == "complete" else "incomplete"
    print(f"Android delta: **{state}** ({reason}, {completeness}).")
    if result.get("jobFailureStep"):
        print(f"- Job failure: {result['jobFailureStep']} ({result['jobFailureReason']})")
    for code, candidate in report.get("candidates", {}).items():
        if re.fullmatch(r"[0-9]{1,10}", code):
            print(f"- Baseline {code}: {candidate['outcome']} ({candidate.get('reason', 'distributed')})")
    if (report.get("selectedBases") or {}).get("historyReviewRequired"):
        print("- Historical catalog requires review or fewer than four slots are available.")
    c = report.get("candidate") or {}
    for key in ("targetBytes", "patchBytes", "encodeMs", "decodeMs"):
        if type(c.get(key)) is int:
            print(f"- {key}: {c[key]}")


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    rec = sub.add_parser("record")
    rec.add_argument("step", choices=sorted(STEPS))
    rec.add_argument("outcome", choices=sorted(OUTCOMES))
    rec.add_argument("--reason", choices=sorted(REASONS))
    rec.add_argument("--exit-code", type=int)
    rec.add_argument("--http-status", type=int)
    identity = sub.add_parser("identity")
    for field in ("source", "tag", "target-sha", "cert-sha"):
        identity.add_argument("--" + field)
    for field in ("target-code", "target-bytes"):
        identity.add_argument("--" + field, type=int)
    sub.add_parser("snapshot").add_argument("path")
    base = sub.add_parser("base")
    base.add_argument("source", choices=("fresh_preflight", "immutable_patch_reuse"))
    base.add_argument("evidence")
    base.add_argument("--bytes", type=int)
    budget = sub.add_parser("budget")
    budget.add_argument("remaining", type=int)
    budget.add_argument("reserve", type=int)
    budget.add_argument("unit", type=int)
    sub.add_parser("replicas").add_argument("outcomes")
    end = sub.add_parser("finish")
    end.add_argument("state", choices=sorted(STATES))
    end.add_argument("reason", choices=sorted(REASONS), nargs="?")
    end.add_argument("--evidence")
    end.add_argument("--production-verified", action="store_true")
    end.add_argument("--incomplete", action="store_true")
    job_failure = sub.add_parser("job-failure")
    job_failure.add_argument("step", choices=sorted(STEPS))
    job_failure.add_argument("reason", choices=sorted(REASONS))
    checkpoint = sub.add_parser("publish-patch")
    checkpoint.add_argument("replica", choices=("aliyun", "stable"))
    checkpoint.add_argument("code", type=int)
    checkpoint.add_argument("base_sha")
    checkpoint.add_argument("patch_sha")
    checkpoint.add_argument("outcome", choices=sorted(OUTCOMES))
    checkpoint.add_argument("--exit-code", type=int)
    sub.add_parser("summary")
    args = parser.parse_args()
    if not os.getenv("DELTA_DIAGNOSTICS"):
        return
    if args.command == "summary":
        try:
            summarize()
        except (ValueError, OSError, TypeError, KeyError):
            print("Android delta diagnostics unavailable (incomplete).")
        return

    def apply(report):
        if args.command == "record":
            record(report, args.step, args.outcome, args.reason, args.exit_code, args.http_status)
        elif args.command == "identity":
            for obj, key, val in [(report["run"], "sourceSha", matches(args.source, COMMIT)),
                                  (report["run"], "tag", matches(args.tag, TAG)),
                                  (report["target"], "versionCode", number(args.target_code)),
                                  (report["target"], "bytes", number(args.target_bytes)),
                                  (report["target"], "sha256", matches(args.target_sha, SHA)),
                                  (report["target"], "verifiedCertSha256", matches(args.cert_sha, SHA))]:
                if val is not None:
                    obj[key] = val
        elif args.command == "snapshot":
            observe_snapshot(report, args.path)
        elif args.command == "budget":
            report["budget"] = {"remainingSeconds": args.remaining, "reserveSeconds": args.reserve,
                                "prepareMinutes": args.unit * 2, "uploadMinutes": args.unit * 4,
                                "replicaMinutes": args.unit}
        elif args.command == "base":
            set_base(report, args)
        elif args.command == "replicas":
            outcomes = args.outcomes.split(",")
            if len(outcomes) != len(REPLICAS):
                raise ValueError("invalid outcome count")
            for name, outcome in zip(REPLICAS, outcomes):
                if outcome not in OUTCOMES - {"started"}:
                    raise ValueError("invalid Actions outcome")
                step = report["steps"].setdefault(name, {"durationMs": None})
                if "rawOutcome" not in step and "outcome" in step:
                    step["processOutcome"] = step["outcome"]
                    if step["outcome"] == "started":
                        step.pop("startMonotonic", None)
                        step.update(durationMs=None, interrupted=True)
                step.update(rawOutcome=outcome, outcome=outcome)
                if outcome in {"failure", "cancelled"} and report["result"]["failedStep"] is None:
                    report["result"]["failedStep"] = name
        elif args.command == "job-failure":
            if not report["result"].get("jobFailureStep"):
                report["result"].update(jobFailureStep=args.step, jobFailureReason=args.reason)
        elif args.command == "publish-patch":
            if not number(args.code) or not matches(args.base_sha, SHA) or not matches(args.patch_sha, SHA):
                raise ValueError("invalid Publish patch checkpoint")
            key = f"{args.code}-{args.base_sha}-{args.patch_sha}"
            item = report.setdefault("publishPatches", {}).setdefault(key, {})
            checkpoint = item.setdefault(args.replica, {})
            checkpoint["outcome"] = args.outcome
            if args.outcome == "started":
                checkpoint["startedAt"] = utc()
            else:
                checkpoint["endedAt"] = utc()
                checkpoint["exitCode"] = args.exit_code
        elif args.command == "finish":
            finish(report, args.state, args.reason, args.evidence, args.production_verified, args.incomplete)
    update(apply)


if __name__ == "__main__":
    main()
