"""Prepare and activate the live Web projections through one shared pointer."""

import json
import os
from pathlib import Path
import re
import shutil
import tempfile

from web_bindings import existing_markers, require, web_bindings, write_state


def prepare_companion(root, pin_path, catalog, project, entries, checksum, encode):
    if pin_path.stem not in {"g2", "g3"}:
        return None
    generation = "g3" if pin_path.stem == "g2" else "g2"
    out = root / "web-views" / generation / "versions.json"
    if not out.is_file():
        return None
    before = checksum(out)
    rows = entries(json.loads(out.read_bytes()))
    pins = web_bindings(pin_path.with_name(generation + ".env"))
    markers = existing_markers(out)
    primary, *extras = pins
    bound = {primary[2]["WEB_DATASET"]: primary[2]}
    for path, _, pin in extras:
        if path.stem in markers:
            bound[pin["WEB_DATASET"]] = pin
    require(markers.keys() <= {path.stem for path, _, _ in extras}, "unknown companion marker")
    for key, pin in bound.items():
        require(all(rows[key][field] == pin["WEB_" + field.upper()]
                    for field in ("release", "manifest_sha256", "content_digest", "label")),
                "companion release differs from its frozen pin")
    payload = encode(project(catalog, [rows[key] for key in bound]))
    require(checksum(out) == before and all(path.read_bytes() == raw for path, raw, _ in pins),
            "companion publication conflict")
    return out, write_state(out, payload, markers)


def replace_symlink(path, target):
    temporary = path.with_name(f".{path.name}-paired-{os.getpid()}")
    try:
        temporary.unlink(missing_ok=True)
        temporary.symlink_to(target, target_is_directory=True)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def paired_state(root, states, digest, encode):
    storage = root / "pairs"
    storage.mkdir(exist_ok=True)
    pair_id = digest(encode(states))
    dest = storage / pair_id
    if not dest.exists():
        temporary = Path(tempfile.mkdtemp(prefix=".pair-", dir=storage))
        try:
            for generation, state in states.items():
                require(generation in {"g2", "g3"} and re.fullmatch("[0-9a-f]{64}", state), "invalid paired state")
                (temporary / generation).symlink_to(f"../../{generation}/states/{state}", target_is_directory=True)
            temporary.chmod(0o755)
            temporary.rename(dest)
        finally:
            if temporary.exists():
                shutil.rmtree(temporary)
    return "pairs/" + pair_id


def activate_pair(out, state, companion, digest, encode):
    # Convert older independent pointers using identical states before the single public switch.
    other, other_state = companion
    root = out.parent.parent
    views = (out.parent, other.parent)
    shared = root / "current"
    before = {}
    for view in views:
        pointer = view / "current"
        if not (pointer / "versions.json").is_file():
            continue
        current = pointer.resolve(strict=True)
        require(current.parent == (view / "states").resolve(), "invalid published projection state")
        before[view.name] = current.name
    if before:
        replace_symlink(shared, paired_state(root, before, digest, encode))
    for view in views:
        replace_symlink(view / "current", f"../current/{view.name}")
    after = {out.parent.name: state, other.parent.name: other_state}
    replace_symlink(shared, paired_state(root, after, digest, encode))
