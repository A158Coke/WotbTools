"""Independent XML-to-consumer checks. Keep the selected node, including its occurrence, in each receipt."""

import hashlib
import json
import struct
import xml.etree.ElementTree as ET


UNITS = {"weight": "kg", "maxLoad": "kg", "power": "hp", "maxHealth": "HP", "id": "id", "level": "tier",
         "reloadTime": "s", "aimingTime": "s", "rotationSpeed": "deg/s", "circularVisionRadius": "m",
         "distance": "m", "forward": "km/h", "backward": "km/h", "speed": "m/s", "damage/armor": "HP",
         "hysteresisHealth": "HP", "healthRegenPerSec": "HP/s", "piercingPower": "mm"}


def write_coverage(path, data, bridge, docs, pack, pb, m47):
    from wotb_sc2 import decode_dvpl
    from wg_asset_source import ContractError
    from wg_asset_candidate import write_json

    file_info = {}
    def xml(rel):
        blob = (data / rel).read_bytes()
        decoded = decode_dvpl(blob)
        file_info[rel] = {"rawSha256": hashlib.sha256(blob).hexdigest(), "decodedSha256": hashlib.sha256(decoded).hexdigest()}
        return ET.fromstring(decoded)
    rows = []
    failures = []
    cache = json.loads((pack / "data/tank_cache.json").read_bytes())
    def add(who, source, xpath, raw, origin, output, pointer, expected, actual, unit, transform="direct-v1",
            capability="source", reason=None):
        matches = expected == actual
        item = {**who, "sourcePath": source, "sourceXPath": xpath, "rawValue": raw, "chosenSource": origin,
                "outputFile": output, "jsonPointer": pointer, "unit": unit, "transform": transform,
                "requiredBy": ["tankopedia"], "capability": capability, "expected": expected, "actual": actual,
                "validationResult": "pass" if matches else "fail"}
        if reason:
            item["reason"] = reason
        rows.append(item)
        if not matches:
            failures.append(item)

    for nation, doc in docs.items():
        base = f"XML/item_defs/vehicles/{nation}"
        roster_path = base + "/list.xml.dvpl"
        listings = {e.tag: e for e in xml(roster_path)}
        kinds = ("turrets", "guns", "engines", "chassis", "radios", "fuelTanks")
        shared = {}
        for kind in kinds:
            shared[kind] = xml(f"{base}/components/{kind}.xml.dvpl")
        shell_file = f"{base}/components/shells.xml.dvpl"
        shell_defs = {e.tag: e for e in xml(shell_file) if e.find("id") is not None}
        for stem, vehicle in doc["tanks"].items():
            tid = vehicle["tankId"]
            who = {"tankId": tid, "nation": nation, "stem": stem}
            source = f"{base}/{stem}.xml.dvpl"
            raw = xml(source)
            target = f"research/modules/{nation}.json"
            prefix = "/tanks/" + stem
            listing = listings[stem]
            tier = int(listing.findtext("level"))
            tags = listing.findtext("tags", "").split()
            add(who, roster_path, stem + "/level[1]", tier, "inline", target, prefix + "/tier", tier, vehicle["tier"], "tier")
            add(who, roster_path, stem + "/tags[1]", tags, "inline", target, prefix + "/tags", tags, vehicle["tags"], "token")
            if not 1 <= tier <= 11 or not any(k in t for t in tags for k in ("mediumTank", "heavyTank", "lightTank", "AT-SPG")):
                raise ContractError(13, "UNKNOWN_VEHICLE_CLASS_OR_TIER", tags, path=source)
            for kind, name, expected in (("is_collector", "tags", "collectible" in tags),
                                        ("is_premium", "price/gold", listing.findall("price")[-1].find("gold") is not None
                                         and "collectible" not in tags if listing.findall("price") else False)):
                add(who, roster_path, stem + "/" + name, expected, "inline", "data/tank_cache.json",
                    f"/{tid}/{kind}", expected, bool(cache[str(tid)].get(kind)), "boolean", "rarity-v1", "derived")
            for query, pointer, actual in (("hull/weight", "/hull/weight", vehicle["hull"]["weight"]),
                    ("hull/maxHealth", "/hull/hp", vehicle["hull"]["hp"]),
                    ("speedLimits/forward", "/speedLimits/forward", vehicle["speedLimits"]["forward"]),
                    ("speedLimits/backward", "/speedLimits/backward", vehicle["speedLimits"]["backward"])):
                v = raw.findtext(query)
                add(who, source, query + "[1]", v, "inline", target, prefix + pointer,
                    float(v) if v is not None else None, actual, UNITS[query.rsplit("/", 1)[1]])

            def module_entry(kind, row, node, xpath, out, turret=None):
                name = row["stem"]
                address = {**who, "moduleKind": kind, "localId": row["localId"]}
                if turret is not None:
                    address.update(turretLocal=turret, gunLocal=row["localId"])
                component = f"{base}/components/{kind}.xml.dvpl"
                add(address, component, "ids/" + name + "[1]", row["localId"], "shared", target, out + "/localId",
                    int(shared[kind].findtext("ids/" + name)), row["localId"], "id")
                definition = shared[kind].find("shared/" + name)
                for attr, actual in row["stats"].items():
                    if attr not in UNITS and attr not in ("terrainResistance", "fireStartingChance", "shotDispersionRadius",
                                                         "maxAmmo", "bulkHealthFactor", "invisibilityFactorAtShot"):
                        continue
                    direct = node.findall(attr)
                    inherited = definition.findall(attr) if definition is not None else []
                    use_shared = not direct or (kind == "guns" and attr == "weight" and definition is not None)
                    candidates = inherited if use_shared else direct
                    rel, pos = (component, "shared/" + name) if use_shared else (source, xpath)
                    raw_value = (candidates[-1].text or "").strip() if candidates else None
                    expected = None
                    if raw_value is not None:
                        vals = [float(x) for x in raw_value.split()]
                        expected = vals if isinstance(actual, list) or attr == "terrainResistance" else vals[0]
                    add(address, rel, f"{pos}/{attr}[{len(candidates) or 1}]", raw_value,
                        ("shared" if use_shared else "inline") if candidates else "none", target,
                        out + "/stats/" + attr, expected, actual, UNITS.get(attr, "client"),
                        reason=None if candidates else "源定义未提供该可选字段")
                if kind == "turrets":
                    for i, gun in enumerate(row["guns"]):
                        child = node.find("guns/" + gun["stem"])
                        module_entry("guns", gun, child, xpath + "/guns/" + gun["stem"], out + f"/guns/{i}", row["localId"])
            for group in ("chassis", "turrets", "engines", "radios", "fuelTanks"):
                group_path = "turrets0" if group == "turrets" else group
                for idx, mod in enumerate(vehicle[group]):
                    xpath = group_path + "/" + mod["stem"]
                    module_entry(group, mod, raw.find(xpath), xpath, prefix + f"/{group}/{idx}")
            detail_file = f"tank/{tid}.json"
            detail = json.loads((pack / detail_file).read_bytes())
            guns = [g for t in pb[str(tid)]["turrets"] for g in t["guns"]]
            configs = [(t, g) for t in vehicle["turrets"] for g in t["guns"]]
            for idx, (conf, gun, (tower, module)) in enumerate(zip(detail["configs"], guns, configs, strict=True)):
                gun_name = module["stem"]
                inline_path = "turrets0/" + tower["stem"] + "/guns/" + gun_name
                inline = raw.find(inline_path)
                common = shared["guns"].find("shared/" + gun_name)
                local_shots = inline.find("shots")
                common_shots = common.find("shots") if common is not None else None
                order = common_shots if common_shots is not None else local_shots
                if order is None or not len(order) or (local_shots is not None and common_shots is not None
                        and {e.tag for e in local_shots} - {e.tag for e in common_shots}):
                    raise ContractError(13, "UNRESOLVED_SHOT_SET", gun_name, path=source, source_ref=inline_path)
                for slot, (shot, src_shot) in enumerate(zip(gun["shells"], order, strict=True)):
                    name = src_shot.tag
                    definition = shell_defs.get(name)
                    if definition is None or definition.findtext("kind") not in (
                            "ARMOR_PIERCING", "ARMOR_PIERCING_CR", "HOLLOW_CHARGE", "HIGH_EXPLOSIVE"):
                        raise ContractError(13, "UNKNOWN_SHELL", name, path=shell_file)
                    local_id = int(definition.findtext("id"))
                    expected_id = (local_id << 8) | (tid & 255)
                    address = {**who, "moduleKind": "shell", "localId": local_id,
                               "turretLocal": tower["localId"], "gunLocal": module["localId"], "slot": slot}
                    add(address, shell_file, f"{name}/id[1]", local_id, "shared", "data/tanks.pb",
                        f"/{tid}/configs/{idx}/shells/{slot}/id", expected_id, shot["id"], "id", "nation-id-v1", "derived")
                    for key in ("damage", "penetration", "penetration_far", "velocity"):
                        actual = conf["shells"][slot][key]
                        tag = {"damage": "damage/armor", "velocity": "speed"}.get(key, "piercingPower")
                        value = definition.findtext(tag)
                        rel, xpath, origin = shell_file, f"{name}/{tag}[1]", "shared"
                        if key != "damage":
                            for group, filename, prefix_, layer in (
                                (common_shots, f"{base}/components/guns.xml.dvpl", "shared/" + gun_name, "shared"),
                                (local_shots, source, inline_path, "inline")):
                                item = group.find(name) if group is not None else None
                                override = item.findtext(tag) if item is not None else None
                                if override is not None:
                                    value, rel, xpath, origin = override, filename, f"{prefix_}/shots/{name}/{tag}[1]", layer
                        if value is None:
                            raise ContractError(13, "MISSING_SHELL_VALUE", name, path=rel, source_ref=xpath)
                        number = float(value.split()[1 if key == "penetration_far" else 0])
                        if key in ("damage", "velocity"):
                            expected, transform = round(number), "integer-round-v1"
                        else:
                            expected, transform = struct.unpack("<f", struct.pack("<f", number))[0], "protobuf-f32-v1"
                        add(address, rel, xpath, value, origin, detail_file, f"/configs/{idx}/shells/{slot}/{key}",
                            expected, actual, {"damage": "HP", "velocity": "m/s"}.get(key, "mm"), transform, "derived")
                        # Independent PB decoder rounds its JSON diagnostic floats. Both project to the same f32 cell.
                        same = struct.pack("<f", shot[key]) == struct.pack("<f", actual)
                        if not same:
                            raise ContractError(13, "SHELL_F32_MISMATCH", actual, expected=shot[key], path=detail_file)
            rows.append({**who, "moduleKind": "vehicle", "sourcePath": source, "sourceXPath": "hull/ammoBayHealth[1]",
                         "rawValue": raw.findtext("hull/ammoBayHealth"), "chosenSource": "inline", "outputFile": None, "jsonPointer": None,
                         "unit": "HP", "transform": "source-only-v1", "requiredBy": [],
                         "capability": "unsupported", "validationResult": "not_applicable",
                         "reason": "具名板厚和按配置选择的装甲进入详情；完整内部损伤模拟超出此 profile。"})
    reuse = json.loads((path.parent / "reuse.json").read_bytes()) if (path.parent / "reuse.json").is_file() else None
    if reuse:
        from wg_asset_geometry import mesh_digest
        for tid, proof in reuse["vehicles"].items():
            for filename, expected in proof["meshes"].items():
                fresh = proof["refreshedVisual"] and filename == "model.glb"
                actual = mesh_digest(pack / "glb" / tid / filename)
                if actual != expected:
                    raise ContractError(13, "PACKED_MODEL_MISMATCH", actual, expected=expected, path=f"glb/{tid}/{filename}")
                rows.append({"tankId": int(tid), **bridge[tid], "moduleKind": "geometry", "sourcePath": None,
                             "sourceXPath": None, "rawValue": expected, "chosenSource": "inline" if fresh else "reused",
                             "sources": list(proof["sourcePaths"].values()), "outputFile": f"glb/{tid}/{filename}",
                             "jsonPointer": None, "unit": "sha256", "transform": "wg-gltf-mesh-sha256-v1",
                             "requiredBy": ["armorViewer", "playback"], "capability": "derived" if fresh else "reused",
                             "validationResult": "pass", "expected": expected, "actual": actual})
    weights = [{"sourcePath": e["path"].removeprefix("Data/"), "sourceXPath": e["xpath"], "rawValue": e["value"],
                "rawSha256": e["sha256"], "decodedSha256": e["decodedSha256"]}
               for key,e in m47["evidence"].items() if key.endswith(".weight")]
    total = sum(item["rawValue"] for item in weights)
    if len(weights) != 7 or total != m47["values"]["weightKg"]:
        raise ContractError(13, "M47_MASS_CLOSURE_FAILED", total, expected=m47["values"]["weightKg"])
    rows.append({"tankId": 23105, **bridge["23105"], "moduleKind": "vehicle", "sourcePath": None, "sourceXPath": None,
                 "rawValue": None, "chosenSource": "none", "sources": weights, "outputFile": "evidence/m47-proof.json",
                 "jsonPointer": "/values/weightKg", "unit": "kg", "transform": "sum-seven-parts-v1",
                 "requiredBy": ["computeCharacteristics"], "capability": "derived", "validationResult": "pass",
                 "expected": total, "actual": m47["values"]["weightKg"]})
    write_json(path, {"schema": "wg-field-coverage-v1", "sourceFiles": file_info, "entries": rows})
    if failures:
        first = failures[0]
        raise ContractError(13, "FIELD_RECONCILIATION_FAILED", first["actual"],
                            path=first["outputFile"] + "#" + first["jsonPointer"], expected=first["expected"],
                            source_ref=first["sourcePath"] + "#" + first["sourceXPath"])
