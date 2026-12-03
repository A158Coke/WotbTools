import os
from pathlib import Path
import subprocess
import sys
import unittest

BASE = Path(__file__).resolve().parents[1]


@unittest.skipUnless(os.name == "posix" and Path("/dev/shm").is_dir(), "requires Linux controller tmpfs")
class LeaseOutputTest(unittest.TestCase):
    def test_long_lived_ssh_does_not_change_playbook_output_pipe(self):
        # OpenSSH puts its error descriptor in nonblocking mode. A captured
        # transcript combines stdout/stderr, and ansible-core requires both to block.
        ssh = (
            "import os,sys; os.set_blocking(2,False); "
            "print('locked',flush=True); sys.stdin.read()"
        )
        probe = "import os,sys; sys.exit(0 if all(os.get_blocking(i) for i in (0,1,2)) else 1)"
        operator = """
import os, sys
from controller import host_lock, run_playbook
with host_lock([sys.executable, '-c', sys.argv[1]], True) as lease:
    sys.exit(run_playbook([sys.executable, '-c', sys.argv[2]], os.environ.copy(), lease))
"""
        result = subprocess.run([sys.executable, "-c", operator, ssh, probe],
                                cwd=BASE, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=15)
        self.assertEqual(result.returncode, 0, result.stdout)


if __name__ == "__main__":
    unittest.main()
