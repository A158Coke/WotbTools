"""绑定已签名 APK 与可选增量产物的身份；发布策略仍由 version.json 拥有。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

from delta_diagnostics import record, update
from urllib.parse import urlsplit

ALGORITHM = "xdelta3-vcdiff"
MAX_DELTA_RATIO_DENOMINATOR = 10
MAX_PATCHES = 4
ENCODE_OPTIONS = ("-e", "-A", "-a", "-S", "none")
TOOL_ARCHIVE_URL = "https://github.com/jmacd/xdelta/releases/download/v3.2.2/xdelta3-3.2.2-linux-x86_64.tar.gz"
TOOL_ARCHIVE_SHA256 = "a8ce7d2c943ae2b3d308942643cb36d4805a1f16775abe1be64fee292d7c2506"
MIN_BASE_CODE = 4_000_000
BASE_URL = "https://wotbtools.com/download/android/"
SHA = re.compile(r"^[0-9a-f]{64}$")
NAME = re.compile(r"^wotbtools-android-delta-([0-9]+)-([0-9]+)-([0-9a-f]{64})\.vcdiff$")


def digest(path):
    result = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def atomic_json(path, data):
    destination = Path(path)
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False, mode="w", encoding="utf-8") as stream:
        scratch = Path(stream.name)
        try:
            json.dump(data, stream, ensure_ascii=True, indent=2)
            stream.write("\n")
            stream.close()
            os.replace(scratch, destination)
        finally:
            scratch.unlink(missing_ok=True)


def integer(value):
    return type(value) is int and 0 < value <= 2_100_000_000


def validate(meta, target_code, target_sha, target_size):
    if not integer(target_code) or not SHA.fullmatch(target_sha) or not integer(target_size):
        raise ValueError("invalid target identity")
    if type(meta) is not dict:
        raise ValueError("invalid delta metadata")
    size = meta.get("apkSizeBytes")
    patches = meta.get("patches", [])
    if size is None and patches == [] and "apkSizeBytes" not in meta:
        return []
    if type(size) is not int or size != target_size or type(patches) is not list or len(patches) > MAX_PATCHES:
        raise ValueError("invalid staged target size or patch list")
    seen = set()
    for patch in patches:
        if type(patch) is not dict:
            raise ValueError("invalid patch")
        source = patch.get("fromVersionCode")
        source_sha = patch.get("fromSha256")
        patch_sha = patch.get("sha256")
        patch_size = patch.get("size")
        url = patch.get("url")
        if not integer(source) or not MIN_BASE_CODE <= source < target_code or source in seen:
            raise ValueError("invalid patch base version")
        seen.add(source)
        if not isinstance(source_sha, str) or not SHA.fullmatch(source_sha):
            raise ValueError("invalid base sha")
        if not isinstance(patch_sha, str) or not SHA.fullmatch(patch_sha):
            raise ValueError("invalid patch sha")
        if type(patch_size) is not int or patch_size <= 0 or patch_size * MAX_DELTA_RATIO_DENOMINATOR > target_size:
            raise ValueError("patch size exceeds the release benefit limit")
        if patch.get("algorithm") != ALGORITHM or not isinstance(url, str):
            raise ValueError("unsupported patch algorithm or URL")
        if url != BASE_URL + f"wotbtools-android-delta-{source}-{target_code}-{patch_sha}.vcdiff":
            raise ValueError("patch URL does not bind source, target and bytes")
    return patches


class ReleaseIdentityError(ValueError):
    """A different target or a conflicting immutable file cannot be downgraded."""


def build(args):
    target = Path(args.target)
    target_size = target.stat().st_size
    target_sha = digest(target)
    return build_for_target(args, target_sha, target_size)


def build_for_target(args, target_sha, target_size):
    metadata = {"apkSizeBytes": target_size, "patches": []}
    if target_sha != args.target_sha or not integer(args.target_code) or not integer(target_size):
        raise ReleaseIdentityError("target artifact identity mismatch")
    if args.base_manifest and args.base_file:
        base = json.loads(Path(args.base_manifest).read_text(encoding="utf-8"))
        code, sha = base.get("latestVersionCode"), base.get("sha256")
        if integer(code) and MIN_BASE_CODE <= code < args.target_code and isinstance(sha, str) and SHA.fullmatch(sha):
            if digest(args.base_file) != sha:
                raise ValueError("base artifact sha mismatch")
            with tempfile.TemporaryDirectory(prefix="android-delta-", dir=args.output_dir) as temp:
                patch = build_patch(args, Path(temp), code, sha, target_size)
                if patch:
                    metadata["patches"].append(patch)
    validate(metadata, args.target_code, target_sha, target_size)
    if args.output:
        atomic_json(args.output, metadata)
    return metadata


def build_patch(args, temp, code, sha, target_size):
    measured = getattr(args, "measurements", {})
    measured.clear()
    measured.update(toolVersion="3.2.2", archiveSha256=TOOL_ARCHIVE_SHA256, algorithm=ALGORITHM,
                    options=list(ENCODE_OPTIONS), baseBytes=Path(args.base_file).stat().st_size,
                    targetBytes=target_size, maxPatchBytes=target_size // MAX_DELTA_RATIO_DENOMINATOR,
                    encodeMs=None, decodeMs=None, decodeStatus="not_run", reconstructionVerified=None)
    patch, rebuilt = temp / "delta.vcdiff", temp / "target.apk"
    deadline = getattr(args, "deadline", None)
    if deadline is None:
        deadline = time.monotonic() + 1200

    def observe(step, outcome, reason=None, exit_code=None):
        if reason:
            measured["reason"] = reason
        def checkpoint(report):
            record(report, step, outcome, reason, exit_code)
            report["candidate"] = dict(measured)
        update(checkpoint)

    def run(operation, arguments):
        observe(operation, "started")
        start = time.monotonic()
        timeout = max(deadline - start, 0)
        reason, exit_code = None, None
        try:
            if not timeout:
                raise subprocess.TimeoutExpired(operation, timeout)
            subprocess.run([args.xdelta, *arguments], check=True, timeout=timeout)
            if not Path(arguments[-1]).is_file():
                reason = operation + "_failed"
        except subprocess.TimeoutExpired:
            reason = operation + "_timeout"
        except (subprocess.CalledProcessError, OSError) as error:
            reason, exit_code = operation + "_failed", getattr(error, "returncode", None)
        measured[operation + "Ms"] = round((time.monotonic() - start) * 1000)
        if operation == "decode":
            measured["decodeStatus"] = "failure" if reason else "success"
        observe(operation, "failure" if reason else "success", reason, exit_code)
        if reason:
            raise ValueError(reason)

    run("encode", [*ENCODE_OPTIONS, "-s", args.base_file, args.target, str(patch)])
    patch_size = patch.stat().st_size
    patch_sha = digest(patch)
    measured.update(patchBytes=patch_size, patchSha256=patch_sha, ratio=patch_size / target_size)
    with patch.open("rb") as stream:
        if stream.read(5) != bytes.fromhex("d6c3c40000"):
            observe("header", "failure", "unsupported_header")
            raise ValueError("patch uses an unsupported VCDIFF header")
    if patch_size * MAX_DELTA_RATIO_DENOMINATOR > target_size:
        observe("candidate", "skipped", "patch_too_large")
        return None
    run("decode", ["-d", "-s", args.base_file, str(patch), str(rebuilt)])
    measured.update(rebuiltBytes=rebuilt.stat().st_size, rebuiltSha256=digest(rebuilt))
    measured["reconstructionVerified"] = measured["rebuiltBytes"] == target_size and measured["rebuiltSha256"] == args.target_sha
    if not measured["reconstructionVerified"]:
        observe("reconstruct", "failure", "reconstruction_mismatch")
        raise ValueError("reconstructed target differs from signed APK")
    name = f"wotbtools-android-delta-{code}-{args.target_code}-{patch_sha}.vcdiff"
    dest = Path(args.output_dir) / name
    try:
        os.link(patch, dest)
    except FileExistsError:
        if dest.stat().st_size != patch_size or digest(dest) != patch_sha:
            observe("candidate", "failure", "immutable_conflict")
            raise ReleaseIdentityError("immutable patch conflict")
    observe("candidate", "success", "candidate_ready")
    return {"fromVersionCode": code, "fromSha256": sha, "algorithm": ALGORITHM,
            "url": BASE_URL + name, "sha256": patch_sha, "size": patch_size}


def check(args):
    meta = json.loads(Path(args.evidence).read_text(encoding="utf-8"))
    target = Path(args.target)
    target_sha = digest(target)
    if target_sha != args.target_sha:
        raise ValueError("target APK sha mismatch")
    patches = validate(meta, args.target_code, target_sha, target.stat().st_size)
    if args.patch_dir:
        for patch in patches:
            path = Path(args.patch_dir) / urlsplit(patch["url"]).path.rsplit("/", 1)[-1]
            if not path.is_file() or path.stat().st_size != patch["size"] or digest(path) != patch["sha256"]:
                raise ValueError("patch bytes do not match staged identity")
            with path.open("rb") as stream:
                if stream.read(5) != bytes.fromhex("d6c3c40000"):
                    raise ValueError("staged patch uses an unsupported VCDIFF header")
    print(json.dumps({"apkSizeBytes": meta.get("apkSizeBytes"), "patches": patches}, separators=(",", ":")))


def main():
    p = argparse.ArgumentParser()
    commands = p.add_subparsers(dest="command", required=True)
    gen = commands.add_parser("build")
    for flag in ("target", "target-sha", "xdelta", "output-dir", "output"):
        gen.add_argument("--" + flag, required=True)
    gen.add_argument("--target-code", type=int, required=True)
    gen.add_argument("--base-manifest")
    gen.add_argument("--base-file")
    gen.add_argument("--deadline", type=float)
    gen.set_defaults(func=build)
    verify = commands.add_parser("verify")
    for flag in ("target", "target-sha", "evidence"):
        verify.add_argument("--" + flag, required=True)
    verify.add_argument("--target-code", type=int, required=True)
    verify.add_argument("--patch-dir")
    verify.set_defaults(func=check)
    args = p.parse_args()
    try:
        args.func(args)
    except ReleaseIdentityError as exc:
        p.exit(65, f"delta artifact: {exc}\n")
    except (OSError, ValueError, subprocess.CalledProcessError, json.JSONDecodeError) as exc:
        p.exit(1, f"delta artifact: {exc}\n")


if __name__ == "__main__":
    main()
