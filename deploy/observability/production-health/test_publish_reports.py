from datetime import UTC, datetime
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from publish_reports import publish, summary

NOW = int(datetime(2026, 12, 30, tzinfo=UTC).timestamp() * 1_000_000)


def report():
    return {"status": "firing", "model": {"status": "completed", "private": "secret"},
            "investigations": [{
                "alert": {"alertname": "WotbAiQueuePressure", "service": "ai-service",
                          "severity": "warning", "instance": "internal-host"},
                "measurements": {"queue_depth": [{"target": "private-target", "value": 2}],
                                 "in_flight": [{"target": "private-target", "value": 1}]},
                "ordinary_events": [{"message": "private message"}],
                "deployment": [{"revision": "private-sha"}],
                "gaps": ["private reason"],
                "model_analysis": {"confidence": "low", "conclusion": "出现持续排队",
                                   "reason": "两个指标同时为正", "recommendation": "核对处理耗时"}}]}


def entry(stamp, data):
    return {"MESSAGE": json.dumps(data), "__REALTIME_TIMESTAMP": str(stamp)}


class PublishTest(unittest.TestCase):
    def test_projection_keeps_only_safe_human_evidence(self):
        data = summary(report(), NOW)
        self.assertEqual((data["reports"], data["completed"]), (1, 1))
        for text in ("等待 2 / 执行 1", "持续排队", "置信度低", "两个指标同时为正", "核对处理耗时", "证据不完整"):
            self.assertIn(text, data["details"])
        for text in ("private", "internal-host", "secret", "message", "revision"):
            self.assertNotIn(text, json.dumps(data))

    def test_failed_and_sensitive_analysis_fall_back_to_rules(self):
        data = report()
        for secret in ("https://private.invalid", "192.168.1.20", "glsa_fake", "a" * 40):
            data["investigations"][0]["model_analysis"]["reason"] = secret
            line = summary(data, NOW)["details"]
            self.assertNotIn(secret, line)
            self.assertIn("规则报告", line)
        data["model"]["status"] = "timeout"
        result = summary(data, NOW)
        self.assertEqual(result["completed"], 0)
        self.assertIn("timeout", result["details"])

    def test_zero_and_failure_are_distinct(self):
        data = summary({"status": "no_alerts"}, NOW)
        self.assertEqual((data["reports"], data["completed"], data["details"]), (0, 0, ""))
        self.assertEqual(summary({"status": "monitor_unavailable"}, NOW)["status"], "monitor_unavailable")
        self.assertIsNone(summary({"status": "other"}, NOW))

    @patch("publish_reports.push")
    def test_failed_batch_retries_with_identical_timestamps_and_no_replay_after_ack(self, push):
        entries = [entry(NOW, {"status": "no_alerts"}), entry(NOW + 15, report())]
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory, "last")
            push.side_effect = RuntimeError
            with self.assertRaises(RuntimeError):
                publish(entries, 0, state)
            self.assertFalse(state.exists())
            push.side_effect = None
            self.assertEqual(publish(entries, 0, state), 2)
            self.assertEqual(push.call_args_list[0], push.call_args_list[1])
            self.assertEqual(push.call_args.args[0][0][0], str(NOW * 1000))
            self.assertEqual(publish(entries, int(state.read_text()), state), 0)
            self.assertEqual(push.call_count, 2)

    def test_multi_hour_backfill_survives_partial_acceptance_and_lost_ack(self):
        minute = 60 * 1_000_000
        times = [NOW + i * minute for i in (0, 25, 30, 120, 125, 149, 210)]
        entries = [entry(t, {"status": "no_alerts"}) for t in times]
        for accepted in (1, 3):
            with self.subTest(accepted=accepted), tempfile.TemporaryDirectory() as directory:
                state = Path(directory, "last")
                stored = set()
                attempts = []

                def loki(batch):
                    stamps = [int(row[0]) // 1000 for row in batch]
                    attempts.append(stamps)
                    if stored and min(stamps) < max(stored) - 60 * minute:
                        raise AssertionError("entry too far behind")
                    if len(attempts) == 3:
                        stored.update(stamps[:accepted])
                        raise TimeoutError("lost ACK")
                    stored.update(stamps)

                with patch("publish_reports.push", side_effect=loki):
                    with self.assertRaises(TimeoutError):
                        publish(entries, 0, state)
                    self.assertEqual(int(state.read_text()), times[2])
                    self.assertEqual(publish(entries, int(state.read_text()), state), 4)
                self.assertEqual(attempts, [times[:2], times[2:3], times[3:6], times[3:6], times[6:]])
                self.assertEqual(stored, set(times))
                self.assertEqual(int(state.read_text()), times[-1])

    @patch("publish_reports.push")
    def test_checkpoint_failure_stops_before_next_hour(self, push):
        entries = [entry(t, {"status": "no_alerts"}) for t in (NOW, NOW + 7200_000_000)]
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory, "last")
            with patch.object(Path, "replace", side_effect=OSError("interrupted")):
                with self.assertRaises(OSError):
                    publish(entries, 0, state)
            push.assert_called_once()
            self.assertFalse(state.exists())
            self.assertEqual(publish(entries, 0, state), 2)
            self.assertEqual(push.call_args_list[0], push.call_args_list[1])
            self.assertEqual(push.call_count, 3)
