"""Frozen source, sample and tool identities. Acquisition evidence stays outside the public pack."""

import hashlib
import json
import os
from pathlib import Path
import re


class ContractError(ValueError):
    def __init__(self, exit_code, code, message, *, path=None, expected=None, source_ref=None):
        super().__init__(message)
        self.exit_code = exit_code
        actual = message if isinstance(message, (dict, list, str, int, float, bool)) or message is None else str(message)
        self.entry = {"code": code, "path": str(path) if path else None, "expected": expected,
                      "actual": actual, "source_ref": source_ref}


def read_schema(path, schema_name):
    import fastjsonschema
    from wg_asset_candidate import safe_path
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
    from wg_asset_candidate import safe_path, sha_file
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
        reference = json.loads((Path(__file__).parent / "wg-assets/sample.lock.json").read_bytes())["selection"]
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
    elif "wgc-game-info" not in records:
        raise ContractError(10, "WGC_ACQUISITION_PROOF_MISSING", "缺 WGC 安装描述")
    package = source["package"]
    if package["state"] == "provided" and sha_file(safe_path(root, package["path"])) != package["sha256"]:
        raise ContractError(10, "PACKAGE_HASH_MISMATCH", package["path"])
    return records


def bind_steam_inventory(record, root, manifest):
    """Verify the Data subset of DepotDownloader's manifest-only file list against the actual Steam bytes."""
    from wg_asset_candidate import safe_path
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
