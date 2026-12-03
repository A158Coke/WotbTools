import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
from node_inventory import load_nodes, validate
from controller import decrypt, ssh_options


class NodeInventoryTest(unittest.TestCase):
    def setUp(self):
        self.node = json.loads((BASE / "inventory/worker-demo.json.example").read_text())

    def test_reviewed_profile(self):
        validate(self.node, self.node["name"], {"tx1", "tx2", "yecao"})

    def test_reject_unsafe_inputs(self):
        for changes in ({"name": "*"}, {"name": "tx2"}, {"name": "../worker"},
                        {"role": "all"}, {"user": "ubuntu -F x"}, {"port": True},
                        {"mtu": 0}, {"mtu": 65536}, {"core_url": "https://example.org:99999"}, {"host_key": self.node["peer_host_key"]},
                        {"management_cidr": "0.0.0.0/0"}, {"wg_address": "192.0.2.11/32"},
                        {"wg_address": "10.20.0.2/32"}, {"peer_endpoint": "10.20.0.2:1234"},
                        {"peer_public_key": self.node["wg_public_key"]}, {"core_url": "http://203.0.113.1"},
                        {"core_url": "https://user:secret@example.org"}, {"onboarding_key": "dummy"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                node = self.node | changes
                validate(node, node["name"], {"tx1", "tx2", "yecao"})

    def test_duplicate_and_cross_node_collision(self):
        other = copy.copy(self.node)
        other["name"] = "second"
        with tempfile.TemporaryDirectory() as directory:
            for node in (self.node, other):
                (Path(directory) / (node["name"] + ".json")).write_text(json.dumps(node))
            with self.assertRaisesRegex(ValueError, "duplicate"):
                load_nodes(directory, set())

    def test_no_unencrypted_enrollment(self):
        with tempfile.TemporaryDirectory() as directory:
            envelope = Path(directory) / "node.sops.json"
            envelope.write_text('{"wg_private_key":"dummy"}')
            with self.assertRaisesRegex(ValueError, "SOPS"):
                decrypt(envelope, envelope.with_suffix(".out"), self.node)

    def test_ssh_identity_and_new_session(self):
        args = ssh_options(Path("/dev/shm/pins"), "worker", Path("/keys/id"))
        for expected in ("StrictHostKeyChecking=yes", "ControlMaster=no", "ControlPath=none",
                         "BatchMode=yes", "HostKeyAlias=worker", "IdentitiesOnly=yes"):
            self.assertIn(expected, args)


if __name__ == "__main__":
    unittest.main()
