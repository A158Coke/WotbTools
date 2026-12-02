"""Materialize and validate the runtime data consumed by WotbTools."""

import json
import math
from pathlib import Path
import shutil
import xml.etree.ElementTree as ET


def load(path):
    return json.loads(path.read_bytes())


def ids(rows):
    values = [str(row["tank_id"]) for row in rows]
    if len(values) != len(set(values)):
        raise ValueError("车辆输出含重复 ID")
    return set(values)


def check_ids(label, observed, expected):
    if observed != expected:
        raise ValueError(f"{label}: 缺 {sorted(expected - observed)}，多 {sorted(observed - expected)}")


def check_catalogs(source, research, bridge):
    from wotb_sc2 import decode_dvpl
    def xml(path):
        return ET.fromstring(decode_dvpl(path.read_bytes()))
    devices = load(research / "devices.json")
    by_stem = {row["stem"] for row in devices["devices"]}
    presets = xml(source / "XML/item_defs/vehicles/common/optional_device_slots.xml.dvpl").find("presets")
    if {p.tag for p in presets} != set(devices["presets"]):
        raise ValueError("导出缺少设备预设")
    for name, slots in devices["presets"].items():
        source_slots = {(int(level.tag.removeprefix("level")), group.tag):
                        [(group.findtext(k) or "").strip() or None for k in ("device0", "device1")]
                        for level in presets.find(name) for group in level}
        if {(s["level"], s["group"]): [s["left"], s["right"]] for s in slots} != source_slots or (
                any(key is not None and key not in by_stem for pair in source_slots.values() for key in pair)):
            raise ValueError(f"设备槽或预设引用不完整: {name}")
    avatar = xml(source / "XML/item_defs/tankmen/avatar.xml.dvpl")
    visible_skills = {s for group in avatar.findall("skillsByClasses/*") for s in (group.text or "").split()}
    if visible_skills - set(load(research / "skills.json")["items"]):
        raise ValueError("客户端乘员技能缺少随包的定义或图标")
    abilities = set()
    for kind in ("consumables", "provisions"):
        items = load(research / (kind + ".json"))["items"]
        by_key = {(r["mode"], r["stem"]): r for r in items}
        folder = source / "XML/item_defs/vehicles/common" / kind
        for ref in xml(folder / "list.xml.dvpl").findall("items"):
            rel = ref.get("path")
            for entry in xml(folder / (rel + ".dvpl")):
                if entry.find("id") is None:
                    continue
                item = by_key[Path(rel).stem, entry.tag]
                if entry.find("isVehicleAbility") is not None:
                    if not item["isAbility"]:
                        raise ValueError(f"车辆能力被作为普通物品导出: {entry.tag}")
                    abilities.add(entry.tag)
                criteria = entry.find("vehicleFilter")
                if criteria is None:
                    continue
                if any(group.tag not in ("include", "exclude") for group in criteria):
                    raise ValueError(f"未知物品过滤规则: {entry.tag}")
                for group in criteria:
                    for child in group:
                        if child.tag not in ("vehicle", "nations", "extendedTags") or any(
                                field.tag not in ("minLevel", "maxLevel", "name", "nations", "extendedTags") for field in child):
                            raise ValueError(f"无法完整表达物品过滤条件: {entry.tag}/{child.tag}")
                    if len(group) and not (item["filter"] or {}).get(group.tag):
                        raise ValueError(f"导出丢失有效过滤条件: {entry.tag}/{group.tag}")
    for nation in {row["nation"] for row in bridge.values()}:
        for stem, vehicle in load(research / "modules" / (nation + ".json"))["tanks"].items():
            if vehicle["optDevicePreset"] and vehicle["optDevicePreset"] not in devices["presets"]:
                raise ValueError(f"车型引用未知设备预设: {nation}/{stem}")
            if set(vehicle.get("vehicleAbilities", [])) - abilities:
                raise ValueError(f"车型引用未知能力: {nation}/{stem}")


