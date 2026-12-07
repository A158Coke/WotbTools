"""Attempt each Stage baseline independently and retain only proven distributions."""
import argparse
from pathlib import Path
from types import SimpleNamespace
import json
import os
import shutil
import signal
import tempfile
import time

from apk_signer import signer_fingerprint
from delta_artifact import (BASE_URL, MAX_PATCHES, ReleaseIdentityError, TOOL_ARCHIVE_SHA256,
                            TOOL_ARCHIVE_URL, atomic_json, build_for_target, digest, validate)
from delta_baselines import freeze
from delta_diagnostics import update, utc
from tx_artifact_transfer import REPLICAS, run_bounded, transfer

SCRIPTS = Path("scripts/android-release")
TARGET = Path("android/app/build/outputs/apk/release/app-release.apk")
STAGING = Path("release-staging")
ALIYUN_DOWNLOAD = "https://assets.wotbtools.com/android/"
MIN_PATH_SECONDS = 7 * 60
MAX_PATH_SECONDS = 23 * 60
REQUIRED = {"aliyun", "cloud", "tx1", "tx2", "stable"}


class CandidateUnavailable(ValueError):
    pass


def event(command, deadline, env=None):
    result = run_bounded(command, deadline, env=env, redact=(
        os.getenv("TSINGHUA_CLOUD_TOKEN"), os.getenv("ALI_HOST"), os.getenv("ALI_USER")))
    return result, {"outcome": "success" if result.exit_code == 0 else "failure", "exitCode": result.exit_code,
                    "timedOut": result.timed_out, "startedAt": result.started, "endedAt": result.ended,
                    "stderr": result.stderr}


def share_deadline(deadline, fraction):
    return min(deadline, time.monotonic() + max(0, deadline - time.monotonic()) * fraction)


def fetch(url, path, deadline, size):
    return event(["curl", "--disable", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
                  "--max-redirs", "3", "--retry", "1", "--connect-timeout", "10",
                  "--max-filesize", str(size), "-o", str(path), url], deadline)


def budget_for(deadline, later_reserved):
    available = deadline - time.monotonic() - later_reserved
    if available < MIN_PATH_SECONDS:
        return None
    return time.monotonic() + min(available, MAX_PATH_SECONDS)


def promote(result, runner):
    atomic_json(runner / f"delta-result-{result['versionCode']}.json", result)
    update(lambda report: report.setdefault("candidates", {}).update({str(result["versionCode"]): result}))


def distributed(result):
    replicas = result.get("distribution", {})
    return replicas.keys() == REQUIRED and all(v["outcome"] == "success" for v in replicas.values())


def install_patch(patch, cutoff, result, scratch):
    name = patch["url"].rsplit("/", 1)[-1]
    sha, size = patch["sha256"], patch["size"]
    distribution = result["distribution"]
    env = dict(os.environ, RUNNER_TEMP=str(scratch), DOWNLOAD_NAME=name, DOWNLOAD_SHA=sha,
               STEP_DELTA_PATCHNAME=name, STEP_DELTA_PATCHSHA=sha, STEP_DELTA_PATCHSIZE=str(size))
    env.pop("DELTA_DIAGNOSTICS", None)
    gates = [("aliyun", "steps/install-aliyun-download.sh", 2), ("cloud", "stage-21-upload-delta.sh", 3),
             ("tx1", None, 2), ("tx2", None, 2), ("stable", "stage-22-verify-delta.sh", 2)]
    weights = sum(weight for _, _, weight in gates)
    for replica, script, weight in gates:
        lane = share_deadline(cutoff, weight / weights)
        weights -= weight
        if script:
            outcome, details = event(["bash", str(SCRIPTS / script)], lane, env)
            distribution[replica] = details
            if outcome.exit_code == 65:
                raise ReleaseIdentityError(f"immutable {replica} artifact conflicts with {name}")
        else:
            try:
                phases = transfer(replica, STAGING / name, sha, size, lane)
            except ReleaseIdentityError:
                raise
            except (OSError, ValueError):
                phases = {"prepare": {"outcome": "failure", "reason": "ssh_configuration_or_process_failed"}}
            ok = all(phases.get(phase, {}).get("outcome") == "success"
                     for phase in ("prepare", "capacity", "download", "install"))
            distribution[replica] = {"outcome": "success" if ok else "failure", "steps": phases}
        if distribution[replica]["outcome"] == "failure":
            result.setdefault("firstFailure", replica)


