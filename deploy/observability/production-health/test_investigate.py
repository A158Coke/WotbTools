import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone

from health_contract import DETECTORS, FIRING, allowed_instant, version_query
from investigate import run_round, save_state, state_lock, version_facts


NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)


def sample(metric, value):
    return {"metric": metric, "value": [NOW.timestamp(), str(value)]}


def firing(name, service, severity="warning"):
    rule = DETECTORS[name, service]
    return sample(dict(alertstate="firing", owner="production-anomaly", alertname=name,
                       service=service, operation=rule.operation, signal=rule.signal,
                       severity=severity), 1)


def fact(instance="a" * 12, revision="b" * 40):
    return sample(dict(instance="internal-host:8080", runtime_instance=instance, revision=revision,
                       digest="sha256:" + "c" * 64, source="running_container"), NOW.timestamp() - 800)


class Bridge:
    def __init__(self):
        self.calls = []
        self.alerts = []
        self.fail = set()

    def instant(self, expr, at):
        self.calls.append(expr)
        assert allowed_instant(expr)
        if expr in self.fail:
            raise RuntimeError("private upstream error")
        if expr == FIRING:
            return self.alerts
        if expr.startswith("(wotb_deployment_timestamp_seconds"):
            return [fact()]
        return [sample({"instance": "internal-host:8080"}, 24)]

    def logs(self, service, start, end):
        self.calls.append("logs")
        if "logs" in self.fail:
            raise RuntimeError("private log content")
        return [{"event": "ai_review_error", "error_code": "AI_TIMEOUT", "count": 1,
                 "timestamp": end.isoformat()}]


class RoundTest(unittest.TestCase):
    def setUp(self):
        self.bridge = Bridge()
        self.state = {}

    def tick(self, minutes=0, *, seconds_left=60, window=15):
        self.bridge.calls.clear()
        at = NOW + timedelta(minutes=minutes)
        report, self.state = run_round(self.bridge, self.state, at, time.monotonic() + seconds_left, window)
        return report

    @unittest.skipUnless(os.name == "posix", "the DSH scheduler uses Linux flock")
    def test_private_state_and_overlapping_runs(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp) / "task"
            with state_lock(directory) as first, state_lock(directory) as overlapping:
                self.assertTrue(first)
                self.assertFalse(overlapping)
                path = directory / "active.json"
                save_state(path, {"alert": {"last": 8}})
                self.assertEqual(json.loads(path.read_text()), {"alert": {"last": 8}})
                save_state(path, {})
            with state_lock(directory) as next_round:
                self.assertTrue(next_round)
                self.assertEqual(json.loads(path.read_text()), {})

    def test_stop_and_monitor_unavailable_are_distinct(self):
        self.state = {"old": {}}
        self.assertEqual(self.tick()["status"], "no_alerts")
        self.assertEqual(self.state, {})
        self.assertEqual(self.bridge.calls, [FIRING])
        self.state = {"old": {}}
        self.bridge.fail.add(FIRING)
        self.assertEqual(self.tick()["status"], "monitor_unavailable")
        self.assertEqual(self.state, {"old": {}})
        self.assertEqual(self.bridge.calls, [FIRING])
        self.bridge.fail.clear()
        self.bridge.alerts = [{}]
        self.assertEqual(self.tick()["status"], "monitor_unavailable")
        self.assertEqual(self.state, {"old": {}})

    def test_standing_alert_can_escalate_again_after_downgrade(self):
        name, service = "WotbAiQueuePressure", "ai-service"
        self.bridge.alerts = [firing(name, service, "critical")]
        self.assertEqual(len(self.tick()["investigations"]), 1)
        self.bridge.alerts = [firing(name, service)]
        self.assertEqual(self.tick(5)["cooling_down"], 1)
        self.bridge.alerts = [firing(name, service, "critical")]
        self.assertEqual(len(self.tick(10)["investigations"]), 1)

    def test_report_projection_read_order_and_partial_failure(self):
        name, service = "WotbAiQueuePressure", "ai-service"
        self.bridge.alerts = [firing(name, service), firing(name, service)]
        self.bridge.fail.add("logs")
        report = self.tick()
        entry, = report["investigations"]
        self.assertEqual(self.bridge.calls, [FIRING, *(expr for _, expr in DETECTORS[name, service].metrics),
                                             "logs", version_query(service)])
        self.assertEqual(entry["gaps"], ["ordinary_events:unavailable"])
        self.assertEqual(entry["confidence"], "partial")
        self.assertEqual(entry["deployment"][0]["revision"], "b" * 40)
        self.assertNotIn("internal-host", json.dumps(report))
        self.assertNotIn("private", json.dumps(report))

    def test_unknown_labels_and_oversized_or_outside_windows(self):
        item = firing("WotbAiQueuePressure", "ai-service")
        item["metric"].update(operation="private arbitrary text")
        self.bridge.alerts = [item]
        report = self.tick()
        self.assertEqual(report["unknown_count"], 1)
        self.assertEqual(self.bridge.calls, [FIRING])
        self.assertNotIn("private", json.dumps(report))
        with self.assertRaises(ValueError):
            self.tick(window=31)
        self.assertFalse(self.bridge.calls)
        self.assertFalse(allowed_instant("custom query"))
        with self.assertRaises(ValueError):
            version_query("arbitrary")

    def test_rotation_escalation_cooldown_and_recovery(self):
        self.bridge.alerts = [firing(name, service) for name, service in DETECTORS]
        self.bridge.alerts[-1]["metric"]["severity"] = "critical"
        first = self.tick()
        self.assertEqual(first["investigations"][0]["alert"]["severity"], "critical")
        self.assertEqual(len(first["investigations"]), 3)
        self.assertLessEqual(len(self.bridge.calls), 13)
        seen = [e["alert"] for e in first["investigations"]]
        for m in (5, 10):
            seen.extend(e["alert"] for e in self.tick(m)["investigations"])
        self.assertEqual(len(seen), len(DETECTORS))
        self.assertFalse(self.tick(15)["investigations"])
        self.bridge.alerts[0]["metric"]["severity"] = "critical"
        self.assertEqual(len(self.tick(20)["investigations"]), 1)
        self.assertTrue(self.tick(35)["investigations"])
        self.bridge.alerts = []
        self.assertEqual(self.tick(40)["status"], "no_alerts")
        self.bridge.alerts = [firing("WotbAiQueuePressure", "ai-service")]
        self.assertEqual(len(self.tick(45)["investigations"]), 1)

    def test_budget_defers_and_preserves_fairness(self):
        self.bridge.alerts = [firing("WotbAiQueuePressure", "ai-service")]
        report = self.tick(seconds_left=2)
        self.assertEqual(report["deferred"], 1)
        self.assertEqual(self.bridge.calls, [FIRING])
        self.assertTrue(self.tick(5)["investigations"])

    def test_revision_is_projected_per_target_and_bad_identity_is_unknown(self):
        facts = version_facts([fact(), fact("d" * 12, "e" * 40), fact(revision="unknown"),
                               sample({"instance": "new"}, 0)], NOW.timestamp())
        self.assertEqual([f["status"] for f in facts], ["verified", "verified", "unknown", "unknown"])
        self.assertNotEqual(facts[0]["revision"], facts[1]["revision"])
        self.assertNotIn("internal-host", json.dumps(facts))
