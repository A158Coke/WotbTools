"""Verify the selected production release against its immutable tag and staging record."""
import json
import os
import re
import subprocess
from urllib.request import urlopen


BASE = "https://wotbtools.com/download/android"

# Published version.json from https://github.com/A158Coke/WotbTools/actions/runs/44413172551/job/135186546820
ARCHIVE_5_6_1 = {
    "latestVersionName": "5.6.1", "latestVersionCode": 5006001,
    "apkUrl": f"{BASE}/wotbtools-android-v5.6.1.apk", "apkSizeBytes": 210230768,
    "sha256": "d72e4ef170701803d15361a29a161608256ea374b96ec4e548c8650d9c3f3cf8",
    "sourceSha": "b16d880928d571f38e7110728338d015fb857c7b",
}


def read_record(name):
    with urlopen(f"{BASE}/{name}", timeout=30) as response:
        return json.load(response)


def published_identity(version, target="current"):
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("Expected an explicit X.Y.Z version")
    name = f"wotbtools-android-v{version}.apk"
    if target == "current":
        manifest = read_record("version.json")
    elif target == "archive-5.6.1":
        manifest = ARCHIVE_5_6_1
    else:
        raise ValueError("Unknown repair target")
    if manifest["latestVersionName"] != version or manifest["apkUrl"] != f"{BASE}/{name}":
        raise ValueError("Requested version does not match the selected release")

    staging = read_record(f"wotbtools-android-v{version}.staging.json")
    tag = f"android-v{version}"
    source = subprocess.check_output(
        ["git", "rev-parse", "--verify", f"refs/tags/{tag}^{{commit}}"], text=True
    ).strip()
    sha = manifest["sha256"]
    size = manifest["apkSizeBytes"]
    if not re.fullmatch(r"[a-f0-9]{64}", sha) or type(size) is not int or size <= 0:
        raise ValueError("Invalid production APK digest or size")
    expected = {
        "apkName": name, "apkUrl": manifest["apkUrl"], "tag": tag, "sourceSha": source,
        "versionName": version, "versionCode": manifest["latestVersionCode"],
        "apkSizeBytes": size, "sha256": sha,
    }
    if source != manifest["sourceSha"] or any(staging[k] != v for k, v in expected.items()):
        raise ValueError("Production manifest, release tag and staging evidence disagree")
    return {"name": name, "sha": sha, "size": size}


if __name__ == "__main__":
    identity = published_identity(os.environ["REQUESTED_VERSION"], os.getenv("REPAIR_TARGET", "current"))
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        for key, value in identity.items():
            print(f"{key}={value}", file=output)
