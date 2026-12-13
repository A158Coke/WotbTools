"""Validate the exported vehicle graph and compare loadouts by their WG identifiers."""

from collections import Counter
import hashlib
import math
import xml.etree.ElementTree as ET


KINDS = {"chassis": "chassis", "engine": "engines", "turret": "turrets", "radio": "radios",
         "fuelTank": "fuelTanks", "gun": "guns"}
M47 = {"chassis": "Chassis_1_F142_M47_Chevalier", "turrets": "Turret_1_F142_M47_Chevalier",
       "guns": "_105mm_CN105_F1", "engines": "Continental_AV_1790_5B",
       "radios": "SCR_528_F142", "fuelTanks": "Large"}


def require(ok, context):
    if not ok:
        raise ValueError(context)


def table_by_stem(rows):
    table = {row["stem"]: row for row in rows}
    require(len(table) == len(rows), "模块列表含重复 stem")
    return table


def check_loadout(vehicle, raw, tables, roster, nation, stem):
    from extract_vehicles import last_child

    location = f"{nation}/{stem}"
    kinds = {key: set() for key in KINDS.values()}
    links = []

    def check_group(kind, nodes, rows):
        require(nodes is not None and len(nodes) and [node.tag for node in nodes] == [r["stem"] for r in rows],
                f"{location}: 源模块与导出清单不符 {kind}")
        table_by_stem(rows)
        require(len({r["localId"] for r in rows}) == len(rows), f"{location}: {kind} 同一配置出现重复 localId")
        ids, shared = tables[kind]
        for node, row in zip(nodes, rows, strict=True):
            module = row["stem"]
            require(module in ids and row["localId"] == ids[module], f"{location}: 引用的 {kind}/{module} 无有效 ID")
            if (node.text or "").strip() == "shared":
                require(module in shared, f"{location}: 缺少共享模块 {kind}/{module}")
            for tag in ("weight", "power", "reloadTime"):
                original = node.findtext(tag)
                if original is not None and float(original) == 0:
                    require(row["stats"].get(tag) == 0, f"{location}: {module}/{tag} 丢失客户端显式零值")
            kinds[kind].add(module)
            links.extend(row["unlocks"])
            if kind == "turrets":
                check_group("guns", last_child(node, "guns"), row["guns"])
            if kind in ("guns", "engines"):
                key = "reloadTime" if kind == "guns" else "power"
                value = row["stats"].get(key)
                require(isinstance(value, (float, int)) and math.isfinite(value) and value > 0,
                        f"{location}: {module} 缺少有效的 {key}")

    for kind in ("chassis", "turrets", "engines", "radios", "fuelTanks"):
        check_group(kind, last_child(raw, "turrets0" if kind == "turrets" else kind), vehicle[kind])
    for link in links:
        target = link["stem"]
        if link["kind"] == "vehicle":
            key = tuple(target.split(":")) if ":" in target else (nation, target)
            valid = key in roster
        else:
            valid = target in kinds.get(KINDS.get(link["kind"]), ())
        require(valid, f"{location}: 断开的研发引用 {link['kind']}/{target}")
    return len(links)


def m47_values(vehicle):
    rows = {kind: table_by_stem(vehicle[kind])[stem] for kind, stem in M47.items() if kind != "guns"}
    rows["guns"] = table_by_stem(rows["turrets"]["guns"])[M47["guns"]]
    weights = {"hull": vehicle["hull"]["weight"], **{k: v["stats"]["weight"] for k, v in rows.items()}}
    require(all(isinstance(v, (int, float)) and math.isfinite(v) for v in weights.values()),
            "M47 的指定配置缺少重量")
    return {"reloadSeconds": rows["guns"]["stats"]["reloadTime"], "aimingTime": rows["guns"]["stats"]["aimingTime"],
            "engineHp": rows["engines"]["stats"]["power"], "weightKg": sum(weights.values()), "weightsKg": weights}


