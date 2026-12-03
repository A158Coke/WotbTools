"""Exercise the production runner against real, isolated Prometheus, Loki and Grafana."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from grafana_mcp import GrafanaMCP
from health_contract import DETECTORS, FIRING, version_query
from investigate import run_round, utc


class Trace:
    def __init__(self, bridge):
        self.bridge = bridge
        self.calls = []

    def instant(self, expr, at):
        self.calls.append(expr)
        return self.bridge.instant(expr, at)

    def logs(self, service, start, end):
        self.calls.append("ordinary_events")
        return self.bridge.logs(service, start, end)


def exercise():
    control = os.environ["WOTB_HEALTH_DRILL_CONTROL"]
    if urlsplit(control).hostname not in {"127.0.0.1", "localhost"}:
        raise ValueError("drill control must use a local fixture")
    with urlopen(control + "/identity", timeout=5) as response:
        identity = json.load(response)
    # Run the private scheduler's normal CLI once, including its state-file contract.
    with tempfile.TemporaryDirectory() as state_dir:
        command = [sys.executable, str(Path(__file__).with_name("investigate.py")), "--state-dir", state_dir]
        report = json.loads(subprocess.check_output(command, timeout=65))
        assert report["status"] == "no_alerts" and json.loads(Path(state_dir, "active.json").read_text()) == {}
    with GrafanaMCP() as bridge:
        trace = Trace(bridge)
        state = {}

        def until(status, timeout):
            nonlocal state
            stop = time.monotonic() + timeout
            while time.monotonic() < stop:
                trace.calls.clear()
                now = datetime.now(timezone.utc)
                report, state = run_round(trace, state, now, time.monotonic() + 60)
                if report["status"] == "monitor_unavailable":
                    raise AssertionError("isolated bridge unavailable: " + report.get("reason", "unknown"))
                if report["status"] == status:
                    return report
                time.sleep(5)
            raise AssertionError("detector did not reach " + status)

        rule = DETECTORS["WotbAiQueuePressure", "ai-service"]
        followups = [expr for _, expr in rule.metrics]
        for cycle in (1, 2):
            until("no_alerts", 75)
            assert trace.calls == [FIRING]
            with urlopen(Request(control + "/busy", method="POST"), timeout=5):
                pass
            alert = until("firing", 380)
            result, = alert["investigations"]
            assert result["alert"]["alertname"] == "WotbAiQueuePressure", result["alert"]
            assert trace.calls == [FIRING, *followups, "ordinary_events", version_query("ai-service")]
            facts, = result["deployment"]
            assert facts["deployed_at"] == utc(identity["deployed_at"])
            assert all(facts[k] == identity[k] for k in ("runtime_instance", "revision", "digest", "source"))
            assert result["measurements"]["queue_depth"][0]["value"] == 2
            assert result["measurements"]["in_flight"][0]["value"] == 1
            codes = {event["error_code"] for event in result["ordinary_events"]}
            assert "SERVICE_UNAVAILABLE" in codes and "INTERNAL_ERROR" not in codes, codes
            assert not result["gaps"], result["gaps"]
            ongoing = until("firing", 15)
            assert ongoing["cooling_down"] == 1 and not ongoing["investigations"] and trace.calls == [FIRING]
            with urlopen(Request(control + "/idle", method="POST"), timeout=5):
                pass
            until("no_alerts", 75)
            assert trace.calls == [FIRING] and not state
            print(json.dumps({"cycle": cycle, "utc": alert["observed_at"], "idle_queries": 1,
                              "followup_queries": 4, "queue_depth": 2, "in_flight": 1,
                              "ordinary_sentinel": True, "restricted_sentinel": False,
                              "fixture_identity_match": True, "recovered": True}), flush=True)


if __name__ == "__main__":
    exercise()