def verify_research(research, bridge, icons, raw_meta, build):
    from wg_asset_candidate import digest, inventory, json_bytes, sha_file, write_json

    meta = load(research / "meta.json")
    raw_meta.write_bytes((research / "meta.json").read_bytes())
    for name, entry in meta["files"].items():
        path = research / name
        if sha_file(path) != entry["sha256"] or path.stat().st_size != entry["bytes"]:
            raise ValueError(f"上游 research 清单与数据不符: {name}")
    if meta["gameVersion"] != build or meta["counts"]["tanks"] != len(bridge):
        raise ValueError("research 车型数量或构建不符")
    missing = [name for name in meta["files"] if name.startswith("icons/") and name.endswith(".webp")
               and not (icons / name.removeprefix("icons/")).is_file()]
    if missing:
        raise ValueError(f"应用内缺少候选引用的研究图标: {missing}")
    shutil.rmtree(research / "icons")  # fresh exporter output, outside both inputs
    expected = set(bridge)
    stems = {(v["nation"], v["stem"]) for v in bridge.values()}
    for path in research.rglob("*.json"):
        if path.name == "meta.json":
            continue
        doc = load(path)
        if doc["meta"]["gameVersion"] != build:
            raise ValueError(f"research 文件构建冲突: {path.name}")
        if path.parent.name == "tech_tree":
            for node in doc["nodes"]:
                if str(node["tankId"]) not in expected or bridge[str(node["tankId"])] != {
                        "nation": path.stem, "stem": node["stem"]}:
                    raise ValueError(f"科技树节点未解析: {path.stem}/{node['stem']}")
            for edge in doc["edges"]:
                for end in ("from", "to"):
                    value = edge[end]
                    key = tuple(value.split(":")) if ":" in value else (path.stem, value)
                    if key not in stems:
                        raise ValueError(f"科技树边未解析: {path.stem}/{edge}")
        write_json(path, doc)
    meta["generatedAt"] = "1970-01-01T00:00:00Z"
    manifest = inventory(research)
    del manifest["meta.json"]
    meta["files"] = manifest
    write_json(research / "meta.json", meta)
    return digest(json_bytes(inventory(icons)))


