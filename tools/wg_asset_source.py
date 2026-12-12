"""Frozen source, sample and tool identities. Acquisition evidence stays outside the public pack."""

import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import xml.etree.ElementTree as ET
import re


CHANNEL = "WOTB.WW.PRODUCTION"
STEAM_REFERENCE_LOCK = Path(__file__).parent / "wg-assets/sample.lock.json"
COMPONENTS = ("chassis", "engines", "turrets", "guns", "radios", "fuelTanks", "shells")


class ContractError(ValueError):
    def __init__(self, exit_code, code, message, *, path=None, expected=None, source_ref=None):
        super().__init__(message)
        self.exit_code = exit_code
        actual = message if isinstance(message, (dict, list, str, int, float, bool)) or message is None else str(message)
        self.entry = {"code": code, "path": str(path) if path else None, "expected": expected,
                      "actual": actual, "source_ref": source_ref}


def read_schema(path, schema_name):
    import fastjsonschema
    schema = safe_path(Path(__file__).parent, "wg-assets/contracts.schema.json")
    try:
        value = json.loads(path.read_bytes())
        if not isinstance(value, dict) or value.get("schema") != schema_name:
            raise ValueError(f"需要 {schema_name}")
        choice = next(s for s in json.loads(schema.read_bytes())["oneOf"]
                      if s["properties"]["schema"]["const"] == schema_name)
        fastjsonschema.compile(choice, use_default=False)(value)
        return value
    except (ValueError, fastjsonschema.JsonSchemaException) as error:
        raise ContractError(2, "SCHEMA_INVALID", error, path=path) from error


def measure_tree(root):
    rows, folded = [], set()
    root = root.resolve(strict=True)
    def unreadable(error):
        raise error
    for parent, dirs, names in os.walk(root, followlinks=True, onerror=unreadable):
        current = Path(parent)
        for name in sorted([*dirs, *names]):
            item = current / name
            resolved = item.resolve(strict=True)
            if not resolved.is_relative_to(root) or (name in dirs and resolved in (current.resolve(), *current.resolve().parents)):
                raise ContractError(11, "INPUT_PATH_ESCAPE_OR_CYCLE", item, path=item)
            rel = item.relative_to(root).as_posix()
            if rel.casefold() in folded:
                raise ContractError(11, "INPUT_CASE_COLLISION", rel, path=item)
            folded.add(rel.casefold())
            if name in dirs:
                continue
            if not resolved.is_file():
                raise ContractError(11, "UNSUPPORTED_INPUT_FILE", rel, path=item)
            with item.open("rb") as stream:
                total = 0
                sha = hashlib.sha256()
                while block := stream.read(1024 * 1024):
                    sha.update(block)
                    total += len(block)
            rows.append({"path": rel, "bytes": total, "sha256": sha.hexdigest()})
    return {"schema": "wg-input-manifest-v1", "files": sorted(rows, key=lambda r: r["path"].encode("utf-8"))}


