"""Load the primary Web generation binding and optional sibling generation.d/*.env bindings."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import tempfile

from cloud_assets import DATASET, DIGEST


def require(ok, message):
    if not ok:
        raise ValueError(message)


def binding(raw):
    pin = dict(line.split("=", 1) for line in raw.decode().splitlines() if line)
    require(DATASET.fullmatch(pin["WEB_DATASET"]) and pin["WEB_RELEASE"] and pin["WEB_LABEL"]
            and DIGEST.fullmatch(pin["WEB_MANIFEST_SHA256"]) and DIGEST.fullmatch(pin["WEB_VERSION_SHA256"])
            and pin["WEB_CONTENT_DIGEST"].startswith("sha256:")
            and DIGEST.fullmatch(pin["WEB_CONTENT_DIGEST"][7:]), "invalid Web binding")
    require(("WEB_PREVIOUS_DATASET" in pin) == ("WEB_PREVIOUS_ACTIVATION" in pin), "invalid Web binding")
    if "WEB_PREVIOUS_DATASET" in pin:
        require(DATASET.fullmatch(pin["WEB_PREVIOUS_DATASET"])
                and re.fullmatch(r"/web-views/(?:g1|g2|g3)/bindings/[a-z0-9][a-z0-9._-]*",
                                 pin["WEB_PREVIOUS_ACTIVATION"]), "invalid Web binding")
    return pin


def web_bindings(pin_path):
    pin_path = Path(pin_path)
    require(pin_path.name in ("g1.env", "g2.env", "g3.env"), "unknown Web generation")
    paths = [pin_path]
    extra_dir = pin_path.parent / (pin_path.stem + ".d")
    if extra_dir.exists():
        require(extra_dir.is_dir(), "invalid Web binding directory")
        for path in sorted(extra_dir.iterdir(), key=lambda item: item.name):
            require(path.is_file() and path.suffix == ".env"
                    and re.fullmatch(r"[a-z0-9][a-z0-9._-]*\.env", path.name),
                    "invalid Web binding file")
            paths.append(path)
    result, datasets = [], set()
    for path in paths:
        raw = path.read_bytes()
        pin = binding(raw)
        key = pin["WEB_DATASET"]
        require(key not in datasets, "duplicate Web binding dataset")
        datasets.add(key)
        result.append((path, raw, pin))
    primary = result[0][2]
    extras = {pin["WEB_DATASET"]: path for path, _, pin in result[1:]}
    if "WEB_PREVIOUS_DATASET" in primary:
        require(primary["WEB_PREVIOUS_DATASET"] in extras, "missing Web binding file")
        extra_path = extras[primary["WEB_PREVIOUS_DATASET"]]
        require(primary["WEB_PREVIOUS_ACTIVATION"]
                == f"/web-views/{pin_path.stem}/bindings/{extra_path.stem}", "invalid Web activation")
    return result


def marker_payload(row, index_sha=None):
    data = {key: row[key] for key in ("release", "manifest_sha256", "content_digest", "label", "status")}
    if index_sha is not None:
        data["index_sha256"] = index_sha
    return (json.dumps(data, ensure_ascii=False, sort_keys=True) + "\n").encode()


class PublishedBinding:
    def __init__(self, root, generation, name):
        self.view = root / "web-views" / generation
        self.name = name

    def signature(self):
        # One resolved state supplies both the catalog and its marker.
        current = (self.view / "current").resolve(strict=True)
        require(current.parent == (self.view / "states").resolve(), "invalid Web activation state")
        return current

    def validate(self, snapshot, index_sha):
        state = self.signature()
        catalog = json.loads((state / "versions.json").read_bytes())
        selected = [row for row in catalog["datasets"] if row["id"] == snapshot["id"]]
        require(catalog["schema"] == 1 and len(selected) == 1, "published Web binding missing")
        marker = json.loads((state / "bindings" / self.name).read_bytes())
        for field in ("release", "manifest_sha256", "content_digest", "label", "status"):
            require(marker[field] == selected[0][field] == snapshot[field], "published Web binding differs")
        if "index_sha256" in marker:
            require(marker["index_sha256"] == index_sha, "published Web index differs")


def existing_markers(out):
    bindings = out.parent / "current" / "bindings"
    return {path.name: path.read_bytes() for path in bindings.glob("*") if path.is_file()}


def write_state(out, payload, markers):
    digest = sha256(payload)
    for name in sorted(markers):
        digest.update(name.encode() + b"\0" + markers[name])
    state_id = digest.hexdigest()
    states = out.parent / "states"
    states.mkdir(parents=True, exist_ok=True)
    state = states / state_id
    if not state.exists():
        tmp = Path(tempfile.mkdtemp(prefix=".state-", dir=states))
        try:
            bindings = tmp / "bindings"
            bindings.mkdir()
            bindings.chmod(0o755)
            (tmp / "versions.json").write_bytes(payload)
            (tmp / "versions.json").chmod(0o644)
            for name, data in sorted(markers.items()):
                item = bindings / name
                item.write_bytes(data)
                item.chmod(0o644)
            tmp.chmod(0o755)
            try:
                tmp.rename(state)
            except OSError:
                if not state.is_dir():
                    raise
        finally:
            if tmp.exists():
                shutil.rmtree(tmp, ignore_errors=True)
    return state_id


def activate_state(out, state_id):
    current = out.parent / "current"
    tmp = out.parent / f".current-{os.getpid()}"
    try:
        tmp.unlink(missing_ok=True)
        os.symlink(f"states/{state_id}", tmp)
        os.replace(tmp, current)
    finally:
        tmp.unlink(missing_ok=True)


def ensure_layout(out, names=()):
    out.parent.mkdir(parents=True, exist_ok=True)
    bindings = out.parent / "bindings"
    legacy_markers = {}
    if bindings.is_dir() and not bindings.is_symlink():
        for path in sorted(bindings.iterdir()):
            if (path.is_file() and not path.is_symlink()
                    and re.fullmatch(r"[a-z0-9][a-z0-9._-]*", path.name)):
                legacy_markers[path.name] = path.read_bytes()
    active = out.parent / "current" / "versions.json"
    if not active.is_file() and out.is_file() and not out.is_symlink():
        activate_state(out, write_state(out, out.read_bytes(), legacy_markers))
    if not (out.is_symlink() and os.readlink(out) == "current/versions.json"):
        if out.is_dir() and not out.is_symlink():
            raise ValueError("Web projection directory blocks state link")
        tmp = out.parent / f".{out.name}-{os.getpid()}"
        try:
            tmp.unlink(missing_ok=True)
            os.symlink("current/versions.json", tmp)
            os.replace(tmp, out)
        finally:
            tmp.unlink(missing_ok=True)
    bindings.mkdir(exist_ok=True)
    for name in sorted(set(names) | set(legacy_markers)):
        require(re.fullmatch(r"[a-z0-9][a-z0-9._-]*", name), "invalid Web binding name")
        link = bindings / name
        target = f"../current/bindings/{name}"
        if link.is_symlink() and os.readlink(link) == target:
            continue
        if link.is_dir() and not link.is_symlink():
            raise ValueError("Web binding marker directory conflicts")
        tmp = bindings / f".{name}-{os.getpid()}"
        try:
            tmp.unlink(missing_ok=True)
            os.symlink(target, tmp)
            os.replace(tmp, link)
        finally:
            tmp.unlink(missing_ok=True)

def digest(data):
    return sha256(data).hexdigest()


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


def project(local, rows):
    if isinstance(rows, dict):
        rows = [rows]
    datasets = entries(local)
    for row in rows:
        require(local["default"] != row["id"], "cannot shadow current")
        datasets[row["id"]] = row
    return {**local, "datasets": list(datasets.values())}


def checksum(path):
    return digest(path.read_bytes()) if path.exists() else "absent"


def catalog_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=1) + "\n").encode()
