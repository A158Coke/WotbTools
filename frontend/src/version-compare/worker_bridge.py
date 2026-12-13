"""Read the verified subset of a published pack needed by the Agent comparator."""

import json
from pathlib import Path, PurePosixPath

from asset_release import content_digest, load_manifest, load_version, manifest_sha256
from version_diff import (
    ITEM_CATALOGS,
    MAP_FAMILIES,
    MapNotInPair,
    compare_pair,
    file_changed_pair,
    map_detail,
    map_groups,
    map_index,
    manifest_index,
    repo_map_spaces,
)

ROOTS = (Path("/datasets/from"), Path("/datasets/to"))
REQUIRED = {"index.json", "data/tank_cache.json"}
SUMMARY_FILES = REQUIRED | {
    "attachments/index.json", "attachments/effects/index.json", "garage/index.json",
    "camouflage/index.json", "camouflage/catalog.json", "camouflage/patterns.json",
    "camouflage/masks.json", "camouflage/icons.json",
    # 逐版本 Equalizer sidecar：版本比较的权威源；旧包没有该文件时
    # version_diff 回退 tank_cache 内嵌字段。
    "data/equalizer.json",
} | {f"research/{name}.json" for name in ITEM_CATALOGS}


def summary_file(rel):
    path = PurePosixPath(rel)
    return rel in SUMMARY_FILES or (
        path.suffix == ".json"
        and path.parent.as_posix() in {"tank", "research/modules", "research/tech_tree"}
    )


def snapshot_inputs(side, identity):
    pack = ROOTS[side]
    version = load_version(pack)
    manifest = load_manifest(pack)
    if (
        version["status"] not in {"active", "deprecated"}
        or version["dataset_id"] != identity["dataset"]
        or version["release"] != identity["release"]
        or version["manifest_sha256"] != identity["manifestSha256"]
        or version["content_digest"] != identity["contentDigest"]
        or manifest_sha256(pack) != version["manifest_sha256"]
        or content_digest(pack, manifest) != version["content_digest"]
    ):
        raise ValueError(f'{identity["dataset"]}: version or manifest differs from the catalog')
    entries = [entry for entry in manifest["files"] if summary_file(entry["path"])]
    if not REQUIRED.issubset(entry["path"] for entry in entries):
        raise ValueError(f'{identity["dataset"]}: manifest lacks required comparison inputs')
    return entries


def map_inputs(map_id):
    spaces = repo_map_spaces()
    before, after = [map_groups(map_index(pack), spaces) for pack in ROOTS]
    group = next((key for key, rows in before.items() if any(mid == map_id for mid, _ in rows)), None)
    if group is None or group not in after:
        raise MapNotInPair(f"map {map_id} is not present in both datasets")

    keys = [
        min((str(row["key"]) for _, row in grouped[group] if row.get("key")),
            key=lambda key: (len(key), key), default=group)
        for grouped in (before, after)
    ]
    manifests = [manifest_index(pack) for pack in ROOTS]
    names = ["destructibles.json"]
    for family, filename in (("scenery", "scenery.glb"), ("grass", "grass.bin")):
        if any(file_changed_pair(*ROOTS, *manifests, *(f"map/{key}/{rel}" for key in keys))
               for rel in MAP_FAMILIES[family]):
            names.append(filename)
    paths = ([f"map/{key}/{name}" for name in names] for key in keys)
    return [
        [manifest[rel] for rel in selected if rel in manifest]
        for manifest, selected in zip(manifests, paths)
    ]


def compare():
    _, resources = compare_pair(*ROOTS, lazy_maps=True)
    return resources


def compare_map(map_id):
    return map_detail(*ROOTS, *(manifest_index(pack) for pack in ROOTS), map_id)


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
