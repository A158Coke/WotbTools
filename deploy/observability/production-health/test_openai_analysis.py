import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

import openai_analysis as ai
from health_contract import private_credential
from investigate import enrich, run_round
from test_investigate import Bridge, NOW, firing, sample


def response(*, effort="xhigh", **changes):
    analysis = dict(confidence="low", conclusion="排队", reason="样本有限", recommendation="检查等待时间")
    analysis.update(changes)
    block = dict(type="output_text", text=json.dumps({"alert_0": analysis}))
    message = dict(type="message", role="assistant", content=[block])
    return json.dumps(dict(model=ai.MODEL, status="completed", reasoning={"effort": effort},
                           output=[{"type": "reasoning", "id": "opaque"}, {"type": "reasoning"}, message],
                           usage=dict(input_tokens=320, output_tokens=100,
                                      output_tokens_details={"reasoning_tokens": 60}))).encode()


class ModelTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.path = self.directory / "model-attempts.json"
        self.bridge = Bridge()
        self.bridge.alerts = [firing("WotbAiQueuePressure", "ai-service")]
        self.state = {}
        self.env = patch.dict(os.environ, WOTB_HEALTH_OPENAI_KEY_FILE="/private/key")
        self.env.start()
        self.addCleanup(self.env.stop)
        child = patch("investigate.subprocess.run")
        self.run = child.start()
        self.addCleanup(child.stop)
        self.run.return_value = subprocess.CompletedProcess([], 0, response())

    def tick(self, seconds=ai.TIMEOUT + 5):
        report, self.state = run_round(self.bridge, self.state, NOW, time.monotonic() + 60)
        enrich(report, self.directory, time.monotonic() + seconds)
        return report

    def test_one_call_projection_cooldown_and_recovery(self):
        report = self.tick()
        self.assertEqual(report["model"]["output_tokens"], 100)
        self.assertEqual(report["investigations"][0]["model_analysis"]["conclusion"], "排队")
        request = self.run.call_args.kwargs
        self.assertEqual(request["env"], {})
        body = json.loads(request["input"])
        self.assertEqual(body["model"], "gpt-6.2-sol")
        self.assertEqual(body["reasoning"], {"effort": "xhigh"})
        self.assertEqual(body["max_output_tokens"], 25_000)
        self.assertEqual(report["model"]["effort"], "xhigh")
        self.assertEqual(report["model"]["reasoning_tokens"], 60)
        self.assertNotIn("opaque", json.dumps(report))
        self.assertFalse(body["store"])
        self.assertEqual(body["tools"], [])
        self.assertTrue(body["text"]["format"]["strict"])
        for value in ("internal-host", "/private/key", "runtime_instance", "target", "digest", "b" * 40):
            self.assertNotIn(value, body["input"])
        self.assertNotIn("model", self.tick())
        self.bridge.calls.clear()
        self.bridge.alerts.clear()
        self.assertNotIn("model", self.tick())
        self.assertEqual(len(self.bridge.calls), 1)
        self.run.assert_called_once()
        self.bridge.alerts.append(firing("WotbAiQueuePressure", "ai-service"))
        self.assertEqual(self.tick()["model"]["status"], "completed")
        self.assertEqual(self.run.call_count, 2)

    def test_unknown_failure_and_disabled(self):
        self.bridge.alerts[0]["metric"]["owner"] = "unknown"
        self.assertNotIn("model", self.tick())
        self.bridge.fail.add('ALERTS{alertstate="firing"}')
        self.assertEqual(self.tick()["status"], "monitor_unavailable")
        self.bridge.fail.clear()
        self.bridge.alerts = [firing("WotbAiQueuePressure", "ai-service")]
        del os.environ["WOTB_HEALTH_OPENAI_KEY_FILE"]
        self.assertNotIn("model", self.tick())
        self.run.assert_not_called()
        self.assertFalse(self.path.exists())

    def test_batch_atomicity_time_and_size(self):
        self.assertEqual(self.tick(5)["model"]["status"], "round_budget")
        self.state.clear()
        with patch.object(ai, "request_body", return_value=b"x" * 8193):
            self.assertEqual(self.tick()["model"]["status"], "input_budget")
        self.run.assert_not_called()
        self.assertFalse(self.path.exists())
        self.state.clear()
        self.bridge.alerts.append(firing("WotbBackendHighLatency", "wotb-backend"))
        report = self.tick()
        self.run.assert_called_once()
        self.assertEqual(len(json.loads(json.loads(self.run.call_args.kwargs["input"])["input"])), 2)
        self.assertEqual(report["model"]["status"], "response")
        self.assertTrue(all("model_analysis" not in i for i in report["investigations"]))

    def test_transport_failures_charge_and_preserve_facts(self):
        for code, status in [(3, "denied"), (4, "rate_limited"), (5, "unavailable")]:
            self.state.clear()
            self.run.return_value = subprocess.CompletedProcess([], code, b"private upstream error")
            report = self.tick()
            self.assertEqual(report["model"]["status"], status)
            self.assertNotIn("private upstream", json.dumps(report))
            self.assertTrue(report["investigations"][0]["recommendation"])
        self.run.side_effect = subprocess.TimeoutExpired("private", 15)
        self.state.clear()
        self.assertEqual(self.tick()["model"]["status"], "timeout")
        self.assertEqual(len(json.loads(self.path.read_text())), 4)

    def test_failed_closed_quota_and_rollover(self):
        self.path.write_text("{}")
        self.assertEqual(self.tick()["model"]["status"], "response")
        self.state.clear()
        now = int(time.time())
        self.path.write_text(json.dumps([now] * ai.MAX_ATTEMPTS))
        self.assertEqual(self.tick()["model"]["status"], "daily_budget")
        self.run.assert_not_called()
        self.path.write_text(json.dumps([now - 86400] + [now] * (ai.MAX_ATTEMPTS - 1)))
        self.state.clear()
        self.assertEqual(self.tick()["model"]["status"], "completed")
        self.assertEqual(len(json.loads(self.path.read_text())), ai.MAX_ATTEMPTS)

    def test_untrusted_results(self):
        self.bridge.fail.add("logs")
        for raw in (b"{}", b"bad", response(confidence="medium"), response(conclusion="https://bad"),
                    response(extra="unexpected"), response(reason="x" * 241)):
            self.state.clear()
            self.run.return_value.stdout = raw
            report = self.tick()
            self.assertEqual(report["model"]["status"], "response")
            self.assertNotIn("model_analysis", report["investigations"][0])

    @unittest.skipUnless(os.name == "posix", "POSIX credential permissions")
    def test_regular_file_cannot_use_systemd_acl_exception(self):
        key = self.directory / "key"
        key.write_text("synthetic")
        key.chmod(0o440)
        self.assertFalse(private_credential(key))
        key.chmod(0o600)
        self.assertTrue(private_credential(key))
        link = self.directory / "link"
        link.symlink_to(key)
        self.assertFalse(private_credential(link))

    @unittest.skipUnless(os.name == "posix", "Linux transport")
    def test_no_redirect_and_no_error_body(self):
        key = self.directory / "key"
        key.write_text("sk-" + "x" * 48)
        key.chmod(0o600)
        with patch.object(ai.http.client, "HTTPSConnection") as connect:
            conn = connect.return_value
            reply = conn.getresponse.return_value
            reply.status = 302
            self.assertEqual(ai.send(key, b"{}"), 5)
            connect.assert_called_once_with("api.openai.com", timeout=ai.TIMEOUT - 1)
            conn.request.assert_called_once()
            self.assertEqual(conn.request.call_args.args[:2], ("POST", "/v1/responses"))
            reply.read.assert_not_called()

    def test_projected_only_and_multi_alert_result(self):
        self.bridge.alerts.append(firing("WotbBackendHighLatency", "wotb-backend"))
        report, _ = run_round(self.bridge, {}, NOW, time.monotonic() + 60)
        items = report["investigations"]
        for item in items:
            item["alert"]["new_field"] = "private text"
            item["ordinary_events"][0]["message"] = "private text"
        self.assertNotIn(b"private text", ai.request_body(items))
        items[1]["alert"]["severity"] = "critical"
        reply = json.loads(response(effort="max"))
        block = reply["output"][-1]["content"][0]
        results = json.loads(block["text"])
        results["alert_1"] = dict(results["alert_0"], conclusion="第二项")
        block["text"] = json.dumps(results)
        self.run.return_value.stdout = json.dumps(reply).encode()
        enrich(report, self.directory, time.monotonic() + ai.TIMEOUT + 5)
        self.assertEqual(json.loads(self.run.call_args.kwargs["input"])["reasoning"]["effort"], "max")
        self.assertEqual(report["model"]["effort"], "max")
        self.assertEqual([i["model_analysis"]["conclusion"] for i in items], ["排队", "第二项"])
        self.run.assert_called_once()

    def queue_case(self, running, depths=(("A", 2), ("B", 0))):
        original = self.bridge.instant

        def instant(expr, at):
            for field, pairs in (("queue_depth", depths), ("in_flight", running)):
                if field in expr:
                    return [sample({"instance": name}, value) for name, value in pairs]
            return original(expr, at)

        with patch.object(self.bridge, "instant", side_effect=instant):
            report, _ = run_round(self.bridge, {}, NOW, time.monotonic() + 60)
        item, = report["investigations"]
        body = ai.request_body([item])
        for row in item["measurements"]["queue_depth"]:
            if "target" in row:
                self.assertNotIn(row["target"].encode(), body)
        return item, body

    def test_queue_pairing_survives_reordering_and_detects_split_pressure(self):
        same, body = self.queue_case([("A", 1), ("B", 0)])
        _, reordered = self.queue_case([("B", 0), ("A", 1)])
        split, opposite = self.queue_case([("B", 1), ("A", 0)])
        self.assertEqual(body, reordered)
        self.assertNotEqual(body, opposite)
        self.assertFalse(same["gaps"])
        self.assertIn({"queue_depth": 2, "in_flight": 1}, ai.project(same)["measurements"]["workers"])
        self.assertIn("queue:condition_not_observed", split["gaps"])
        self.assertNotIn({"queue_depth": 2, "in_flight": 1}, ai.project(split)["measurements"]["workers"])
        with self.assertRaises(ValueError):
            ai.parse(response(confidence="medium"), [split])

    def test_missing_duplicate_or_unmatched_queue_targets_fail_closed(self):
        for running in [[("A", 1)], [("A", 1), ("C", 0)], [("A", 1), ("A", 0)], [("", 1)], []]:
            with self.subTest(running=running):
                item, body = self.queue_case(running)
                self.assertEqual(item["confidence"], "partial")
                self.assertEqual(ai.project(item)["measurements"]["workers"], [])
                schema = json.loads(body)["text"]["format"]["schema"]["properties"]["alert_0"]
                self.assertEqual(schema["properties"]["confidence"]["enum"], ["low"])
                with self.assertRaises(ValueError):
                    ai.parse(response(confidence="medium"), [item])

    def test_critical_only_max_and_no_fallback_to_another_model(self):
        self.bridge.alerts = [firing("WotbTargetDown", "wotb-backend", "critical")]
        self.run.return_value.stdout = response(effort="max")
        report = self.tick()
        self.assertEqual(report["model"]["status"], "completed")
        self.assertEqual(report["model"]["effort"], "max")
        self.assertEqual(self.run.call_args.kwargs["timeout"], ai.TIMEOUT)
        self.run.assert_called_once()

    def test_incomplete_or_unexpected_output_preserves_deterministic_report(self):
        good = json.loads(response())
        for invalid in (
                {"status": "incomplete"}, {"model": "gpt-4.1-mini"}, {"reasoning": {"effort": "high"}},
                {"reasoning": None}, {"output": [{"type": "reasoning"}]},
                {"output": [{"type": "function_call"}, *good["output"]]},
                {"output": good["output"] * 2}, {"output": [None]},
                {"usage": {"input_tokens": 2, "output_tokens": 25_001}},
                {"usage": {"input_tokens": 2, "output_tokens": 1,
                           "output_tokens_details": {"reasoning_tokens": 2}}}):
            with self.subTest(field=list(invalid)):
                self.state.clear()
                self.run.return_value.stdout = json.dumps({**good, **invalid}).encode()
                report = self.tick()
                self.assertEqual(report["model"]["status"], "response")
                self.assertNotIn("model_analysis", report["investigations"][0])
                self.assertTrue(report["investigations"][0]["recommendation"])
        self.assertEqual(self.run.call_count, 10)

    def test_reasoning_budget_fits_one_timer_interval(self):
        from investigate import COLLECTION_SECONDS, ROUND_SECONDS
        unit = Path(__file__).with_name("wotb-health.service").read_text()
        timeout = int(next(line.split("=")[1] for line in unit.splitlines()
                           if line.startswith("TimeoutStartSec=")))
        self.assertEqual(COLLECTION_SECONDS, 60)
        self.assertEqual(ai.TIMEOUT, 180)
        self.assertEqual(ai.MAX_ATTEMPTS, 12)
        self.assertGreaterEqual(ROUND_SECONDS, COLLECTION_SECONDS + ai.TIMEOUT + 2)
        self.assertLess(ROUND_SECONDS, timeout)
        self.assertLess(timeout, 300)
