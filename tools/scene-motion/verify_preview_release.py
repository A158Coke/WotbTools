"""Rehearse adding an independent appearance preview to a frozen catalog.

Run with the producing Agent's tools on PYTHONPATH. All catalog operations
are in memory. No changes to production bindings or the release directory.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "deploy/assets/cloud"))
from web_bindings import catalog_bytes, digest, entries, project, require  # noqa: E402
from web_view import IDENTITY, PROBE_LIMIT, validate_manifest  # noqa: E402

NAMESPACES = ("attachments", "camouflage", "garage")


def read_stamp(folder):
    raw = (folder / "version.json").read_bytes()
    require(len(raw) <= PROBE_LIMIT, "version exceeds Web probe limit")
    return json.loads(raw)


def checked_manifest(folder, stamp):
    raw = (folder / "manifest.json").read_bytes()
    require(len(raw) <= PROBE_LIMIT, "manifest exceeds Web probe limit")
    return validate_manifest(stamp, raw), json.loads(raw)["data_version"]


def occupied_routes(rows, inventory):
    # The published catalog deliberately omits sibling aliases. A release
    # retained for rollback can also remain addressable after delisting.
    groups = {}
    for key in ("datasets", "aliases", "releases"):
        names = inventory.get(key)
        require(isinstance(names, list) and all(isinstance(n, str) and n and n == n.strip()
                                                 and "/" not in n and "\\" not in n for n in names),
                f"missing or invalid route list: {key}")
        groups[key] = set(names)
    require(set(rows) <= groups["datasets"] and {row["release"] for row in rows.values()} <= groups["releases"],
            "route inventory omits published entries")
    return set.union(*groups.values())


def simulate_catalog(original, previous, candidate, routes=None):
    rows = entries(original)
    default = rows[original["default"]]
    require(previous["dataset_id"] == default["id"] and previous["status"] == "active"
            and all(previous[key] == default[key] for key in IDENTITY), "rollback is not the active default")
    require(candidate["status"] == "active" and isinstance(candidate.get("variant"), str)
            and candidate["variant"].strip(), "expected a selectable preview")
    # Public versioned routes can address an immutable binary release by
    # name too. Neither identifier may shadow the other namespace.
    occupied = set(rows) | {row["release"] for row in rows.values()}
    original_digest = digest(catalog_bytes(original))
    evidence = "missing"
    if routes is not None:
        require(isinstance(routes, dict) and isinstance(routes.get("catalogSha256"), str),
                "invalid route inventory")
        if routes["catalogSha256"] == original_digest:
            occupied.update(occupied_routes(rows, routes))
            evidence = "checked"
    require(not occupied.intersection((candidate["id"], candidate["release"])), "release route already in use")
    proposed = project(original, candidate)
    updated = entries(proposed)
    added = updated.pop(candidate["id"])
    require(proposed["default"] == original["default"] and added == candidate and updated == rows,
            "preview changes an existing catalog entry or default")
    encoded = catalog_bytes(proposed)
    require(len(encoded) <= PROBE_LIMIT, "catalog exceeds Web probe limit")
    return {"default": original["default"], "entries": len(rows) + 1,
            "originalSha256": original_digest, "catalogSha256": digest(encoded), "routeEvidence": evidence}


def transition(previous, candidate, name, browser):
    script = ROOT / "frontend/scripts/verify-appearance-transition.mjs"
    command = ["node", str(script), str(previous), name, str(candidate / name)]
    if browser:
        command.append("--browser")
    result = subprocess.run(command, stdout=subprocess.PIPE)
    if result.returncode not in (0, 2):
        result.check_returncode()
    report = json.loads(result.stdout)
    expected = "review" if result.returncode == 2 else "verified"
    require(report["status"] == expected, f"{name}: invalid verifier result")
    return report


def bind_report(report, name, previous, old_files, build, files):
    change = report["transition"]
    require(change["namespace"] == name and change["release"] == previous["release"]
            and change["manifest"] == previous["manifest_sha256"]
            and change["rollback"]["index"] == old_files[name + "/index.json"]["sha256"],
            f"{name}: unexpected rollback evidence")
    candidate = change["candidate"]
    require(candidate["client"] == build
            and candidate["index"] == files[name + "/index.json"]["sha256"]
            and candidate["inventory"] == files[name + "/inventory.json"]["sha256"],
            f"{name}: unexpected candidate evidence")
    return report


def inspect_presets(candidate, files):
    # A missing mount can be skipped even when the state selector is not
    # partial. Preserve the exporter's reason without guessing if it is visible.
    missing, skipped = [], []
    models = [path for path in files if path.startswith("camouflage/models/") and path.endswith("/model.glb")]
    for model in sorted(models):
        path = model.removesuffix(".glb") + ".json"
        if path not in files:
            missing.append(model)
            continue
        payload = (candidate / path).read_bytes()
        require(digest(payload) == files[path]["sha256"], "changed preset evidence: " + path)
        record = json.loads(payload)
        for part in record["attachments"]:
            if "skipped" in part:
                skipped.append({"model": model, "partial": record["partial"], "slot": part["slot"],
                                "item": part["item"], "reason": part["skipped"]})
    return {"models": len(models), "missing": missing, "skipped": skipped}


def verify_preview(catalog, previous, candidate, snapshot, browser=False, additional_catalogs=(), routes=None):
    # Import the same release contract as the upstream builder. Its full
    # verification checks the bytes and inventory of every installed module.
    from asset_release import catalog_entry, verify_dataset

    previous_stamp = read_stamp(previous)
    old_files, _ = checked_manifest(previous, previous_stamp)
    stamp = verify_dataset(candidate, full=True)
    preview = catalog_entry(stamp)
    catalogs = (catalog, *additional_catalogs)
    if routes is None:
        routes = [None] * len(catalogs)
    require(isinstance(routes, list) and len(routes) == len(catalogs), "expected one route inventory per catalog")
    proposed = [simulate_catalog(doc, previous_stamp, preview, evidence)
                for doc, evidence in zip(catalogs, routes, strict=True)]
    files, version = checked_manifest(candidate, stamp)
    contract = stamp.get("asset_contract")
    require(contract is not None and contract == version.get("finalized", {}).get("schema"),
            "preview requires the finalized Agent contract")
    source = version.get("export_source", {})
    require(source.get("snapshot_sha256") == digest(snapshot.read_bytes()),
            "candidate does not match the full export snapshot")
    presets = inspect_presets(candidate, files)
    reports = {}
    for name in NAMESPACES:
        report = transition(previous, candidate, name, browser)
        reports[name] = bind_report(report, name, previous_stamp, old_files, version["client_build"], files)
    for root, expected in ((previous, previous_stamp), (candidate, stamp)):
        require(read_stamp(root) == expected
                and digest((root / "manifest.json").read_bytes()) == expected["manifest_sha256"],
                "release changed during verification")
    review = (presets["missing"] or presets["skipped"]
              or any(row["routeEvidence"] != "checked" for row in proposed)
              or any(r["status"] == "review" for r in reports.values()))
    return {
        "status": "review" if review else "verified", "presets": presets,
        "browser": browser, "catalogs": proposed, "preview": preview,
        "client": version["client_build"], "snapshot": source["snapshot_sha256"], "reports": reports,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalog", type=Path, help="Frozen versions.json")
    parser.add_argument("previous", type=Path, help="Default release or verified rollback mirror")
    parser.add_argument("candidate", type=Path, help="New, stamped full preview release")
    parser.add_argument("snapshot", type=Path, help="Client snapshot inventory used by the full export")
    parser.add_argument("--also-catalog", type=Path, action="append", default=[],
                        help="Also require an isolated addition to this catalog (repeatable)")
    parser.add_argument("--routes", type=Path, help="Frozen dataset, alias and release names in catalog order")
    parser.add_argument("--browser", action="store_true")
    args = parser.parse_args()
    report = verify_preview(json.loads(args.catalog.read_bytes()), args.previous.resolve(),
                            args.candidate.resolve(), args.snapshot, args.browser,
                            [json.loads(path.read_bytes()) for path in args.also_catalog],
                            json.loads(args.routes.read_bytes()) if args.routes else None)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 2 if report["status"] == "review" else 0


if __name__ == "__main__":
    raise SystemExit(main())
