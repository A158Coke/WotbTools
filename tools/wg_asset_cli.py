import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import shutil
import sys
from uuid import uuid4
import xml.etree.ElementTree as ET

from wg_asset_candidate import (LOCK, binary_identity, build, digest, json_bytes, pin_tools, prepare,
                                verify_candidate, write_json)
from wg_asset_source import ContractError, read_baseline, read_schema, safe_path


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ContractError(2, "INVALID_ARGUMENTS", message)


def parser():
    cli = Parser(description=__doc__)
    commands = cli.add_subparsers(dest="command", required=True)
    for name, options in (("build", ("game-data", "source", "sample-lock", "baseline")),
                          ("lock-source", ("game-data", "source")), ("verify", ("candidate",)),
                          ("audit-archive", ("candidate", "archived-grant")), ("diff", ("base", "target"))):
        cmd = commands.add_parser(name)
        for option in (*options, "tool-lock", "tool-root", "out"):
            cmd.add_argument("--" + option, type=Path, required=True)
        if name == "build":
            cmd.add_argument("--mode", choices=["probe", "candidate"], default="candidate")
            cmd.add_argument("--comparison", type=Path)
            cmd.add_argument("--development", action="store_true", help="私有开发演练，记录工作区摘要并禁止生产安装")
        elif name == "audit-archive":
            cmd.add_argument("--validated-at", required=True, type=datetime.fromisoformat)
        elif name == "lock-source":
            cmd.add_argument("--development", action="store_true")
            cmd.set_defaults(mode="lock-source", baseline=Path("."), comparison=None)
    prep = commands.add_parser("prepare", help="独立准备已固定的解析器二进制")
    prep.add_argument("--agent-repo", type=Path, required=True)
    prep.add_argument("--out", type=Path, required=True)
    prep.add_argument("--vendor", type=Path, help="prepare 可选用已下载的 Cargo vendor 目录离线编译")
    return cli


def validate_saved(candidate, scratch, tool_root, *, archive=None):
    receipt = verify_candidate(candidate, archive=archive)
    binary = safe_path(tool_root, LOCK["runtime"]["agent_binary"]["path"])
    if binary_identity(binary) != receipt["recipe"]["tools"]["binary"]:
        raise ContractError(12, "TOOL_IDENTITY_MISMATCH", "实际 Agent 二进制与候选不符", path=binary)
    pin_tools(tool_root, scratch / "agent")
    import asset_release
    from compare_vehicle_data import parse_models, parse_tanks
    from wg_candidate_pack import check_ids, ids, load, verify_configs
    pack = candidate / "pack"
    asset_release.verify_dataset(pack, full=True)
    roster = load(candidate / "evidence/target-roster.json")
    bridge = {str(r["tankId"]): {"nation": r["nation"], "stem": r["stem"]} for r in roster}
    modules = {p.stem: load(p) for p in (pack / "research/modules").glob("*.json")}
    pb = {str(r["tank_id"]): r for r in parse_tanks((pack / "data/tanks.pb").read_bytes())}
    expected = set(bridge)
    check_ids("tanks.pb", set(pb), expected)
    check_ids("models.pb", ids(parse_models((pack / "data/models.pb").read_bytes())), expected)
    for name in ("tank", "game_data"):
        check_ids(name, {p.stem for p in (pack / name).glob("*.json")}, expected)
    check_ids("tank_cache", set(load(pack / "data/tank_cache.json")), expected)
    verify_configs(pack, bridge, modules, pb)
    proof = load(candidate / "evidence/input-source-proof.json")
    source = receipt["recipe"]["source_identity"]
    if not proof["before"] == proof["after"] == source["input_manifest_sha256"]:
        raise ValueError("原始输入前后清单不一致")
    inputs = load(candidate / "inputs.manifest.json")
    source_paths = {entry["path"]: entry for entry in inputs["files"]}
    if (len(source_paths) != len(inputs["files"]) or inputs["schema"] != "wg-input-manifest-v1"
            or source_paths["version.txt.dvpl"]["sha256"] != source["version_file"]["raw_sha256"]
            or proof["version_file"] != source["version_file"] or proof["identity_sha256"] != receipt["source_identity_sha256"]):
        raise ValueError("保存的 WG 版本及输入证据与名册身份不符")
    coverage = load(candidate / "evidence/field-coverage.json")
    if coverage["schema"] != "wg-field-coverage-v1" or not coverage["entries"] or any(
            r["validationResult"] == "fail" or ("expected" in r and r["expected"] != r["actual"]) for r in coverage["entries"]):
        raise ValueError("字段覆盖账本有未闭合的值")
    for rel, fingerprints in coverage["sourceFiles"].items():
        if fingerprints["rawSha256"] != source_paths[rel]["sha256"]:
            raise ValueError(f"字段来源与冻结输入不符: {rel}")
    assets = {}
    for entry in coverage["entries"]:
        if entry["validationResult"] != "pass" or entry["jsonPointer"] is None:
            continue
        filename = entry["outputFile"]
        if filename == "data/tanks.pb":
            turret = next(t for t in pb[str(entry["tankId"])]["turrets"] if t["module_id"] >> 8 == entry["turretLocal"])
            gun = next(g for g in turret["guns"] if g["module_id"] >> 8 == entry["gunLocal"])
            actual = gun["shells"][entry["slot"]]["id"]
        else:
            if filename not in assets:
                assets[filename] = load(safe_path(candidate if filename.startswith("evidence/") else pack, filename))
            actual = assets[filename]
            for piece in entry["jsonPointer"].split("/")[1:]:
                key = piece.replace("~1", "/").replace("~0", "~")
                actual = actual[int(key)] if isinstance(actual, list) else actual[key]
        if actual != entry["actual"]:
            raise ValueError(f"字段账本与交付文件不符: {filename}#{entry['jsonPointer']}")
    return receipt