def compose(work, pack, baseline, bridge, all_vehicles, identity, geometry, refresh, removals, run, agent, binary, icons, evidence, run_dir):
    from compare_vehicle_data import parse_models, parse_tanks
    from wg_asset_candidate import LOCK, sha_file, write_json
    from wg_asset_source import safe_path
    from wg_asset_geometry import prove_vehicle

    source, data = work / "Data", work / "data"
    research = data / "research"
    bridge_file = work / "bridge.json"
    write_json(bridge_file, bridge)
    full_bridge = work / "client-bridge.json"
    run("source-bridge", agent / "tools/extract_vehicles.py", "--emit-bridge", "--from-client", "--game-data", source,
        "--bridge", full_bridge)
    exported_bridge = {tid: {k: v[k] for k in ("nation", "stem")} for tid, v in load(full_bridge).items()}
    if exported_bridge != all_vehicles:
        raise ValueError("上游 bridge 与结构化 XML 清单不一致")
    run("research", agent / "tools/export_research_loadout.py", "--game-data", source,
        "--bridge", bridge_file, "--out", research, "--langs", ",".join(LOCK["languages"]), "--with-research-graph")
    raw_meta = run_dir / "research-meta.raw.json"
    icon_digest = verify_research(research, bridge, icons, raw_meta, identity["gameVersion"])
    check_catalogs(source, research, bridge)
    original = load(raw_meta)
    original["generatedAt"] = LOCK["normalization_epoch"]
    write_json(evidence / "research-meta.normalized.json", original)
    for path in data.glob("upgrade_top_*.json"):
        write_json(path, load(path))
    extracted = work / "local_pb"
    run("vehicles", agent / "tools/extract_vehicles.py", "--all", "--game-data", source,
        "--bridge", bridge_file, "--out", extracted)
    target_ids = set(bridge)
    for name in ("tanks", "models"):
        check_ids(name, ids(load(extracted / f"{name}.json")), target_ids)
    write_json(work / "supplement.json", {})
    run("protobuf", agent / "tools/emit_vehicle_pb.py", "--local-dir", extracted,
        "--supplement", work / "supplement.json", "--out-dir", data,
        "--mask-slices-out", data / "gun_mask_slices.json")
    pb = {str(v["tank_id"]): v for v in parse_tanks((data / "tanks.pb").read_bytes())}
    check_ids("tanks.pb", set(pb), target_ids)
    check_ids("models.pb", ids(parse_models((data / "models.pb").read_bytes())), target_ids)
    manifest = load(baseline / "manifest.json")
    old_ids = {Path(row["path"]).stem for row in manifest["files"] if row["path"].startswith("tank/")}
    removed = old_ids - target_ids
    if removed - set(removals):
        raise ValueError(f"资源基线有尚未审核的车型移除: {sorted(removed - set(removals))}")
    reused = {}
    regenerated = {"data/tanks.pb", "data/models.pb", "data/tank_cache.json", "data/tank_names.json",
                   "data/gunMaskSlices.json", "data/shellKinds.json", "data/tankMechanics.json",
                   "data/data_version.json", "provenance.json"}
    for row in manifest["files"]:
        rel = row["path"]
        if rel in regenerated or rel.startswith(("research/", "tank/", "game_data/")):
            continue
        parts = rel.split("/")
        if parts[0] in ("glb", "suspension", "tread", "tank_images") and len(parts) > 1:
            owner = Path(parts[1]).stem
            if owner in removed:
                continue
            if owner.isdecimal() and owner not in target_ids:
                raise ValueError(f"资源没有对应车型: {rel}")
        dest = safe_path(pack, rel)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(safe_path(baseline, rel), dest)
        reused[rel] = row["sha256"]
    images = pack / "tank_images/crops.json"
    crops = load(images)
    if removed:
        del reused["tank_images/crops.json"]
        crops["icons"] = {key: value for key,value in crops["icons"].items() if key not in removed}
        write_json(images, crops)
    check_ids("tank_images/crops", set(crops["icons"]), target_ids)
    check_ids("tank_images", {p.stem for p in (pack / "tank_images").glob("*.webp")}, target_ids)
    maps = load(pack / "index.json")["maps"]
    if not maps or any(not safe_path(pack / "map", row["key"]).is_dir() for row in maps.values()):
        raise ValueError("地图索引引用的基线地图缺失")
    model_dir = data / "cache/models"
    model_dir.parent.mkdir(parents=True)
    # The Rust CLI reads its model cache from cwd. Use private copies even on filesystems without symlinks.
    # The upstream mechanics exporter records the bridge path relative to its own checkout.
    mechanics_bridge = agent / "data/tank_id_bridge.json"
    write_json(mechanics_bridge, bridge)
    run("mechanics", agent / "tools/export_tank_mechanics.py", "--game-data", source,
        "--bridge", mechanics_bridge, "--localizations-dir", work / "localizations", "--out", data / "tank_mechanics.json")
    mechanics = load(data / "tank_mechanics.json")
    mechanics["meta"]["generatedAt"] = LOCK["normalization_epoch"]
    if mechanics["meta"]["gameVersion"] != identity["gameVersion"] or not set(mechanics["tanks"]) <= target_ids:
        raise ValueError("车级机制来源或车型不属于本次构建")
    write_json(data / "tank_mechanics.json", mechanics)
    proofs = {}
    for tid, vehicle in bridge.items():
        updated = None
        if tid in refresh:
            rel = f"glb/{tid}/model.glb"
            del reused[rel]
            updated = pack / rel
        proofs[tid] = {"sourcePaths": geometry[tid], "refreshedVisual": tid in refresh,
                       "meshes": prove_vehicle(source, baseline, work, tid, vehicle, updated)}
    shutil.copytree(pack / "glb", model_dir)
    run("cache", binary, "update-data", "--game-dir", source, "--output", "data/tanks.pb",
        "--tank-cache", "data/tank_cache.json", "--game-data", "data/game_data", "--force", "--offline")
    run("details", binary, "dump-tank-data", "--out", pack / "tank")
    run("shells", binary, "dump-shell-kinds", "--out", data / "shellKinds.json")
    cache = load(data / "tank_cache.json")
    check_ids("tank_cache", set(cache), target_ids)
    pack_data = pack / "data"
    pack_data.mkdir(exist_ok=True)
    write_json(pack_data / "tankMechanics.json", mechanics)
    for name in ("tanks.pb", "models.pb"):
        shutil.copyfile(data / name, pack_data / name)
    for name, original in (("gunMaskSlices.json", "gun_mask_slices.json"), ("shellKinds.json", "shellKinds.json"),
                           ("tank_cache.json", "tank_cache.json")):
        write_json(pack_data / name, load(data / original))
    write_json(pack_data / "tank_names.json", {k: v["name"] for k, v in cache.items()})
    for directory in (pack / "tank", data / "game_data"):
        check_ids(directory.name, {p.stem for p in directory.glob("*.json")}, target_ids)
        for path in directory.glob("*.json"):
            entry = load(path)
            if str(entry["tank_id"]) != path.stem or entry["nation"] != bridge[path.stem]["nation"]:
                raise ValueError(f"运行时文件身份冲突: {path}")
            write_json(path, entry)
    (data / "game_data").rename(pack / "game_data")
    research.rename(pack / "research")
    dv = load(data / "data_version.json")
    if dv["tank_count"] != len(bridge) or dv["game_data_files"] != len(bridge):
        raise ValueError(f"Rust data_version 计数与权威名册不符: {dv}")
    dv.update(game_version="release/" + identity["release"], source_build=identity["gameVersion"],
              tank_cache_updated_at=LOCK["normalization_epoch"], game_data_updated_at=LOCK["normalization_epoch"])
    write_json(pack_data / "data_version.json", dv)
    for rel, sha in reused.items():
        if sha_file(pack / rel) != sha:
            raise ValueError(f"复用文件被构建改写: {rel}")
    write_json(evidence / "reuse.json", {"files": reused, "vehicles": proofs, "applicationIconsSha256": icon_digest})
    return dv, pb


