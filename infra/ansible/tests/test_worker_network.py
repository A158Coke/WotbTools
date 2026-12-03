"""Route overlap is decided before installing target Python or packages."""

import runpy
import unittest
from pathlib import Path


ROUTE_CHECK = Path(__file__).resolve().parents[1] / "roles/worker_preflight/files/check_routes.py"
check_routes = runpy.run_path(str(ROUTE_CHECK))["check_routes"]


class WorkerRoutesTest(unittest.TestCase):
    def check(self, routes, management="192.0.2.0/24", ssh="192.0.2.5", peer="10.20.0.2"):
        check_routes(routes, management, ssh, "10.20.0.3/32", peer, "192.0.2.28")

    def test_own_overlay_and_default_route_reconcile(self):
        self.check([{"dev": "wg-worker", "dst": "10.20.0.2"}, {"dev": "eth0", "dst": "default"}])

    def test_reject_existing_subnet_and_docker_bridge(self):
        with self.assertRaisesRegex(ValueError, "eth1"):
            self.check([{"dev": "eth1", "dst": "10.20.0.0/24"}])
        with self.assertRaisesRegex(ValueError, "Docker"):
            self.check([], peer="172.17.0.2")

    def test_reject_ssh_overlap_before_nft_change(self):
        with self.assertRaisesRegex(ValueError, "outside"):
            self.check([], ssh="198.51.100.2")
        with self.assertRaisesRegex(ValueError, "overlay conflicts"):
            self.check([], peer="192.0.2.10")


if __name__ == "__main__":
    unittest.main()