def trace_m47(data, vehicle, raw, shared):
    """Read inline or shared XML fields separately from the exporter and identify the exact source bytes."""
    from wotb_sc2 import decode_dvpl
    stem = "F142_M47_Chevalier"
    folder = "XML/item_defs/vehicles/france"
    vehicle_path = f"{folder}/{stem}.xml.dvpl"
    traces = {}

    def field(name, node, xpath, kind, tag):
        element = node.find(tag) if node is not None else None
        path = vehicle_path
        if element is None and kind:
            module = M47[kind]
            definition = shared[kind].get(module)
            element = definition.find(tag) if definition is not None else None
            xpath = f"shared/{module}"
            path = f"{folder}/components/{kind}.xml.dvpl"
        require(element is not None and element.text, f"M47 原始字段缺失: {xpath}/{tag}")
        value = float(element.text)
        blob = (data / path).read_bytes()
        traces[name] = {"path": "Data/" + path, "xpath": f"{xpath}/{tag}",
                        "sha256": hashlib.sha256(blob).hexdigest(),
                        "decodedSha256": hashlib.sha256(decode_dvpl(blob)).hexdigest(), "value": value}
        return value

    # This named configuration is shared between the old and new builds; list ordering is immaterial.
    turret = "turrets0/" + M47["turrets"]
    paths = {kind: f"{kind}/{module}" for kind, module in M47.items()}
    paths.update(turrets=turret, guns=f"{turret}/guns/{M47['guns']}")
    for kind, xpath in paths.items():
        require(raw.find(xpath) is not None, f"M47 选定的 {kind} 不在源车辆配置里")
    weights = {"hull": field("hull.weight", raw.find("hull"), "hull", None, "weight")}
    for kind, xpath in paths.items():
        weights[kind] = field(f"{kind}.weight", raw.find(xpath), xpath, kind, "weight")
    gun, engine = paths["guns"], paths["engines"]
    source = {"reloadSeconds": field("reloadSeconds", raw.find(gun), gun, "guns", "reloadTime"),
              "aimingTime": field("aimingTime", raw.find(gun), gun, "guns", "aimingTime"),
              "engineHp": field("engineHp", raw.find(engine), engine, "engines", "power"),
              "weightKg": sum(weights.values()), "weightsKg": weights}
    require(source == m47_values(vehicle), "M47 导出属性与同配置源 XML 不一致")
    slots = {}
    turret_index = next(i for i, t in enumerate(vehicle["turrets"]) if t["stem"] == M47["turrets"])
    for k, name in M47.items():
        rows = vehicle[k] if k != "guns" else table_by_stem(vehicle["turrets"])[M47["turrets"]]["guns"]
        idx, row = next((i, row) for i, row in enumerate(rows) if row["stem"] == name)
        prefix = f"/tanks/{stem}/" + (f"turrets/{turret_index}/guns" if k == "guns" else k)
        slots[k] = {"stem": name, "localId": row["localId"], "globalId": (row["localId"] << 8) | 65,
                    "output": f"research/modules/france.json#{prefix}/{idx}"}
    shot_file = f"{folder}/components/shells.xml.dvpl"
    blob = (data / shot_file).read_bytes()
    shells_xml = ET.fromstring(decode_dvpl(blob))
    shots = []
    for index, shot in enumerate(shared["guns"][M47["guns"]].find("shots")):
        shell = shells_xml.find(shot.tag)
        require(shell is not None, f"M47 炮弹未定义: {shot.tag}")
        local = int(shell.findtext("id"))
        penetration = (shot.findtext("piercingPower") or shell.findtext("piercingPower")).split()
        shots.append({"stem": shot.tag, "localId": local, "pbId": (local << 8) | 65, "replayId": (local << 8) | 74,
                      "damage": float(shell.findtext("damage/armor")), "penetration": float(penetration[0]),
                      "penetration_far": float(penetration[1]), "velocity": float(shot.findtext("speed") or shell.findtext("speed")),
                      "source": "Data/" + shot_file + "#" + shot.tag,
                      "gunSource": f"Data/{folder}/components/guns.xml.dvpl#shared/{M47['guns']}/shots/{shot.tag}",
                      "slot": index})
    return {"tankId": 23105, "configuration": M47, "moduleIds": slots, "values": source, "evidence": traces,
            "shells": shots, "shellFile": {"sha256": hashlib.sha256(blob).hexdigest(),
            "decodedSha256": hashlib.sha256(decode_dvpl(blob)).hexdigest()}}