def verify_configs(pack, bridge, documents, pb):
    shell_kinds = load(pack / "data/shellKinds.json")
    for tid, identity in bridge.items():
        stem, nation = identity["stem"], identity["nation"]
        vehicle = documents[nation]["tanks"][stem]
        detail = load(pack / "tank" / f"{tid}.json")
        configs = detail["configs"]
        expected = [(t["localId"], g["localId"], g) for t in vehicle["turrets"] for g in t["guns"]]
        if len(configs) != len(expected) or detail["model_url"] != f"/glb/{tid}/collision.glb" or (
                detail["visual_model_url"] != f"/glb/{tid}/model.glb"):
            raise ValueError(f"{tid}: 配置数或模型引用不匹配")
        all_guns = [g for turret in pb[tid]["turrets"] for g in turret["guns"]]
        for config, (turret, gun, item), raw in zip(configs, expected, all_guns, strict=True):
            if (config["turret_local"], config["gun_local"]) != (turret, gun) or not config["shells"]:
                raise ValueError(f"{tid}: 炮塔/炮配置或炮弹引用不匹配 {turret}/{gun}")
            cycle = raw["reload"]
            stages = cycle["burst_reloads"]
            expected_reload = max(stages) if stages else item["stats"]["reloadTime"]
            if len(config["burst_reloads"]) != len(stages) or any(
                    not math.isclose(a, b, rel_tol=1e-5) for a, b in zip(config["burst_reloads"], stages)):
                raise ValueError(f"{tid}/{gun}: 自动装填各弹位的时间或顺序不符")
            if config.get("reload_time") is not None and not math.isclose(
                    config["reload_time"], expected_reload, rel_tol=1e-5):
                raise ValueError(f"{tid}/{gun}: 模块与详情的装填原值不符")
            if len(config["shells"]) != len(raw["shells"]) or (raw["module_id"] >> 8) != gun:
                raise ValueError(f"{tid}/{gun}: PB 火炮/弹药槽不匹配")
            if config.get("shell_global_ids") != [(shot["id"] & ~15) | 10 for shot in raw["shells"]]:
                raise ValueError(f"{tid}/{gun}: 详情中的弹种全局 ID 或槽位顺序不匹配")
            for slot, (actual, original) in enumerate(zip(config["shells"], raw["shells"], strict=True)):
                replay_shell = str((original["id"] & ~15) | 10)
                if replay_shell not in shell_kinds or any(not math.isclose(actual[key], original[key], rel_tol=1e-5,
                        abs_tol=1e-5) for key in ("damage", "penetration", "penetration_far", "velocity")):
                    raise ValueError(f"{tid}/{gun}/{slot}: 弹种引用或 PB 数值不匹配")
        if len(pb[tid]["turrets"]) != len(vehicle["turrets"]):
            raise ValueError(f"{tid}: PB 炮塔数不符")
        for kind in ("suspension", "tread"):
            path = pack / kind / f"{tid}.json"
            if path.is_file():
                record = load(path)
                if str(record["tank_id"]) != tid or record["stem"] != stem:
                    raise ValueError(f"{kind}/{tid}: 底盘资源与车型不符")