def get_tool(runner, deadline):
    archive = runner / "xdelta3.tar.gz"
    tool = runner / "xdelta3-3.2.2-linux-x86_64/xdelta3"
    download, _ = fetch(TOOL_ARCHIVE_URL, archive, deadline, 20 * 1024 * 1024)
    if download.exit_code:
        raise CandidateUnavailable("tool_fetch_failed")
    if digest(archive) != TOOL_ARCHIVE_SHA256:
        raise CandidateUnavailable("tool_sha_mismatch")
    unpack, _ = event(["tar", "-xzf", str(archive), "-C", str(runner)], deadline)
    if unpack.exit_code or not os.access(tool, os.X_OK):
        raise CandidateUnavailable("tool_unpack_failed")
    return tool


def verify_signer(signer, path, deadline):
    result = run_bounded([str(signer), "verify", "--print-certs", str(path)], deadline)
    if result.exit_code:
        raise CandidateUnavailable("base_signature_invalid")
    try:
        return signer_fingerprint(result.stdout)
    except ValueError as error:
        raise CandidateUnavailable("base_signature_invalid") from error


def latest_tool(name):
    def version(path):
        return tuple(int(part) for part in path.parent.name.replace("-", ".").split(".") if part.isdigit())
    tools = list(Path(os.environ["ANDROID_HOME"], "build-tools").glob(f"*/{name}"))
    if not tools:
        raise ReleaseIdentityError(f"Android build tool unavailable: {name}")
    return max(tools, key=version)


def fetch_base_apk(base, path, deadline, expected, budget, result):
    stable = base["apkUrl"]
    aliyun = ALIYUN_DOWNLOAD + stable.rsplit("/", 1)[-1]
    attempts = result["apkFetchAttempts"] = {}
    for replica, url, cutoff in (
        ("stable", stable, share_deadline(deadline, 0.5)),
        ("aliyun", aliyun, deadline),
    ):
        path.unlink(missing_ok=True)
        fetched, attempt = fetch(url, path, cutoff, budget)
        attempts[replica] = result["apkFetch"] = attempt
        if fetched.exit_code:
            reason = "base_fetch_failed"
        elif expected is not None and path.stat().st_size != expected:
            reason = "base_size_mismatch"
        elif digest(path) != base["sha256"]:
            reason = "base_sha_mismatch"
        else:
            result["apkSource"] = replica
            return
        attempt.update(outcome="failure", reason=reason)
    raise CandidateUnavailable(reason)


