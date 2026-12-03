"""Regression tests for the trusted query and projection boundary."""
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import grafana_mcp as mcp
from health_contract import FIRING


class ProbeEndpoint(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.server.requests.append((self.path, self.headers.get("Authorization")))
        self.send_response(self.server.status)
        if self.server.status == 302:
            self.send_header("Location", "/forbidden-redirect")
        self.end_headers()
        if getattr(self.server, "trickle", False):
            # The peer keeps sending data, so a socket inactivity timeout alone cannot bound this read.
            for _ in range(16):
                try:
                    self.wfile.write(b" ")
                    self.wfile.flush()
                except OSError:
                    return
                time.sleep(0.5)
        else:
            self.wfile.write(self.server.body)


class FixedProbeTest(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), ProbeEndpoint)
        self.server.requests = []
        self.server.status = 200
        self.server.body = b'{"status":"success","data":{"resultType":"vector","result":[]}}'
        self.addCleanup(self.server.server_close)
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(self.server.shutdown)
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        token = Path(work.name, "viewer")
        token.write_text("synthetic-token")
        token.chmod(0o600)
        env = patch.dict(os.environ, {"WOTB_HEALTH_GRAFANA_URL": f"http://127.0.0.1:{self.server.server_port}",
                                     "WOTB_HEALTH_TOKEN_FILE": str(token),
                                     "HTTP_PROXY": "http://127.0.0.1:1"})
        env.start()
        self.addCleanup(env.stop)

    def read(self):
        return mcp.GrafanaMCP().instant(FIRING, datetime.now(UTC))

    def test_no_alert_reaches_one_fixed_endpoint_without_metadata(self):
        self.assertEqual(self.read(), [])
        (target, authorization), = self.server.requests
        endpoint = urlsplit(target)
        self.assertEqual(endpoint.path, "/api/datasources/proxy/uid/prometheus/api/v1/query")
        self.assertEqual(parse_qs(endpoint.query)["query"], [FIRING])
        self.assertEqual(authorization, "Bearer synthetic-token")

    def test_nonempty_firing_vector_uses_one_request(self):
        rows = [{"metric": {"alertstate": "firing"}, "value": [1, "1"]}]
        self.server.body = json.dumps({"status": "success", "data": {"resultType": "vector", "result": rows}}).encode()
        self.assertEqual(self.read(), rows)
        self.assertEqual(len(self.server.requests), 1)

    def test_partial_response_hits_total_deadline_without_retry(self):
        self.server.trickle = True
        with self.assertRaisesRegex(mcp.BridgeError, "^timeout$"):
            self.read()
        self.assertEqual(len(self.server.requests), 1)

    def test_redirect_auth_failure_and_malformed_result_are_unavailable(self):
        for status, body, reason in [(302, b"", "unavailable"), (401, b"sensitive upstream text", "unavailable"),
                             (200, b'{"status":"success","data":{"resultType":"matrix","result":[]}}', "response")]:
            with self.subTest(status=status):
                self.server.status, self.server.body = status, body
                self.server.requests.clear()
                with self.assertRaisesRegex(mcp.BridgeError, "^" + reason + "$"):
                    self.read()
                self.assertEqual(len(self.server.requests), 1)