def diff(args, scratch, run):
    from wg_candidate_pack import load, runtime_diff
    from wg_vehicle_audit import compare, markdown_report
    if not (args.target / "candidate.json").is_file():
        raise ContractError(16, "UNSUPPORTED_COMPARISON", "target 需要完整已验证候选")
    receipt = validate_saved(args.target, scratch, args.tool_root)
    base = args.base
    prior_coverage = None
    if (base / "candidate.json").is_file():
        other = verify_candidate(base)
        if other["recipe"]["source_identity"]["channel"] != receipt["recipe"]["source_identity"]["channel"]:
            raise ContractError(16, "UNSUPPORTED_COMPARISON", "两个候选的源通道不同")
        prior_coverage = load(base / "evidence/field-coverage.json")
        base = base / "pack"
    elif not (base / "version.json").is_file():
        raise ContractError(16, "UNSUPPORTED_COMPARISON", "base 需要固定 release 或候选")
    import asset_release
    version = asset_release.verify_dataset(base, full=True)
    if base == args.base and version["manifest_sha256"] not in (
            receipt["baseline"]["manifestSha256"], receipt["recipe"]["comparison"]["manifestSha256"]):
        raise ContractError(16, "UNSUPPORTED_COMPARISON", "旧包未在目标的同通道基线中固定")
    pack = args.target / "pack"
    after = {p.stem: load(p) for p in (pack / "research/modules").glob("*.json")}
    identity, before = read_baseline(base, version["manifest_sha256"], sorted(after))
    checked = load(args.target / "evidence/validation.json")
    facts = compare(before, after, checked)
    facts["equal_value_source_changes"] = None
    if prior_coverage is not None:
        old_rows = {(r["outputFile"], r["jsonPointer"]): r for r in prior_coverage["entries"] if r["jsonPointer"]}
        changes = []
        for row in load(args.target / "evidence/field-coverage.json")["entries"]:
            key = (row["outputFile"], row["jsonPointer"])
            old = old_rows.get(key)
            if old and old.get("actual") == row.get("actual"):
                old_source = [old.get(k) for k in ("chosenSource", "sourcePath", "sourceXPath")]
                new_source = [row.get(k) for k in ("chosenSource", "sourcePath", "sourceXPath")]
                if old_source != new_source:
                    changes.append({"output": key, "value": row.get("actual"), "before": old_source, "after": new_source})
        facts["equal_value_source_changes"] = changes
    bridge = {str(v["tankId"]): v for v in load(args.target / "evidence/target-roster.json")}
    facts["runtime"] = runtime_diff(base, pack, bridge)
    facts.update(base={**identity, "content_digest": version["content_digest"]},
                 target={"release": receipt["release_id"], **{k: receipt["pack"][k] for k in ("manifest_sha256", "content_digest")}},
                 has_changes=version["content_digest"] != receipt["pack"]["content_digest"])
    write_json(run / "diff.json", facts)
    (run / "diff.md").write_bytes(markdown_report(receipt["recipe"]["source"], identity, checked, facts).encode())
    return facts["has_changes"]


