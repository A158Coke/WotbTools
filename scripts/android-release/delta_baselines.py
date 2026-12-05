"""Freeze Stage's bounded set of independently proven production APK identities."""
import hashlib
import json
from pathlib import Path
import re

from delta_artifact import BASE_URL, MAX_PATCHES, MIN_BASE_CODE, ReleaseIdentityError, SHA, integer

CATALOG_PATH = Path("contracts/android-delta-baselines.json")
COMMIT = re.compile(r"[0-9a-f]{40}")
EVIDENCE_FILE = re.compile(r"android-delta-evidence/[0-9]+[.]json")


def version_name(code):
    return f"{code // 1_000_000}.{code // 1000 % 1000}.{code % 1000}"


def raw_sha(raw):
    return hashlib.sha256(raw).hexdigest()


def identity(code, name, sha, size=None):
    if not integer(code) or name != version_name(code) or not SHA.fullmatch(str(sha)):
        raise ValueError("invalid baseline identity")
    if size is not None and not integer(size):
        raise ValueError("invalid baseline size")
    return {"versionCode": code, "versionName": name, "sha256": sha, "apkSizeBytes": size,
            "apkUrl": f"{BASE_URL}wotbtools-android-v{name}.apk"}


def archived_base(entry, root):
    base = identity(entry["versionCode"], entry["versionName"], entry["sha256"], entry["apkSizeBytes"])
    if base["apkSizeBytes"] is None or entry["tag"] != "android-v" + base["versionName"]:
        raise ValueError("invalid historical release identity")
    if not COMMIT.fullmatch(entry["sourceSha"]) or not SHA.fullmatch(entry["certSha256"]):
        raise ValueError("invalid historical source or signer")
    proof = entry["publish"]
    if not all(type(proof[key]) is int and proof[key] > 0 for key in ("runId", "jobId", "attempt")):
        raise ValueError("missing production publish run")
    expected_url = f"https://github.com/A158Coke/WotbTools/actions/runs/{proof['runId']}/job/{proof['jobId']}"
    if proof["url"] != expected_url or not EVIDENCE_FILE.fullmatch(proof["evidencePath"]):
        raise ValueError("invalid production evidence location")
    raw = (root / proof["evidencePath"]).read_bytes()
    if raw_sha(raw) != proof["evidenceSha256"]:
        raise ValueError("production evidence digest mismatch")
    summary = json.loads(raw)
    if (not isinstance(summary, dict) or summary.get("productionReadback") != "success"
            or summary.get("publishedApkVerifiedAt") != ["aliyun", "stable"]):
        raise ValueError("no successful production readback")
    fields = {key: base[key] for key in ("versionCode", "versionName", "sha256", "apkSizeBytes")}
    fields.update({key: entry[key] for key in ("sourceSha", "tag", "certSha256")})
    fields.update({key: proof[key] for key in ("runId", "jobId", "attempt", "productionReadbackAt")})
    if any(summary.get(key) != value for key, value in fields.items()):
        raise ValueError("production evidence identity mismatch")
    return {**base, **{key: entry[key] for key in ("sourceSha", "tag", "certSha256")}, "publish": proof}


def freeze(target_code, production, status, catalog_path=CATALOG_PATH):
    raw = catalog_path.read_bytes()
    catalog = json.loads(raw)
    if catalog.get("maxPatches") != MAX_PATCHES or catalog.get("schemaVersion") != 1:
        raise ValueError("invalid Android delta baseline policy")
    priority = catalog["priority"]
    if not integer(priority["versionCode"]) or not priority["reason"] or not priority["retireWhen"]:
        raise ValueError("invalid priority baseline policy")
    rejected = []
    historical = {}
    for entry in catalog["baselines"]:
        try:
            base = archived_base(entry, catalog_path.parent)
        except (KeyError, OSError, TypeError, ValueError):
            rejected.append({"versionCode": entry.get("versionCode"), "reason": "publish_evidence_unavailable"})
            continue
        code = base["versionCode"]
        if code in historical and base["sha256"] != historical[code]["sha256"]:
            raise ReleaseIdentityError(f"conflicting official SHA-256 for {code}")
        historical.setdefault(code, base)

    current = None
    snapshot_sha = None
    if status == "200":
        try:
            snapshot = production.read_bytes()
            snapshot_sha = raw_sha(snapshot)
            doc = json.loads(snapshot)
            current = identity(doc["latestVersionCode"], doc["latestVersionName"], doc["sha256"],
                               doc.get("apkSizeBytes"))
            if current["apkUrl"] != doc["apkUrl"]:
                raise ValueError("invalid production APK URL")
        except (KeyError, OSError, TypeError, ValueError):
            current = None
            rejected.append({"source": "production", "reason": "base_manifest_invalid"})
    elif status == "404":
        rejected.append({"source": "production", "reason": "no_base"})
    else:
        rejected.append({"source": "production", "reason": "production_snapshot_unavailable"})

    selected = []

    def add(base, source):
        code = base["versionCode"]
        if any(item["versionCode"] == code for item in selected):
            return
        if not MIN_BASE_CODE <= code < target_code:
            rejected.append({"versionCode": code, "source": source,
                             "reason": "base_too_old" if code < MIN_BASE_CODE else "base_not_older"})
        elif len(selected) == MAX_PATCHES:
            rejected.append({"versionCode": code, "source": source, "reason": "outside_window"})
        else:
            selected.append({**base, "source": source})

    if current:
        known = historical.get(current["versionCode"])
        if known:
            if known["sha256"] != current["sha256"] or current["apkSizeBytes"] not in (None, known["apkSizeBytes"]):
                raise ReleaseIdentityError(f"conflicting official identity for {current['versionCode']}")
            current = known
        add(current, "production")
    preferred = priority["versionCode"]
    if preferred in historical:
        add(historical[preferred], "priority")
    elif not any(item["versionCode"] == preferred for item in selected):
        rejected.append({"versionCode": preferred, "source": "priority", "reason": "publish_evidence_unavailable"})
    for code in sorted(historical, reverse=True):
        if code != preferred and (current is None or code != current["versionCode"]):
            add(historical[code], "history")
    return {"catalogSha256": raw_sha(raw), "productionSnapshotSha256": snapshot_sha,
            "priorityVersionCode": preferred, "historyReviewRequired": len(selected) < MAX_PATCHES or
            bool(current and current["versionCode"] > max(historical, default=0)),
            "selected": selected, "rejected": rejected}
