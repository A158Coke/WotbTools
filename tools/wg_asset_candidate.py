"""Build an offline vehicle/module candidate from a frozen international Windows client."""

import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

from wg_asset_source import STEAM_REFERENCE_LOCK, read_baseline, safe_path, snapshot
from wg_vehicle_audit import audit_modules, compare, markdown_report


LOCK = json.loads(Path(__file__).with_name("wg_assets.lock.json").read_bytes())
AGENT_COMMIT = LOCK["upstream"]["commit"]


def digest(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                       allow_nan=False) + "\n").encode("utf-8")


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(json_bytes(value))


def sha_file(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_python_runtime():
    from wg_asset_source import ContractError
    runtime = LOCK["runtime"]
    if sys.version_info[:2] != (3, 12) or sha_file(Path(__file__).parent / "wg-assets/linux-requirements.txt") != runtime["requirements_sha256"]:
        raise ContractError(12, "TOOL_VERSION_MISMATCH", "Python 或依赖锁不符")
    for name, version in runtime["dependencies"].items():
        distribution = importlib.metadata.distribution(name)
        if distribution.version != version:
            raise ContractError(12, "PYTHON_DEPENDENCY_MISMATCH", distribution.version, expected=version, path=name)
        files = {}
        for item in distribution.files or ():
            if any(p in ("..", "__pycache__") or p.endswith((".dist-info", ".data")) for p in item.parts):
                continue
            file = distribution.locate_file(item)
            if file.is_file():
                files[item.as_posix()] = sha_file(file)
        if digest(json_bytes(files)) != runtime["wheels"][name]["payload_sha256"]:
            raise ContractError(12, "PYTHON_DEPENDENCY_HASH_MISMATCH", name)


def inventory(root):
    entries = {}
    for path in sorted(root.rglob("*")):
        if path.is_symlink() or (hasattr(path, "is_junction") and path.is_junction()):
            raise ValueError(f"候选目录含外部链接: {path}")
        if path.is_file():
            entries[path.relative_to(root).as_posix()] = {"sha256": sha_file(path), "bytes": path.stat().st_size}
    return entries


def pin_tools(repo, dest):
    # Read Git blobs, so local modifications, ignored files and platform checkout filters cannot enter the parser.
    for rel, expected in ((row["path"], row["sha256"]) for row in LOCK["files"]):
        path = dest / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        raw = subprocess.check_output(["git", "--no-replace-objects", "-C", str(repo),
                                      "cat-file", "blob", f"{AGENT_COMMIT}:{rel}"],
                                     env={**os.environ, "GIT_NO_LAZY_FETCH": "1"})
        if digest(raw) != expected:
            raise ValueError(f"解析工具哈希与锁文件不符: {rel}")
        path.write_bytes(raw)
    sys.path[:0] = [str(dest / "tools"), str(dest / "tools/wotbtools")]


def publish_private_directory(stage, target):
    from wg_asset_source import ContractError
    if not target.exists():
        try:
            stage.rename(target)
            return
        except OSError:
            if not target.is_dir():
                raise
    try:
        original = verify_candidate(target)
    except (ValueError, KeyError, OSError) as e:
        raise ContractError(14, "CANDIDATE_ID_CONFLICT", str(e), path=target) from e
    retry = verify_candidate(stage)
    if original != retry:
        raise ContractError(14, "CANDIDATE_ID_CONFLICT", "同 recipe 的稳定制品不一致", path=target)


def evidence_ref(stage, rel):
    return {"path": rel, "sha256": sha_file(stage / rel)}


def seal_candidate(stage, recipe, version, validation):
    complete = digest(json_bytes(recipe))
    name, release = "wg-" + complete[:32], "wg-" + complete
    pack = stage / "pack"
    manifest = json.loads((pack / "manifest.json").read_bytes())
    stable_version = {k: v for k, v in version.items() if k != "stamped_at"}
    rows = [{"path": "pack/" + row["path"], "bytes": row["bytes"], "sha256": row["sha256"]} for row in manifest["files"]]
    for path in [stage / "inputs.manifest.json", pack / "manifest.json", *sorted((stage / "evidence").glob("*"))]:
        if path.name != "validation.json":
            rows.append({"path": path.relative_to(stage).as_posix(), "bytes": path.stat().st_size, "sha256": sha_file(path)})
    outputs = {"reproducible_files": sorted(rows, key=lambda row: row["path"].encode()),
               "release_metadata": {"path": "pack/version.json", "stable_sha256": digest(json_bytes(stable_version)),
                                    "ignored_fields": ["stamped_at"]}, "excluded_audit_paths": ["runs/**"]}
    write_json(stage / "outputs.manifest.json", outputs)
    outputs_sha = sha_file(stage / "outputs.manifest.json")
    write_json(stage / "evidence/validation.json", {**validation, "outputs_manifest_sha256": outputs_sha})
    receipt = {"schema": "wg-assets-candidate-v1", "state": "validated", "candidate_id": name,
               "dataset_id": name, "release_id": release, "recipe_digest": complete, "recipe": recipe,
               "source_identity_sha256": digest(json_bytes(recipe["source_identity"])),
               "tool_identity_sha256": digest(json_bytes(recipe["tools"])), "baseline": recipe["baseline"],
               "outputs_manifest_sha256": outputs_sha, "distribution": recipe["distribution"],
               "pack": {"path": "pack", "manifest_sha256": version["manifest_sha256"],
                        "content_digest": version["content_digest"], "stable_version": stable_version,
                        "stable_version_sha256": outputs["release_metadata"]["stable_sha256"]},
               "validation": evidence_ref(stage, "evidence/validation.json"),
               "source_proof": evidence_ref(stage, "evidence/input-source-proof.json"),
               "field_coverage": evidence_ref(stage, "evidence/field-coverage.json")}
    write_json(stage / "candidate.json", receipt)
    return receipt


def verify_candidate(root, *, archive=None):
    from wg_asset_source import ContractError
    def check(ok, message):
        if not ok:
            raise ContractError(13, "CANDIDATE_INTEGRITY_FAILED", message, path=root)
    r = json.loads((root / "candidate.json").read_bytes())
    recipe = r["recipe"]
    full = digest(json_bytes(recipe))
    name, release = "wg-" + full[:32], "wg-" + full
    check((r["schema"], r["state"], r["candidate_id"], r["dataset_id"], r["release_id"], r["recipe_digest"]) ==
          ("wg-assets-candidate-v1", "validated", name, name, release, full), "候选稳定身份不符")
    check(recipe["tools"]["commit"] == AGENT_COMMIT and r["tool_identity_sha256"] == digest(json_bytes(recipe["tools"]))
          and r["source_identity_sha256"] == digest(json_bytes(recipe["source_identity"]))
          and r["baseline"] == recipe["baseline"] and r["distribution"] == recipe["distribution"], "来源或工具身份不符")
    check(recipe["tools"]["lockSha256"] == digest(json_bytes(LOCK))
          and recipe["tools"]["binary"]["sha256"] == LOCK["runtime"]["agent_binary"]["sha256"], "工具/二进制锁不符")
    check(sha_file(root / "inputs.manifest.json") == recipe["source_identity"]["input_manifest_sha256"]
          and sha_file(root / "outputs.manifest.json") == r["outputs_manifest_sha256"], "输入或输出清单摘要不符")
    for key, rel in (("validation", "evidence/validation.json"), ("source_proof", "evidence/input-source-proof.json"),
                     ("field_coverage", "evidence/field-coverage.json")):
        check(r[key] == evidence_ref(root, rel), f"证据引用不符: {rel}")
    validation = json.loads((root / "evidence/validation.json").read_bytes())
    check(validation["outputs_manifest_sha256"] == r["outputs_manifest_sha256"], "验证报告未绑定输出清单")
    outputs = json.loads((root / "outputs.manifest.json").read_bytes())
    rows = {row["path"]: row for row in outputs["reproducible_files"]}
    check(len(rows) == len(outputs["reproducible_files"]) and outputs["excluded_audit_paths"] == ["runs/**"], "输出路径清单无效")
    for p in root.rglob("*"):
        check(not p.is_symlink() and not (hasattr(p, "is_junction") and p.is_junction()), f"候选含外部链接: {p}")
    observed = {p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file()}
    check(observed == set(rows) | {"candidate.json", "outputs.manifest.json", "pack/version.json", "evidence/validation.json"},
          "候选存在未登记文件或缺失文件")
    for rel, row in rows.items():
        path = safe_path(root, rel)
        check(path.stat().st_size == row["bytes"] and sha_file(path) == row["sha256"], f"候选文件哈希不符: {rel}")
    pack = root / "pack"
    version = json.loads((pack / "version.json").read_bytes())
    stable = {k: v for k, v in version.items() if k != "stamped_at"}
    check(stable == r["pack"]["stable_version"] and version["dataset_id"] == name and version["release"] == release
          and version["manifest_sha256"] == sha_file(pack / "manifest.json") == r["pack"]["manifest_sha256"]
          and version["content_digest"] == r["pack"]["content_digest"], "version/manifest 与候选身份不符")
    check(outputs["release_metadata"] == {"path": "pack/version.json", "stable_sha256": digest(json_bytes(stable)),
          "ignored_fields": ["stamped_at"]} and r["pack"]["stable_version_sha256"] == digest(json_bytes(stable)),
          "version 元数据不符")
    manifest = json.loads((pack / "manifest.json").read_bytes())["files"]
    paths = {"pack/" + e["path"] for e in manifest}
    check(len(paths) == len(manifest) and paths | {"pack/manifest.json"} == {p for p in rows if p.startswith("pack/")},
          "发布清单覆盖不符")
    for e in manifest:
        row = rows["pack/" + e["path"]]
        check((e["sha256"], e["bytes"]) == (row["sha256"], row["bytes"]), "发布清单内容不符")
    meta = json.loads((pack / "provenance.json").read_bytes())
    check(meta["recipe"] == recipe and meta["recipe_digest"] == full, "包内 provenance 不符")
    identity = recipe["source_identity"]
    for key, filename in (("source_sha256", "source-roster"), ("target_sha256", "target-roster"), ("exclusions_sha256", "exclusions")):
        check(identity["roster"][key] == sha_file(root / "evidence" / (filename + ".json")), "名册证据不符")
    proof = json.loads((root / "evidence/input-source-proof.json").read_bytes())
    if "approval" in recipe or any(row["kind"] == "wgc-acquisition" for row in proof.get("records", [])):
        from wg_policy import verify_policy
        verify_policy(recipe, proof["records"], archive=archive)
        sample = json.loads((root / "evidence/policy-lock.json").read_bytes())
        check(recipe["sampleSha256"] == digest(json_bytes(sample)) and sample["approval"] == recipe["approval"]
              and sample["identity"] == identity and sample["identity_sha256"] == r["source_identity_sha256"]
              and sample["source_proof"]["records"] == proof["records"] and sample["lock_state"] == "locked"
              and not sample["blockers"] and sample["validation"]["state"] == "not_run", "自动建锁证明不符")
    return r


def binary_identity(binary):
    metadata = json.loads(binary.with_name("build.json").read_bytes())
    if (sha_file(binary) != metadata["sha256"] or metadata["commit"] != AGENT_COMMIT
            or metadata["cargoLockSha256"] != LOCK["runtime"]["cargo_lock_sha256"] or metadata["rust"] != LOCK["runtime"]["rust_toolchain"]):
        raise ValueError("Agent 二进制与准备阶段的源码/工具链记录不符")
    return metadata


def generator_identity(repo):
    paths = sorted([*Path(__file__).parent.glob("wg_*.py"), Path(__file__).with_name("wg-assets.py"),
                    Path(__file__).with_name("wg_assets.lock.json"), Path(__file__).parent / "wg-assets/contracts.schema.json",
                    STEAM_REFERENCE_LOCK])
    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args], text=True, encoding="utf-8").strip()
    files = {p.relative_to(repo).as_posix(): digest(p.read_bytes().replace(b"\r\n", b"\n")) for p in paths}
    paths = [str(p.relative_to(repo)) for p in paths]
    return {"revision": git("rev-parse", "HEAD"), "files": files,
            "dirty": bool(git("status", "--porcelain", "--", *paths))}