def source_records(source, root):
    from wg_asset_candidate import sha_file
    records = {}
    for row in source["source_records"]:
        path = safe_path(root, row["path"])
        if not path.is_file() or sha_file(path) != row["sha256"] or row["kind"] in records:
            raise ContractError(10, "SOURCE_RECORD_MISMATCH", row["kind"], path=path)
        records[row["kind"]] = path
    if source["distribution"] == "approved" and "distribution-authorization" not in records:
        raise ContractError(13, "DISTRIBUTION_RECORD_MISSING", "公开分发范围缺少相应来源记录")
    selection = source["selection"]
    if selection["channel"] != source["channel"] or selection["profile"] != source["profile"] or (
            source["overlays"] or selection["overlays"]):
        raise ContractError(10, "SOURCE_SELECTION_MISMATCH", source["channel"])
    if source["channel"] == "steam-international-windows":
        reference = json.loads(STEAM_REFERENCE_LOCK.read_bytes())["selection"]
        if selection != reference:
            raise ContractError(10, "STEAM_SAMPLE_MISMATCH", selection, expected=reference)
        acf = records.get("steam-appmanifest")
        depot = records.get("steam-depot-files")
        if not acf or not depot:
            raise ContractError(10, "STEAM_ACQUISITION_PROOF_MISSING", "需要 appmanifest 和对应 depot 的逐文件记录")
        text = acf.read_text(encoding="utf-8-sig")
        matches = [re.search(r'"appid"\s*"444200"', text), re.search(r'"buildid"\s*"26588673"', text),
                   re.search(r'"444202"\s*\{[^{}]*"manifest"\s*"7030987145872185581"', text)]
        if not all(matches):
            raise ContractError(10, "STEAM_ACQUISITION_PROOF_MISMATCH", "app/depot/manifest/build 不符", path=acf)
    elif "wgc-game-info" not in records and "wgc-acquisition" not in records:
        raise ContractError(10, "WGC_ACQUISITION_PROOF_MISSING", "缺 WGC 安装描述")
    package = source["package"]
    if package["state"] == "provided" and sha_file(safe_path(root, package["path"])) != package["sha256"]:
        raise ContractError(10, "PACKAGE_HASH_MISMATCH", package["path"])
    return records


def bind_steam_inventory(record, root, manifest):
    """Verify the Data subset of DepotDownloader's manifest-only file list against the actual Steam bytes."""
    text = record.read_text(encoding="utf-8-sig")
    if "7030987145872185581" not in text:
        raise ContractError(10, "STEAM_DEPOT_PROOF_MISMATCH", "depot 文件记录缺少指定 manifest ID", path=record)
    expected = {}
    for line in text.splitlines():
        m = re.search(r"\b([0-9a-fA-F]{40})\b.*?\bData[/\\](.+?)\s*$", line)
        if m and m[1] != "0" * 40:
            rel = m[2].replace("\\", "/")
            if rel in expected:
                raise ContractError(10, "DUPLICATE_DEPOT_FILE", rel, path=record)
            expected[rel] = m[1].lower()
    present = {row["path"] for row in manifest["files"]}
    if set(expected) != present:
        raise ContractError(10, "STEAM_DEPOT_COVERAGE_MISMATCH", len(expected), expected=len(present), path=record)
    for rel, expected_sha in expected.items():
        with safe_path(root, rel).open("rb") as stream:
            actual = hashlib.file_digest(stream, "sha1").hexdigest()
        if actual != expected_sha:
            raise ContractError(10, "STEAM_DEPOT_FILE_MISMATCH", actual, expected=expected_sha, path=rel)


def exclusions_for(source, lock):
    selected = source["selection"]
    key = "WOTB.WW.PRODUCTION/" + str(selected.get("wgc_build", ""))
    rows = source.get("exclusions", lock["exclusions"].get(key, []))
    out = {str(r["tankId"]): r for r in rows}
    if len(out) != len(rows):
        raise ContractError(13, "DUPLICATE_EXCLUSION", "重复排除 ID")
    return out


def input_identity(source, selection, manifest_hash, version_file, roster, target, exclusions):
    from wg_asset_candidate import digest, json_bytes
    steam = source["channel"] == "steam-international-windows"
    observed = version_file["observed_value"]
    return {"profile": source["profile"], "provider": source["provider"], "channel": source["channel"],
            "platform": source["platform"], "build": observed, "display_version": observed.split()[1],
            "input_kind": "extracted-data-directory", "input_manifest_sha256": manifest_hash,
            "version_file": version_file, "languages": ["en", "zh-Hans"],
            "package": {k: v for k,v in source["package"].items() if k != "path"},
            "roster": {key: digest(json_bytes(value)) for key,value in
                       (("source_sha256", roster), ("target_sha256", target), ("exclusions_sha256", exclusions))},
            "source_locator": {key: selection[key] for key in
                    (("app_id", "depot_id", "depot_manifest_id", "steam_build_id") if steam else ("wgc_build",))}}


