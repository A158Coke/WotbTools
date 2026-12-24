"""Validate a frozen Web binding, publish its catalog under dataset.sh's lock, or probe it."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
import gzip
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from threading import Lock
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request

from cloud_assets import (
    AssetServer, CLOUD_HEADERS, DATASET, DIGEST, HOST, parse_index, SmallAssetOrigin,
    PROBE_LIMIT, SMALL_LIMIT, Snapshot, small_image, valid_path,
)
from web_bindings import (
    PublishedBinding, activate_state, binding, catalog_bytes, checksum, digest, ensure_layout,
    entries, existing_markers, marker_payload, project, require, web_bindings, write_state,
)

from web_projection_pair import activate_pair, prepare_companion

SITE = "https://wotbtools.com"
DIRECT = SITE + "/cloud"
FALLBACK = "https://assets.wotbtools.com/web/g2"
PIN = Path(__file__).with_name("g2.env")
IDENTITY = ("release", "manifest_sha256", "content_digest")


def validate_release(pin, row, stamp_bytes, manifest_bytes):
    stamp = json.loads(stamp_bytes)
    require(digest(stamp_bytes) == pin["WEB_VERSION_SHA256"] and stamp["schema"] == 1
            and row["id"] == stamp["dataset_id"] == pin["WEB_DATASET"]
            and row["status"] == stamp["status"] == "active", "version identity mismatch")
    for key in IDENTITY:
        require(row[key] == stamp[key] == pin["WEB_" + key.upper()], f"unexpected {key}")
    return validate_manifest(stamp, manifest_bytes)


def validate_manifest(stamp, manifest_bytes):
    require(digest(manifest_bytes) == stamp["manifest_sha256"], "manifest digest mismatch")
    manifest = json.loads(manifest_bytes)
    require(manifest["version"] == 1 and manifest["data_version"]["game_version"] == stamp["game_version"],
            "manifest version mismatch")
    objects = {}
    for item in manifest["files"]:
        path = item["path"]
        require(valid_path(path) and path not in objects and path not in ("version.json", "manifest.json")
                and type(item["bytes"]) is int and item["bytes"] >= 0 and DIGEST.fullmatch(item["sha256"]),
                "invalid manifest entry")
        if path.endswith((".json", ".pb")):
            require(item["bytes"] <= SMALL_LIMIT, "small object exceeds memory budget")
        objects[path] = {"bytes": item["bytes"], "sha256": item["sha256"]}
    require("index.json" in objects, "missing dataset index")
    return objects


class FrozenSnapshot(Snapshot):
    def __init__(self, index, objects, pin, activation=None):
        super().__init__(index)
        self.objects, self.pin, self.activation = objects, pin, activation

    def signature_for_files(self):
        state = self.activation.signature() if self.activation else None
        return super().signature_for_files(), self.index.with_suffix(".sha256").read_bytes(), state

    def load(self):
        raw = self.index.read_bytes()
        fingerprint = digest(raw)
        require(fingerprint == self.index.with_suffix(".sha256").read_text().strip(), "unexpected snapshot")
        data = parse_index(raw)
        require(data["schema"] == 2, "Web requires CAS")
        files = data["files"]
        key = self.pin["WEB_DATASET"]
        prefix = f"v/{key}/"

        def read(path):
            return self.objects.read(files[path])[1]

        row = entries(json.loads(read("versions.json")))[key]
        stamp = read(prefix + "version.json")
        manifest = read(prefix + "manifest.json")
        objects = validate_release(self.pin, row, stamp, manifest)
        for path, body in (("version.json", stamp), ("manifest.json", manifest)):
            objects[path] = {"sha256": digest(body), "bytes": len(body)}
        actual = {path[len(prefix):]: {"sha256": item["sha256"], "bytes": item["bytes"]}
                  for path, item in files.items() if path.startswith(prefix)}
        require(actual == objects, "snapshot differs from manifest")
        for name in ("WEB_SMALL_PROBE", "WEB_BINARY_PROBE"):
            require(self.pin[name] in objects, f"missing probe: {name}")
        image = self.pin.get("WEB_IMAGE_PROBE")
        if image is not None:
            require(image in objects and small_image(image), "invalid Web image probe")
        # Expose only the bound dataset. Private aliases, defaults and notes cannot affect routing.
        version = json.loads(stamp)
        public = {k: version[k] for k in (*IDENTITY, "game_version", "variant", "tank_count", "generated", "status")}
        public.update(id=key, label=self.pin["WEB_LABEL"], min_client=version.get("min_client"))
        if self.activation:
            self.activation.validate(public, fingerprint)
        return {"schema": 2, "share": data["share"], "web_prefix": prefix, "row": public,
                "local_images": image is not None,
                "fingerprint": fingerprint, "files": {prefix + k: v for k, v in objects.items()}}


class MultiFrozenSnapshot(Snapshot):
    """Serve several independently pinned frozen releases through one generation gateway."""

    def __init__(self, bindings, objects, activations=None):
        super().__init__(bindings[0][1])
        activations = activations or {}
        self.children = [
            (f"v/{pin['WEB_DATASET']}/", FrozenSnapshot(index, objects, pin, activations.get(pin["WEB_DATASET"])))
            for pin, index in bindings
        ]

    def signature_for_files(self):
        signatures = []
        for prefix, child in self.children:
            try: signature = child.signature_for_files()
            except (OSError, ValueError): signature = None
            signatures.append((prefix, signature))
        return tuple(signatures)

    def read(self):
        with self.lock:
            signature = self.signature_for_files()
            # Retry while any binding is failed instead of caching a transient aggregate error.
            if self.signature != signature or (self.data and self.data.get("failed_prefixes")):
                self.data = self.load()
                self.signature = signature
            return self.data

    def load(self):
        files, prefixes, image_prefixes, failed_prefixes, rows = {}, [], [], [], {}
        share = None
        for expected_prefix, child in self.children:
            try:
                part = child.read()
                require(part["web_prefix"] == expected_prefix and (share is None or part["share"] == share),
                        "binding identity mismatch")
            except (OSError, ValueError, TypeError, KeyError, AttributeError):
                failed_prefixes.append(expected_prefix)
                continue
            share = part["share"]
            prefix = part["web_prefix"]
            require(prefix not in prefixes, "duplicate Web prefix")
            for path, item in part["files"].items():
                require(path not in files, "overlapping Web snapshot files")
                files[path] = item
            prefixes.append(prefix)
            if part["local_images"]: image_prefixes.append(prefix)
            row = part["row"]
            require(row["id"] not in rows, "duplicate Web binding")
            rows[row["id"]] = row
        return {"schema": 2, "share": share, "files": files,
                "web_prefixes": prefixes, "image_prefixes": image_prefixes,
                "failed_prefixes": failed_prefixes, "local_images": bool(image_prefixes), "rows": rows}


def publish(root, index, pin_path, expected, previous_local, rollback_default=None):
    local = root / "versions.json"
    require(pin_path.name in ("g1.env", "g2.env", "g3.env"), "unknown Web generation")
    generation = pin_path.stem
    out = root / "web-views" / generation / "versions.json"
    bindings = [(path, raw, pin, index if path == pin_path else index.parent / path.stem / "index.json")
                for path, raw, pin in web_bindings(pin_path)]
    names = [path.stem for path, _, _, _ in bindings[1:]]
    ensure_layout(out, names)
    active = out.parent / "current" / "versions.json"
    previous = active.read_bytes() if active.is_file() else None
    before = digest(previous) if previous is not None else "absent"
    source = local.read_bytes()
    catalog = json.loads(source)
    if not expected:
        require(previous is not None, "initial activation needs explicit digests")
    prev_rows = entries(json.loads(previous)) if previous is not None else {}
    local_rows = entries(catalog)
    old_markers = existing_markers(out)
    marked = {tuple(row[field] for field in IDENTITY) for row in map(json.loads, old_markers.values())}
    bound_rows = {}
    if previous is not None:
        for path, raw, pin, index_path in bindings:
            key = pin["WEB_DATASET"]
            if key not in prev_rows:
                require(path != pin_path and path.stem not in old_markers, "generation already bound")
                continue
            bound = prev_rows[key]
            matches = all(bound[k] == pin["WEB_" + k.upper()] for k in IDENTITY)
            identity = tuple(bound[field] for field in IDENTITY)
            if path == pin_path or path.stem in old_markers or identity in marked:
                require(matches, "generation already bound")
                bound_rows[key] = bound
            else:
                require(key in local_rows and bound == local_rows[key], "generation already bound")
    markers = {}
    if rollback_default is not None:
        # Reproject the published bindings only. New, unprojected bindings stay inactive.
        primary = bindings[0][2]["WEB_DATASET"]
        require(not expected and rollback_default == catalog["default"] and primary in bound_rows,
                "cannot retain Web binding on rollback")
        kept = [(pin, bound_rows[pin["WEB_DATASET"]]) for _, _, pin, _ in bindings
                if pin["WEB_DATASET"] in bound_rows]
        require(all(row["status"] == "active" and row["label"] == pin["WEB_LABEL"]
                    for pin, row in kept), "cannot retain Web binding on rollback")
        rows = [row for _, row in kept]
        index_shas = [None] * len(bindings)
        for path, _, pin, _ in bindings[1:]:
            key = pin["WEB_DATASET"]
            if key in bound_rows:
                markers[path.stem] = old_markers.get(path.stem) or marker_payload(bound_rows[key])
    else:
        rows = []
        index_shas = []
        for path, raw, pin, index_path in bindings:
            snapshot = FrozenSnapshot(index_path, SmallAssetOrigin(root), pin).read()
            rows.append(snapshot["row"])
            index_shas.append(snapshot["fingerprint"])
        for (path, _, _, _), index_sha, row in zip(bindings[1:], index_shas[1:], rows[1:]):
            markers[path.stem] = marker_payload(row, index_sha)
        if expected:
            guards = [before]
            for (_, raw, _, _), index_sha in zip(bindings, index_shas):
                guards.extend([digest(raw), index_sha])
            require(expected.split(",") == [previous_local, *guards], "stale Web activation")
    payload = catalog_bytes(project(catalog, rows))
    companion = prepare_companion(root, pin_path, catalog, project, entries, checksum, catalog_bytes)
    if rollback_default is None:
        for (_, _, _, index_path), index_sha in zip(bindings, index_shas):
            require(checksum(index_path) == index_sha
                    == index_path.with_suffix(".sha256").read_text().strip(),
                    "snapshot conflict")
    require(checksum(out) == before and checksum(local) == digest(source)
            and all(checksum(binding_path) == digest(raw)
                    for binding_path, raw, _, _ in bindings),
            "publication conflict")
    state_id = write_state(out, payload, markers)
    record = {"action": "web-" + generation, "local": [previous_local, digest(source)],
              "web": [before, digest(payload)], "binding": digest(bindings[0][1]),
              "index": index_shas[0], "rollback_default": rollback_default, "state": state_id}
    if len(bindings) > 1:
        record["bindings"] = [
            {"dataset": pin["WEB_DATASET"], "binding": digest(raw), "index": index_sha}
            for (_, raw, pin, _), index_sha in zip(bindings, index_shas)
        ]
    with (root / "release-log.jsonl").open("a", encoding="utf-8") as log:
        if companion:
            record["companion"] = {"generation": companion[0].parent.name, "state": companion[1]}
        log.write(json.dumps({**record, "phase": "prepared"}) + "\n")
    if companion:
        activate_pair(out, state_id, companion, digest, catalog_bytes)
    else:
        activate_state(out, state_id)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def verify_index_stream(stream, item):
    remaining = item["bytes"]
    require(PROBE_LIMIT < remaining <= SMALL_LIMIT, "unexpected index probe size")
    h = sha256()
    while remaining:
        chunk = stream.read(min(256 * 1024, remaining))
        require(chunk, "truncated index probe")
        h.update(chunk)
        remaining -= len(chunk)
    require(not stream.read(1) and h.hexdigest() == item["sha256"], "wrong index probe")


def direct_model(client, url, item):
    # Never follow a share link or print a short-lived download URL.
    size = item["bytes"]
    require(16 <= size <= PROBE_LIMIT, "unexpected model probe size")
    headers = {**CLOUD_HEADERS, "Origin": SITE, "Cache-Control": "no-cache"}
    try:
        with client.open(Request(url, headers=headers), timeout=15):
            raise ValueError("expected direct download redirect")
    except HTTPError as redirect:
        with redirect:
            h = redirect.headers
            require(redirect.code == 302 and h.get("Content-Length") == "0"
                    and h.get("Cache-Control") == "no-store" and h.get("Referrer-Policy") == "no-referrer"
                    and h.get("Access-Control-Allow-Origin") == SITE, "invalid direct download redirect")
            target = urlsplit(h.get("Location", ""))
            require(target.scheme == "https" and target.netloc == HOST and not target.fragment
                    and re.fullmatch(r"/seafhttp/files/[A-Za-z0-9_-]+/" + item["sha256"], target.path),
                    "unexpected cloud target")
    with client.open(Request(target.geturl(), headers=headers), timeout=15) as reply:
        require(reply.status == 200 and reply.headers.get("Access-Control-Allow-Origin") in ("*", SITE)
                and not reply.headers.get("Location"), "cloud HTTP or CORS")
        body = reply.read(size + 1)
        require(len(body) == size and digest(body) == item["sha256"], "wrong cloud model")
    with client.open(Request(url, headers={**headers, "Range": "bytes=0-15"}), timeout=15) as reply:
        require(reply.status == 206 and reply.headers.get("Content-Range") == f"bytes 0-15/{size}"
                and reply.headers.get("Access-Control-Allow-Origin") == SITE
                and reply.read(17) == body[:16], "wrong gateway range")


def check_direct_catalog(catalog, reference):
    def releases(data):
        return {k: tuple(row[field] for field in (*IDENTITY, "status")) for k, row in entries(data).items()}
    require(catalog["default"] == reference["default"] and releases(catalog) == releases(reference),
            "cloud snapshot differs from the published Web catalog")


def check_default(get, client, base, row):
    default = row["id"]
    current = get(base + "/version.json")
    stamp = json.loads(current)
    require(stamp["dataset_id"] == default and all(stamp[k] == row[k] for k in IDENTITY),
            "current mismatch")
    if base != DIRECT:
        return
    url = f"{base}/v/{default}/"
    require(get(url + "version.json") == current, "versioned default mismatch")
    objects = validate_manifest(stamp, get(url + "manifest.json"))
    index = objects["index.json"]
    for prefix in (base + "/", url):
        body = get(prefix + "index.json")
        require(len(body) == index["bytes"] and digest(body) == index["sha256"], "wrong default index")
    cover = min((name for name in objects if name.startswith("tank_images/") and small_image(name)), default=None)
    require(cover is not None, "missing default image probe")
    for prefix in (FALLBACK + "/", f"{FALLBACK}/v/{default}/"):
        require(get(prefix + "version.json") == current and digest(get(prefix + "index.json")) == index["sha256"]
                and digest(get(prefix + cover)) == objects[cover]["sha256"], "wrong Ali default assets")
    probe = min((name for name in objects if re.fullmatch(r"glb/[0-9]+/collision\.glb", name)), default=None)
    require(probe is not None, "missing default binary probe")
    direct_model(client, url + probe, objects[probe])


def probe_binding(get, client, url, pin, row, *, binary_url=None, indexed=False):
    objects = validate_release(pin, row, get(url + "version.json"), get(url + "manifest.json"))
    for name in ("WEB_SMALL_PROBE", "WEB_BINARY_PROBE", "WEB_IMAGE_PROBE"):
        if name not in pin:
            continue
        path = pin[name]
        item = objects[path]
        if name == "WEB_BINARY_PROBE" and binary_url:
            direct_model(client, binary_url + path, item)
            continue
        body = get(url + path, image=name == "WEB_IMAGE_PROBE")
        require(len(body) == item["bytes"] and digest(body) == item["sha256"], f"wrong object: {path}")
    if indexed:
        path = pin["WEB_INDEX_PROBE"]
        require(path == "attachments/index.json", "unexpected bound index probe")
        get(url + path, index=objects[path])
    return objects


def probe_reader(direct, index_lock):
    client = build_opener(NoRedirect)

    def get(url, *, index=None, image=False):
        headers = {"Cache-Control": "no-cache", "Origin": SITE}
        if direct:
            headers["Accept-Encoding"] = "gzip"
        req = Request(url, headers=headers)
        # Large indices have a separate two-request origin budget. Leave
        # one slot available to other clients, including during decompression.
        with (index_lock if index is not None else nullcontext()), client.open(req, timeout=10) as res:
            require(res.status == 200 and not res.headers.get("Location")
                    and res.headers.get("Access-Control-Allow-Origin") == SITE, "HTTP or CORS")
            if image:
                require(res.headers.get("X-Wotb-Asset-Source") == "ali-small"
                        and res.headers.get_content_type() == "image/webp", "expected local WebP")
            stream = res
            if direct and res.headers.get("Content-Encoding") == "gzip":
                stream = gzip.GzipFile(fileobj=res)
            if index is not None:
                return verify_index_stream(stream, index)
            body = stream.read(PROBE_LIMIT + 1)
            require(len(body) <= PROBE_LIMIT, "probe too large")
            return body
    return get, client


def readiness(base, pin, latest_pins=()):
    pins = [pin] if isinstance(pin, dict) else list(pin)
    require(pins, "missing Web bindings")
    direct = base == DIRECT
    require(direct or base.endswith(("/web/g1", "/web/g2", "/web/g3")), "unexpected Web base")
    index_lock = Lock()
    get, client = probe_reader(direct, index_lock)
    asset_base = FALLBACK if direct else base
    native = asset_base.rsplit("/web/", 1)[0]
    legacy = json.loads(get(native + "/versions.json"))
    web = json.loads(get(asset_base + "/versions.json"))
    if direct:
        check_direct_catalog(json.loads(get(base + "/versions.json")), web)
    keys = [entry["WEB_DATASET"] for entry in pins]
    require(len(keys) == len(set(keys)), "duplicate Web binding")
    default = legacy["default"]
    local, rows = entries(legacy), entries(web)
    require(default == web["default"] and default not in keys and rows[default] == local[default],
            "default mismatch")
    require({k: v for k, v in rows.items() if k not in keys}
            == {k: v for k, v in local.items() if k not in keys}, "unbound dataset mismatch")
    check_default(get, client, base, rows[default])
    newest = {entry["WEB_DATASET"]: entry for entry in latest_pins}
    indexed = direct or base.endswith(("/web/g2", "/web/g3"))
    latest_rows = {}
    if indexed and newest and (direct or any(key in newest and local[key] != rows[key] for key in keys)):
        latest = json.loads(get(native + "/web/g3/versions.json"))
        latest_rows = entries(latest)
        if direct:
            require(latest["default"] == default and latest_rows == local, "g3 projection differs from native catalog")
            require(all(all(latest_rows[key][field] == pin["WEB_" + field.upper()] for field in IDENTITY)
                        for key, pin in newest.items()), "g3 catalog differs from its binding pins")

    def check_binding(pin):
        get, client = probe_reader(direct, index_lock)
        key = pin["WEB_DATASET"]
        route = "/v/" + key + "/"
        objects = probe_binding(get, client, asset_base + route, pin, rows[key],
                                binary_url=base + route if direct else None, indexed=indexed)
        if not indexed:
            return
        native_pin = pin
        if local[key] != rows[key]:
            require(not base.endswith("/web/g3") and key in newest, "missing native generation pin")
            require(latest_rows.get(key) == local[key], "native identity differs from g3")
            native_pin = newest[key]
            objects = probe_binding(get, client, native + "/web/g3" + route, native_pin, local[key],
                                    indexed=True)
            if direct:
                part = native_pin["WEB_BINARY_PROBE"]
                direct_model(client, base + "/v/" + native_pin["WEB_RELEASE"] + "/" + part, objects[part])
        require(probe_binding(get, client, native + route, native_pin, local[key]) == objects,
                "native manifest differs from Web binding")

    if direct and len(pins) > 1:
        with ThreadPoolExecutor(max_workers=3) as pool:
            list(pool.map(check_binding, pins))
    else:
        for pin in pins:
            check_binding(pin)
    return {"ready": True, "default": default, "release": rows[keys[0]]["release"],
            "bindings": {key: rows[key]["release"] for key in keys}}


def serve_snapshot(root, pin_path, index, objects):
    primary, *extras = web_bindings(pin_path)
    if not extras:
        return FrozenSnapshot(index, objects, primary[2])
    bindings = [(primary[2], index)]
    bindings.extend((pin, index.parent / path.stem / "index.json") for path, _, pin in extras)
    activations = {pin["WEB_DATASET"]: PublishedBinding(root, pin_path.stem, path.stem) for path, _, pin in extras}
    return MultiFrozenSnapshot(bindings, objects, activations)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("serve", "publish", "check", "migrate"))
    parser.add_argument("--root", type=Path, default=Path("/srv/wotb-assets"))
    parser.add_argument("--index", type=Path, default=Path("/srv/wotb-cloud-assets/g2/index.json"))
    parser.add_argument("--pin", type=Path, default=PIN)
    parser.add_argument("--base", default="https://assets.wotbtools.com/web/g2")
    parser.add_argument("--expect")
    parser.add_argument("--previous-local")
    parser.add_argument("--rollback-default")
    args = parser.parse_args()
    if args.command == "migrate":
        require(args.pin.name in ("g1.env", "g2.env", "g3.env"), "unknown Web generation")
        out = args.root / "web-views" / args.pin.stem / "versions.json"
        ensure_layout(out)
        projection = out.parent / "current" / "versions.json"
        require(out.is_symlink() and projection.is_file(), "Web state migration failed")
        print(json.dumps({"generation": args.pin.stem, "state": os.readlink(out.parent / "current")}))
    elif args.command == "check":
        try:
            pins = [pin for _, _, pin in web_bindings(args.pin)]
            latest = args.pin.with_name("g3.env")
            latest_pins = [pin for _, _, pin in web_bindings(latest)] if latest.is_file() else []
            print(json.dumps(readiness(args.base, pins, latest_pins)))
        except Exception as error:
            reason = type(error).__name__ if args.base == DIRECT else str(error)
            print(json.dumps({"ready": False, "reason": reason}))
            raise SystemExit(1) from None
    elif args.command == "publish":
        # dataset.sh passes its existing flock through fd 9, including WG recovery.
        import fcntl
        require(os.path.samestat(os.fstat(9), (args.root / ".publish.lock").stat()), "missing publication lock")
        fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
        publish(args.root, args.index, args.pin, args.expect, args.previous_local, args.rollback_default)
    else:
        with AssetServer(("0.0.0.0", 8136), args.index, 16) as server:
            server.small_origin = SmallAssetOrigin(args.root)
            server.snapshot = serve_snapshot(args.root, args.pin, args.index, server.small_origin)
            server.serve_forever()


if __name__ == "__main__":
    main()