def audit_modules(data, bridge, documents, game_version):
    from wotb_sc2 import decode_dvpl

    def xml(path):
        return ET.fromstring(decode_dvpl(path.read_bytes()))

    roster = {(v["nation"], v["stem"]): int(tid) for tid, v in bridge.items()}
    exported = {}
    links = 0
    m47 = None
    for nation, document in documents.items():
        folder = data / "XML/item_defs/vehicles" / nation
        tanks = document["tanks"]
        meta = document["meta"]
        require((meta["nation"], meta["gameVersion"], meta["count"]) == (nation, game_version, len(tanks)),
                f"{nation} 模块文件的来源、版本或计数不符")
        lists = {v.tag: v for v in xml(folder / "list.xml.dvpl")}
        tables = {}
        for kind in KINDS.values():
            root = xml(folder / "components" / f"{kind}.xml.dvpl")
            ids = {e.tag: int(e.text) for e in root.findall("ids/*")}
            shared = {e.tag: e for e in root.findall("shared/*")}
            require(len(ids) == len(root.findall("ids/*")) and len(shared) == len(root.findall("shared/*")),
                    f"{nation}/{kind}: 重复组件定义")
            tables[kind] = (ids, shared)
        for stem, v in tanks.items():
            raw = xml(folder / f"{stem}.xml.dvpl")
            exported[nation, stem] = v["tankId"]
            require(v.get("gameVersion", meta["gameVersion"]) == game_version and int(lists[stem].findtext("level")) == v["tier"],
                    f"{nation}/{stem}: 车型来源或等级不符")
            if raw.find("upgradeProgression") is not None:
                provenance = v.get("upgradeProgression", {}).get("provenance", {})
                require(provenance.get("gameVersion") == game_version and v.get("gameVersion") == game_version,
                        f"{nation}/{stem}: XI 升级数据缺失或构建冲突")
                attrs = data / "XML/item_defs/vehicles/common/tank_upgrade_attributes.xml.dvpl"
                require(provenance.get("sha256") == hashlib.sha256(decode_dvpl((folder / f"{stem}.xml.dvpl").read_bytes())).hexdigest()
                        and provenance.get("attributesSha256") == hashlib.sha256(decode_dvpl(attrs.read_bytes())).hexdigest(),
                        f"{nation}/{stem}: XI 升级树与原始属性定义不符")
            links += check_loadout(v, raw, tables, roster, nation, stem)
            if v["tankId"] == 23105:
                require((nation, stem) == ("france", "F142_M47_Chevalier"), "M47 的 ID 与源车型不一致")
                m47 = trace_m47(data, v, raw, {k: shared for k, (_, shared) in tables.items()})
    require(exported == roster, "源清单与导出车型或 ID 不一致")
    require(m47 is not None, "验收车辆 23105 缺失")
    return {"vehicles": len(roster), "nations": len(documents), "unlockReferences": links, "m47": m47}


def fields(value, prefix=""):
    """Key module and turret/gun paths by stem so that reordering cannot produce false stat changes."""
    if isinstance(value, dict):
        for key, child in value.items():
            yield from fields(child, f"{prefix}/{key}")
    elif isinstance(value, list) and value and all(isinstance(v, dict) and "stem" in v for v in value):
        yield prefix + "/@order", [row["stem"] for row in value]
        for row in value:
            key = f"{row['kind']}:" if "kind" in row else ""
            yield from fields(row, f"{prefix}/{key}{row['stem']}")
    else:
        yield prefix, value


def index_tanks(nations):
    index = {}
    for nation, tanks in nations.items():
        for stem, vehicle in tanks.items():
            tid = vehicle["tankId"]
            require(tid not in index, f"重复的车辆 ID: {tid}")
            index[tid] = (nation, stem, vehicle)
    return index