def safe_path(root, rel):
    parts = PurePosixPath(rel).parts
    if not parts or "/".join(parts) != rel or any(
        part in (".", "..", "/") or "\\" in part or ":" in part for part in parts
    ):
        raise ValueError(f"不合法的相对路径: {rel!r}")
    path = root.joinpath(*parts)
    if not path.resolve().is_relative_to(root.resolve()):
        raise ValueError(f"引用超出声明的目录: {rel}")
    return path


def wgc_identity(info, version, expect_build):
    game = ET.fromstring(info).find("game")
    if game is None or game.findtext("id") != CHANNEL or game.findtext("installed") != "true":
        raise ContractError(10, "WGC_CHANNEL_MISMATCH", game.findtext("id") if game is not None else None, expected=CHANNEL)
    client = game.find("part_versions/version[@name='client']")
    build = client.get("installed", "") if client is not None else ""
    ver = game.findtext("version_name", "")
    return check_wgc_version(build, ver, version, expect_build)


def check_wgc_version(build, ver, version, expect_build):
    match = re.fullmatch(r"(\d+\.\d+\.\d+)\.\d+_\d+ release/([^ ]+) WOTB_Win7_WGC", version)
    if not match or match[1] != ver or match[2] != ver or not re.fullmatch(re.escape(ver) + r"\.\d+", build):
        raise ContractError(10, "WGC_VERSION_MISMATCH", version, expected=f"{ver}/{build}")
    if expect_build is not None and expect_build != build:
        raise ContractError(10, "WGC_BUILD_MISMATCH", build, expected=expect_build)
    return {"channel": CHANNEL, "wgcBuild": build, "gameVersion": version, "release": ver}