class ConfinementTest(unittest.TestCase):
    def setUp(self):
        self.at = datetime.now(UTC)
        self.start = self.at - timedelta(minutes=15)
        self.bridge = mcp.GrafanaMCP()
        self.bridge._request = Mock()

    def payload(self, **labels):
        timestamp = str(int((self.at - timedelta(seconds=2)).timestamp()) * 10**9)
        sample = [timestamp, json.dumps({
            "message": "event=ai_review_error errorCode=AI_UPSTREAM_UNAVAILABLE secret=private-instruction",
            "privateExtra": "redacted",
        })]
        return {"status": "success", "data": {"resultType": "streams", "result": [
            {"stream": {"container_name": "ai-service", **labels}, "values": [sample]}]}}

    def test_projection_discards_text_links_and_unrecognized_codes(self):
        payload = self.payload()
        values = payload["data"]["result"][0]["values"]
        values += [[values[0][0], "event=ai_review_error errorCode=HIDDEN_SECRET"]]
        self.bridge._query = Mock(return_value=payload)
        evidence = self.bridge.logs("ai-service", self.start, self.at)
        self.assertEqual([row["error_code"] for row in evidence], ["AI_UPSTREAM_UNAVAILABLE", "unclassified"])
        for row in evidence:
            self.assertEqual(set(row), {"timestamp", "count", "error_code", "event"})
        self.assertNotIn("private", json.dumps(evidence))
        tool, args = self.bridge._query.call_args.args
        self.assertEqual(tool, "query_loki_logs")
        self.assertEqual(args["datasourceUid"], "loki")
        self.assertEqual(args["limit"], 50)
        self.assertIn('container_name="ai-service",compliance!="security"', args["logql"])

    def test_policy_rejects_unlisted_queries_endpoints_and_windows(self):
        for service in ("keycloak", "loki", "", 'ai-service"} or {compliance="security'):
            with self.assertRaisesRegex(mcp.BridgeError, "policy"):
                self.bridge.logs(service, self.start, self.at)
        for begin, end in [(self.at - timedelta(minutes=31), self.at),
                           (self.start, self.at + timedelta(minutes=1)), (self.at, self.start)]:
            with self.assertRaisesRegex(mcp.BridgeError, "policy"):
                self.bridge.logs("ai-service", begin, end)
        with self.assertRaisesRegex(mcp.BridgeError, "policy"):
            self.bridge.instant("up", self.at)
        for tool in ("list_loki_label_names", "grafana_api_request", "create_dashboard", "get_panel_image"):
            with self.assertRaisesRegex(mcp.BridgeError, "policy"):
                self.bridge._query(tool, {})
        for tool, uid in (("query_prometheus", "loki"), ("query_loki_logs", "prometheus")):
            with self.assertRaisesRegex(mcp.BridgeError, "policy"):
                self.bridge._query(tool, {"datasourceUid": uid})
        self.bridge._request.assert_not_called()

    def test_full_30_minutes_clamps_round_delay_to_actual_lookback(self):
        end = self.at - timedelta(seconds=8)
        start = end - timedelta(minutes=30)
        self.bridge._query = Mock(return_value={"status": "success", "data": {"resultType": "streams", "result": []}})
        self.assertEqual(self.bridge.logs("ai-service", start, end), [])
        actual = datetime.fromisoformat(self.bridge._query.call_args.args[1]["startRfc3339"])
        self.assertGreaterEqual(actual, self.at - timedelta(minutes=30))
        self.assertLessEqual(actual, datetime.now(UTC) - timedelta(minutes=30) + timedelta(milliseconds=1))

    def test_rejects_unexpected_streams_budgets_and_timestamps(self):
        for labels in ({"compliance": "security"}, {"container_name": "keycloak"}):
            with self.assertRaisesRegex(mcp.BridgeError, "policy"):
                mcp._project("ai-service", self.payload(**labels), self.start, self.at)
        payload = self.payload()
        payload["data"]["result"][0]["values"] *= 51
        with self.assertRaisesRegex(mcp.BridgeError, "budget"):
            mcp._project("ai-service", payload, self.start, self.at)
        payload = self.payload()
        payload["metadata"] = {"resultsTruncated": True}
        with self.assertRaisesRegex(mcp.BridgeError, "budget"):
            mcp._project("ai-service", payload, self.start, self.at)
        with self.assertRaisesRegex(mcp.BridgeError, "response"):
            mcp._project("ai-service", self.payload(), self.at - timedelta(milliseconds=1), self.at)

    def test_empty_metric_marker_cannot_be_confused_with_a_real_zero(self):
        expr = 'up{job="ai-service"}'
        sentinel = {"metric": {"wotb_health_empty": "1"}, "value": [1, "-1"]}
        self.bridge._query = Mock(return_value={"data": [sentinel]})
        self.assertEqual(self.bridge.instant(expr, self.at), [])
        self.assertIn(" or on() ", self.bridge._query.call_args.args[1]["expr"])
        row = {"metric": {"job": "ai-service"}, "value": [1, "0"]}
        self.bridge._query.return_value = {"data": [row]}
        self.assertEqual(self.bridge.instant(expr, self.at), [row])
        self.bridge._query.return_value = {"data": [row, sentinel]}
        with self.assertRaisesRegex(mcp.BridgeError, "response"):
            self.bridge.instant(expr, self.at)

    def test_tool_drift_fails_closed_before_any_call(self):
        hello = {"protocolVersion": "2025-06-18", "serverInfo": {"version": "2.4.0"}}
        for extra in ([], ["grafana_api_request"]):
            names = ["query_prometheus"] if not extra else [*mcp.TOOLS, *extra]
            inventory = {"tools": [{"name": name} for name in names]}
            with patch.object(mcp, "_launch", return_value=Mock()), patch.object(
                    mcp.GrafanaMCP, "_request", side_effect=[hello, inventory]) as requests:
                with self.assertRaisesRegex(mcp.BridgeError, "policy"):
                    with mcp.GrafanaMCP():
                        self.fail("bridge accepted unexpected inventory")
                self.assertEqual([call.args[0] for call in requests.call_args_list], ["initialize", "tools/list"])
