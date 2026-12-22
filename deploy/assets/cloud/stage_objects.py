"""Upload immutable, SHA-256 checked objects into the dedicated public asset share."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from http.client import HTTPSConnection, HTTPException
import argparse
import json
import os
from pathlib import Path
import re
import sys
from tempfile import TemporaryFile
from threading import Lock
from urllib.parse import quote, urlencode, urlsplit
from time import sleep
from uuid import UUID, uuid4

import cloud_assets as cloud

ORIGIN = "assets.wotbtools.com"
ROOT = "/wotbtools-assets/public"
UA = {"User-Agent": "WotbTools-cloud-assets/1.0", "Accept-Encoding": "identity"}
# Vary the multipart framing after a confirmed missing upload. The object
# payload and digest are identical across all attempts.
RETRY_PAD = 173
UPLOAD_ATTEMPTS = 4


class StagingError(ValueError):
    """An operator-facing message without endpoint URLs, payloads or tokens."""


def api(auth, endpoint, *, form=None):
    library, token = auth
    target = "/api2/repos/" + str(library) + "/" + endpoint
    connection = HTTPSConnection(cloud.HOST, timeout=30)
    headers = UA | {"Authorization": "Token " + token, "Accept": "application/json"}
    try:
        if form is None:
            connection.request("GET", target, headers=headers)
        else:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
            connection.request("POST", target, body=urlencode(form), headers=headers)
        with connection.getresponse() as response:
            return response.status, response.read(2_000_000)
    finally:
        connection.close()


def check_stream(response, entry, file=None):
    digest = sha256()
    count = 0
    while chunk := response.read(cloud.CHUNK):
        count += len(chunk)
        if count > entry["bytes"]:
            raise StagingError("object longer than snapshot")
        digest.update(chunk)
        if file is not None:
            file.write(chunk)
    if count < entry["bytes"]:
        raise cloud.TruncatedRead()
    if digest.hexdigest() != entry["sha256"]:
        raise StagingError("object failed SHA-256 verification")


def verify_response(response, entry, output=None):
    if response.status != 200:
        raise cloud.UpstreamStatusError("download", response.status)
    if response.getheader("Content-Encoding", "identity").lower() != "identity":
        raise StagingError("upstream returned a compressed representation")
    # Some endpoints stream without Content-Length. Size and SHA-256 are
    # verified from the complete response body in either case.
    check_stream(response, entry, output)


def read_public(share, remote, entry):
    # A read failure is never a reason to issue a write. Each read starts
    # with a fresh cloud lookup and a fresh digest.
    for attempt in range(3):
        try:
            with cloud.open_cloud(share, remote) as response:
                verify_response(response, entry)
            return
        except (cloud.TruncatedRead, HTTPException, OSError):
            if attempt == 2:
                raise
            sleep(2 ** attempt)


def download(source, entry, output):
    connection = HTTPSConnection(ORIGIN, timeout=60)
    try:
        connection.request("GET", "/" + quote(source, safe="/"), headers=UA)
        with connection.getresponse() as response:
            verify_response(response, entry, output)
    finally:
        connection.close()


def upload(endpoint, folder, digest, size, file, *, attempt):
    """Never request replacement, even after a failed or ambiguous POST."""
    pad = attempt * RETRY_PAD
    target = urlsplit(endpoint)
    if (target.scheme, target.netloc) != ("https", cloud.HOST) or target.fragment or target.query:
        raise ValueError("invalid upload destination")
    if not re.fullmatch(r"/seafhttp/upload-api/[A-Za-z0-9-]+", target.path):
        raise ValueError("unexpected upload endpoint")
    boundary = uuid4().hex
    pad_header = f"X-Pad: {'p' * (pad - len('X-Pad: ') - 2)}\r\n" if pad else ""
    initial = (
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"parent_dir\"\r\n\r\n{folder}\r\n"
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{digest}\"\r\n"
        "Content-Type: application/octet-stream\r\n"
        f"{pad_header}"
        "\r\n"
    ).encode("ascii")
    ending = f"\r\n--{boundary}--\r\n".encode("ascii")
    connection = HTTPSConnection(cloud.HOST, timeout=90)
    try:
        connection.putrequest("POST", target.path)
        connection.putheader("User-Agent", UA["User-Agent"])
        connection.putheader("Content-Type", "multipart/form-data; boundary=" + boundary)
        connection.putheader("Content-Length", str(len(initial) + size + len(ending)))
        connection.endheaders()
        connection.send(initial)
        file.seek(0)
        connection.send(file)
        connection.send(ending)
        with connection.getresponse() as response:
            # Readback verifies the stored bytes. Do not let a timeout reading
            # the unused POST body turn a known rejection into an unknown result.
            return response.status
    finally:
        connection.close()


def stage(snapshot, sources, roots, jobs, auth):
    if snapshot["schema"] != 2:
        raise ValueError("staging requires a content-addressed snapshot")
    entries = {}
    files = snapshot["files"]
    for path, entry in files.items():
        entries.setdefault(entry["sha256"], (cloud.cloud_path(snapshot, path, entry), entry))
    for digest, path in sources.items():
        if not isinstance(path, str) or path not in files or files[path]["sha256"] != digest:
            raise ValueError("origin source must name a snapshot path with the declared digest")
    prepared = set()
    lock = Lock()

    def ensure_prefix(prefix):
        with lock:
            if prefix in prepared:
                return
            path = ROOT + "/objects/" + prefix
            query = "dir/?" + urlencode({"p": path})
            status, _ = api(auth, query)
            if status == 404:
                status, _ = api(auth, query, form={"operation": "mkdir"})
                if status != 201:
                    raise ValueError(f"cannot create object directory (HTTP {status})")
                status, _ = api(auth, query)
            if status != 200:
                raise ValueError(f"cannot verify object directory (HTTP {status})")
            prepared.add(prefix)

    def stage_one(item):
        remote, entry = item
        digest = entry["sha256"]
        prefix = digest[:2]
        folder = ROOT + "/objects/" + prefix
        query = "file/detail/?" + urlencode({"p": ROOT + "/" + remote})
        try:
            ensure_prefix(prefix)
            status, _ = api(auth, query)
            if status == 200:
                read_public(snapshot["share"], remote, entry)
                return
            if status != 404:
                raise ValueError(f"object lookup returned HTTP {status}")

            with TemporaryFile() as file:
                local = next((root / remote for root in roots if (root / remote).is_file()), None)
                if local:
                    with local.open("rb") as response:
                        check_stream(response, entry, file)
                else:
                    download(sources[digest], entry, file)
                for attempt in range(UPLOAD_ATTEMPTS):
                    # Local verification may take time. Recheck immediately before
                    # writing, including on every retry. Never use replace=1.
                    status, _ = api(auth, query)
                    if status == 200:
                        read_public(snapshot["share"], remote, entry)
                        return
                    if status != 404:
                        raise ValueError(f"object lookup returned HTTP {status}")
                    status, body = api(auth, "upload-link/?" + urlencode({"p": folder}))
                    if status != 200:
                        raise ValueError(f"object upload-link returned HTTP {status}")
                    target = json.loads(body)
                    if not isinstance(target, str):
                        raise ValueError("invalid upload destination")
                    try:
                        result = upload(target, folder, digest, entry["bytes"], file, attempt=attempt)
                    except (OSError, HTTPException):
                        result = None
                    # A dropped connection can still have committed the object.
                    status, _ = api(auth, query)
                    if status == 200:
                        read_public(snapshot["share"], remote, entry)
                        return
                    if status != 404:
                        raise ValueError(f"cannot confirm upload (lookup HTTP {status})")
                    if result not in (None, 200, 201) and result not in cloud.TRANSIENT_STATUS:
                        raise StagingError(f"upload rejected (HTTP {result})")
                    if attempt + 1 == UPLOAD_ATTEMPTS:
                        raise ValueError("object missing after bounded upload attempts")
                    sleep(2 ** attempt)
        except (OSError, HTTPException, KeyError, ValueError, cloud.TruncatedRead) as exc:
            # Never report an endpoint, a server response or credential.
            reason = type(exc).__name__
            if isinstance(exc, StagingError):
                reason = str(exc)
            elif isinstance(exc, cloud.UpstreamStatusError):
                reason += f" HTTP {exc.status}"
            elif isinstance(exc, KeyError):
                reason = "missing local object and origin source"
            raise StagingError(f"{digest}: staging failed ({reason})") from None

    objects = list(entries.values())
    batch_size = jobs * 4
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        for start in range(0, len(objects), batch_size):
            batch = objects[start:start + batch_size]
            for count, _ in enumerate(pool.map(stage_one, batch), start + 1):
                if count % 100 == 0 or count == len(objects):
                    print(f"Cloud readback verified {count}/{len(objects)} objects", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index", type=Path, required=True)
    parser.add_argument("--sources", type=Path)
    parser.add_argument("--library", type=UUID, required=True)
    parser.add_argument("--share", required=True)
    parser.add_argument("--objects-root", action="append", type=Path, default=[])
    parser.add_argument("--jobs", type=int, choices=range(1, 9), default=4)
    args = parser.parse_args()
    token = os.environ.get("TSINGHUA_CLOUD_TOKEN")
    if not token:
        raise SystemExit("Cloud publishing credential is unavailable")
    try:
        snapshot = cloud.load_index(args.index, args.share)
        sources = json.loads(args.sources.read_bytes()) if args.sources else {}
        if not isinstance(sources, dict):
            raise ValueError("expected digest to source mapping")
        stage(snapshot, sources, args.objects_root, args.jobs, (args.library, token))
    except (OSError, TypeError, AttributeError, KeyError, ValueError) as exc:
        print(str(exc) if isinstance(exc, StagingError) else f"Invalid staging input ({type(exc).__name__})",
              file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
