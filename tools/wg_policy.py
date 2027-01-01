"""The reviewed roster hashes cover each ID, nation, local ID, stem, tags and source_ref."""
from datetime import datetime, timezone
import json
from pathlib import Path
import re

from wg_asset_candidate import LOCK, digest, json_bytes
from wg_asset_source import CHANNEL, COMPONENTS, ContractError, source_records

POLICY = Path(__file__).with_name("wg-assets") / "automation-policy.json"
LANGUAGES = {"en", "ru", "zh-Hans"}


def fingerprint(value):
    return digest(json_bytes(value))


def gate(ok, reason):
    if not ok:
        raise ContractError(13, "POLICY_REVIEW_REQUIRED", reason)


def policy():
    p = json.loads(POLICY.read_bytes())
    gate(p["schema"] == "wg-auto-source-policy-v1" and tuple(p["components"]) == COMPONENTS, "policy")
    rows = LOCK["exclusions"][p["exclusionsKey"]]
    gate(fingerprint(sorted(rows, key=lambda x: x["tankId"])) == p["roster"]["exclusions_sha256"], "exclusions")
    return {**p, "exclusions": rows}


def authorize(path, build):
    """Resolve a trusted, independently provisioned grant. Do not read it from the upload."""
    return _grant_at(path, build, datetime.now(timezone.utc))


def _grant_at(path, build, instant):
    raw = path.read_bytes()
    record = json.loads(raw)
    gate(record["schema"] == "wg-distribution-v1" and record["status"] == "approved"
         and record["channel"] == CHANNEL and record["platform"] == "windows"
         and record["issuer"].strip() and record["reference"].strip()
         and re.fullmatch(r"[a-zA-Z0-9._-]{1,80}", record["id"])
         and record["scope"] == "public-wgc-vehicle-pack-including-baseline"
         and set(record["localizations"]) == LANGUAGES and record["policy"] == fingerprint(policy())
         and datetime.fromisoformat(record["valid_from"]) <= instant < datetime.fromisoformat(record["valid_until"]),
         "distribution authorization")
    def version(value):
        gate(re.fullmatch(r"\d+\.\d+\.\d+\.\d+", value), "build")
        return tuple(map(int, value.split(".")))
    gate(version(record["first"]) <= version(build) <= version(record["last"]), "authorization range")
    return {"id": record["id"], "sha256": digest(raw)}


def apply_rules(cfg):
    p = policy()
    gate(all(cfg[k] == p[k] for k in ("channel", "platform", "profile"))
         and cfg.get("approvedRemovals", {}) == p["approvedRemovals"]
         and cfg.get("visualRefresh", {}) == p["visualRefresh"]
         and cfg.get("exclusions", p["exclusions"]) == p["exclusions"], "source rules")
    cfg["exclusions"] = p["exclusions"]


def approval(cfg, source_root, identity):
    p = policy()
    gate(identity["roster"] == p["roster"], "source or target roster changed")
    records = source_records(cfg, source_root)
    build = identity["source_locator"]["wgc_build"]
    acquisition = json.loads(records["wgc-acquisition"].read_bytes())
    supplements = {row["language"]: row["sha256"] for row in cfg["supplements"]}
    gate(set(supplements) == LANGUAGES and len(cfg["supplements"]) == 3 and
         acquisition["supplements"] == supplements and acquisition["channel"] == CHANNEL
         and acquisition["build"] == build and acquisition["input"] == identity["input_manifest_sha256"]
         and acquisition["schema"] == "wgc-acquisition-v1"
         and re.fullmatch("[0-9a-f]{64}", acquisition["manifest"]), "acquisition")
    grant = None
    required = {"wgc-acquisition"}
    if acquisition["method"] == "installed-private":
        required.add("wgc-game-info")
    else:
        gate(acquisition["method"] == "official-7z", "acquisition method")
    if cfg["distribution"] == "approved":
        required.add("distribution-authorization")
        gate(acquisition["method"] == "official-7z", "private installation")
        grant = authorize(records["distribution-authorization"], build)
    gate(set(records) == required, "unexpected source records")
    record_hashes = {row["kind"]: row["sha256"] for row in cfg["source_records"]}
    return {"kind": "policy", "policy": fingerprint(p), "identity": fingerprint(identity),
            "manifest": acquisition["manifest"], "records": record_hashes, "supplements": supplements,
            "distribution": cfg["distribution"], "grant": grant}


def verify_policy(recipe, records, trusted_grant=None, *, archive=None):
    p = policy()
    a = recipe["approval"]
    identity = recipe["source_identity"]
    gate(a["kind"] == "policy" and a["policy"] == fingerprint(p) and identity["roster"] == p["roster"]
         and a["identity"] == fingerprint(identity) and identity["channel"] == p["channel"]
         and identity["platform"] == p["platform"] and identity["profile"] == p["profile"]
         and recipe["source"]["wgcBuild"] == identity["source_locator"]["wgc_build"]
         and recipe["source"]["channel"] == CHANNEL and recipe["approvedRemovals"] == p["approvedRemovals"]
         and recipe["exclusions"] == {str(v["tankId"]): v for v in p["exclusions"]}
         and recipe["visualRefresh"] == p["visualRefresh"] and recipe["supplements"] == a["supplements"]
         and set(a["supplements"]) == LANGUAGES and a["distribution"] == recipe["distribution"]
         and len(a["records"]) == len(records) and "wgc-acquisition" in a["records"]
         and a["records"] == {r["kind"]: r["sha256"] for r in records}, "candidate policy")
    if recipe["distribution"] == "approved":
        acquisition = {"schema": "wgc-acquisition-v1", "method": "official-7z", "manifest": a["manifest"],
                       "input": identity["input_manifest_sha256"], "channel": CHANNEL,
                       "build": recipe["source"]["wgcBuild"], "supplements": recipe["supplements"]}
        gate(fingerprint(acquisition) == a["records"]["wgc-acquisition"], "acquisition digest")
        gate(a["grant"] and a["grant"]["sha256"] == a["records"]["distribution-authorization"], "grant identity")
        build = recipe["source"]["wgcBuild"]
        if archive is None:
            actual = authorize(trusted_grant or Path("/etc/wotb-wg/distribution.json"), build)
        else:
            gate(trusted_grant is None, "audit cannot authorize promotion")
            path, instant = archive
            gate(instant.tzinfo is not None and instant <= datetime.now(timezone.utc), "invalid archive timestamp")
            actual = _grant_at(path, build, instant)
        gate(actual == a["grant"], "distribution grant mismatch")
    else:
        gate(a["grant"] is None and trusted_grant is None and archive is None, "private candidate")


def validate_diff(report):
    approved = policy()["approvedRemovals"]
    gate(not report["added"] and all(str(r["tankId"]) in approved for r in report["removed"]),
         "unapproved roster change")
    for row in report["protectedBaseline"]:
        gate(row["inOfficialInput"] and str(row["tankId"]) not in report["changesByTank"], "protected vehicle")


def verify_isolation(op, receipt, old):
    expected = {"dataset": receipt["candidate_id"], "release": receipt["release_id"],
                "manifest": receipt["pack"]["manifest_sha256"], "content": receipt["pack"]["content_digest"]}
    gate(op["command"] == "install-candidate" and op["status"] == "verified"
         and re.fullmatch("[0-9a-f]{32}", op["operation"]) and op["default"] == old
         and op["target"] == expected, "isolated HTTP receipt mismatch")
