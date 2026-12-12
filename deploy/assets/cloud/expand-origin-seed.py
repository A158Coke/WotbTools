"""Expand a frozen origin metadata seed into a checked migration snapshot."""

import argparse
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
from tempfile import TemporaryFile

spec = spec_from_file_location("stage_cloud_objects", Path(__file__).with_name("stage-objects.py"))
staging = module_from_spec(spec)
spec.loader.exec_module(staging)


def canonical_digest(snapshot):
    return sha256(json.dumps(snapshot, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def expand(seed, expected_digest):
    files = dict(seed["files"])
    for path, identity in seed["files"].items():
        if not path.startswith("v/") or not path.endswith("/manifest.json"):
            continue
        with TemporaryFile() as downloaded:
            staging.download(path, identity, downloaded)
            downloaded.seek(0)
            manifest = json.load(downloaded)
        if manifest["version"] != 1:
            raise ValueError(f"unsupported origin manifest: {path}")
        prefix = path.removesuffix("manifest.json")
        for entry in manifest["files"]:
            filename = prefix + entry["path"]
            if filename in files:
                raise ValueError(f"duplicate origin path: {filename}")
            files[filename] = {"sha256": entry["sha256"], "bytes": entry["bytes"]}
    snapshot = seed | {"files": files}
    if canonical_digest(snapshot) != expected_digest:
        raise ValueError("expanded snapshot does not match the frozen origin inventory")
    return snapshot


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed", type=Path, required=True)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    snapshot = expand(json.loads(args.seed.read_bytes()), args.sha256)
    sources = {}
    for path, entry in snapshot["files"].items():
        sources.setdefault(entry["sha256"], path)
    args.out.mkdir()
    (args.out / "index.json").write_text(json.dumps(snapshot), encoding="utf-8")
    (args.out / "sources.json").write_text(json.dumps(sources), encoding="utf-8")
    print(f"Frozen origin inventory verified: {len(snapshot['files'])} routes, {len(sources)} distinct objects")


if __name__ == "__main__":
    main()