def runtime_diff(baseline, pack, bridge):
    """Compare only bytes authenticated by the selected comparison manifest, including shell-slot order."""
    from wg_asset_candidate import sha_file
    from wg_vehicle_audit import fields

    entries = {r["path"]: r for r in load(baseline / "manifest.json")["files"]}
    def prior(rel):
        path = baseline / rel
        if sha_file(path) != entries[rel]["sha256"]:
            raise ValueError(f"差异输入与固定版本不符: {rel}")
        return load(path)

    def summarize(detail):
        rows = {}
        for c in detail["configs"]:
            key = f"{c['turret_local']}/{c['gun_local']}"
            for name in ("reload_time", "burst_size", "burst_interval", "burst_reloads", "aim_time",
                         "gun_depression", "gun_elevation", "turret_hp"):
                rows[f"{key}/{name}"] = c.get(name)
            for slot, shot in enumerate(c["shells"]):
                for k in ("type", "damage", "penetration", "penetration_far", "velocity"):
                    rows[f"{key}/shells/{slot}/{k}"] = shot.get(k)
        return rows

    def delta(before, after):
        data = {}
        for key in sorted(before.keys() | after.keys()):
            if key in before and key in after and before[key] == after[key] and type(before[key]) == type(after[key]):
                continue
            change = {label: row[key] for label, row in (("before", before), ("after", after)) if key in row}
            if type(before.get(key)) in (int, float) and type(after.get(key)) in (int, float):
                change["delta"] = round(after[key] - before[key], 8)
            data[key] = change
        return data
    vehicles = {}
    for tid, who in bridge.items():
        rel = f"tank/{tid}.json"
        if rel in entries:
            changes = delta(summarize(prior(rel)), summarize(load(pack / rel)))
            if changes:
                vehicles[tid] = {"configs": changes, "source_ref": f"Data/XML/item_defs/vehicles/{who['nation']}/{who['stem']}.xml.dvpl"}
    catalogs = {}
    for path in sorted((pack / "research").rglob("*.json")):
        rel = path.relative_to(pack).as_posix()
        if path.name == "meta.json" or path.parent.name == "modules" or rel not in entries:
            continue
        changes = delta(dict(fields(prior(rel))), dict(fields(load(path))))
        if changes:
            catalogs[rel] = changes
    return {"configsByTank": vehicles, "research": catalogs, "units": {"reload_time": "s", "aim_time": "s",
            "burst_interval": "s", "penetration": "mm", "penetration_far": "mm", "damage": "HP", "velocity": "m/s"}}