def snapshot(data, records, dest, source, exclusions, visual_refresh):
    from wg_asset_candidate import digest, sha_file
    from extract_vehicles import NATION_LOW, mid
    from wotb_sc2 import decode_dvpl
    from export_research_loadout import ICON_STYLE_MAPS
    from export_tank_glb import resolve_tank
    from export_ui_elements import GROUP_DIRS

    files = {}
    checked_dirs = set()

    def take(rel, *, decode=True):
        path = safe_path(data, rel)
        if path.parent not in checked_dirs:
            siblings = [p.name.casefold() for p in path.parent.iterdir()]
            if len(siblings) != len(set(siblings)):
                raise ValueError(f"源目录有大小写路径碰撞: {path.parent}")
            checked_dirs.add(path.parent)
        raw = path.read_bytes()
        target = dest / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(raw)
        files["Data/" + rel] = {"sha256": digest(raw), "bytes": len(raw)}
        if decode:
            try:
                return decode_dvpl(raw)
            except (ValueError, RuntimeError) as e:
                raise ContractError(11, "INVALID_DVPL", e, path=rel) from e
        return None

    decoded = take("version.txt.dvpl")
    observed = decoded.decode("utf-8").strip()
    version_file = {"path": "version.txt.dvpl", "raw_sha256": files["Data/version.txt.dvpl"]["sha256"],
                    "decoded_sha256": digest(decoded), "observed_value": observed}
    selection = source["selection"]
    if source["channel"] == "wgc-international-windows":
        if "wgc-game-info" in records:
            identity = wgc_identity(records["wgc-game-info"].read_bytes(), observed, selection["wgc_build"])
        else:
            proof = json.loads(records["wgc-acquisition"].read_bytes())
            if proof["method"] != "official-7z" or proof["channel"] != CHANNEL:
                raise ContractError(10, "WGC_ACQUISITION_PROOF_MISSING", "official full install required")
            build = proof["build"]
            identity = check_wgc_version(build, build.rsplit(".", 1)[0], observed, selection["wgc_build"])
    else:
        match = re.fullmatch(r"(\d+\.\d+\.\d+)\.\d+_\d+ release/([^ ]+)(?: WOTB_Win7)?", observed)
        if not match or match[1] != match[2]:
            raise ValueError(f"Steam Windows 客户端版本不匹配: {observed}")
        identity = {"channel": source["channel"], "steamBuild": selection["steam_build_id"],
                    "gameVersion": observed, "release": match[1]}
    if not (observed == selection["documented_client_version"] or observed.startswith(selection["documented_client_version"] + " ")):
        raise ValueError(f"版本文件与指定样本不符: {observed}")
    for lang in ("en", "zh-Hans", "ru"):
        take(f"Strings/{lang}.yaml.dvpl")
    for rel in ("hangarParamsStructureConfig.yaml.dvpl", "hangarParamsConfig.yaml.dvpl", "camouflages.yaml.dvpl",
                "XML/item_defs/tankmen/avatar.xml.dvpl", *ICON_STYLE_MAPS):
        take(rel)
    for folder in ("Gfx/UI/InventoryIcons", "Gfx/UI/ModulesTechTree", "Gfx/Shared/tank-supply",
                   "Gfx/UI/BigTankIcons", "Gfx/UI/BattleScreenHUD/SmallTankIcons", *GROUP_DIRS.values()):
        for path in sorted((data / folder).rglob("*.dvpl")):
            take(path.relative_to(data).as_posix(), decode=False)
    base = "XML/item_defs/vehicles"
    nations = {p.parent.name for p in (data / base).glob("*/list.xml.dvpl")}
    if nations != set(NATION_LOW):
        raise ValueError(f"未知或缺失的国家清单: {sorted(nations ^ set(NATION_LOW))}")
    bridge = {}
    geometry = {}
    source_roster = []
    for nation in sorted(nations):
        folder = f"{base}/{nation}"
        take(f"Configs/TechTree/{nation}_tree.yaml.dvpl")
        roster = ET.fromstring(take(f"{folder}/list.xml.dvpl"))
        if not len(roster):
            raise ValueError(f"国家清单为空: {nation}")
        for vehicle in roster:
            stem = vehicle.tag
            local = vehicle.findtext("id", "").strip()
            if not local.isdecimal() or not re.fullmatch(r"[a-zA-Z0-9_.-]+", stem):
                raise ValueError(f"无法识别的车辆条目: {nation}/{stem}/{local}")
            tid = str(mid(nation, int(local)))
            if tid in bridge or f"Data/{folder}/{stem}.xml.dvpl" in files:
                raise ValueError(f"重复车辆: {tid} {nation}/{stem}")
            bridge[tid] = {"nation": nation, "stem": stem}
            source_roster.append({"tankId": int(tid), "nation": nation, "stem": stem, "localId": int(local),
                                  "tags": vehicle.findtext("tags", "").split(), "source_ref": f"{folder}/list.xml.dvpl#{stem}"})
            take(f"{folder}/{stem}.xml.dvpl")
            take(f"3d/Tanks/Parameters/{nation}/{stem}.yaml.dvpl")
            if tid in exclusions:
                if any(exclusions[tid][k] != bridge[tid][k] for k in ("nation", "stem")) or (
                        "secret" not in vehicle.findtext("tags", "").split()):
                    raise ValueError(f"源车型与审核的排除记录身份/标签不符: {tid}")
            else:
                paths = resolve_tank(data, nation, stem)
                geometry[tid] = {}
                for key in ("model_sc2", "model_scg", "coll_sc2", "coll_scg"):
                    rel = paths[key].relative_to(data).as_posix()
                    if "Data/" + rel not in files:
                        take(rel, decode=False)
                    geometry[tid][key] = rel
        for kind in COMPONENTS:
            take(f"{folder}/components/{kind}.xml.dvpl")
    common = base + "/common"
    for name in ("optional_devices.xml", "optional_device_slots.xml", "camouflages.xml", "consumablesDefault.yaml"):
        take(f"{common}/{name}.dvpl")
    attributes = common + "/tank_upgrade_attributes.xml.dvpl"
    if (data / attributes).exists():
        take(attributes)
    for kind in ("consumables", "provisions"):
        folder = f"{common}/{kind}"
        catalog = ET.fromstring(take(f"{folder}/list.xml.dvpl"))
        for item in catalog.findall("items"):
            ref = item.get("path", "")
            if not re.fullmatch(r"[a-zA-Z0-9_.-]+\.xml", ref):
                raise ValueError(f"未知的物品文件引用: {ref!r}")
            take(f"{folder}/{ref}.dvpl")
    # The launcher can replace Data while an installed client is being copied. Only publish a stable snapshot.
    if exclusions.keys() - bridge.keys():
        raise ValueError("源路径大小写碰撞或已审核排除 ID 在源清单中缺失")
    for tid, textures in visual_refresh.items():
        if tid not in geometry or not textures:
            raise ValueError(f"重导可视模型的车型或纹理输入无效: {tid}")
        for rel in textures:
            if not rel.startswith("3d/Tanks/") or not rel.endswith((".dds.dvpl", ".pvr.dvpl")):
                raise ValueError(f"输入贴图路径无效: {rel}")
            take(rel, decode=False)
    if any(
        sha_file(data / rel.removeprefix("Data/")) != row["sha256"]
        for rel, row in files.items() if rel.startswith("Data/")
    ):
        raise ValueError("WGC 在快照期间更新了输入，请使用静止的安装或离线副本重试")
    return identity, version_file, bridge, geometry, sorted(source_roster, key=lambda row: row["tankId"])


