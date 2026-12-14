"""Validate a frozen Web binding, publish its catalog under dataset.sh's lock, or probe it."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import tempfile
from urllib.request import build_opener, HTTPRedirectHandler, Request

from cloud_assets import AssetServer, DATASET, DIGEST, parse_index, SmallAssetOrigin, PROBE_LIMIT, SMALL_LIMIT, Snapshot, valid_path

PIN = Path(__file__).with_name("g2.env")
IDENTITY = ("release", "manifest_sha256", "content_digest")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return sha256(data).hexdigest()


def binding(raw):
    pin = dict(line.split("=", 1) for line in raw.decode().splitlines() if line)
    require(DATASET.fullmatch(pin["WEB_DATASET"]) and pin["WEB_RELEASE"] and pin["WEB_LABEL"]
            and DIGEST.fullmatch(pin["WEB_MANIFEST_SHA256"]) and DIGEST.fullmatch(pin["WEB_VERSION_SHA256"])
            and pin["WEB_CONTENT_DIGEST"].startswith("sha256:")
            and DIGEST.fullmatch(pin["WEB_CONTENT_DIGEST"][7:]), "invalid Web binding")
    return pin


def entries(catalog):
    require(catalog["schema"] == 1, "invalid catalog schema")
    result = {}
    for row in catalog["datasets"]:
        key = row["id"]
        require(DATASET.fullmatch(key) and key not in result and row["status"] in ("active", "deprecated", "revoked")
                and row["label"] and row["content_digest"], "invalid or duplicate dataset")
        result[key] = row
    require(result[catalog["default"]]["status"] == "active", "invalid default")
    return result


def validate_release(pin, row, stamp_bytes, manifest_bytes):
    stamp = json.loads(stamp_bytes)
    require(digest(stamp_bytes) == pin["WEB_VERSION_SHA256"] and stamp["schema"] == 1
            and row["id"] == stamp["dataset_id"] == pin["WEB_DATASET"]
            and row["status"] == stamp["status"] == "active", "version identity mismatch")
    for key in IDENTITY:
        require(row[key] == stamp[key] == pin["WEB_" + key.upper()], f"unexpected {key}")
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
    def __init__(self, index, objects, pin):
        super().__init__(index)
        self.objects = objects
        self.pin = pin

    def signature_for_files(self):
        return super().signature_for_files(), self.index.with_suffix(".sha256").read_bytes()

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
        # Expose only the bound dataset. Private aliases, defaults and notes cannot affect routing.
        version = json.loads(stamp)
        public = {k: version[k] for k in (*IDENTITY, "game_version", "variant", "tank_count", "generated", "status")}
        public.update(id=key, label=self.pin["WEB_LABEL"], min_client=version.get("min_client"))
        return {"schema": 2, "share": data["share"], "web_prefix": prefix, "row": public,
                "fingerprint": fingerprint, "files": {prefix + k: v for k, v in objects.items()}}


def project(local, row):
    datasets = entries(local)
    require(local["default"] != row["id"], "cannot shadow current")
    datasets[row["id"]] = row
    return {**local, "datasets": list(datasets.values())}


def checksum(path):
    return digest(path.read_bytes()) if path.exists() else "absent"


def publish(root, index, pin_path, expected, previous_local, rollback_default=None):
    local = root / "versions.json"
    require(pin_path.name in ("g1.env", "g2.env"), "unknown Web generation")
    generation = pin_path.stem
    out = root / "web-views" / generation / "versions.json"
    pin_bytes = pin_path.read_bytes()
    pin = binding(pin_bytes)
    previous = out.read_bytes() if out.exists() else None
    before = digest(previous) if previous is not None else "absent"
    source = local.read_bytes()
    catalog = json.loads(source)
    fingerprints = [before, digest(pin_bytes)]
    if not expected:
        require(previous is not None, "initial activation needs explicit digests")
    bound = None
    if previous is not None:
        bound = entries(json.loads(previous))[pin["WEB_DATASET"]]
        require(all(bound[k] == pin["WEB_" + k.upper()] for k in IDENTITY), "generation already bound")
    if rollback_default is not None:
        # Reproject the published binding only. The gateway still verifies its own snapshot.
        require(not expected and bound is not None and rollback_default == catalog["default"]
                and bound["status"] == "active" and bound["label"] == pin["WEB_LABEL"],
                "cannot retain Web binding on rollback")
        row, index_sha = bound, None
    else:
        snapshot = FrozenSnapshot(index, SmallAssetOrigin(root), pin).read()
        row, index_sha = snapshot["row"], snapshot["fingerprint"]
        if expected:
            require(expected.split(",") == [previous_local, *fingerprints, index_sha], "stale Web activation")
    candidate = project(catalog, row)
    payload = (json.dumps(candidate, ensure_ascii=False, indent=1) + "\n").encode()
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=out.parent, delete=False) as tmp:
        path = Path(tmp.name)
        try:
            tmp.write(payload)
            tmp.close()
            path.chmod(0o644)
            if index_sha is not None:
                require(checksum(index) == index_sha == index.with_suffix(".sha256").read_text().strip(),
                        "snapshot conflict")
            require([checksum(out), checksum(pin_path)] == fingerprints and
                    checksum(local) == digest(source), "publication conflict")
            record = {"action": "web-" + generation, "local": [previous_local, digest(source)], "web": [before, digest(payload)],
                      "binding": fingerprints[1], "index": index_sha, "rollback_default": rollback_default}
            with (root / "release-log.jsonl").open("a", encoding="utf-8") as log:
                log.write(json.dumps({**record, "phase": "prepared"}) + "\n")
            path.replace(out)  # Caller restores local state on any earlier failure.
        except BaseException:
            path.unlink(missing_ok=True)
            raise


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


def readiness(base, pin):
    require(base.endswith(("/web/g1", "/web/g2")), "unexpected Web base")
    client = build_opener(NoRedirect)

    def get(url, *, index=None):
        req = Request(url, headers={"Cache-Control": "no-cache", "Origin": "https://wotbtools.com"})
        with client.open(req, timeout=10) as res:
            require(res.status == 200 and not res.headers.get("Location")
                    and res.headers.get("Access-Control-Allow-Origin") == "https://wotbtools.com", "HTTP or CORS")
            if index is not None:
                return verify_index_stream(res, index)
            body = res.read(PROBE_LIMIT + 1)
            require(len(body) <= PROBE_LIMIT, "probe too large")
            return body

    legacy = json.loads(get(base.rsplit("/web/", 1)[0] + "/versions.json"))
    web = json.loads(get(base + "/versions.json"))
    key = pin["WEB_DATASET"]
    default = legacy["default"]
    local, rows = entries(legacy), entries(web)
    require(default == web["default"] != key and rows[default] == local[default], "default mismatch")
    require({k: v for k, v in rows.items() if k != key} == {k: v for k, v in local.items() if k != key},
            "unbound dataset mismatch")
    current = json.loads(get(base + "/version.json"))
    require(current["dataset_id"] == default and all(current[k] == rows[default][k] for k in IDENTITY),
            "current mismatch")
    url = base + "/v/" + key + "/"
    objects = validate_release(pin, rows[key], get(url + "version.json"), get(url + "manifest.json"))
    for name in ("WEB_SMALL_PROBE", "WEB_BINARY_PROBE"):
        path = pin[name]
        item = objects[path]
        body = get(url + path)
        require(len(body) == item["bytes"] and digest(body) == item["sha256"], f"wrong object: {path}")
    if base.endswith("/web/g2"):
        path = pin["WEB_INDEX_PROBE"]
        require(path == "attachments/index.json", "unexpected g2 index probe")
        get(url + path, index=objects[path])
    return {"ready": True, "default": default, "release": rows[key]["release"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("serve", "publish", "check"))
    parser.add_argument("--root", type=Path, default=Path("/srv/wotb-assets"))
    parser.add_argument("--index", type=Path, default=Path("/srv/wotb-cloud-assets/g2/index.json"))
    parser.add_argument("--pin", type=Path, default=PIN)
    parser.add_argument("--base", default="https://assets.wotbtools.com/web/g2")
    parser.add_argument("--expect")
    parser.add_argument("--previous-local")
    parser.add_argument("--rollback-default")
    args = parser.parse_args()
    if args.command == "check":
        try:
            print(json.dumps(readiness(args.base, binding(args.pin.read_bytes()))))
        except Exception as error:
            print(json.dumps({"ready": False, "reason": str(error)}))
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
            server.snapshot = FrozenSnapshot(args.index, server.small_origin, binding(args.pin.read_bytes()))
            server.serve_forever()


if __name__ == "__main__":
    main()
