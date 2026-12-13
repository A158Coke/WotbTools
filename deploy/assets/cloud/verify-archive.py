"""Verify the private cloud archive by authenticated readback; needs the library publishing token."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from http.client import HTTPException, HTTPSConnection
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import re
import time
from urllib.parse import unquote, urlencode, urlsplit

spec = spec_from_file_location("cloud_object_audit", Path(__file__).with_name("audit-objects.py"))
audit = module_from_spec(spec)
spec.loader.exec_module(audit)
cloud = audit.cloud
LIBRARY = "a757b2fa-9bc9-42f9-bc90-d6a2c0a94ed0"
CONTAINER = "/wotbtools-assets/archive"
ROOT = CONTAINER + "/objects"
UA = {"User-Agent": "WotbTools-cloud-assets/1.0", "Accept-Encoding": "identity"}
CHUNK = 256 * 1024
TRANSIENT = {429, 500, 502, 503, 504}


class Transient(Exception):
    """A rate limit or server error that a later attempt may survive."""


class Refused(Exception):
    """The library API refused an authenticated read."""


def library(token, endpoint):
    """One authenticated call of the library API; return its status and text body."""
    connection = HTTPSConnection(cloud.HOST, timeout=30)
    try:
        connection.request(
            "GET", f"/api2/repos/{LIBRARY}/{endpoint}",
            headers=UA | {"Authorization": "Token " + token, "Accept": "application/json"})
        with connection.getresponse() as response:
            return response.status, response.read(4_194_305).decode("utf-8", "replace")
    finally:
        connection.close()


def entries(token, path, interval):
    """(name, is a directory, size) of one archive folder, or None when the folder is absent."""
    for attempt in range(6):
        time.sleep(interval)
        try:
            status, body = library(token, "dir/?" + urlencode({"p": path}))
        except (OSError, HTTPException):
            status = None
        if status == 404:
            return None
        if status == 200:
            return [(entry["name"], entry["type"] == "dir", entry.get("size")) for entry in json.loads(body)]
        if (status is None or status in TRANSIENT) and attempt < 5:
            time.sleep(min(5 * 2**attempt, 60))
            continue
        break
    if status in {401, 403}:
        raise PermissionError(f"Archive folder listing returned HTTP {status}")
    raise Refused(f"Archive folder listing {path} is unavailable (HTTP {status})")


def download_link(token, path):
    """Return the file server URL of one archived object, or None when the object is absent."""
    status, body = library(token, "file/?" + urlencode({"p": path, "reuse": 1}))
    if status == 404:
        return None
    if status in TRANSIENT:
        raise Transient()
    if status != 200:
        raise Refused(f"Archive object lookup returned HTTP {status}")
    try:
        link = json.loads(body)
    except ValueError:
        return ""
    return link if isinstance(link, str) else ""


def read(token, digest, size):
    """Download one archived object; return None when it matches the manifest, else the reason."""
    link = download_link(token, f"{ROOT}/{digest[:2]}/{digest}")
    if link is None:
        return "missing"
    target = urlsplit(link)
    if (target.scheme, target.netloc) != ("https", cloud.HOST) or target.fragment \
            or not re.fullmatch(r"/seafhttp/files/[^/]+/[^/]+", target.path) \
            or unquote(target.path.rsplit("/", 1)[-1], errors="strict") != digest:
        return "link"
    # The file server URL stands for itself; the library credential is never sent to it.
    connection = HTTPSConnection(cloud.HOST, timeout=120)
    try:
        connection.request("GET", target.path + ("?" + target.query if target.query else ""), headers=UA)
        with connection.getresponse() as response:
            if response.status in TRANSIENT:
                raise Transient()
            if response.status != 200:
                return f"HTTP {response.status}"
            if response.getheader("Content-Encoding", "identity").lower() != "identity":
                return "encoded"
            computed, count = sha256(), 0
            while chunk := response.read(CHUNK):
                count += len(chunk)
                computed.update(chunk)
    finally:
        connection.close()
    if count != size:
        return "length"
    return None if computed.hexdigest() == digest else "sha256"


def check(token, item, interval):
    """Return (digest, outcome); the outcome is None for a match or a short reason."""
    digest, size = item
    for attempt in range(6):
        failure = "unavailable"
        try:
            time.sleep(interval)
            return digest, read(token, digest, size)
        except Transient:
            pass
        except (OSError, HTTPException) as exc:
            # Exception text can carry a temporary download URL, so only the type is kept.
            failure = type(exc).__name__
        time.sleep(min(5 * 2**attempt, 60))
    return digest, failure


def inspect_archive(token, objects, interval):
    """Check that all canonical archive paths and lengths match the manifest."""
    # The object audit compares one tree with an index; every archived object is one.
    index = {"files": {digest: {"sha256": digest, "bytes": size} for digest, size in objects.items()}}
    report = audit.survey(index, set(objects), lambda path: entries(token, path, interval), CONTAINER, ROOT)
    print(f"Archive tree: {len(report['present'])} present, {len(report['missing'])} missing, "
          f"{len(report['size_mismatch'])} size mismatches, {len(report['unexpected'])} unexpected entries; "
          f"container={report['root']}", flush=True)
    stray = [f"{item['path']}: " + (" ".join(item["entries"]) if "entries" in item else item["entry"])
             for item in report["unexpected"]]
    return report, stray


def verify(token, objects, jobs, interval):
    """Audit the archive tree against the manifest, then read back every present object."""
    report, stray = inspect_archive(token, objects, interval)
    rejected = [(digest, "missing") for digest in report["missing"]]
    present = sorted(set(objects) - set(report["missing"]))
    work = [(digest, objects[digest]) for digest in present]
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        for count, (digest, outcome) in enumerate(pool.map(lambda item: check(token, item, interval), work), 1):
            if outcome:
                rejected.append((digest, outcome))
            if count % 250 == 0 or count == len(work):
                print(f"Read back {count}/{len(work)} present objects; {len(rejected)} rejected", flush=True)
    return len(work) - (len(rejected) - len(report["missing"])), rejected, stray


def verify_repaired(token, objects, digest, interval):
    """Repeat the full directory audit and read a specific repaired manifest object."""
    report, stray = inspect_archive(token, objects, interval)
    if report["missing"] or report["size_mismatch"] or stray:
        return f"Archive tree does not match all {len(objects)} manifest objects"
    _, outcome = check(token, (digest, objects[digest]), interval)
    if outcome:
        return f"ARCHIVE_REJECTED {digest} {outcome}"
    print(f"ARCHIVE_TARGET_VERIFIED={digest} ARCHIVE_TREE_PRESENT={len(objects)}", flush=True)
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path, help="JSON object of digest -> bytes")
    parser.add_argument("--sha256", required=True, help="pinned digest of the manifest")
    parser.add_argument("--jobs", type=int, choices=range(1, 9), default=4)
    parser.add_argument("--interval", type=float, default=0.25, help="seconds between cloud requests")
    parser.add_argument("--repaired-digest", help="read back only this repaired object after checking the entire tree")
    args = parser.parse_args()
    raw = args.manifest.read_bytes()
    if sha256(raw).hexdigest() != args.sha256 or not cloud.DIGEST.fullmatch(args.sha256):
        raise SystemExit("The archive manifest does not match its pinned digest")
    objects = json.loads(raw)
    if not isinstance(objects, dict) or not objects or any(
            not cloud.DIGEST.fullmatch(digest) or type(size) is not int or size < 0
            for digest, size in objects.items()):
        raise SystemExit("The archive manifest is not a plain object list")
    token = os.environ.get("TSINGHUA_CLOUD_TOKEN")
    if not token:
        raise SystemExit("The library publishing credential is unavailable")
    if args.repaired_digest and args.repaired_digest not in objects:
        raise SystemExit("The repaired digest is absent from the pinned manifest")
    try:
        if args.repaired_digest:
            return verify_repaired(token, objects, args.repaired_digest, args.interval)
        verified, rejected, stray = verify(token, objects, args.jobs, args.interval)
    except (PermissionError, Refused, ValueError) as exc:
        return str(exc)
    except (OSError, HTTPException) as exc:
        return f"Archive verification failed: {type(exc).__name__}"
    for digest, reason in sorted(rejected):
        print(f"ARCHIVE_REJECTED {digest} {reason}", flush=True)
    for item in stray:
        print(f"ARCHIVE_STRAY {item}", flush=True)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as report:
            report.write(f"Cloud archive: {verified} verified, {len(rejected)} rejected, "
                         f"{len(stray)} stray entries\n")
    print(f"ARCHIVE_VERIFIED={verified} ARCHIVE_REJECTED={len(rejected)} ARCHIVE_STRAY={len(stray)}", flush=True)
    if rejected or stray:
        return f"{len(rejected)} archived objects disagree with the manifest; {len(stray)} stray entries"
    return None


if __name__ == "__main__":
    raise SystemExit(main() or 0)
