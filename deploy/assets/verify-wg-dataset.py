"""Read back a single, immutable dataset through the configured asset origin."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
import re
import threading
import time
from urllib.parse import quote, urlsplit
from uuid import uuid4


def verify(base, dataset, release, manifest_sha):
    token = re.compile(r"[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?")
    if not token.fullmatch(dataset) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,79}", release):
        raise ValueError("无效 dataset/release")
    if not re.fullmatch("[a-f0-9]{64}", manifest_sha):
        raise ValueError("需要完整 manifest SHA-256")
    prefix = f"v/{dataset}/"
    origin = urlsplit(base)
    if origin.scheme not in ("http", "https") or not origin.hostname or origin.query or origin.username:
        raise ValueError("需要明确的 HTTP(S) 资产源地址")
    sessions = threading.local()
    def get(rel, fresh=False):
        path = origin.path.rstrip("/") + "/" + quote(rel, safe="/") + ("?verify=" + uuid4().hex if fresh else "")
        for attempt in range(3):
            if getattr(sessions, "connection", None) is None:
                connection = http.client.HTTPSConnection if origin.scheme == "https" else http.client.HTTPConnection
                sessions.connection = connection(origin.hostname, origin.port, timeout=20)
            try:
                sessions.connection.request("GET", path, headers={"Cache-Control": "no-cache", "Accept-Encoding": "identity"})
                response = sessions.connection.getresponse()
                blob = response.read()
                if response.status != 200:
                    raise ValueError(f"{rel}: HTTP {response.status}")
                return blob
            except (OSError, http.client.HTTPException):
                sessions.connection.close()
                sessions.connection = None
                if attempt == 2:
                    raise
    def read_identity():
        catalog = json.loads(get("versions.json", True))
        entry = next((v for v in catalog["datasets"] if v["id"] == dataset), None)
        version = json.loads(get(prefix + "version.json", True))
        if (not entry or entry["release"] != release or version["dataset_id"] != dataset
                or version["release"] != release or version["manifest_sha256"] != manifest_sha
                or entry["content_digest"] != version["content_digest"]):
            raise ValueError(f"catalog/version 与预期身份不符: {dataset}/{release}")
        raw = get(prefix + "manifest.json", True)
        if hashlib.sha256(raw).hexdigest() != manifest_sha:
            raise ValueError(f"{dataset}: 回读的 manifest 字节不匹配")
        return version["content_digest"], json.loads(raw)
    for attempt in range(3):
        try:
            content, manifest = read_identity()
            break
        except (OSError, ValueError):
            if attempt == 2:
                raise
            time.sleep(1 + attempt)
    rows = manifest["files"]
    critical = [r for r in rows if r["path"].startswith(("tank/", "game_data/", "research/", "data/",
                "glb/23105/", "suspension/23105.", "tread/23105.")) or r["path"] in ("index.json", "provenance.json")]
    for category in ("ui/", "map/", "map2d/", "cover/", "sound/", "tank_images/"):
        sample = next((r for r in rows if r["path"].startswith(category)), None)
        if sample:
            critical.append(sample)
    def check(row):
        path = row["path"]
        if any(p in ("", ".", "..") for p in path.split("/")) or "\\" in path:
            raise ValueError(f"无效 manifest 路径: {path}")
        blob = get(prefix + path)
        if len(blob) != row["bytes"] or hashlib.sha256(blob).hexdigest() != row["sha256"]:
            raise ValueError(f"{dataset}/{path}: 实际响应与 manifest 不符")
    with ThreadPoolExecutor(max_workers=6) as workers:
        list(workers.map(check, critical))
    final, _ = read_identity()
    if final != content:
        raise ValueError("回读期间候选身份改变")
    print(json.dumps({"dataset": dataset, "release": release, "manifestSha256": manifest_sha,
                      "contentDigest": content, "verifiedFiles": len(critical)}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base")
    parser.add_argument("--dataset", required=True)
    parser.add_argument("--expected-release", required=True)
    parser.add_argument("--expected-manifest-sha256", required=True)
    args = parser.parse_args()
    verify(args.base, args.dataset, args.expected_release, args.expected_manifest_sha256)
