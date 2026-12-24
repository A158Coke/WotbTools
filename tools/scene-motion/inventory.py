"""Read-only inventory. Put the pinned Agent tools directory on PYTHONPATH."""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from hashlib import sha256
import json
from pathlib import Path

from export_attachment_effects import declared_attachment_parts
from export_map_glb import components_of, iter_entities_recursive, load_payload, load_registry
from export_tank_camouflage import declared_path, load_catalog
from wotb_sc2 import Sc2ParseError, read_sc2


def declarations(scene):
    """Count definitions once, before visibility, instance cloning or LOD filtering."""
    fields = ("dataNodes", "emitters", "layers", "forces", "materials", "flags",
              "textures", "scenarioNodes", "scenarioEvents", "scenarioFunctions", "links")
    counts = {name: Counter() for name in fields}

    def emitter(node, depth):
        if node.get("clone"):
            counts["links"]["emitterClone"] += 1
            return
        counts["emitters"][str(node.get("type", "?"))] += 1
        for layer in node.get("layers", []):
            counts["layers"][str(layer.get("layerType", "?"))] += 1
            counts["links"]["nestedLayers"] += int(depth > 0)
            counts["links"]["disabledLayers"] += int(bool(layer.get("isDisabled")))
            counts["links"]["simplifiedForces"] += len(layer.get("simplifiedForces", []))
            for force in layer.get("forces", []):
                counts["forces"][str(force.get("forceType", "?"))] += 1
            child = layer.get("innerEmitter")
            if isinstance(child, dict):
                emitter(child, depth + 1)

    for node in scene.get("#dataNodes", []):
        kind = node.get("##name", "?")
        counts["dataNodes"][kind] += 1
        if kind == "ParticleEmitterNode":
            emitter(node, 0)
        if kind == "NMaterial":
            if "fxName" in node:
                counts["materials"][node["fxName"]] += 1
            if "parentMaterialKey" in node:
                counts["links"]["parentMaterials"] += 1
            counts["flags"].update(node.get("flags", {}).keys())
            counts["textures"].update(node.get("textures", {}).keys())
    for key, component in scene.get("#sceneComponents", {}).items():
        if key == "count":
            continue
        if not isinstance(component, dict):
            counts["links"]["unknownSceneComponents"] += 1
            continue
        for script in component.get("ssc.scripts", {}).values():
            counts["links"]["scripts"] += 1
            for definition in script.get("nodes", {}).values():
                counts["scenarioNodes"][definition.get("type", "?")] += 1
                counts["links"]["connections"] += len(definition.get("connections", {}))
                for key, value in definition.get("node", {}).items():
                    if key.endswith(".eventName"):
                        counts["scenarioEvents"][str(value)] += 1
                    if key.endswith(".functionName"):
                        counts["scenarioFunctions"][str(value)] += 1
    return counts


def inspect_scene(path):
    try:
        scene = read_sc2(load_payload(path))
    except (OSError, ValueError, Sc2ParseError) as error:
        return {"error": type(error).__name__}
    components, actions = Counter(), Counter()
    batches = 0
    for _, entity in iter_entities_recursive(scene):
        for component in components_of(entity):
            kind = component.get("comp.typename", "?")
            components[kind] += 1
            if kind == "ActionComponent":
                for row in component.values():
                    if isinstance(row, dict) and "act.type" in row:
                        actions[f"{row.get('act.event', '?')}/{row['act.type']}"] += 1
            elif kind == "RenderComponent":
                batches += len(component.get("rc.renderObj", {}).get("ro.batches", {}))
    return {"components": components, "event/type": actions, "batches": batches,
            "declarations": declarations(scene)}


def inventory(data, workers):
    entries = load_registry(data)
    catalog, registrations, looks = load_catalog(data)
    sets, paint, unresolved = {}, {}, {}
    for key, look in looks.items():
        names = set(declared_attachment_parts(look))
        if missing := names - catalog["parts"].keys():
            unresolved[key] = sorted(missing)
        group = sets if "customization" in registrations[key].findtext("kind").split() else paint
        if names or group is sets:
            group[key] = sorted({declared_path(catalog["parts"][name]["Path"]) + ".dvpl"
                                 for name in names if name in catalog["parts"]})
    paths = sorted((data / "3d").rglob("*.sc2.dvpl"))
    if not paths:
        raise ValueError("No packaged SC2 files in Data/3d")
    with ProcessPoolExecutor(max_workers=workers) as pool:
        scenes = {path.relative_to(data).as_posix(): result
                  for path, result in zip(paths, pool.map(inspect_scene, paths), strict=True)}
    # Compare bytes only for identical resource paths. A digest is not a semantic classifier.
    hashes = {path.relative_to(data).as_posix(): sha256(path.read_bytes()).hexdigest()
              for suffix in ("*.sc2.dvpl", "*.scg.dvpl", "*.anim.dvpl")
              for path in (data / "3d").rglob(suffix)}
    return {"client": catalog["gameVersion"], "catalog": sorted(registrations), "attachments": sets,
            "paintParts": paint, "unresolvedParts": unresolved, "hashes": hashes,
            "maps": {str(entry.map_id): entry.local_name for entry in entries}, "scenes": scenes}


