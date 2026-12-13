"""Compare model topology, transforms, material bindings and vertex/index bytes with WG source geometry."""

import hashlib
import json
from pathlib import Path
import shutil
import struct
import tempfile


def mesh_digest(path):
    with path.open("rb") as stream:
        magic, version, total, size, kind = struct.unpack("<4sIIII", stream.read(20))
        if magic != b"glTF" or version != 2 or total != path.stat().st_size or kind != 0x4E4F534A:
            raise ValueError(f"无效 GLB: {path}")
        doc = json.loads(stream.read(size))
        length, kind = struct.unpack("<II", stream.read(8))
        if kind != 0x004E4942 or stream.tell() + length != total:
            raise ValueError(f"无效 GLB 二进制块: {path}")
        start = stream.tell()
        accessors = []
        for accessor in doc["accessors"]:
            view = doc["bufferViews"][accessor["bufferView"]]
            offset = view.get("byteOffset", 0)
            if view["buffer"] != 0 or offset < 0 or offset + view["byteLength"] > length:
                raise ValueError(f"GLB 几何引用越界: {path}")
            stream.seek(start + offset)
            accessors.append({**{k: v for k, v in accessor.items() if k != "bufferView"},
                              "stride": view.get("byteStride"), "bytes": hashlib.sha256(stream.read(view["byteLength"])).hexdigest()})
    shape = {k: doc.get(k) for k in ("scene", "scenes", "nodes", "meshes", "skins", "animations")}
    shape.update(accessors=accessors, materials=[m.get("name") for m in doc.get("materials", [])])
    return hashlib.sha256(json.dumps(shape, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def prove_vehicle(data, baseline, scratch, tid, vehicle, refreshed_visual=None):
    from export_tank_glb import export_tank

    with tempfile.TemporaryDirectory(dir=scratch) as work:
        mode = "semantic" if refreshed_visual else "none"
        report = export_tank(data, int(tid), vehicle["nation"], vehicle["stem"], Path(work), mode)
        if "error" in report or "coll_error" in report or report.get("tex_fail"):
            raise ValueError(f"{tid}: WG 几何提取失败 {report}")
        proof = {}
        for model in ("model.glb", "collision.glb"):
            actual = mesh_digest(Path(work) / tid / model)
            if refreshed_visual and model == "model.glb":
                shutil.copyfile(Path(work) / tid / model, refreshed_visual)
                proof[model] = actual
                continue
            expected = mesh_digest(baseline / "glb" / tid / model)
            if actual != expected:
                raise ValueError(f"{tid}/{model}: WG 网格/变换/材质绑定与固定模型不匹配 ({actual} != {expected})")
            proof[model] = actual
    return proof