def failure(error, stage):
    if isinstance(error, ContractError):
        return error.exit_code, error.entry
    if isinstance(error, KeyboardInterrupt):
        code = 130
    elif isinstance(error, FileNotFoundError):
        code = {"tool_preflight": 12, "input_format": 11, "source_preflight": 10,
                "baseline_validation": 13, "verify": 13}.get(stage, 15)
    elif isinstance(error, OSError):
        code = 15
    elif isinstance(error, ImportError) or stage == "tool_preflight":
        code = 12
    elif stage == "input_format":
        code = 11
    elif isinstance(error, (ValueError, RuntimeError, KeyError, TypeError, ET.ParseError, StopIteration)):
        code = 13
    else:
        code = 70
    names = {10: "SAMPLE_UNAVAILABLE", 11: "INPUT_FORMAT_INVALID", 12: "TOOL_FAILURE", 13: "VALIDATION_FAILED",
             15: "IO_FAILURE", 70: "INTERNAL_ERROR", 130: "INTERRUPTED"}
    return code, {"code": names[code], "path": str(getattr(error, "filename", "") or "") or None,
                  "expected": None, "actual": str(error), "source_ref": None}


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    argv = list(sys.argv[1:] if argv is None else argv)
    run = None
    args = None
    scratch = None
    prior_environment = {}
    start = datetime.now(timezone.utc).isoformat()
    result = {"schema": "wg-assets-result-v1", "command": argv[0] if argv else None, "mode": None,
              "state": "blocked", "stage": "arguments", "exit_code": 2, "result_path": None,
              "candidate": None, "publishable": False, "errors": []}
    try:
        args = parser().parse_args(argv)
        if args.command == "prepare":
            prepare(args)
            result.update(state="prepared", stage="tool_preparation", exit_code=0)
            return 0
        result["mode"] = getattr(args, "mode", None)
        args.stage = "source_preflight" if args.command in ("build", "lock-source") else "verify"
        args.out = args.out.resolve()
        roots = [getattr(args, key) for key in ("game_data", "baseline", "tool_root", "candidate", "base", "target", "comparison")
                 if getattr(args, key, None) and not (args.command == "lock-source" and key == "baseline")]
        roots.append(Path(__file__).resolve().parents[1])
        for path in roots:
            root = path.resolve()
            if root.is_relative_to(args.out) or args.out.is_relative_to(root):
                raise ContractError(2, "OVERLAPPING_ROOTS", root, path=args.out)
        if args.command == "build":
            inputs = [args.game_data.resolve(), args.baseline.resolve(), args.tool_root.resolve()]
            if any(a.is_relative_to(b) for i,a in enumerate(inputs) for j,b in enumerate(inputs) if i != j):
                raise ContractError(2, "OVERLAPPING_ROOTS", "Data、baseline 和 tool-root 必须独立")
        if any((p / "current").is_symlink() or (p / "release-log.jsonl").exists() for p in (args.out, *args.out.parents)):
            raise ContractError(2, "LIVE_OUTPUT_ROOT", args.out)
        run_id = uuid4().hex
        run = args.out / "runs" / run_id
        run.mkdir(parents=True)
        result["result_path"] = str(run / "result.json")
        (run / "stdout.log").touch()
        (run / "stderr.log").touch()
        supplied_lock = read_schema(args.tool_lock, "wg-assets-tools-v1")
        if supplied_lock != LOCK:
            raise ContractError(12, "TOOL_LOCK_MISMATCH", args.tool_lock)
        scratch = args.out / "staging" / run_id
        scratch.mkdir(parents=True)
        for key in ("LOCALAPPDATA", "APPDATA", "HOME", "USERPROFILE"):
            prior_environment[key] = os.environ.get(key)
            os.environ[key] = str(scratch / "isolated-profile")
        if args.command in ("build", "lock-source"):
            args.spec = read_schema(args.source, "wg-source-v1")
            if args.command == "lock-source":
                args.sample = {"schema": "wg-sample-lock-v1", "selection": args.spec["selection"],
                               "sample_id": "wg-wgc-win-" + args.spec["selection"]["wgc_build"]}
            else:
                args.sample = read_schema(args.sample_lock, "wg-sample-lock-v1")
            path = build(args, scratch, run)
            result.update(candidate=str(path) if path else None, state="validated" if path else "probe_completed",
                          publishable=bool(path and args.spec["distribution"] == "approved" and not args.development))
            if args.command == "lock-source":
                read_schema(run / "sample.lock.json", "wg-sample-lock-v1")
                result.update(state="locked", sample_lock=str(run / "sample.lock.json"))
        elif args.command in ("verify", "audit-archive"):
            audit = args.command == "audit-archive"
            archive = (args.archived_grant, args.validated_at) if audit else None
            receipt = validate_saved(args.candidate, scratch, args.tool_root, archive=archive)
            write_json(run / "verification.json", {"candidate_id": receipt["candidate_id"], "saved_input_evidence": "pass",
                       "payload_and_references": "pass", "original_wg_bytes": "not_run"})
            if audit:
                if "approval" not in receipt["recipe"] or receipt["distribution"] != "approved":
                    raise ContractError(13, "HISTORICAL_VERIFICATION_UNAVAILABLE", "missing automatic grant")
                result.update(state="audited", audit_mode="historical", current_promotion_eligible=False)
            else:
                result.update(candidate=str(args.candidate.resolve()), state="verified",
                              publishable=receipt["distribution"] == "approved" and not receipt["recipe"]["generator"]["dirty"])
        else:
            result.update(state="diff_completed", has_changes=diff(args, scratch, run))
        result.update(exit_code=0, stage="complete")
    except (Exception, KeyboardInterrupt) as error:
        stage = getattr(args, "stage", result["stage"])
        code, issue = failure(error, stage)
        result.update(stage=stage, exit_code=code, errors=[issue], publishable=False, candidate=None)
        print(json.dumps(issue, ensure_ascii=False), file=sys.stderr)
        if run is not None and run.exists():
            if getattr(args, "mode", None) == "probe" and not (run / "observed-input.json").exists():
                write_json(run / "observed-input.json", {"identity": None, "state": "not_run", "errors": [issue]})
                sample = getattr(args, "sample", None)
                if sample:
                    write_json(run / "sample.lock.proposed.json", {**sample, "lock_state": "unverified",
                               "identity": None, "identity_sha256": None, "blockers": [issue["code"]]})
            try:
                write_json(run / "failure.json", {"stage": stage, "errors": [issue], "remaining": "not_run"})
                with (run / "stderr.log").open("a", encoding="utf-8") as log:
                    print(json.dumps(issue, ensure_ascii=False), file=log)
            except OSError as audit_error:
                code, issue = failure(audit_error, "audit_io")
                result.update(exit_code=code, errors=[issue], result_path=None)
                print(json.dumps(issue, ensure_ascii=False), file=sys.stderr)
    finally:
        for key, value in prior_environment.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        try:
            if scratch is not None and scratch.is_dir():
                shutil.rmtree(scratch)
            if run is not None and run.is_dir():
                write_json(run / "run.json", {"command": argv, "started": start, "finished": datetime.now(timezone.utc).isoformat(),
                           "exit_code": result["exit_code"], "tool_identity_sha256": digest(json_bytes(LOCK))})
                write_json(run / "result.json", result)
        except OSError as error:
            code, issue = failure(error, "audit_io")
            result.update(state="blocked", exit_code=code, result_path=None, candidate=None, publishable=False, errors=[issue])
            print(json.dumps(issue, ensure_ascii=False), file=sys.stderr)
        print(json_bytes(result).decode().strip())
    return result["exit_code"]