def prepare_base(base, scratch, deadline, size, cert, aapt, signer, result):
    staging_path = scratch / "base-staging.json"
    base_apk = scratch / "base.apk"
    code = base["versionCode"]
    staging_url = base["apkUrl"].removesuffix(".apk") + ".staging.json"
    fetched, result["stagingFetch"] = fetch(staging_url, staging_path, share_deadline(deadline, 0.22), 4 * 1024 * 1024)
    if fetched.exit_code:
        raise CandidateUnavailable("base_staging_fetch_failed")
    staging = json.loads(staging_path.read_bytes())
    if not isinstance(staging, dict) or any(
        staging.get(key) != base[key] for key in ("versionCode", "versionName", "sha256")
    ):
        raise CandidateUnavailable("base_staging_identity_failed")
    if "sourceSha" in base:
        tag, _ = event(["git", "rev-parse", "--verify", f"refs/tags/{base['tag']}^{{commit}}"], deadline)
        if tag.exit_code or tag.stdout.strip() != base["sourceSha"] or staging.get("sourceSha") != base["sourceSha"]:
            raise CandidateUnavailable("base_staging_identity_failed")
    expected = base["apkSizeBytes"] or staging.get("apkSizeBytes")
    if expected is not None and (type(expected) is not int or not 0 < expected <= 2_100_000_000
                                 or staging.get("apkSizeBytes", expected) != expected):
        raise CandidateUnavailable("base_size_mismatch")
    base_budget = expected or 2_100_000_000
    if shutil.disk_usage(scratch).free < base_budget + size + 2 * MAX_PATCHES * (size // 10):
        raise CandidateUnavailable("disk_budget_unavailable")
    fetch_base_apk(base, base_apk, share_deadline(deadline, 0.65), expected, base_budget, result)
    badging = run_bounded([str(aapt), "dump", "badging", str(base_apk)], deadline)
    if badging.exit_code or not badging.stdout.startswith("package: name='com.wotbtools.app' "):
        raise CandidateUnavailable("base_package_mismatch")
    if not badging.stdout.startswith(f"package: name='com.wotbtools.app' versionCode='{code}' "):
        raise CandidateUnavailable("base_version_mismatch")
    actual = verify_signer(signer, base_apk, deadline)
    if actual != cert or actual != base.get("certSha256", actual):
        raise CandidateUnavailable("base_certificate_mismatch")
    result.update(baseBytes=base_apk.stat().st_size, verifiedCertSha256=actual, stagingVerified=True)
    return base_apk


def build_candidate(base, scratch, deadline, tools, size, sha, code, result):
    tool, aapt, signer, cert = tools
    base_apk = prepare_base(base, scratch, share_deadline(deadline, 0.85), size, cert, aapt, signer, result)
    try:
        manifest = scratch / "base-manifest.json"
        atomic_json(manifest, {"latestVersionCode": base["versionCode"], "sha256": base["sha256"]})
        measurements = result["measurements"] = {}
        args = SimpleNamespace(target=str(TARGET), target_code=code, target_sha=sha, base_file=str(base_apk),
                               base_manifest=manifest, output=None, output_dir=STAGING, xdelta=tool,
                               deadline=deadline, measurements=measurements)
        try:
            return next(iter(build_for_target(args, sha, size)["patches"]), None)
        except ReleaseIdentityError:
            raise
        except ValueError as error:
            raise CandidateUnavailable(measurements.get("reason", "prepare_failed")) from error
    finally:
        base_apk.unlink(missing_ok=True)


def restore_patch(patch, deadline):
    name = patch["url"].rsplit("/", 1)[-1]
    with tempfile.TemporaryDirectory(prefix="immutable-patch-", dir=STAGING) as scratch:
        file = Path(scratch, name)
        for url in (patch["url"], ALIYUN_DOWNLOAD + name):
            read, _ = fetch(url, file, share_deadline(deadline, 0.5) if url == patch["url"] else deadline,
                            patch["size"] + 1)
            if read.exit_code == 0:
                break
            if read.exit_code == 63:
                raise ReleaseIdentityError(f"immutable patch length mismatch: {name}")
        else:
            raise CandidateUnavailable("immutable_unavailable")
        with file.open("rb") as stream:
            header = stream.read(5)
        if file.stat().st_size != patch["size"] or digest(file) != patch["sha256"] or header != bytes.fromhex("d6c3c40000"):
            raise ReleaseIdentityError(f"immutable patch bytes differ: {name}")
        destination = STAGING / name
        try:
            os.link(file, destination)
        except FileExistsError:
            if digest(destination) != patch["sha256"]:
                raise ReleaseIdentityError(f"local immutable patch bytes differ: {name}")
    return patch


def stage(runner, deadline, immutable, code, sha):
    size = TARGET.stat().st_size
    if digest(TARGET) != sha:
        raise ReleaseIdentityError("target artifact identity mismatch")
    active = runner / "delta-metadata.json"
    initial = json.loads(active.read_bytes())
    immutable_patches = validate(initial, code, sha, size)
    tools = None
    tool_failure = None
    if immutable:
        bases = [{"versionCode": p["fromVersionCode"], "sha256": p["fromSha256"], "source": "immutable",
                  "patch": p} for p in immutable_patches]
        plan = {"selected": bases, "rejected": [], "immutable": True}
    else:
        plan = freeze(code, runner / "prod-version.json", os.getenv("BASE_STATUS", ""))
        bases = plan["selected"]
    plan.update(runId=os.getenv("GITHUB_RUN_ID"), attempt=os.getenv("GITHUB_RUN_ATTEMPT"),
                sourceSha=os.getenv("STEP_VERSION_COMMIT"), policySha=os.getenv("DELTA_POLICY_SHA"),
                jobDeadlineSeconds=round(max(0, deadline - time.monotonic())), targetSize=size)
    atomic_json(runner / "selected-bases.json", plan)
    update(lambda report: report.update(selectedBases=plan))

    def reserved(base):
        return immutable or base["source"] in {"production", "priority"}

    if bases and not immutable and deadline - time.monotonic() >= MIN_PATH_SECONDS:
        try:
            setup = share_deadline(deadline - MIN_PATH_SECONDS * sum(reserved(base) for base in bases), 0.6)
            if setup <= time.monotonic():
                tool_failure = "budget_not_admitted"
            else:
                aapt, signer = latest_tool("aapt"), latest_tool("apksigner")
                expected = os.environ["ANDROID_SIGNING_CERT_SHA256"].replace(":", "").lower()
                try:
                    cert = verify_signer(signer, TARGET, share_deadline(setup, 0.5))
                except CandidateUnavailable as error:
                    raise ReleaseIdentityError("target signing verification failed") from error
                if cert != expected:
                    raise ReleaseIdentityError("target signer conflicts with release certificate policy")
                tools = get_tool(runner, setup), aapt, signer, cert
                update(lambda report: report["target"].update(verifiedCertSha256=cert))
        except CandidateUnavailable as error:
            tool_failure = str(error)

    for index, base in enumerate(bases):
        result = {"versionCode": base["versionCode"], "baseSha256": base["sha256"], "source": base["source"],
                  "startedAt": utc(), "distribution": {}}
        later = MIN_PATH_SECONDS * sum(reserved(item) for item in bases[index + 1:])
        cutoff = budget_for(deadline, later)
        try:
            if not cutoff or tool_failure:
                raise CandidateUnavailable(tool_failure or "budget_not_admitted")
            with tempfile.TemporaryDirectory(prefix=f"delta-{base['versionCode']}-", dir=runner) as work:
                scratch = Path(work)
                prepare_deadline = share_deadline(cutoff, 0.45)
                patch = (restore_patch(base["patch"], prepare_deadline) if immutable else
                         build_candidate(base, scratch, prepare_deadline, tools, size, sha, code, result))
                if not patch:
                    raise CandidateUnavailable("patch_too_large")
                result["patch"] = patch
                install_patch(patch, cutoff, result, scratch)
                if not distributed(result):
                    raise CandidateUnavailable("offload_unavailable")
                result["outcome"] = "success"
        except CandidateUnavailable as error:
            result.update(outcome="skipped" if str(error) == "budget_not_admitted" else "failure", reason=str(error))
            result.setdefault("firstFailure", str(error))
        except (OSError, KeyError, TypeError, ValueError) as error:
            if isinstance(error, ReleaseIdentityError):
                result.update(outcome="failure", reason="immutable_conflict")
                raise
            # Invalid historical responses or optional replica configuration are isolated by candidate.
            result.update(outcome="failure", reason="prepare_failed")
            result.setdefault("firstFailure", type(error).__name__)
        finally:
            result["endedAt"] = utc()
            promote(result, runner)

    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        print(f"candidateCount={len(bases)}", file=output)


def resolve(runner, immutable, code, sha):
    meta = runner / "delta-metadata.json"
    initial = json.loads(meta.read_bytes())
    plan = json.loads((runner / "selected-bases.json").read_bytes())
    approved = []
    for base in plan["selected"]:
        path = runner / f"delta-result-{base['versionCode']}.json"
        if not path.exists():
            continue
        result = json.loads(path.read_bytes())
        patch = result.get("patch")
        if result.get("outcome") == "success" and distributed(result) and patch:
            if (patch["fromVersionCode"], patch["fromSha256"]) != (base["versionCode"], base["sha256"]):
                raise ReleaseIdentityError("distribution result does not match selected base")
            approved.append(patch)
    if immutable:
        if {p["fromVersionCode"]: p for p in approved} != {p["fromVersionCode"]: p for p in initial["patches"]}:
            raise ReleaseIdentityError("existing immutable patch set could not be verified or restored")
        return
    initial["patches"] = sorted(approved, key=lambda patch: patch["fromVersionCode"])
    validate(initial, code, sha, TARGET.stat().st_size)
    atomic_json(meta, initial)


def install_evidence(runner, replica):
    path = STAGING / os.environ["STEP_STAGING_STAGINGNAME"]
    # Mandatory transfers have independent deadlines and diagnostics.
    phases = transfer(replica, path, digest(path), path.stat().st_size, time.monotonic() + 6 * 60)
    update(lambda report: report.setdefault("stagingTransfers", {}).update({replica: phases}))
    if not all(phases.get(phase, {}).get("outcome") == "success"
               for phase in ("prepare", "capacity", "upload", "install")):
        raise ValueError(f"{replica} mandatory staging evidence transfer failed")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("stage", "resolve", "tx1", "tx2"), nargs="?", default="stage")
    args = parser.parse_args()
    runner = Path(os.environ["RUNNER_TEMP"])
    def cancel(_signum, _frame):
        raise KeyboardInterrupt()
    signal.signal(signal.SIGTERM, cancel)
    try:
        if args.mode in REPLICAS:
            install_evidence(runner, args.mode)
            return
        existing = os.environ["EXISTING_EVIDENCE"]
        code, sha = int(os.environ["STEP_VERSION_VERSIONCODE"]), os.environ["STEP_ARTIFACT_SHA256"]
        if args.mode == "resolve":
            resolve(runner, existing == "200", code, sha)
        else:
            deadline = time.monotonic() + int(os.environ["DELTA_DEADLINE_EPOCH"]) - time.time()
            stage(runner, deadline, existing == "200", code, sha)
    except (ValueError, OSError, KeyError) as error:
        parser.exit(1, f"Android Stage delta: {error}\n")


if __name__ == "__main__":
    main()
