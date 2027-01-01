"""Install and promote a verified candidate under the asset origin's existing publish lock (Linux)."""

import argparse
from contextlib import ExitStack
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "tools"))
from wg_asset_candidate import LOCK, sha_file, verify_candidate


def ensure(valid, message):
    if not valid:
        raise ValueError(message)


def write_state(path, data):
    tmp = path.with_suffix(".new")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)
    sync_directory(path.parent)


def sync_directory(directory):
    fd = os.open(directory, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def dataset_id(name):
    ensure(re.fullmatch(r"[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?", name), f"无效 dataset: {name}")
    return name


def identity(root, name):
    p = (root / "datasets" / dataset_id(name)).resolve(strict=True)
    ensure(p.parent == (root / "releases").resolve(), f"{name} 的 release 不在发布目录内")
    v = json.loads((p / "version.json").read_bytes())
    digest = sha_file(p / "manifest.json")
    ensure(v["release"] == p.name and v["manifest_sha256"] == digest, f"{name} 的本地身份冲突")
    direct = os.readlink(root / "datasets" / name)
    ensure((direct == "../releases/" + p.name and v["dataset_id"] == name)
           or direct == v["dataset_id"], f"{name} 的链接与版本声明不符")
    return {"dataset": v["dataset_id"], "release": p.name, "manifest": digest, "content": v["content_digest"]}


def default(root):
    target = os.readlink(root / "current")
    name = dataset_id(target.removeprefix("datasets/"))
    ensure(target == f"datasets/{name}", "current 不是标准 dataset 链接")
    return target, identity(root, name)


def previous_default(root, op, observed):
    prior = op["default"]
    link = op.get("oldCurrent")
    if link is None:
        # Old installs never wrote current. For old promotions, content alone
        # identifies the original link only if it had no possible aliases.
        if op["command"] == "install-candidate":
            ensure(observed[1] == prior, "rollback_conflict: 默认发布身份已改变")
            link = observed[0]
        else:
            ensure(prior["dataset"] not in op["links"].values(),
                   "rollback_conflict: 旧操作记录缺少原 current 链接，无法区分别名")
            link = "datasets/" + prior["dataset"]
    name = dataset_id(link.removeprefix("datasets/"))
    ensure(link == "datasets/" + name and name in op["links"] and identity(root, name) == prior,
           "rollback_conflict: 原默认链接或发布身份已改变")
    return link, prior


def links(root):
    return {p.name: os.readlink(p) for p in (root / "datasets").iterdir() if p.is_symlink()}


def check_public(origin, root, expected_default, protected):
    def read(path):
        url = origin.rstrip("/") + "/" + path + "?verify=" + uuid4().hex
        with urlopen(Request(url, headers={"Cache-Control": "no-cache"}), timeout=20) as response:
            ensure(response.geturl() == url, f"读回发生重定向: {path}")
            return response.read()
    ensure(default(root) == expected_default, "本地默认链接或发布身份发生变化")
    _, expected = expected_default
    ensure(json.loads(read("versions.json"))["default"] == expected["dataset"], "公网默认目录与预期不符")
    ensure(hashlib.sha256(read("manifest.json")).hexdigest() == expected["manifest"], "公网默认内容不符")
    version = json.loads(read(f"v/{expected['dataset']}/version.json"))
    ensure((version["release"], version["manifest_sha256"], version["content_digest"]) ==
           (expected["release"], expected["manifest"], expected["content"]), "默认版本身份不符")
    rows = json.loads((root / "current/manifest.json").read_bytes())["files"]
    for row in rows:
        if row["path"] in ("index.json", "tank/23105.json", "research/modules/france.json"):
            ensure(hashlib.sha256(read(row["path"])).hexdigest() == row["sha256"], "默认关键资源内容不符")
    for name, prior in protected.items():
        ensure(identity(root, name) == prior, f"受保护的 {name} 发生变化")
        v = json.loads(read(f"v/{name}/version.json"))
        ensure((v["release"], v["manifest_sha256"], v["content_digest"]) ==
               (prior["release"], prior["manifest"], prior["content"]), f"公开路径 {name} 内容身份变化")


def directory_id(path):
    s = path.lstat()
    return [s.st_dev, s.st_ino]


def reclaim_install(root, op, validate_release):
    """Under .publish.lock after rollback. Never collect a reused or legacy release."""
    if op["command"] != "install-candidate" or "stagedDirectory" not in op:
        return
    target = op["target"]
    name = op["newRelease"]
    ensure(re.fullmatch(r"wg-[0-9a-f]{64}", name) and name == target["release"]
           and re.fullmatch(r"[0-9a-f]{32}", op["operation"]), "rollback_conflict: release identity")
    installed = root / "releases" / name
    discard = root / (".wg-discard-" + op["operation"])
    # The directory inode survives rename. A private discard can be partially
    # removed after an interrupted cleanup, so never re-enter it by name alone.
    if not os.path.lexists(discard) and not os.path.lexists(installed):
        return
    path = discard if os.path.lexists(discard) else installed
    ensure(path.is_dir() and not path.is_symlink() and directory_id(path) == op["stagedDirectory"],
           "rollback_conflict: release replaced")
    ensure(name != op["default"]["release"] and all(v["release"] != name for v in op["protected"].values()),
           "rollback_conflict: protected release")
    pointers = [*root.iterdir(), *(root / "datasets").iterdir()]
    ensure(not any(p.is_symlink() and p.resolve().is_relative_to(path) for p in pointers),
           "rollback_conflict: release referenced")
    if path == installed:
        validate_release(target)
        version = json.loads((installed / "version.json").read_bytes())
        ensure(version["dataset_id"] == target["dataset"] and version["release"] == name
               and version["manifest_sha256"] == sha_file(installed / "manifest.json") == target["manifest"]
               and version["content_digest"] == target["content"], "rollback_conflict: release changed")
        installed.rename(discard)
        sync_directory(installed.parent)
        sync_directory(root)
    ensure(directory_id(discard) == op["stagedDirectory"], "rollback_conflict: discard replaced")
    shutil.rmtree(discard)
    sync_directory(root)


def execute(args, root, helper, lock):
    with ExitStack() as cleanup:
        return _execute(args, root, helper, lock, cleanup)


def _execute(args, root, helper, lock, cleanup):
    journal = root / ".wg-operation.json"
    receipts = root / ".wg-receipts"
    stage = None
    env = {**os.environ, "WOTB_ASSET_ROOT": str(root), "ASSET_RELEASE_TOOL": str(helper), "WG_LOCK_FD": str(lock)}
    def ds(*params):
        subprocess.run(["bash", str(HERE / "dataset.sh"), *params], env=env, pass_fds=(lock,), check=True)
    def release(*params):
        subprocess.run([sys.executable, str(helper), *map(str, params)], check=True)
    def validate_release(target):
        release("verify", "--pack", root / "releases" / target["release"], "--full")

    def restore(op):
        name = dataset_id(op["name"])
        before = op["links"]
        current_links = links(root)
        target_link = "../releases/" + op["target"]["release"]
        expected_links = {**before, name: target_link}
        staged = root / "datasets" / (name + ".new")
        interrupted_install = op["command"] == "install-candidate" and os.path.lexists(staged)
        if interrupted_install:
            ensure(staged.name not in before and current_links.pop(staged.name, None) == target_link
                   and current_links == before, "rollback_conflict: 安装临时链接或其他 dataset 已改变")
        ensure(current_links in (before, expected_links), "rollback_conflict: dataset/alias 已有其他更改")
        observed = default(root)
        prior = previous_default(root, op, observed)
        validate_release(op["default"])
        if observed != prior:
            ensure(op["command"] == "default" and observed == ("datasets/" + name, op["target"]),
                   "rollback_conflict: 默认链接或发布身份已有其他更改")
            ds("default", "--dataset", prior[0].removeprefix("datasets/"))
        if interrupted_install:
            staged.unlink()
            sync_directory(staged.parent)
        if name not in before and name in current_links:
            (root / "datasets" / name).unlink()
        ds("catalog")
        ds("verify")
        check_public(op["origin"], root, prior, op["protected"])
        ensure(links(root) == before, "指针恢复不完整")
        reclaim_install(root, op, validate_release)
        write_state(receipts / (op["operation"] + ".json"), {**op, "status": "recovered"})
        journal.unlink()
        sync_directory(root)
    if args.command == "recover-candidate":
        ensure(journal.is_file(), "没有待恢复的操作")
        receipts.mkdir(mode=0o700, exist_ok=True)
        op = json.loads(journal.read_bytes())
        ensure(args.operation == op["operation"], "恢复 operation ID 不匹配")
        completed = receipts / (op["operation"] + ".json")
        if completed.is_file():
            saved = json.loads(completed.read_bytes())
            ensure(saved["status"] in ("verified", "recovered") and saved == {**op, "status": saved["status"]},
                   "rollback_conflict: COMMIT_UNKNOWN")
        if completed.is_file() and saved["status"] == "verified":
            ensure(links(root) == {**op["links"], op["name"]: "../releases/" + op["target"]["release"]},
                   "rollback_conflict: aliases")
            validate_release(op["target"])
            expected = (previous_default(root, op, default(root)) if op["command"] == "install-candidate"
                        else ("datasets/" + op["name"], op["target"]))
            ensure(identity(root, op["name"]) == op["target"], "rollback_conflict: 已验证的目标身份改变")
            check_public(op["origin"], root, expected, op["protected"])
            if op["command"] == "install-candidate":
                write_state(receipts / (op["name"] + ".verified.json"), {"origin": op["origin"], "target": op["target"],
                           "operation": op["operation"]})
            journal.unlink()
            sync_directory(root)
            return
        restore(op)
        return
    ensure(not journal.exists(), f"存在未完成操作，见 {journal}")
    old_link, old = default(root)
    ensure(json.loads((root / "versions.json").read_bytes())["default"] == old["dataset"],
           "current 与目录公布的默认 dataset 不一致")
    before = links(root)
    protected = {name: identity(root, name) for name in before}
    if args.command == "install-candidate":
        candidate = args.candidate.resolve(strict=True)
        ensure(not candidate.is_relative_to(root), "候选必须来自发布树外的私有暂存目录")
        c = verify_candidate(candidate)
        if "approval" in c["recipe"] and not args.private_rehearsal:
            ensure(getattr(args, "guard", None), "自动候选必须通过受限发布入口")
        name = dataset_id(c["candidate_id"])
        ensure(not os.path.lexists(root / "datasets" / (name + ".new")), "安装临时链接路径已存在，请先核对现场")
        ensure(candidate.name == name and not any(p.name == "staging" for p in candidate.parents),
               "安装入口只接受按最终 candidate ID 命名的交付目录")
        if args.private_rehearsal or c["distribution"] != "approved" or c["recipe"]["generator"]["dirty"]:
            ensure(args.private_rehearsal and (root / ".private-rehearsal").is_file()
                   and urlsplit(args.origin).hostname in ("localhost", "127.0.0.1", "::1")
                   and root != Path("/srv/wotb-assets"), "候选仅允许在私有隔离源站验收")
        target = {"dataset": name, "release": c["release_id"], "manifest": c["pack"]["manifest_sha256"], "content": c["pack"]["content_digest"]}
        installed = root / "releases" / target["release"]
        if installed.exists() or installed.is_symlink():
            ensure(installed.is_dir() and not installed.is_symlink(), "已有 release 路径非法")
            release("verify", "--pack", installed, "--full")
            v = json.loads((installed / "version.json").read_bytes())
            ensure({k: val for k, val in v.items() if k != "stamped_at"} == c["pack"]["stable_version"], "同 ID release 内容冲突")
        else:
            staging = cleanup.enter_context(tempfile.TemporaryDirectory(dir=root, prefix=".wg-stage-"))
            stage = Path(staging) / name
            shutil.copytree(candidate / "pack", stage)
            release("verify", "--pack", stage, "--full")
            ensure(sha_file(stage / "manifest.json") == target["manifest"], "暂存副本哈希不符")
            stamped = json.loads((stage / "version.json").read_bytes())
            ensure({k: v for k, v in stamped.items() if k != "stamped_at"} == c["pack"]["stable_version"], "暂存版本身份不符")
        ensure(name not in before or identity(root, name) == target, "同 ID dataset 已绑定其他内容")
    else:
        name = dataset_id(args.dataset)
        target = identity(root, name)
        ensure(target["dataset"] == name and (target["release"], target["manifest"]) ==
               (args.expected_release, args.expected_manifest_sha256), "待切换 dataset 的身份已变化")
        ensure((old["dataset"], old["release"], old["manifest"]) == (args.expected_old_dataset,
               args.expected_old_release, args.expected_old_manifest_sha256), "预期旧默认身份已变化")
        if name.startswith("wg-"):
            proof = json.loads((receipts / (name + ".verified.json")).read_bytes())
            ensure(proof["target"] == target and proof["origin"] == args.origin, "缺少同一候选的公开读回凭据")
        release("verify", "--pack", root / "releases" / target["release"], "--full")
    op = {"operation": uuid4().hex, "command": args.command, "origin": args.origin,
          "name": name, "oldCurrent": old_link, "default": old, "target": target, "links": before,
          "oldCatalogSha256": sha_file(root / "versions.json"), "protected": protected, "status": "pending"}
    guard = getattr(args, "guard", None)
    if guard:
        op["automation"] = guard(old, target)
    # No release, link or receipt exists for a rejected installation. A crash
    # after the rename is covered by the same journal as the subsequent link.
    if stage is not None:
        op["newRelease"] = target["release"]
        op["stagedDirectory"] = directory_id(stage)
    receipts.mkdir(mode=0o700, exist_ok=True)
    write_state(journal, op)
    try:
        if args.command == "install-candidate":
            if stage is not None:
                ensure(not os.path.lexists(installed), "暂存后目标 release 已出现")
                stage.rename(installed)
                sync_directory(installed.parent)
            ds("link", "--dataset", name, "--release", target["release"])
        else:
            ds("default", "--dataset", name)
        subprocess.run(["bash", str(HERE / "verify.sh"), args.origin, "--dataset", name, "--expected-release",
                        target["release"], "--expected-manifest-sha256", target["manifest"]], env=env, check=True, timeout=900)
        expected = (old_link, old) if args.command == "install-candidate" else ("datasets/" + name, target)
        check_public(args.origin, root, expected, protected)
    except Exception:
        restore(op)
        raise
    commit(root, op)
    return op


def commit(root, op):
    # replace may already be durable even if the subsequent directory fsync failed.
    receipts = root / ".wg-receipts"
    try:
        write_state(receipts / (op["operation"] + ".json"), {**op, "status": "verified"})
    except OSError as exc:
        raise RuntimeError("COMMIT_UNKNOWN") from exc
    try:
        if op["command"] == "install-candidate":
            write_state(receipts / (op["name"] + ".verified.json"), {"origin": op["origin"],
                        "target": op["target"], "operation": op["operation"]})
        (root / ".wg-operation.json").unlink()
        sync_directory(root)
    except OSError as exc:
        raise RuntimeError("COMMITTED_CLEANUP_PENDING") from exc


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    install = commands.add_parser("install-candidate")
    install.add_argument("--candidate", required=True, type=Path)
    install.add_argument("--origin", required=True)
    install.add_argument("--private-rehearsal", action="store_true")
    switch = commands.add_parser("default")
    for arg in ("dataset", "origin", "expected-release", "expected-manifest-sha256", "expected-old-dataset",
                "expected-old-release", "expected-old-manifest-sha256"):
        switch.add_argument("--" + arg, required=True)
    commands.add_parser("recover-candidate").add_argument("--operation", required=True)
    args = parser.parse_args()
    root = Path(os.environ.get("WOTB_ASSET_ROOT", "/srv/wotb-assets")).resolve(strict=True)
    ensure(all(p.is_dir() and not p.is_symlink() for p in (root / "releases", root / "datasets")), "发布树目录非法")
    helper = Path(os.environ.get("ASSET_RELEASE_TOOL", root / "bin/asset_release.py"))
    ensure(sha_file(helper) == next(r["sha256"] for r in LOCK["files"] if r["path"] == "tools/asset_release.py"), "发布 helper 与工具锁不符")
    with (root / ".publish.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        execute(args, root, helper, lock.fileno())


if __name__ == "__main__":
    main()
