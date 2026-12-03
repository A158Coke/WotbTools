"""Exercise identity conflicts and negative outside-judge results without infrastructure."""
import io
import json
from urllib.error import HTTPError
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "roles/worker_verify/files"))
import control_plane as probe


class ControlPlaneTest(unittest.TestCase):
    node = "test-worker"
    core = "http://127.0.0.1:9120"
    loki = "http://127.0.0.1:3100"
    bridge = "d" * 64
    marker = "a64f7af3-afe0-4318-9780-a8588d71efdf"
    # The contract compares independently supplied SPKI bytes, with and without PEM wrapping.
    public = "cHVibGlj"

    def preflight(self, complete, local="", remote=None, **secrets):
        core_info = {"public_key": self.public}
        server = {"name": self.node, "config": {"enabled": True, "address": ""},
                  "info": {"public_key": remote, "attempted_public_key": ""}}
        if remote is None:
            server = probe.ServerAbsent()
        with patch.object(probe, "read_core", side_effect=[core_info, server]), patch.object(probe, "fetch", return_value=b"ready\n"):
            probe.preflight(self.node, self.core, self.loki, secrets, self.public,
                            json.dumps({"complete": complete, "public_key": local}))

    def test_fresh_and_completed_have_different_credential_requirements(self):
        with self.assertRaisesRegex(probe.ProbeError, "onboarding_key"):
            self.preflight(False)
        self.preflight(False, onboarding_key="unit-test")
        self.preflight(True, self.public, self.public)

    def test_conflicting_preexisting_server_or_missing_registered_key_fails(self):
        with self.assertRaisesRegex(probe.ProbeError, "must already own"):
            self.preflight(False, "", self.public, onboarding_key="unit-test")
        with self.assertRaisesRegex(probe.ProbeError, "lost the registered"):
            self.preflight(True, self.public)
        with self.assertRaisesRegex(probe.ProbeError, "must already own"):
            self.preflight(False, remote="", onboarding_key="unit-test")

    def test_only_the_pinned_cores_exact_absence_response_allows_new_enrollment(self):
        missing = f"Did not find any Server matching {self.node}"
        cases = [(500, missing, probe.ServerAbsent), (403, missing, probe.ProbeError),
                 (401, missing, probe.ProbeError), (404, "Not Found", probe.ProbeError),
                 (500, "User does not have required permissions", probe.ProbeError),
                 (500, "Did not find any Server matching another-worker", probe.ProbeError)]
        for status, message, expected in cases:
            body = io.BytesIO(json.dumps({"error": message, "trace": []}).encode())
            failure = HTTPError(self.core, status, "query failed", {}, body)
            with self.subTest(status=status, message=message), patch.object(probe.request, "build_opener") as opener:
                opener.return_value.open.side_effect = failure
                with self.assertRaises(probe.ProbeError) as caught:
                    probe.fetch(self.core, absent_server=self.node)
                self.assertIs(type(caught.exception), expected)

    def verify(self, bridge, line, node=None):
        heartbeat = json.dumps({"MESSAGE": self.marker, "__REALTIME_TIMESTAMP": "4000000"})
        streams = [{"stream": {"node": node or self.node, "job": "wotb-worker"}, "values": [["4000000000", line]]}]
        result = {"status": "success", "data": {"result": streams}}
        with patch.object(probe.time, "sleep"), patch.object(probe, "read_core", return_value={"Name": "bridge", "Id": bridge}) as core:
            with patch.object(probe, "fetch", return_value=json.dumps(result)):
                probe.verify(self.node, self.core, self.loki, {}, self.bridge, heartbeat)
        self.assertEqual(core.call_count, 3)
        self.assertEqual(core.call_args.args[2], "InspectNetwork")

    def test_live_worker_bridge_and_exact_canary_are_both_required(self):
        self.verify(self.bridge, self.marker)
        with self.assertRaisesRegex(probe.ProbeError, "another host"):
            self.verify("e" * 64, self.marker)
        with self.assertRaisesRegex(probe.ProbeError, "heartbeat"):
            self.verify(self.bridge, "stale-line")
        with self.assertRaisesRegex(probe.ProbeError, "heartbeat"):
            self.verify(self.bridge, self.marker, node="another-worker")


if __name__ == "__main__":
    unittest.main()
