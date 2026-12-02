from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lab"))
from exercise import scan_git, scan_public_outputs


class LabSentinelTest(unittest.TestCase):
    def test_real_git_scan_rejects_matches_and_command_errors(self):
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            marker = secrets.token_urlsafe(32)
            subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
            (repo / "ops").mkdir()
            (repo / "ops/add-node").write_text(marker + "\n")
            with self.assertRaisesRegex(RuntimeError, "Git secret scan failed with exit"):
                scan_git(repo, [marker])  # An unborn HEAD is a command error.
            subprocess.run(["git", "add", "ops/add-node"], cwd=repo, check=True)
            subprocess.run(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@localhost",
                            "commit", "--no-gpg-sign", "-qm", "Fixture"], cwd=repo, check=True)
            scan_git(repo, [secrets.token_urlsafe(32)])
            with self.assertRaisesRegex(RuntimeError, r"HEAD:ops/add-node") as caught:
                scan_git(repo, [marker])
            self.assertNotIn(marker, str(caught.exception))

    def test_public_file_scan_detects_a_sentinel_across_chunk_boundary(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "public-cache"
            marker = secrets.token_urlsafe(32)
            path.write_bytes(b"x" * (1024 * 1024 - 5) + marker.encode())
            scan_public_outputs([path], [secrets.token_urlsafe(32)])
            with self.assertRaisesRegex(RuntimeError, "public-cache") as caught:
                scan_public_outputs([path], [marker])
            self.assertNotIn(marker, str(caught.exception))