def compare(source, release):
    version = json.loads((release / "version.json").read_bytes())
    manifest = (release / "manifest.json").read_bytes()
    if sha256(manifest).hexdigest() != version["manifest_sha256"]:
        raise ValueError("Wrong release manifest")
    files = {row["path"]: row["sha256"] for row in json.loads(manifest)["files"]}

    def index(name):
        raw = (release / name).read_bytes()
        if sha256(raw).hexdigest() != files[name]:
            raise ValueError(f"Wrong release index: {name}")
        return json.loads(raw)

    def difference(local, published):
        local, published = set(local), set(published)
        return {"sourceOnly": sorted(local - published), "publishedOnly": sorted(published - local)}

    maps = index("index.json")["maps"]
    garage = index("garage/index.json")["scenes"]
    effects = index("attachments/effects/index.json")
    paint = index("camouflage/index.json")["items"]
    sets = index("attachments/index.json")["items"]
    scenery = {f"map/{entry['key']}/scenery.glb" for entry in maps.values()}
    required = scenery.copy()
    required.update("garage/" + row["file"] for row in garage)
    groups = {
        "maps": {"3d/Maps/" + name + ".dvpl" for name in source["maps"].values()},
        "garage": {row["source"] for row in garage},
        "attachments": {name for parts in source["attachments"].values() for name in parts},
        "paintParts": {name for parts in source["paintParts"].values() for name in parts},
    }
    summary = {}
    for name, paths in {"all": source["scenes"].keys(), **groups}.items():
        rows = [source["scenes"][path] for path in paths if path in source["scenes"]]
        summary[name] = {
            "requested": len(paths), "missing": sorted(paths - source["scenes"].keys()),
            "parsed": sum("error" not in row for row in rows),
            "batches": sum(row.get("batches", 0) for row in rows),
            "components": Counter(), "event/type": Counter(), "declarations": {},
            "unscannedDeclarations": sum("error" not in row and "declarations" not in row for row in rows),
        }
        for row in rows:
            for key in ("components", "event/type"):
                summary[name][key].update(row.get(key, {}))
            for key, counts in row.get("declarations", {}).items():
                summary[name]["declarations"].setdefault(key, Counter()).update(counts)

    previews = {}
    for group, assets in (
        ("attachments", (part for item in sets for slot in item["placements"].values()
                         for part in slot["parts"])),
        ("camouflage", (preset["preview"] for item in paint
                        for preset in item.get("presets", {}).values() if "preview" in preset)),
    ):
        paths = set()
        states = partial = unresolved = 0
        for asset in assets:
            if "file" not in asset:
                unresolved += 1
                continue
            paths.add(asset["file"])
            paths.update(asset.get("variants", []))
            for state in asset.get("states", {}).values():
                paths.add(state.get("file", asset["file"]))
                states += 1
                partial += int(state.get("partial", False))
        required.update(f"{group}/{path}" for path in paths)
        previews[group] = {"files": len(paths), "stateReferences": states,
                           "partialReferences": partial, "unresolved": unresolved}

    vehicles = {Path(path).stem for path in files if path.startswith("game_data/")
                and path.endswith(".json") and Path(path).stem.isdecimal()}
    for tank in vehicles:
        required.update(f"glb/{tank}/{model}.glb" for model in ("model", "collision"))

    prefix = "attachments/effects/source/"
    raw = {path.removeprefix(prefix): digest for path, digest in files.items()
           if path.startswith(prefix) and path.endswith((".sc2.dvpl", ".scg.dvpl", ".anim.dvpl"))}
    hashes = source["hashes"]

    return {
        "client": source["client"], "release": version["release"], "manifest": version["manifest_sha256"],
        "sources": summary, "previews": previews, "missingPublishedFiles": sorted(required - files.keys()),
        "parseErrors": {key: row["error"] for key, row in source["scenes"].items() if "error" in row},
        "mapIds": difference(source["maps"], maps),
        "catalogKeys": difference(source["catalog"], (row["key"] for row in paint)),
        "attachmentKeys": difference(source["attachments"], (row["key"] for row in sets)),
        "attachmentScenes": difference(groups["attachments"], effects["scenes"]),
        "unresolvedParts": source["unresolvedParts"],
        "publishedSources": len(raw), "missingSources": sorted(raw.keys() - hashes.keys()),
        "differentSources": sorted(key for key in raw.keys() & hashes.keys() if raw[key] != hashes[key]),
        "vehicles": len(vehicles), "scenery": len(scenery),
        "requiredFiles": len(required), "manifestFiles": len(files),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path, help="Client Data directory or saved inventory JSON")
    parser.add_argument("--release", type=Path, help="Local dataset directory with manifest and indices")
    parser.add_argument("--workers", type=int, default=2)
    args = parser.parse_args()
    data = (json.loads(args.data.read_bytes()) if args.data.is_file() else inventory(args.data, args.workers))
    print(json.dumps(compare(data, args.release) if args.release else data, sort_keys=True, indent=2))