def read_baseline(root, pin, nations):
    from wg_asset_candidate import digest
    raw = (root / "manifest.json").read_bytes()
    version = json.loads((root / "version.json").read_bytes())
    if digest(raw) != pin or version["manifest_sha256"] != pin:
        raise ValueError("对照版本的 manifest SHA-256 不符")
    manifest = json.loads(raw)
    entries = {row["path"]: row for row in manifest["files"]}
    if len(entries) != len(manifest["files"]) or manifest["version"] != 1 or version["schema"] != 1:
        raise ValueError("对照 manifest 含重复路径或未知格式")
    game_version = version["game_version"]
    expected = game_version + ("+" + version["variant"] if version.get("variant") else "")
    if manifest["data_version"]["game_version"] not in (game_version, expected):
        raise ValueError("对照 version 与 manifest 的游戏版本冲突")
    modules = {}
    for nation in nations:
        name = f"research/modules/{nation}.json"
        blob = (root / name).read_bytes()
        row = entries[name]
        if digest(blob) != row["sha256"] or len(blob) != row["bytes"]:
            raise ValueError(f"对照文件与固定的清单不符: {name}")
        document = json.loads(blob)
        if document["meta"]["nation"] != nation or document["meta"]["count"] != len(document["tanks"]):
            raise ValueError(f"对照国家不匹配: {name}")
        modules[nation] = document["tanks"]
    return {"dataset": version["dataset_id"], "release": version["release"],
            "manifestSha256": pin}, modules


def freeze_supplements(cfg, source_root, work):
    from wg_asset_candidate import LOCK, digest
    from export_tank_mechanics import LANGUAGES
    overlays = {}
    for entry in cfg["supplements"]:
        if entry["purpose"] != "mechanic-localization" or entry["allowed_fields"] != LOCK["allowed_supplement_fields"]["mechanic-localization"]:
            raise ContractError(13, "UNDECLARED_SUPPLEMENT", entry["purpose"])
        lang = entry["language"]
        src = safe_path(source_root, entry["path"])
        blob = src.read_bytes()
        if lang not in LANGUAGES or lang in overlays or digest(blob) != entry["sha256"]:
            raise ContractError(10, "SUPPLEMENT_IDENTITY_MISMATCH", lang, path=src)
        dest = work / "localizations" / (lang + ".yaml")
        dest.parent.mkdir(exist_ok=True)
        dest.write_bytes(blob)
        overlays[lang] = entry["sha256"]
    if set(overlays) != set(LANGUAGES):
        raise ContractError(11, "MISSING_MECHANIC_LOCALIZATION", sorted(set(LANGUAGES) - overlays.keys()))
    return overlays