def compare(before, after, audit):
    old = index_tanks(before)
    new = index_tanks({n: doc["tanks"] for n, doc in after.items()})

    def identity(row):
        nation, stem, v = row
        return {"tankId": v["tankId"], "nation": nation, "stem": stem, "tier": v["tier"], "tags": v["tags"]}

    added = [identity(new[i]) for i in sorted(new.keys() - old.keys())]
    removed = [identity(old[i]) for i in sorted(old.keys() - new.keys())]
    protected = []
    for tid, row in sorted(old.items()):
        v = row[2]
        if v["tier"] >= 11 or "testTank" in v["tags"] or "supertest" in v["tags"]:
            protected.append({**identity(row), "inOfficialInput": tid in new})
    missing, changes = {}, {}
    for tid, (nation, stem, v) in sorted(new.items()):
        current = dict(fields(v))
        nulls = sorted(k for k, value in current.items() if value is None)
        if nulls:
            missing[tid] = nulls
        if tid not in old:
            continue
        require(old[tid][:2] == (nation, stem), f"车辆 ID {tid} 在基线和候选中被复用于不同车型")
        prior = dict(fields(old[tid][2]))
        delta = {}
        for k in sorted((prior.keys() | current.keys()) - {"/gameVersion"}):
            if k not in prior or k not in current or prior[k] != current[k]:
                entry = {name: side[k] for name, side in (("old", prior), ("new", current)) if k in side}
                if type(entry.get("old")) in (int, float) and type(entry.get("new")) in (int, float):
                    entry["delta"] = round(entry["new"] - entry["old"], 8)
                prop = k.rsplit("/", 1)[-1]
                entry["unit"] = {"weight": "kg", "power": "hp", "reloadTime": "s", "aimingTime": "s"}.get(prop)
                entry["source_ref"] = f"Data/XML/item_defs/vehicles/{nation}/{stem}.xml.dvpl"
                delta[k] = entry
        if delta:
            changes[tid] = delta
    old_m47 = m47_values(old[23105][2]) if 23105 in old else None
    return {"added": added, "removed": removed, "protectedBaseline": protected,
            "changesByTank": changes, "missingFieldsByTank": missing,
            "m47": {"old": old_m47, "new": audit["m47"]["values"], "configuration": M47}}


def markdown_report(source, baseline, audit, diff):
    m47 = diff["m47"]
    lines = [f"# 车辆与模块差异 · {source.get('wgcBuild') or source.get('steamBuild')}", "", source["gameVersion"],
             f"对照版本 `{baseline['release']}`，manifest SHA-256 `{baseline['manifestSha256']}`。",
             f"已核对 {audit['nations']} 国、{audit['vehicles']} 辆车和 {audit['unlockReferences']} 条研发引用。",
             "", "## M47 Chevalier · 23105", "",
             f"固定炮塔 `{M47['turrets']}`、主炮 `{M47['guns']}`、发动机 `{M47['engines']}`。",
             "", "| 客户端基础属性 | 对照 | 候选 |", "|---|---:|---:|"]
    for name, label in (("reloadSeconds", "装填（秒）"), ("aimingTime", "XML 瞄准时间"),
                        ("engineHp", "功率（hp）"), ("weightKg", "同配置总重（kg）")):
        previous = m47["old"][name] if m47["old"] else "无记录"
        lines.append(f"| {label} | {previous} | {m47['new'][name]} |")
    for key, title in (("added", "新增"), ("removed", "移除")):
        lines.extend(["", f"## {title}车型（{len(diff[key])}）", ""])
        lines.extend(f"- {v['tankId']} · {v['nation']}/{v['stem']} · Tier {v['tier']} · {' '.join(v['tags'])}"
                     for v in diff[key])
    missing = Counter(p.rsplit("/", 1)[-1] for paths in diff["missingFieldsByTank"].values() for p in paths)
    protected = diff["protectedBaseline"]
    lines.extend(["", "## Tier XI 与超测对照", "",
                  f"固定基线有 {len(protected)} 辆 XI 或带测试标记的车辆，其中 "
                  f"{sum(not v['inOfficialInput'] for v in protected)} 辆仅见于该基线。旧版数据按原版本单独保留。"])
    lines.extend(["", "## 属性与缺字段", "", f"{len(diff['changesByTank'])} 辆车有属性变化。",
                  "可空字段的空值次数为 " + "、".join(f"{k} {n}" for k, n in sorted(missing.items())) + "。",
                  "逐车旧值、新值和空字段路径见 `diff.json`。M47 的每项源文件、SHA-256 和 XML 路径见 `validation.json`。"])
    return "\n".join(lines) + "\n"
