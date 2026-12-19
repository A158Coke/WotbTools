"""Shared read-only check for the locked WG consumers (stdlib only)."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

from wg_asset_source import ContractError, safe_path


def check(repo, lock):
    expected = lock["consumer_contract"]
    if not expected:
        raise ContractError(12, "CONSUMER_CONTRACT_CHANGED", "empty consumer contract")
    changes = {}
    for rel, sha in expected.items():
        try:
            actual = hashlib.sha256(safe_path(repo, rel).read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        except (OSError, ValueError):
            actual = "missing or invalid"
        if actual != sha:
            changes[rel] = {"expected": sha, "actual": actual}
    if changes:
        raise ContractError(12, "CONSUMER_CONTRACT_CHANGED", changes, path="tools/wg_assets.lock.json")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["check"])
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--lock", type=Path, required=True)
    args = parser.parse_args()
    try:
        check(args.repo, json.loads(args.lock.read_bytes()))
    except ContractError as error:
        print(json.dumps(error.entry), file=sys.stderr)
        sys.exit(error.exit_code)
