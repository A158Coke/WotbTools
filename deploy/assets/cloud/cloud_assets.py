"""Serve a verified immutable asset snapshot from a dedicated Tsinghua Seafile share."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import gzip
from hashlib import sha256
from http.client import HTTPException, HTTPSConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import logging
import mimetypes
from pathlib import Path
import re
import tempfile
import time
from threading import BoundedSemaphore, Lock
from urllib.parse import quote, unquote, urlencode, urlsplit
from urllib.request import Request, urlopen
import zlib

HOST = "cloud.tsinghua.edu.cn"
# Keep control-plane reads bounded independently of the attachment and camo indexes.
PROBE_LIMIT = 4 * 1024 * 1024
SMALL_LIMIT = 20 * 1024 * 1024
DATASET = re.compile(r"[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?")
SHARE = re.compile(r"[A-Za-z0-9]{16,64}")
DIGEST = re.compile(r"[0-9a-f]{64}")
CHUNK = 256 * 1024
CLOUD_HEADERS = {"User-Agent": "WotbTools-asset-origin/1.0", "Accept-Encoding": "identity"}


def small_image(path):
    return path.startswith(("tank_images/", "cover/", "ui/")) and path.endswith(".webp")


def valid_path(path):
    return "\\" not in path and all(
        part not in {"", ".", ".."} and part.isprintable() for part in path.split("/")
    )


def load_index(path, share=None):
    return parse_index(path.read_bytes(), share)


def parse_index(raw, share=None):
    data = json.loads(raw)
    if share is not None:
        data["share"] = share
    if type(data["schema"]) is not int or data["schema"] not in (1, 2) or not SHARE.fullmatch(data["share"]):
        raise ValueError("invalid snapshot schema or share")
    default = data["default"]
    if not DATASET.fullmatch(default):
        raise ValueError("invalid default dataset")
    files = data["files"]
    if "versions.json" not in files or f"v/{default}/index.json" not in files:
        raise ValueError("missing catalog or default index")
    datasets = set()
    sizes = {}
    for path, entry in files.items():
        if not valid_path(path):
            raise ValueError("invalid snapshot object path")
        if path.startswith("v/"):
            _, dataset, _ = path.split("/", 2)
            if not DATASET.fullmatch(dataset):
                raise ValueError("invalid snapshot dataset path")
            datasets.add(dataset)
        elif path != "versions.json" and not (data["schema"] == 2 and path.startswith("diffs/")):
            raise ValueError("invalid snapshot object path")
        size, digest = entry["bytes"], entry["sha256"]
        if type(size) is not int or size < 0 or not DIGEST.fullmatch(digest):
            raise ValueError("invalid snapshot object identity")
        if sizes.setdefault(digest, size) != size:
            raise ValueError("conflicting snapshot object sizes")
    aliases = data.get("aliases", {})
    if data["schema"] == 1 and aliases:
        raise ValueError("snapshot schema 1 does not support aliases")
    for alias, target in aliases.items():
        if not DATASET.fullmatch(alias) or alias in datasets or target not in datasets:
            raise ValueError("invalid snapshot dataset alias")
    return data


def cloud_path(snapshot, path, entry):
    if snapshot["schema"] == 1:
        return path
    digest = entry["sha256"]
    return f"objects/{digest[:2]}/{digest}"


def accepts_gzip(value):
    preferences = {}
    for item in value.lower().split(","):
        name, _, parameters = item.strip().partition(";")
        try:
            quality = float(parameters.strip().removeprefix("q=")) if parameters else 1.0
        except ValueError:
            quality = 0.0
        preferences[name] = quality
    return preferences.get("gzip", preferences.get("*", 0.0)) > 0


class SmallAssetOrigin:
    """Read content-addressed JSON/Protobuf from the existing asset server."""

    def __init__(self, root):
        self.root = root / "diffs/input-objects/v1"

    def packed_object(self, entry):
        key = entry["sha256"]
        limit = entry["bytes"] * 2 + 128
        with (self.root / key[:2] / (key + ".gz")).open("rb") as stream:
            packed = stream.read(limit + 1)
        if len(packed) > limit:
            raise ValueError("compressed small object exceeds budget")
        return packed

    def read(self, entry):
        if entry["bytes"] > SMALL_LIMIT:
            raise ValueError("small object exceeds memory budget")
        packed = self.packed_object(entry)
        try:
            with gzip.GzipFile(fileobj=BytesIO(packed)) as stream:
                data = stream.read(entry["bytes"] + 1)
        except (OSError, EOFError, zlib.error):
            raise ValueError("Invalid compressed small asset") from None
        if len(data) != entry["bytes"] or sha256(data).hexdigest() != entry["sha256"]:
            raise ValueError("Small asset does not match its active manifest")
        return packed, data


class Snapshot:
    def __init__(self, index):
        self.index = index
        self.signature = None
        self.data = None
        self.lock = Lock()

    def load(self):
        return load_index(self.index)

    def signature_for_files(self):
        stat = self.index.stat()
        return stat.st_ino, stat.st_mtime_ns, stat.st_size

    def read(self):
        with self.lock:
            signature = self.signature_for_files()
            if self.signature != signature:
                self.data = self.load()
                self.signature = signature
            return self.data


class UpstreamStatusError(ValueError):
    def __init__(self, action, status):
        self.status = status
        super().__init__(f"{action} returned HTTP {status}")


def resolve_cloud(connection, share, path):
    query = urlencode({"p": "/" + path, "dl": "1"})
    connection.request("GET", f"/d/{share}/files/?{query}", headers=CLOUD_HEADERS)
    with connection.getresponse() as redirect:
        if redirect.status != 302:
            raise UpstreamStatusError("share lookup", redirect.status)
        target = urlsplit(redirect.getheader("Location", ""))
        if (
            target.scheme != "https"
            or target.netloc != HOST
            or target.fragment
            or not re.fullmatch(r"/seafhttp/files/[^/]+/[^/]+", target.path)
            or unquote(target.path.rsplit("/", 1)[-1], errors="strict") != path.rsplit("/", 1)[-1]
        ):
            raise ValueError("unexpected cloud download target")
        # The lookup body is not used. Close its socket if it was not empty.
        if redirect.length != 0:
            connection.close()
    return target


@contextmanager
def open_cloud(share, path, *, method="GET", byte_range=None):
    connection = HTTPSConnection(HOST, timeout=15)
    try:
        target = resolve_cloud(connection, share, path)
        headers = CLOUD_HEADERS.copy()
        target_path = target.path + ("?" + target.query if target.query else "")
        if byte_range:
            headers["Range"] = f"bytes={byte_range[0]}-{byte_range[1]}"
        connection.request(method, target_path, headers=headers)
        with connection.getresponse() as response:
            yield response
    finally:
        connection.close()


def response_size(response, size, byte_range=None):
    expected_status = 206 if byte_range else 200
    if response.status != expected_status:
        raise UpstreamStatusError("download", response.status)
    if response.getheader("Content-Type", "").lower().startswith("text/html"):
        raise ValueError("unexpected HTML from cloud")
    if response.getheader("Content-Encoding", "identity").lower() != "identity":
        raise ValueError("cloud returned an encoded representation")
    if byte_range:
        first, last = byte_range
        if response.getheader("Content-Range") != f"bytes {first}-{last}/{size}":
            raise ValueError("cloud returned a different byte range")
        size = last - first + 1
    if response.getheader("Content-Length") != str(size):
        raise ValueError("cloud returned a different length")
    return size


def parse_range(value, size):
    if value is None:
        return None
    # The public gateway supports one range, including suffix and open-ended forms.
    match = re.fullmatch(r"bytes=(\d{0,20})-(\d{0,20})", value, flags=re.ASCII)
    if not match or size == 0:
        raise ValueError("unsupported range")
    first, last = match.groups()
    if not first:
        if not last or int(last) == 0:
            raise ValueError("empty range")
        return max(0, size - int(last)), size - 1
    start = int(first)
    end = min(int(last), size - 1) if last else size - 1
    if start > end:
        raise ValueError("unsatisfiable range")
    return start, end


class AssetHandler(BaseHTTPRequestHandler):
    def log_request(self, *args):
        pass

    def empty(self, status, *, etag=None, content_range=None, cache="no-store"):
        self.send_response(status)
        self.send_header("Cache-Control", cache)
        if status != 304:
            self.send_header("Content-Length", "0")
        if etag:
            self.send_header("ETag", etag)
        if status == 304:
            self.send_header("Vary", "Accept-Encoding")
        if content_range:
            self.send_header("Content-Range", content_range)
        self.end_headers()

    def do_GET(self):
        self.serve()

    def do_HEAD(self):
        self.serve()

    def serve(self):
        # Caddy strips only the Web generation prefix.
        try:
            raw = self.path.partition("?")[0]
            if not raw.startswith("/"):
                return self.empty(404)
            path = unquote(raw[1:], errors="strict")
        except UnicodeError:
            return self.empty(404)
        if not valid_path(path):
            return self.empty(404)
        try:
            snapshot = self.server.snapshot.read()
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            return self.empty(503)

        prefixes = snapshot.get("web_prefixes")
        if any(path.startswith(prefix) for prefix in snapshot.get("failed_prefixes", ())): return self.empty(503)
        if prefixes is not None and not any(path.startswith(prefix) for prefix in prefixes): return self.empty(404)
        if prefixes is None and "web_prefix" in snapshot and not path.startswith(snapshot["web_prefix"]):
            return self.empty(404)
        if path.startswith("v/"):
            _, _, suffix = path.partition("/")
            dataset, _, tail = suffix.partition("/")
            canonical = snapshot.get("aliases", {}).get(dataset, dataset)
            path = f"v/{canonical}/{tail}"
        elif path != "versions.json" and not path.startswith("diffs/"):
            path = f"v/{snapshot['default']}/{path}"
        entry = snapshot["files"].get(path)
        if entry is None:
            return self.empty(404)

        etag = '"' + entry["sha256"] + '"'
        max_age = 60 if path == "versions.json" else 300
        cache = f"public, max-age={max_age}, must-revalidate"
        validators = self.headers.get("If-None-Match", "").split(",")
        if any(v.strip().removeprefix("W/") in {etag, "*"} for v in validators):
            return self.empty(304, etag=etag, cache=cache)
        size = entry["bytes"]
        requested_range = self.headers.get("Range")
        if self.command == "HEAD" or self.headers.get("If-Range", etag) != etag:
            requested_range = None
        try:
            byte_range = parse_range(requested_range, size)
        except ValueError:
            return self.empty(416, content_range=f"bytes */{size}")
        image_prefixes = snapshot.get("image_prefixes", ())
        image = any(path.startswith(prefix) and small_image(path[len(prefix):]) for prefix in image_prefixes)
        if not image_prefixes and snapshot.get("local_images") and snapshot.get("web_prefix"):
            image = small_image(path.removeprefix(snapshot["web_prefix"]))
        if self.server.small_origin is not None and (image or path.endswith((".json", ".pb"))):
            # Optional Web images must not consume the budget that serves required JSON/PB.
            if image:
                slots = self.server.image_slots
            elif size > PROBE_LIMIT:
                slots = self.server.index_slots
            else:
                slots = self.server.small_slots
            if not slots.acquire(blocking=False):
                return self.empty(503)
            try:
                return self.serve_small(path, entry, byte_range, etag, cache)
            finally:
                slots.release()
        if not self.server.slots.acquire(blocking=False):
            return self.empty(503)
        sent = False
        remote_path = cloud_path(snapshot, path, entry)
        try:
            with open_cloud(snapshot["share"], remote_path, method=self.command, byte_range=byte_range) as upstream:
                length = response_size(upstream, size, byte_range)
                content_type = mimetypes.guess_type(path)[0] or "application/octet-stream"
                if path.endswith(".glb"):
                    content_type = "model/gltf-binary"
                self.send_response(upstream.status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(length))
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", cache)
                if byte_range:
                    self.send_header("Content-Range", upstream.getheader("Content-Range"))
                sent = True
                self.end_headers()
                if self.command == "GET":
                    while length:
                        chunk = upstream.read(min(CHUNK, length))
                        if not chunk:
                            raise ValueError("truncated cloud stream")
                        self.wfile.write(chunk)
                        length -= len(chunk)
        except (OSError, HTTPException, ValueError) as exc:
            logging.warning("cloud asset upstream failure (%s)", type(exc).__name__)
            if sent:
                self.close_connection = True
            else:
                self.empty(502)
        finally:
            self.server.slots.release()

    def serve_small(self, path, entry, byte_range, etag, cache):
        size = entry["bytes"]
        content_type = "application/json; charset=utf-8" if path.endswith(".json") else "application/x-protobuf"
        if path.endswith(".webp"):
            content_type = "image/webp"
        compressed = content_type != "image/webp" and byte_range is None and accepts_gzip(self.headers.get("Accept-Encoding", ""))
        try:
            packed, data = self.server.small_origin.read(entry)
        except (OSError, HTTPException, ValueError) as exc:
            logging.warning("Small asset server failure: %s", type(exc).__name__)
            return self.empty(502)
        if byte_range:
            start, end = byte_range
            body = data[start:end + 1]
        else:
            body = packed if compressed else data
        length = len(body)
        self.send_response(206 if byte_range else 200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Vary", "Accept-Encoding")
        self.send_header("X-Wotb-Asset-Source", "ali-small")
        self.send_header("ETag", "W/" + etag if compressed else etag)
        self.send_header("Cache-Control", cache)
        if compressed:
            self.send_header("Content-Encoding", "gzip")
        if byte_range:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if body and self.command == "GET":
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                self.close_connection = True


class AssetServer(ThreadingHTTPServer):
    def __init__(self, address, index, parallel):
        super().__init__(address, AssetHandler)
        self.snapshot = Snapshot(index)
        self.small_origin = None
        self.slots = BoundedSemaphore(parallel)
        self.small_slots = BoundedSemaphore(parallel)
        self.index_slots = BoundedSemaphore(min(2, parallel))
        self.image_slots = BoundedSemaphore(parallel)


TRANSIENT_STATUS = {429, 500, 502, 503, 504}


class TruncatedRead(Exception):
    """The download closed before delivering the length its header promised."""


def verify(snapshot, jobs, base=None):
    def check(item):
        path, entry = item
        # A rate limit, server error, dropped connection, unexpected lookup page or truncated read
        # is expected on a long verification and is retried with backoff. A digest mismatch at the
        # promised length is a verdict and is never retried.
        for attempt in range(6):
            try:
                if base:
                    request = Request(base + "/" + quote(path), headers=CLOUD_HEADERS)
                    response_context = urlopen(request, timeout=30)
                else:
                    response_context = open_cloud(snapshot["share"], cloud_path(snapshot, path, entry))
                with response_context as response:
                    response_size(response, entry["bytes"])
                    digest = sha256()
                    size = 0
                    while chunk := response.read(CHUNK):
                        digest.update(chunk)
                        size += len(chunk)
                    if size != entry["bytes"]:
                        raise TruncatedRead(path)
                    if digest.hexdigest() != entry["sha256"]:
                        raise ValueError(f"{path}: SHA-256 mismatch")
                break
            except (UpstreamStatusError, TruncatedRead, OSError, HTTPException) as exc:
                # Exception text from networking libraries can contain a temporary URL.
                if attempt == 5:
                    raise ValueError(f"cannot verify {path}: {type(exc).__name__}") from None
            time.sleep(min(10 * 2 ** attempt, 90))

    items = snapshot["files"].items()
    if base is None and snapshot["schema"] == 2:
        by_digest = {}
        for item in items:
            by_digest.setdefault(item[1]["sha256"], item)
        items = by_digest.values()
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        for _ in pool.map(check, items):
            pass
    print(f"Verified {len(items)} files by SHA-256", flush=True)


def activate(index, share, out, jobs, root):
    snapshot = load_index(index, share)
    verify(snapshot, jobs)
    origin = SmallAssetOrigin(root)
    entries = {entry["sha256"]: entry for path, entry in snapshot["files"].items()
               if path.endswith((".json", ".pb"))}
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        for _ in pool.map(origin.read, entries.values()):
            pass
    print(f"Verified {len(entries)} small objects on Ali before activation", flush=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=out.parent, delete=False) as handle:
        temp = Path(handle.name)
        try:
            json.dump(snapshot, handle, ensure_ascii=False)
            handle.close()
            temp.chmod(0o640)
            temp.replace(out)
        finally:
            temp.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    publish = commands.add_parser("activate")
    publish.add_argument("--index", type=Path, required=True)
    publish.add_argument("--share-file", type=Path, required=True)
    publish.add_argument("--root", type=Path, default=Path("/srv/wotb-assets"))
    publish.add_argument("--out", type=Path, required=True)
    public = commands.add_parser("verify-public")
    public.add_argument("--index", type=Path, required=True)
    public.add_argument("--base", required=True)
    for command in (publish, public):
        command.add_argument("--jobs", type=int, choices=range(1, 9), default=4)
    args = parser.parse_args()
    if args.command == "activate":
        activate(args.index, args.share_file.read_text().strip(), args.out, args.jobs, args.root)
    else:
        verify(load_index(args.index), args.jobs, args.base.rstrip("/"))


if __name__ == "__main__":
    main()
