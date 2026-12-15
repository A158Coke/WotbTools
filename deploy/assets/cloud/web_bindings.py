"""Load the primary Web generation binding and optional sibling generation.d/*.env bindings."""
import json
from pathlib import Path
import re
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
                and re.fullmatch(r"/web-views/(?:g1|g2)/bindings/[a-z0-9][a-z0-9._-]*",
                                 pin["WEB_PREVIOUS_ACTIVATION"]), "invalid Web binding")
    return pin


def web_bindings(pin_path):
    pin_path = Path(pin_path)
    require(pin_path.name in ("g1.env", "g2.env"), "unknown Web generation")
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


def marker_path(out, binding_path):
    return out.parent / "bindings" / binding_path.stem


def marker_payload(row, index_sha=None):
    data = {key: row[key] for key in ("release", "manifest_sha256", "content_digest", "label", "status")}
    if index_sha is not None:
        data["index_sha256"] = index_sha
    return (json.dumps(data, ensure_ascii=False, sort_keys=True) + "\n").encode()


def write_atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        temp = Path(tmp.name)
        try:
            tmp.write(data)
            tmp.close()
            temp.chmod(0o644)
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)


def commit_markers(out, previous, plan):
    old = {path: path.read_bytes() if path.exists() else None for path in plan}
    try:
        for path, data in plan.items():
            if data is None:
                path.unlink(missing_ok=True)
            else:
                write_atomic(path, data)
    except BaseException:
        if previous is None:
            out.unlink(missing_ok=True)
        else:
            write_atomic(out, previous)
        for path, data in old.items():
            if data is None:
                path.unlink(missing_ok=True)
            else:
                write_atomic(path, data)
        raise