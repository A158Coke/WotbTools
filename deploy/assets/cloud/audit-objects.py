"""Audit the public cloud object tree against a frozen content-addressed index (read only)."""

import argparse
from hashlib import sha256
from http.client import HTTPSConnection
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import re
import sys
import time
from urllib.parse import urlencode

here = Path(__file__).resolve().parent
spec = spec_from_file_location("cloud_asset_gateway", here / "cloud-assets.py")
cloud = module_from_spec(spec)
spec.loader.exec_module(cloud)
HEADERS = {"User-Agent": "WotbTools-cloud-assets/1.0", "Accept": "application/json", "Accept-Encoding": "identity"}
PAIR = re.compile(r"[0-9a-f]{2}")


def listing(share, path, interval):
    """Return the dirents of a shared directory, or None when it does not exist."""
    for attempt in range(6):
        time.sleep(interval)
        connection = HTTPSConnection(cloud.HOST, timeout=30)
        try:
            connection.request(
                "GET", f"/api/v2.1/share-links/{share}/dirents/?" + urlencode({"path": path}), headers=HEADERS)
            with connection.getresponse() as response:
                if response.status == 404:
                    return None
                if response.status == 200:
                    return json.load(response)["dirent_list"]
                status = response.status
        except (OSError, cloud.HTTPException, ValueError, KeyError):
            status = None
        finally:
            connection.close()
        if attempt == 5:
            raise ValueError(f"directory listing {path} is unavailable (HTTP {status})")
        time.sleep(min(5 * 2**attempt, 60))


def normalize(dirents):
    """Reduce share dirents to (name, is a directory, size)."""
    return [(entry.get("folder_name") or entry.get("file_name"), bool(entry.get("is_dir")), entry.get("size"))
            for entry in dirents]


def survey(index, verified, read, container="/", tree="/objects"):
    """Compare the index with the object tree that `read(path)` lists as (name, is a directory, size).

    The container must hold nothing but the tree, the tree nothing but two-digit prefixes, and every
    prefix nothing but the index objects filed under it. `read` returns None for an absent folder.
    Sizes come from listings; content is not read.
    """
    expected = {}
    sizes = {}
    for entry in index["files"].values():
        expected.setdefault(entry["sha256"][:2], set()).add(entry["sha256"])
        sizes[entry["sha256"]] = entry["bytes"]
    only = tree.rsplit("/", 1)[-1] + "/"
    report = {
        "container": container, "tree": tree, "expected": len(sizes),
        "root": None, "object_root": [], "prefixes": {},
        "present": [], "missing": [], "unverified": [], "size_mismatch": [], "unexpected": [],
    }
    root = read(container)
    if root is not None:
        report["root"] = sorted(name + ("/" if folder else "") for name, folder, _ in root)
        if [name for name in report["root"] if name != only]:
            report["unexpected"].append({"path": container, "entries": [n for n in report["root"] if n != only]})
    objects = read(tree)
    present_prefixes = set()
    if objects is not None:
        for name, folder, _ in objects:
            if folder and PAIR.fullmatch(name):
                present_prefixes.add(name)
            else:
                report["object_root"].append(name)
        if report["object_root"]:
            report["unexpected"].append({"path": tree, "entries": report["object_root"]})
    for prefix in sorted(set(expected) | present_prefixes):
        entries = read(f"{tree}/{prefix}")
        names = set()
        if entries is not None:
            for name, folder, size in entries:
                if folder or not cloud.DIGEST.fullmatch(name):
                    report["unexpected"].append({"path": f"{tree}/{prefix}", "entry": name})
                    continue
                if name[:2] != prefix or name not in sizes:
                    report["unexpected"].append({"path": f"{tree}/{prefix}", "entry": name})
                    continue
                names.add(name)
                if size != sizes[name]:
                    report["size_mismatch"].append({
                        "path": f"{tree}/{prefix}/{name}", "expected": sizes[name], "cloud": size})
        report["prefixes"][prefix] = len(names)
        report["present"].extend(names)
        report["missing"].extend(expected.get(prefix, set()) - names)
        report["unverified"].extend(names - verified)
    for key in ("present", "missing", "unverified"):
        report[key] = sorted(report[key])
    for key in ("size_mismatch", "unexpected"):
        report[key].sort(key=lambda item: (item["path"], str(item.get("entry", item.get("entries")))))
    report["clean"] = not report["unexpected"] and report["root"] == [only]
    report["complete"] = report["clean"] and not report["missing"] and not report["unverified"] \
        and not report["size_mismatch"]
    return report


def audit(share, index, verified, interval):
    """Compare every directory of the public share with the index."""
    def read(path):
        entries = listing(share, path, interval)
        return None if entries is None else normalize(entries)
    return survey(index, verified, read)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index", required=True, type=Path)
    parser.add_argument("--share", required=True)
    parser.add_argument("--ledger", type=Path, help="receipts of objects already verified by public readback")
    parser.add_argument("--report", type=Path, help="write the full JSON result here")
    parser.add_argument("--require-complete", action="store_true")
    parser.add_argument("--interval", type=float, default=1.0, help="seconds between cloud requests")
    args = parser.parse_args()
    index = json.loads(args.index.read_bytes())
    if index["schema"] != 2 or not cloud.SHARE.fullmatch(args.share):
        raise SystemExit("Audit requires a content-addressed index and a share identifier")
    verified = set()
    if args.ledger:
        verified = {line for line in args.ledger.read_text(encoding="ascii").splitlines() if line}
        if verified - {entry["sha256"] for entry in index["files"].values()}:
            raise SystemExit("The ledger names objects outside the frozen index")
    try:
        report = audit(args.share, index, verified, args.interval)
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    if args.report:
        args.report.write_text(json.dumps(report, indent=1, sort_keys=True), encoding="utf-8")
    print(f"Audited {len(report['prefixes'])} cloud prefix directories in {report['tree']} against "
          f"{report['expected']} index objects")
    print(f"present={len(report['present'])} missing={len(report['missing'])} unverified={len(report['unverified'])} "
          f"size_mismatch={len(report['size_mismatch'])} unexpected={len(report['unexpected'])}")
    print(f"cloud tree root={report['root']} object root entries={len(report['object_root'])}")
    for key in ("size_mismatch", "unexpected"):
        for item in report[key][:20]:
            print(f"{key}: {item}")
    if not report["clean"]:
        return "The cloud tree holds entries outside the frozen index"
    if args.require_complete and not report["complete"]:
        return "The cloud tree is not a complete, verified copy of the frozen index"
    return None


if __name__ == "__main__":
    raise SystemExit(main() or 0)
