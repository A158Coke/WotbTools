"""Check every tracked inventory entry, SOPS ciphertext and private key markers."""
from pathlib import Path
import re
import subprocess
import sys

BASE = Path(__file__).resolve().parents[1]
ROOT = BASE.parents[1]
sys.path.insert(0, str(BASE))
from node_inventory import encrypted_envelope, load_nodes, require, reserved_names

directory = BASE / "inventory"
nodes = load_nodes(directory, reserved_names(ROOT))
for path in directory.iterdir():
    if path.name.endswith(".sops.json"):
        require(path.name.removesuffix(".sops.json") in nodes, f"{path.name}: missing node profile")
        encrypted_envelope(path)
    else:
        require(path.suffix == ".json" or path.name == "worker-demo.json.example",
                f"unexpected inventory material: {path.name}")
markers = re.compile(rb"-----BEGIN [A-Z ]*PRIVATE KEY-----|AGE-SECRET-KEY-1[A-Z0-9]+")
names = subprocess.check_output(["git", "ls-files", "-z", "--", "ops/add-node", "infra/ansible"], cwd=ROOT)
for relative in names.decode().split("\0"):
    if relative:
        require(not markers.search((ROOT / relative).read_bytes()), f"private key material in {relative}")
print(f"validated {len(nodes)} registered worker(s) and tracked bootstrap files")