def prepare(args):
    """RustEmbed's debug CLI contains CARGO_MANIFEST_DIR. Compile in the same private path on every host."""
    import fcntl
    from wg_asset_source import ContractError
    rust = subprocess.check_output(["rustc", "-Vv"], text=True)
    if f"release: {LOCK['runtime']['rust_toolchain']}\n" not in rust or "host: x86_64-unknown-linux-gnu" not in rust:
        raise ContractError(12, "TOOL_VERSION_MISMATCH", rust)
    root = Path("/tmp") / ("wotb-wg-tools-" + AGENT_COMMIT)
    root.mkdir(mode=0o700, exist_ok=True)
    mode = root.lstat()
    if root.is_symlink() or mode.st_uid != os.getuid() or mode.st_mode & 0o077:
        raise ContractError(15, "BUILD_DIRECTORY_NOT_PRIVATE", root)
    with (root / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        work = root / "build"
        if work.exists():
            if work.is_symlink() or not (work / ".wg-prepare").is_file():
                raise ContractError(15, "BUILD_DIRECTORY_CONFLICT", work)
            shutil.rmtree(work)
        work.mkdir()
        (work / ".wg-prepare").touch()
        try:
            checkout = work / "source"
            archive = work / "source.tar"
            subprocess.run(["git", "--no-replace-objects", "-C", str(args.agent_repo), "archive", "--format=tar",
                            f"--output={archive}", AGENT_COMMIT, "Cargo.toml", "Cargo.lock", "build.rs", "crates",
                            "src", "config.toml.example", "frontend/package.json"], check=True)
            with tarfile.open(archive) as bundle:
                bundle.extractall(checkout, filter="data")
            if sha_file(checkout / "Cargo.lock") != LOCK["runtime"]["cargo_lock_sha256"]:
                raise ContractError(12, "CARGO_LOCK_MISMATCH", checkout / "Cargo.lock")
            vendor = work / "vendor"
            if args.vendor:
                shutil.copytree(args.vendor, vendor)
            else:
                subprocess.run(["cargo", "vendor", "--locked", "--versioned-dirs", str(vendor)], cwd=checkout, check=True)
            config = work / "cargo/config.toml"
            config.parent.mkdir()
            config.write_text('[source.crates-io]\nreplace-with = "pinned"\n[source.pinned]\ndirectory = '
                              + json.dumps(str(vendor)) + "\n", encoding="utf-8")
            env = dict(os.environ, CARGO_HOME=str(config.parent), CARGO_TARGET_DIR=str(work / "target"),
                       CARGO_INCREMENTAL="0", CARGO_PROFILE_DEV_DEBUG="0",
                       RUSTFLAGS=f"--remap-path-prefix={checkout}=/wg-agent --remap-path-prefix={vendor}=/vendor")
            subprocess.run(["cargo", "build", "--offline", "--locked", "--bin", "wotb-agent"], cwd=checkout, env=env, check=True)
            binary = work / "target/debug/wotb-agent"
            sha = sha_file(binary)
            if sha != LOCK["runtime"]["agent_binary"]["sha256"]:
                raise ContractError(12, "PREPARED_BINARY_MISMATCH", sha, expected=LOCK["runtime"]["agent_binary"]["sha256"])
            meta = {"commit": AGENT_COMMIT, "rust": LOCK["runtime"]["rust_toolchain"],
                    "platform": "x86_64-unknown-linux-gnu", "sha256": sha, "cargoLockSha256": LOCK["runtime"]["cargo_lock_sha256"]}
            args.out.parent.mkdir(parents=True, exist_ok=True)
            if args.out.exists():
                if binary_identity(args.out / "wotb-agent") != meta:
                    raise ContractError(14, "PREPARED_TOOL_CONFLICT", args.out)
            else:
                with tempfile.TemporaryDirectory(dir=args.out.parent) as staging:
                    dest = Path(staging) / "tools"
                    dest.mkdir()
                    shutil.copy2(binary, dest / "wotb-agent")
                    write_json(dest / "build.json", meta)
                    dest.rename(args.out)
            return sha
        finally:
            shutil.rmtree(work)


def build(args, work, run_dir):
    from wg_candidate_pack import compose, refresh_manifest, verify_configs, runtime_diff
    from wg_asset_source import (ContractError, bind_steam_inventory, exclusions_for, input_identity,
                                 measure_tree, source_records)
    repo = Path(__file__).resolve().parents[1]
    cfg, sample = args.spec, args.sample
    if args.mode == "candidate" and sample["lock_state"] != "locked":
        raise ContractError(10, "SAMPLE_NOT_LOCKED", "样包尚未审核锁定", path=args.sample_lock)
    if sample["selection"] != cfg["selection"]:
        raise ContractError(10, "SAMPLE_SELECTION_MISMATCH", "source 与 sample lock 的选择不一致")
    if not args.game_data.is_dir():
        raise ContractError(10, "SAMPLE_UNAVAILABLE", "缺完整已解包 Data 目录", path=args.game_data)
    if args.mode != "lock-source" and not args.baseline.is_dir():
        raise ContractError(10, "BASELINE_UNAVAILABLE", "缺固定资源基线", path=args.baseline)
    data, baseline, upstream = args.game_data.resolve(), args.baseline.resolve(), args.tool_root.resolve()
    write_json(run_dir / "source.json", cfg)
    args.stage = "tool_preflight"
    verify_python_runtime()
    wrapper = generator_identity(repo)
    if wrapper["dirty"] and not args.development:
        raise ContractError(12, "UNIDENTIFIED_WRAPPER", "需要已提交的编排器或显式开发演练")
    agent = work / "agent"
    pin_tools(upstream, agent)
    binary = safe_path(upstream, LOCK["runtime"]["agent_binary"]["path"])
    pin = binary_identity(binary)
    if pin["sha256"] != LOCK["runtime"]["agent_binary"]["sha256"]:
        raise ContractError(12, "BINARY_IDENTITY_MISMATCH", pin["sha256"], path=binary)
    from wg_asset_contract import check
    check(repo, LOCK)
    args.stage = "source_preflight"
    records = source_records(cfg, args.source.resolve().parent)
    inputs = measure_tree(data)
    input_sha = digest(json_bytes(inputs))
    write_json(run_dir / "inputs.manifest.json", inputs)
    if cfg["channel"] == "steam-international-windows":
        bind_steam_inventory(records["steam-depot-files"], data, inputs)
    refresh = cfg.get("visualRefresh", {})
    from wg_policy import apply_rules, approval, gate
    automatic = args.mode == "lock-source" or "approval" in sample or "wgc-acquisition" in records
    if automatic:
        apply_rules(cfg)
    excluded = exclusions_for(cfg, LOCK)
    args.stage = "input_format"
    identity, version_file, all_vehicles, geometry, roster = snapshot(data, records, work / "Data", cfg, excluded, refresh)
    bridge = {k: v for k, v in all_vehicles.items() if k not in excluded}
    target_roster = [v for v in roster if str(v["tankId"]) in bridge]
    exclusion_rows = sorted(excluded.values(), key=lambda v: v["tankId"])
    source_id = input_identity(cfg, cfg["selection"], input_sha, version_file, roster, target_roster, exclusion_rows)
    source_sha = digest(json_bytes(source_id))
    observed = {"identity": source_id, "identity_sha256": source_sha, "source_files": len(inputs["files"]),
                "source_records": [{"kind": row["kind"], "sha256": row["sha256"]} for row in cfg["source_records"]]}
    write_json(run_dir / "observed-input.json", observed)
    proposed = {**sample, "lock_state": "unverified", "identity": source_id, "identity_sha256": source_sha,
                "source_proof": {"records": observed["source_records"]}, "blockers": ["SOURCE_REVIEW_PENDING"],
                "validation": {"state": "not_run", "tool_identity_sha256": None, "report_sha256": None}}
    write_json(run_dir / "sample.lock.proposed.json", proposed)
    if cfg["channel"] == "steam-international-windows" and len(target_roster) != 742:
        raise ContractError(13, "STEAM_REFERENCE_ROSTER_MISMATCH", len(target_roster), expected=742,
                            source_ref="source-roster/target-roster")
    if args.mode == "candidate" and (sample["identity"] != source_id or sample["identity_sha256"] != source_sha
            or sample["source_proof"] != proposed["source_proof"] or sample["blockers"]):
        raise ContractError(10, "SAMPLE_IDENTITY_MISMATCH", source_sha, expected=sample["identity_sha256"], path=args.sample_lock)
    from wg_asset_source import freeze_supplements
    overlays = freeze_supplements(cfg, args.source.resolve().parent, work)
    if automatic:
        proof = approval(cfg, args.source.resolve().parent, source_id)
        if args.mode == "lock-source":
            write_json(run_dir / "sample.lock.json", {**proposed, "lock_state": "locked",
                       "approval": proof, "blockers": []})
            return None
        gate(sample.get("approval") == proof, "lock proof")
    audit = run_dir / "stages"
    audit.mkdir()
    def run(label, executable, *params):
        command = [str(executable), *map(str, params)]
        if str(executable).endswith(".py"):
            command[:0] = [sys.executable, "-I", "-X", "utf8"]
        command_log = audit / (label + ".json")
        write_json(command_log, {"command": command, "cwd": str(work), "state": "running"})
        with (run_dir / "stdout.log").open("ab") as output, (run_dir / "stderr.log").open("ab") as errors:
            output.write(("\n[" + label + "]\n").encode())
            output.flush()
            rc = subprocess.run(command, cwd=work, stdout=output, stderr=errors).returncode
        write_json(command_log, {"command": command, "cwd": str(work), "exit_code": rc})
        if rc:
            raise ContractError(12, "UPSTREAM_COMMAND_FAILED", rc, path=label, source_ref=str(command_log))
    nations = sorted({r["nation"] for r in bridge.values()})
    stage = work / "candidate"
    pack, evidence = stage / "pack", stage / "evidence"
    evidence.mkdir(parents=True)
    args.stage = "baseline_validation"
    base, prior = read_baseline(baseline, cfg["baseline"]["manifestSha256"], nations)
    version = json.loads((baseline / "version.json").read_bytes())
    base["contentDigest"] = version["content_digest"]
    if base != cfg["baseline"]:
        raise ValueError("资源基线 dataset/release/内容身份与 source.json 不符")
    import asset_release
    for row in asset_release.load_manifest(baseline)["files"]:
        safe_path(baseline, row["path"])
    asset_release.verify_dataset(baseline, full=True)
    comparison = base
    if args.comparison:
        comparison, prior = read_baseline(args.comparison.resolve(), cfg["comparison"]["manifestSha256"], nations)
        if comparison != cfg["comparison"]:
            raise ValueError("差异基线身份不符")
    elif "comparison" in cfg:
        raise ValueError("声明了独立差异基线，请提供 --comparison")
    write_json(stage / "inputs.manifest.json", inputs)
    write_json(evidence / "source-roster.json", roster)
    write_json(evidence / "target-roster.json", target_roster)
    write_json(evidence / "exclusions.json", exclusion_rows)
    icons = repo / "common/research/icons"
    recipe = {"schema": 1, "profile": LOCK["profile"], "source": identity, "source_identity": source_id,
              "inputsManifestSha256": sha_file(stage / "inputs.manifest.json"), "generator": wrapper,
              "tools": {"commit": AGENT_COMMIT, "binary": pin, "lockSha256": digest(json_bytes(LOCK))},
              "overlays": [], "supplements": overlays, "pb_supplement": {}, "baseline": base, "comparison": comparison,
              "exclusions": excluded, "distribution": cfg["distribution"], "visualRefresh": refresh,
              "approvedRemovals": cfg.get("approvedRemovals", {}),
              "iconsSha256": digest(json_bytes(inventory(icons)))}
    if automatic:
        recipe["approval"] = proof
        recipe["sampleSha256"] = digest(json_bytes(sample))
        write_json(evidence / "policy-lock.json", sample)
    recipe_sha = digest(json_bytes(recipe))
    name = "wg-" + recipe_sha[:32]
    release_id = "wg-" + recipe_sha
    if recipe["iconsSha256"] != LOCK["icon_inventory_sha256"]:
        raise ContractError(12, "ICON_INVENTORY_MISMATCH", "应用图标与工具锁不符")
    write_json(run_dir / "recipe.json", recipe)
    args.stage = "extract_and_validate"
    removals = cfg.get("approvedRemovals", {})
    if not isinstance(removals, dict) or any(not k.isdecimal() or not isinstance(v, str) or not v.strip() for k, v in removals.items()):
        raise ContractError(2, "INVALID_REMOVAL_DISPOSITION", "需要逐个车辆 ID 和审核理由")
    pb = compose(work, pack, baseline, bridge, all_vehicles, identity, geometry, refresh, set(removals) | excluded.keys(),
                 run, agent, binary, icons, evidence, run_dir)
    documents = {n: json.loads((pack / "research/modules" / f"{n}.json").read_bytes()) for n in nations}
    checked = audit_modules(work / "Data", bridge, documents, identity["gameVersion"])
    verify_configs(pack, bridge, documents, pb)
    from wg_field_coverage import write_coverage
    write_coverage(evidence / "field-coverage.json", work / "Data", bridge, documents, pack, pb, checked["m47"])
    report = compare(prior, documents, checked)
    report["runtime"] = runtime_diff(args.comparison or baseline, pack, bridge)
    ids = checked["m47"]["moduleIds"]
    pb_turret = next(t for t in pb["23105"]["turrets"] if t["module_id"] == ids["turrets"]["globalId"])
    gun = next(g for g in pb_turret["guns"] if g["module_id"] == ids["guns"]["globalId"])
    from wg_candidate_pack import load
    detail = load(pack / "tank/23105.json")
    config_index, config = next((i,c) for i,c in enumerate(detail["configs"])
                                if (c["turret_local"], c["gun_local"]) == (ids["turrets"]["localId"], ids["guns"]["localId"]))
    for shot, parsed in zip(checked["m47"]["shells"], gun["shells"], strict=True):
        shot["output"] = f"tank/23105.json#/configs/{config_index}/shells/{shot['slot']}"
        if parsed["id"] != shot["pbId"] or any(abs(parsed[k] - shot[k]) > 0.001
                for k in ("damage", "penetration", "penetration_far", "velocity")):
            raise ValueError(f"M47 源 XML 与 PB 弹药槽不符: {shot['stem']}")
    summary = load(pack / "data/tank_cache.json")["23105"]
    proof = {"build": identity, **checked["m47"], "baseline": report["m47"]["old"], "reload": gun["reload"],
             "pb": {"turretId": pb_turret["module_id"], "gunId": gun["module_id"], "shells": gun["shells"]},
             "detail": {k: config[k] for k in ("turret_local", "gun_local", "reload_time", "shell_global_ids")},
             "cache": {"hp": summary["hp"], "tier": summary["tier"], "name": summary["name"]},
             "consumer": {"selection": "stock", "skills": {}, "devices": [], "provisions": [], "consumables": [],
                          "camouflage": False, "receipt": "frontend/scripts/verify-wg-candidate.mjs"}}
    write_json(evidence / "m47-proof.json", proof)
    (evidence / "m47-proof.md").write_bytes((
        f"# M47 Chevalier · {identity['gameVersion']}\n\n" +
        "\n".join(f"- {k} · {v['stem']} · local {v['localId']} · global {v['globalId']}" for k,v in proof["moduleIds"].items()) +
        "\n\n" + "\n".join(f"- {k} · {v} kg" for k,v in proof["values"]["weightsKg"].items()) +
        f"\n\n总重 {proof['values']['weightKg'] / 1000:g} t。弹药槽和 XML/输出位置见 `m47-proof.json`。\n").encode())
    unresolved = {str(v["tankId"]) for v in report["removed"]} - set(cfg.get("approvedRemovals", {})) - excluded.keys()
    if unresolved:
        raise ValueError(f"基线消失车型缺少审核处置: {sorted(unresolved)}")
    write_json(evidence / "validation.json", checked)
    write_json(evidence / "diff.json", report)
    (evidence / "diff.md").write_bytes(markdown_report(identity, comparison, checked, report).encode())
    write_json(evidence / "protection.json", {"sourceRoster": all_vehicles, "excluded": excluded,
               "published": sorted(bridge, key=int), "baseline": base, "protected": report["protectedBaseline"]})
    write_json(pack / "provenance.json", {"recipe": recipe, "recipe_digest": recipe_sha,
               "reuseSha256": sha_file(evidence / "reuse.json"), "profile": LOCK["profile"]})
    # The resource baseline remains a read-only input throughout extraction and assembly.
    asset_release.verify_dataset(baseline, full=True)
    args.stage = "source_recheck"
    check(repo, LOCK)
    after_sha = digest(json_bytes(measure_tree(data)))
    if after_sha != input_sha:
        raise ContractError(10, "SOURCE_CHANGED_DURING_BUILD", after_sha, expected=input_sha)
    for row in cfg["source_records"]:
        if sha_file(records[row["kind"]]) != row["sha256"]:
            raise ContractError(10, "SOURCE_RECORD_CHANGED", row["kind"])
    source_proof = {"schema": "wg-input-source-proof-v1", "identity_sha256": source_sha,
                    "version_file": version_file, "before": input_sha, "after": after_sha,
                    "records": observed["source_records"], "roster": source_id["roster"],
                    "checks": {"selection": "pass", "file_identity": "pass", "roster": "pass",
                               "second_maintainer": "not_run"}}
    write_json(evidence / "input-source-proof.json", source_proof)
    write_json(run_dir / "input-source-proof.json", source_proof)
    args.stage = "pack_verification"
    refresh_manifest(run, agent, pack, wrapper["dirty"])
    if args.mode == "probe":
        write_json(run_dir / "validation.json", checked)
        return None
    run("stamp", agent / "tools/asset_release.py", "stamp", "--pack", pack, "--dataset-id", name, "--release", release_id)
    version = asset_release.verify_dataset(pack, full=True)
    seal_candidate(stage, recipe, version, checked)
    verify_candidate(stage)
    target = args.out / "candidates" / name
    target.parent.mkdir(parents=True, exist_ok=True)
    publish_private_directory(stage, target)
    return target
