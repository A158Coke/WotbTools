#!/usr/bin/env python3
"""Fail-closed readiness check for the bundled version-diff page (Android 5.8.0+).

The check runs at Android stage preflight and again in publish readiness. Version
5.9.0 and later load /versions.json (validating every entry against the same
contract as the bundled page), resolve the page's first-open default pair with
the same ordering rule as useVersionDiffSelection, and re-check both selected
datasets' public stamps. Version 6.0.0+ verifies the static manifests used by the
on-device worker. The older 5.9+ frontend still expects the live summary.
Versions 5.8.x read the static /diffs tree and validate it as follows:

  - /diffs/index.json must be HTTP 200, schema 1 and contain at least one pair;
  - every pair's summary.json must be HTTP 200 with schema 1 and its own
    pair.from/to dataset+release must match the index (a stale summary fails);
  - both datasets referenced by a pair must serve /v/<dataset>/version.json whose
    `release` matches the pair metadata (a stale diff tree fails).

Usage: check_agent_diffs_ready.py <assetOrigin> <wotbVersion>
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
import urllib.error
import urllib.request
from functools import cmp_to_key

VERSION_DIFF_MIN = (5, 8, 0)
LIVE_COMPARE_MIN = (5, 9, 0)
CLIENT_COMPARE_MIN = (6, 0, 0)
TIMEOUT_SECONDS = 20


def version_tuple(raw: str) -> tuple[int, int, int]:
    parts = raw.split(".")
    if len(parts) < 2 or not all(part.isdigit() for part in parts[:3]):
        raise SystemExit(f"::error::invalid wotbVersion {raw!r}")
    nums = [int(part) for part in parts[:3]] + [0, 0, 0]
    return nums[0], nums[1], nums[2]


def fetch_bytes(url: str, label: str) -> bytes:
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            if response.status != 200:
                raise SystemExit(f"::error::{label} returned HTTP {response.status} ({url}).")
            return response.read()
    except urllib.error.HTTPError as error:
        raise SystemExit(f"::error::{label} returned HTTP {error.code} ({url}).") from error
    except (urllib.error.URLError, TimeoutError) as error:
        raise SystemExit(f"::error::{label} is unreachable ({url}): {error}.") from error


def decode_json(payload: bytes, url: str, label: str) -> dict:
    try:
        doc = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise SystemExit(f"::error::{label} is not valid JSON ({url}): {error}.") from error
    if not isinstance(doc, dict):
        raise SystemExit(f"::error::{label} is not a JSON object ({url}).")
    return doc


def fetch_json(url: str, label: str) -> dict:
    return decode_json(fetch_bytes(url, label), url, label)


def dataset_version_key(dataset: str) -> tuple[int, ...]:
    # frontend/src/utils/datasetOrder.ts datasetVersionKey
    match = re.fullmatch(r"(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?(?:_(\d+))?(?:-r(\d+))?", dataset)
    if not match:
        return ()
    return tuple(int(part) if part is not None else 0 for part in match.groups())


def compare_dataset_version_desc(left: dict, right: dict) -> int:
    # frontend compareDatasetVersionDesc：正值表示 left 比 right 旧。
    left_key, right_key = dataset_version_key(left["dataset"]), dataset_version_key(right["dataset"])
    for index in range(max(len(left_key), len(right_key))):
        diff = (right_key[index] if index < len(right_key) else 0) - (left_key[index] if index < len(left_key) else 0)
        if diff:
            return diff
    return -1 if left["dataset"] < right["dataset"] else left["dataset"] > right["dataset"]


def order_for_display(versions: dict[str, dict]) -> list[dict]:
    # frontend orderDatasetsForDisplay：版本递降，最新超测与最新正式版置顶。
    entries = sorted(versions.values(), key=cmp_to_key(compare_dataset_version_desc))
    heads = []
    for want_variant in (True, False):
        head = next((entry for entry in entries if bool(entry.get("variant")) == want_variant), None)
        if head is not None:
            heads.append(head)
    ordered: list[dict] = []
    picked: set[int] = set()
    for head in heads:
        if id(head) not in picked:
            picked.add(id(head))
            ordered.append(head)
    ordered.extend(entry for entry in entries if id(entry) not in picked)
    return ordered


def resolve_default_pair(versions: dict[str, dict], default_id: object) -> tuple[dict, dict] | None:
    # frontend useVersionDiffSelection.resolveComparisonVersions 首开（无 URL 参数）的默认配对：
    # target = 目录 default；baseline = 比 target 旧的非超测正式版里最新的，
    # 否则显示序里第一个非超测备选，否则第一个备选。
    available = order_for_display(versions)
    if len(available) < 2:
        return None
    target = next((entry for entry in available if entry["dataset"] == default_id), available[0])
    alternatives = [entry for entry in available if entry["dataset"] != target["dataset"]]
    older = sorted(
        (entry for entry in alternatives
         if not entry.get("variant") and compare_dataset_version_desc(entry, target) > 0),
        key=cmp_to_key(compare_dataset_version_desc),
    )
    baseline = older[0] if older else None
    if baseline is None:
        baseline = next((entry for entry in alternatives if not entry.get("variant")), None)
    if baseline is None:
        baseline = alternatives[0]
    return baseline, target


def check_catalog_compare(origin: str, *, client: bool) -> int:
    catalog = fetch_json(f"{origin}/versions.json", "version catalog")
    datasets = catalog.get("datasets")
    if catalog.get("schema") != 1 or not isinstance(datasets, list):
        raise SystemExit("::error::Live comparison needs a valid version catalog.")
    # 与前端 loadDataVersionCatalog/validDataset 同口径：任一条目缺 id/label/
    # content_digest/status 或 status 不在白名单内，页面会整体拒绝目录并报错，
    # 门禁放行一个打不开目录的源等于放行一次坏发布。revoked 条目不参与比较，
    # 但结构要求不变；release/manifest_sha256 只在非 revoked 条目上强制。
    versions = {}
    seen: set[str] = set()
    for entry in datasets:
        if not isinstance(entry, dict):
            raise SystemExit("::error::Invalid dataset identity for live comparison.")
        dataset, label, digest, status = (entry.get(key) for key in ("id", "label", "content_digest", "status"))
        if (not isinstance(dataset, str) or not re.fullmatch(r"[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?", dataset)
                or not isinstance(label, str) or not label
                or not isinstance(digest, str)
                or not isinstance(status, str) or status not in ("active", "deprecated", "revoked")
                or dataset in seen):
            raise SystemExit("::error::Invalid dataset identity for live comparison.")
        seen.add(dataset)
        if status == "revoked":
            continue
        release, sha = entry.get("release"), entry.get("manifest_sha256")
        if (not isinstance(release, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}", release)
                or not isinstance(sha, str) or not re.fullmatch(r"[a-f0-9]{64}", sha)):
            raise SystemExit("::error::Invalid dataset identity for live comparison.")
        versions[dataset] = {"dataset": dataset, "release": release, "manifestSha256": sha, "contentDigest": digest,
                             "variant": entry.get("variant")}
    # 门禁必须校验页面首开实际请求的默认配对，而不是目录里的任意一对；
    # 两者选择规则不一致时，门禁通过的源仍可能让首页 404。
    selection = resolve_default_pair(versions, catalog.get("default"))
    if selection is None:
        raise SystemExit("::error::Live comparison needs two different dataset releases.")
    baseline, target = selection
    if client:
        for expected in selection:
            check_client_inputs(origin, expected)
        print(f"agent client comparison readiness: OK ({origin})")
        return 0

    route = "/".join([baseline["dataset"], baseline["release"], target["dataset"], target["release"]])
    summary = fetch_json(f"{origin}/compare/v1/{route}/summary.json", "live comparison summary")
    pair = summary.get("pair")
    if summary.get("schema") != 1 or not isinstance(pair, dict) or not isinstance(summary.get("counts"), dict):
        raise SystemExit("::error::Live comparison returned an invalid summary.")
    for side, expected in (("from", baseline), ("to", target)):
        stamp = pair.get(side)
        if (not isinstance(stamp, dict)
                or any(stamp.get(key) != expected[key] for key in ("dataset", "release", "manifestSha256"))):
            raise SystemExit(f"::error::Live comparison {side} identity does not match the catalog.")
    # 客户端 checkReleases() 会对两侧公开 /v/<dataset>/version.json 回读版本身份，
    # release 或 manifest_sha256 与目录不一致即判 mismatch。摘要与目录一致但公开
    # 戳过期/缺失时这里放行，会让门禁与页面判定分叉（装甲校验报不一致），必须
    # 与 summary 一样 fail-closed。
    for side, expected in (("from", baseline), ("to", target)):
        stamp = fetch_json(
            f"{origin}/v/{expected['dataset']}/version.json",
            f"dataset {expected['dataset']} version.json",
        )
        if (stamp.get("dataset_id") != expected["dataset"]
                or stamp.get("release") != expected["release"]
                or stamp.get("manifest_sha256") != expected["manifestSha256"]):
            raise SystemExit(
                f"::error::Live comparison {side} dataset {expected['dataset']} public version stamp "
                "does not match the catalog (stale or foreign /v stamp)."
            )
    print(f"agent live comparison readiness: OK ({origin})")
    return 0


def check_client_inputs(origin: str, expected: dict) -> None:
    dataset = expected["dataset"]
    root = f"{origin}/v/{dataset}"
    stamp = fetch_json(f"{root}/version.json", f"dataset {dataset} version.json")
    if (stamp.get("schema") != 1 or stamp.get("dataset_id") != dataset
            or stamp.get("status") not in ("active", "deprecated")
            or stamp.get("release") != expected["release"]
            or stamp.get("manifest_sha256") != expected["manifestSha256"]
            or stamp.get("content_digest") != expected["contentDigest"]):
        raise SystemExit(f"::error::Dataset {dataset} public version stamp does not match the catalog.")
    url = f"{root}/manifest.json"
    raw = fetch_bytes(url, f"dataset {dataset} manifest.json")
    if hashlib.sha256(raw).hexdigest() != expected["manifestSha256"]:
        raise SystemExit(f"::error::Dataset {dataset} manifest sha256 does not match the catalog.")
    manifest = decode_json(raw, url, f"dataset {dataset} manifest.json")
    files = manifest.get("files")
    if manifest.get("version") != 1 or not isinstance(files, list):
        raise SystemExit(f"::error::Dataset {dataset} manifest schema is invalid.")
    by_path = {entry.get("path"): entry for entry in files
               if isinstance(entry, dict) and isinstance(entry.get("path"), str)}
    for path in ("index.json", "data/tank_cache.json"):
        entry = by_path.get(path)
        if not entry:
            raise SystemExit(f"::error::Dataset {dataset} manifest lacks comparison input {path}.")
        payload = fetch_bytes(f"{root}/{path}", f"dataset {dataset} comparison input {path}")
        if len(payload) != entry.get("bytes") or hashlib.sha256(payload).hexdigest() != entry.get("sha256"):
            raise SystemExit(f"::error::Dataset {dataset} comparison input {path} does not match its manifest.")


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        raise SystemExit("usage: check_agent_diffs_ready.py <assetOrigin> <wotbVersion>")
    origin = argv[1].rstrip("/")
    version = argv[2]
    if version_tuple(version) < VERSION_DIFF_MIN:
        print(f"agent /diffs gate: wotbVersion {version} predates the version-diff page; skip")
        return 0

    current = version_tuple(version)
    if current >= LIVE_COMPARE_MIN:
        return check_catalog_compare(origin, client=current >= CLIENT_COMPARE_MIN)
    index = fetch_json(f"{origin}/diffs/index.json", "agent /diffs/index.json")
    pairs = index.get("pairs")
    if index.get("schema") != 1 or not isinstance(pairs, list) or not pairs:
        raise SystemExit("::error::agent /diffs/index.json has an unsupported schema or no pairs.")
    print(f"agent /diffs index: {len(pairs)} pair(s)")

    versions: dict[str, str] = {}
    for pair in pairs:
        if not isinstance(pair, dict):
            raise SystemExit("::error::agent /diffs/index.json contains a malformed pair.")
        path = pair.get("path")
        if not isinstance(path, str) or not path:
            raise SystemExit("::error::agent /diffs/index.json contains a pair without a path.")
        summary = fetch_json(f"{origin}/diffs/{path}/summary.json", f"agent /diffs/{path}/summary.json")
        if summary.get("schema") != 1:
            raise SystemExit(f"::error::agent /diffs/{path}/summary.json has an unsupported schema.")
        # index 与 /v/version.json 的版本戳一致并不能证明 summary 属于这组数据；
        # summary 自带的 pair.from/to 才是该文件的版本身份（旧 summary 放在新路径下也必须拒绝）。
        summary_pair = summary.get("pair")
        if not isinstance(summary_pair, dict):
            raise SystemExit(
                f"::error::agent /diffs/{path}/summary.json is missing its pair identity."
            )
        for side in ("from", "to"):
            identity = pair.get(side)
            if not isinstance(identity, dict) or not isinstance(identity.get("dataset"), str):
                raise SystemExit(f"::error::agent /diffs pair {path} is missing its {side} dataset.")
            dataset = identity["dataset"]
            expected = identity.get("release")
            # pair 是 release 绑定的唯一声明：缺字段/空值/错类型都不能放行，否则旧 diff 可冒充新包。
            if not isinstance(expected, str) or not expected:
                raise SystemExit(
                    f"::error::agent /diffs pair {path} is missing a non-empty {side} release "
                    f"for dataset {dataset}."
                )
            stamped = summary_pair.get(side)
            if (
                not isinstance(stamped, dict)
                or stamped.get("dataset") != dataset
                or stamped.get("release") != expected
            ):
                raise SystemExit(
                    f"::error::agent /diffs/{path}/summary.json {side} identity does not match "
                    f"the index for dataset {dataset} (stale summary)."
                )
            if dataset not in versions:
                stamp = fetch_json(f"{origin}/v/{dataset}/version.json", f"dataset {dataset} version.json")
                actual = stamp.get("release")
                versions[dataset] = actual if isinstance(actual, str) else ""
            actual = versions[dataset]
            if actual != expected:
                raise SystemExit(
                    f"::error::agent /diffs pair {path} declares {dataset} release {expected} "
                    f"but the origin serves {actual or 'none'} (stale diff)."
                )
        print(f"agent /diffs pair OK: {path}")
    print(f"agent /diffs channel readiness: OK ({origin})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
