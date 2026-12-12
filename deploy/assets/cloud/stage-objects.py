"""Upload immutable, SHA-256 checked objects into the dedicated public asset share."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from http.client import HTTPSConnection, HTTPException
from importlib.util import module_from_spec, spec_from_file_location
import argparse
import json
import os
from pathlib import Path
import re
import sys
from tempfile import TemporaryFile
from threading import Lock
from urllib.parse import quote, urlencode, urlsplit
from uuid import uuid4

spec = spec_from_file_location("cloud_asset_gateway", Path(__file__).with_name("cloud-assets.py"))
cloud = module_from_spec(spec)
spec.loader.exec_module(cloud)
ORIGIN = "assets.wotbtools.com"
LIBRARY = "a757b2fa-9bc9-42f9-bc90-d6a2c0a94ed0"
ROOT = "/wotbtools-assets/public"
UA = {"User-Agent": "WotbTools-cloud-assets/1.0", "Accept-Encoding": "identity"}


def api(token, endpoint, *, form=None):
    target = "/api2/repos/" + LIBRARY + "/" + endpoint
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
            raise ValueError("unexpected object length")
        digest.update(chunk)
        if file is not None:
            file.write(chunk)
    if count != entry["bytes"] or digest.hexdigest() != entry["sha256"]:
        raise ValueError("object failed SHA-256 or length verification")


def read_public(share, remote, entry):
    with cloud.open_cloud(share, remote) as response:
        cloud.response_size(response, entry["bytes"])
        check_stream(response, entry)


def download(source, entry, output):
    connection = HTTPSConnection(ORIGIN, timeout=60)
    try:
        connection.request("GET", "/" + quote(source, safe="/"), headers=UA)
        with connection.getresponse() as response:
            cloud.response_size(response, entry["bytes"])
            check_stream(response, entry, output)
    finally:
        connection.close()


def upload(endpoint, folder, digest, size, file):
    target = urlsplit(endpoint)
    if (target.scheme, target.netloc) != ("https", cloud.HOST) or target.fragment or target.query:
        raise ValueError("invalid upload destination")
    if not re.fullmatch(r"/seafhttp/upload-api/[A-Za-z0-9-]+", target.path):
        raise ValueError("unexpected upload endpoint")
    boundary = uuid4().hex
    initial = (
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"parent_dir\"\r\n\r\n{folder}\r\n"
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{digest}\"\r\n"
        "Content-Type: application/octet-stream\r\n\r\n"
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
            response.read(262_144)
            return response.status
    finally:
        connection.close()


def stage(snapshot, sources, roots, jobs, token):
    if snapshot["schema"] != 2:
        raise ValueError("staging requires a content-addressed snapshot")
    entries = {}
    for entry in snapshot["files"].values():
        entries.setdefault(entry["sha256"], entry)
    prepared = set()
    lock = Lock()

    def ensure_prefix(prefix):
        with lock:
            if prefix in prepared:
                return
            path = ROOT + "/objects/" + prefix
            query = "dir/?" + urlencode({"p": path})
            status, _ = api(token, query)
            if status == 404:
                status, _ = api(token, query, form={"operation": "mkdir"})
                if status != 201:
                    raise ValueError(f"cannot create object directory (HTTP {status})")
                status, _ = api(token, query)
            if status != 200:
                raise ValueError(f"cannot verify object directory (HTTP {status})")
            prepared.add(prefix)

    def stage_one(entry):
        digest = entry["sha256"]
        prefix = digest[:2]
        remote = f"objects/{prefix}/{digest}"
        folder = ROOT + "/objects/" + prefix
        query = "file/detail/?" + urlencode({"p": ROOT + "/" + remote})
        try:
            ensure_prefix(prefix)
            status, _ = api(token, query)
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
                status, body = api(token, "upload-link/?" + urlencode({"p": folder}))
                if status != 200:
                    raise ValueError(f"object upload-link returned HTTP {status}")
                try:
                    response_status = upload(json.loads(body), folder, digest, entry["bytes"], file)
                except (OSError, HTTPException):
                    response_status = None
            # This deployment can report an HTTP error even when the object was stored.
            # Always measure the result before deciding whether a later run may retry.
            status, _ = api(token, query)
            if status != 200:
                raise ValueError(f"object absent after upload (upload={response_status}, lookup={status})")
            read_public(snapshot["share"], remote, entry)
        except (OSError, HTTPException, KeyError, ValueError) as exc:
            # Do not include endpoint URLs, API responses, or credentials in logs.
            detail = exc.args[0] if type(exc) is ValueError and isinstance(exc.args[0], str) else type(exc).__name__
            raise ValueError(f"{digest}: {detail}") from None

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
    parser.add_argument("--sources", type=Path, required=True)
    parser.add_argument("--share", required=True)
    parser.add_argument("--objects-root", action="append", type=Path, default=[])
    parser.add_argument("--jobs", type=int, choices=range(1, 9), default=4)
    args = parser.parse_args()
    token = os.environ.get("TSINGHUA_CLOUD_TOKEN")
    if not token:
        raise SystemExit("Cloud publishing credential is unavailable")
    try:
        snapshot = cloud.load_index(args.index, args.share)
        sources = json.loads(args.sources.read_bytes())
        if any(not cloud.valid_path(path) for path in sources.values()):
            raise ValueError("invalid published origin source path")
        stage(snapshot, sources, args.objects_root, args.jobs, token)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
