"""Compare local DAVA collision batches with a manifest-verified release.

Use the upstream SC2/SCG reader, never its GLB writer. Verify part names,
plate runs, indices, positions and normals before using a browser raycast
as evidence. An empty source stays explicit and supplies no substitute gun.
"""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import struct

import numpy as np

from export_tank_glb import (
    Geometry, compose_static, decode_dvpl, entity_components, is_pose_node, ka_id, nested, read_sc2, resolve_tank,
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def release_files(root):
    version = json.loads((root / "version.json").read_bytes())
    manifest = (root / "manifest.json").read_bytes()
    require(sha256(manifest).hexdigest() == version["manifest_sha256"], "Release manifest mismatch")
    rows = json.loads(manifest)["files"]
    files = {item["path"]: item for item in rows}
    require(len(files) == len(rows), "Duplicate release path")

    def read(name):
        path = (root / name).resolve(strict=True)
        require(path.is_relative_to(root), "Release path escapes package")
        data = path.read_bytes()
        row = files[name]
        require(len(data) == row["bytes"] and sha256(data).hexdigest() == row["sha256"], f"Changed {name}")
        return data

    return version, read


def glb(data):
    magic, version, size, length, kind = struct.unpack_from("<4sIII4s", data)
    require((magic, version, size, kind) == (b"glTF", 2, len(data), b"JSON"), "Invalid collision GLB")
    binary, tag = struct.unpack_from("<I4s", data, 20 + length)
    require(tag == b"BIN\0" and length + 28 + binary == size, "Invalid collision buffer")
    doc = json.loads(data[20:20 + length])
    require(len(doc["buffers"]) == 1 and "uri" not in doc["buffers"][0], "External collision buffer")
    return doc, memoryview(data)[28 + length:]


def accessor(doc, data, index, width):
    acc = doc["accessors"][index]
    view = doc["bufferViews"][acc["bufferView"]]
    dtype = np.dtype({5126: "<f4", 5123: "<u2", 5125: "<u4"}[acc["componentType"]])
    require(view["buffer"] == 0 and "sparse" not in acc and not acc.get("normalized"), "Invalid collision accessor")
    require((width == 1 and acc["type"] == "SCALAR" and dtype.kind == "u")
            or (width == 3 and acc["type"] == "VEC3" and dtype.kind == "f"), "Invalid vertex or index type")
    offset = acc.get("byteOffset", 0)
    count, stride = acc["count"], width * dtype.itemsize
    require(view.get("byteStride", stride) == stride and count > 0 and offset >= 0
            and offset + stride * count <= view["byteLength"], "Invalid collision range")
    start = view.get("byteOffset", 0)
    require(start >= 0 and start + view["byteLength"] <= len(data), "Truncated collision data")
    return np.frombuffer(data, dtype=dtype, count=width * count, offset=start + offset).reshape(count, width)


def collision_nodes(doc, data):
    roots = doc["scenes"][0]["nodes"]
    require(len(doc["scenes"]) == 1 and roots == list(range(len(doc["nodes"]))), "Changed collision hierarchy")
    for index in roots:
        node = doc["nodes"][index]
        require(set(node) == {"name", "mesh"}, "Unexpected transform on a collision node")
        primitive, = doc["meshes"][node["mesh"]]["primitives"]
        attrs = primitive["attributes"]
        require(primitive.get("mode", 4) == 4 and "targets" not in primitive, "Expected static triangles")
        yield (node["name"], accessor(doc, data, attrs["POSITION"], 3), accessor(doc, data, attrs["NORMAL"], 3),
               accessor(doc, data, primitive["indices"], 1).ravel())


def compare_geometry(scene, geometry, output):
    counts, names = Counter(), {}
    nodes = iter(output)
    referenced = set()
    for entity in nested(scene):
        name = entity["name"]
        require(not nested(entity), f"Unsupported collision hierarchy on {name}")
        if not is_pose_node(name):
            transform = compose_static(None, entity_components(entity).get("TransformComponent"))
            require(transform is None or np.array_equal(transform, np.eye(4)), f"Static transform on {name}")
        require(name not in names, f"Duplicate collision part {name}")
        rc = entity_components(entity).get("RenderComponent", {})
        batches = rc.get("rc.renderObj", {}).get("ro.batches", {})
        names[name] = len(batches)
        for batch in batches.values():
            key = ka_id(batch["rb.datasource"])
            require(key in geometry.groups, f"Unresolved {name} geometry")
            referenced.add(key)
            vertices = geometry.verts(key)
            indices = np.asarray(geometry.indices(key))
            require(len(indices) and len(indices) % 3 == 0 and np.all(indices >= 0)
                    and np.all(indices < len(vertices)), f"Invalid source triangles on {name}")
            # Collision batches encode the plate on the first vertex of each triangle.
            positions = np.asarray(vertices[:, :3], dtype="<f4")
            normals = np.array(vertices[:, 3:6], dtype="<f4", copy=True)
            require(np.isfinite(positions).all() and not np.isinf(normals).any(), f"Invalid geometry on {name}")
            # Agent serializes every NaN as the same quiet NaN bit pattern.
            # Require byte equality after that conversion, and keep source
            # defects visible independently of serialization correctness.
            invalid = np.isnan(normals)
            if invalid.any():
                counts["nonFiniteNormalVertices"] += int(invalid.any(axis=1).sum())
                triangles = indices.reshape(-1, 3)
                affected = triangles[invalid[triangles].any(axis=(1, 2))]
                counts["affectedTriangles"] += len(affected)
                a, b, c = np.moveaxis(positions[affected].astype("f8"), 1, 0)
                area = np.cross(b - a, c - a)
                counts["zeroAreaAffected"] += int(np.all(area == 0, axis=1).sum())
                normals.view("<u4")[invalid] = 0x7fc00000
            plates = vertices[indices[::3], -1]
            require(np.isfinite(plates).all(), f"Invalid plate ID on {name}")
            plates = np.rint(plates).astype(int)
            cuts = np.flatnonzero(plates[1:] != plates[:-1]) + 1
            for a, b in zip([0, *cuts], [*cuts, len(plates)], strict=True):
                target = next(nodes, None)
                label = f"{name}_armor_{plates[a]}"
                require(target is not None and target[0] == label, f"Expected collision run {label}")
                require(target[1].tobytes() == positions.tobytes() and target[2].tobytes() == normals.tobytes(),
                        f"Different vertices or normals on {label}")
                require(np.array_equal(target[3], indices[3 * a:3 * b]), f"Different triangle order on {label}")
                counts["plateRuns"] += 1
            counts["triangles"] += len(indices) // 3
            counts["batches"] += 1
    require(counts["batches"] and next(nodes, None) is None, "Missing source or extra collision runs")
    require(referenced == set(geometry.groups), "Unreferenced source geometry")
    return counts, names


def check_modules(configs, parts):
    empty = []
    for config in configs:
        for kind in ("gun", "turret"):
            node = config.get(kind + "_node")
            require(type(node) is int and node > 0, f"Missing {kind} mapping in configuration {config['id']}")
            part = f"{kind}_{node:02d}"
            if parts.get(part):
                continue
            if kind == "turret" and config.get("model_has_turret") is False and part not in parts:
                continue
            require(parts.get(part) == 0, f"Missing collision node {part} in configuration {config['id']}")
            plates = config[kind + "_plates"]
            require(isinstance(plates, dict), f"Missing plate table for {part}")
            empty.append({"config": config["id"], "part": part, "declaredPlates": len(plates)})
    return empty


def audit(game, bridge, release):
    version, read = release_files(release.resolve())
    totals, missing, empty, normals = Counter(), [], [], []
    require(bridge and len(bridge) == version["tank_count"], "Incomplete vehicle bridge")
    for tank, info in bridge.items():
        require(re.fullmatch(r"[1-9][0-9]*", tank) and all(re.fullmatch(r"[A-Za-z0-9_.-]+", info[k])
                and info[k] not in (".", "..") for k in ("nation", "stem")), "Invalid vehicle identity")
        metadata = json.loads(read(f"tank/{tank}.json"))
        require(str(metadata["tank_id"]) == tank and metadata["configs"], f"Invalid vehicle {tank}")
        raw = read(f"glb/{tank}/collision.glb")
        try:
            paths = resolve_tank(game, info["nation"], info["stem"])
            scene = read_sc2(decode_dvpl(paths["coll_sc2"].read_bytes()))
            stats, parts = compare_geometry(scene, Geometry(paths["coll_scg"]), collision_nodes(*glb(raw)))
            if stats["nonFiniteNormalVertices"]:
                normals.append({"tank": tank, "vertices": stats["nonFiniteNormalVertices"],
                                "triangles": stats["affectedTriangles"]})
            totals.update(stats)
            totals["vehicles"] += 1
            for config in metadata["configs"]:
                totals["configs"] += 1
                try:
                    modules = check_modules([config], parts)
                except (TypeError, KeyError, ValueError) as error:
                    missing.append({"tank": tank, "config": config.get("id"), "reason": str(error)})
                    continue
                empty.extend({"tank": tank, **row} for row in modules)
        except (KeyError, OSError, ValueError, IndexError, TypeError, struct.error) as error:
            missing.append({"tank": tank, "reason": str(error)})
    return {"status": "review" if missing or empty or normals else "verified", "release": version["release"],
            "counts": totals, "emptySourceParts": empty, "invalidSourceNormals": normals, "unverified": missing}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("game", type=Path)
    parser.add_argument("bridge", type=Path)
    parser.add_argument("release", type=Path)
    args = parser.parse_args()
    report = audit(args.game, json.loads(args.bridge.read_bytes()), args.release)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    raise SystemExit(0 if report["status"] == "verified" else 2)
