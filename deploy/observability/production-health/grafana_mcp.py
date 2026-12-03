"""Trusted DSH client of the pinned, local Grafana MCP stdio server."""

from concurrent.futures import ThreadPoolExecutor, TimeoutError
from datetime import UTC, datetime, timedelta
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import subprocess
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from health_contract import FIRING, SERVICES, allowed_instant


CONFIG = Path(__file__).with_name("mcp-tools.yml")
TOOLS = {"query_prometheus": "prometheus", "query_loki_logs": "loki"}
BINARY_SHA256 = {
    # Extracted executable SHA-256 from each verified v2.4.0 release archive.
    "linux": "7b7c5d2ffd284faabf4e5d7d814ed5e066ddddcc348b4a1cdd4ca1ba68057b58",
    "windows": "4ad9c42441cec64b0b426a800f575440156adf58657704e3d741551914de3f63",
}
MATCHERS = 'container_name=~"wotb-backend|ai-service",compliance!="security"'
LOOKBACK = timedelta(minutes=30)
WIRE_BYTES = 1 << 20
PROBE_EXITS = {"unavailable": 1, "timeout": 3, "policy": 4, "budget": 5, "response": 6}
EVENTS = {
    "wotb-backend": ("api_request_failed", "api_request_rejected"),
    "ai-service": ("ai_review_error",),
}
ERROR_CODES = {
    "SERVICE_UNAVAILABLE", "INTERNAL_ERROR", "RATE_LIMITED", "REPLAY_BUSY",
    "AI_NOT_CONFIGURED", "AI_PROMPT_MANDATORY_SECTION_TOO_LARGE", "AI_CANCELLED",
    "AI_UPSTREAM_UNAVAILABLE", "AI_UPSTREAM_TIMEOUT", "AI_UPSTREAM_RATE_LIMITED",
    "TOURNAMENT_STORAGE_ERROR", "BROADCAST_STORAGE_ERROR", "CREATOR_STORAGE_UNAVAILABLE",
}
CODE = re.compile(r"(?:^|\s)(?:errorCode|error_code)=([A-Z_]+)(?:\s|$)")


class BridgeError(RuntimeError):
    """Only fixed categories cross the bridge. Upstream messages may contain log lines."""


def _valid_time(value, now):
    return (isinstance(value, datetime) and value.utcoffset() is not None
            and now - LOOKBACK <= value <= now)


def _rfc3339(value):
    return value.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _vector(rows):
    if not isinstance(rows, list):
        raise BridgeError("response")
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("metric"), dict):
            raise BridgeError("response")
        if not all(isinstance(v, str) for v in row["metric"].values()):
            raise BridgeError("response")
        sample = row.get("value")
        if (not isinstance(sample, list) or len(sample) != 2
                or type(sample[0]) not in (float, int) or not isinstance(sample[1], str)):
            raise BridgeError("response")
    return rows


def _project(service, payload, start, end):
    if payload.get("status") != "success" or not isinstance(payload.get("data"), dict):
        raise BridgeError("response")
    if payload.get("metadata", {}).get("resultsTruncated"):
        raise BridgeError("budget")
    data = payload["data"]
    streams = data.get("result")
    if data.get("resultType") != "streams" or not isinstance(streams, list):
        raise BridgeError("response")
    evidence = []
    count = 0
    for stream in streams:
        labels = stream["stream"]
        if labels.get("container_name") != service or labels.get("compliance") == "security":
            raise BridgeError("policy")
        for stamp, line in stream["values"]:
            count += 1
            if count > 50:
                raise BridgeError("budget")
            # Retain microsecond precision without rounding across the requested window.
            if not isinstance(stamp, str) or not re.fullmatch(r"[0-9]{19}", stamp):
                raise BridgeError("response")
            seconds, nano = divmod(int(stamp), 10**9)
            at = datetime.fromtimestamp(seconds, UTC).replace(microsecond=nano // 1000)
            if at < start or at > end or not isinstance(line, str):
                raise BridgeError("response")
            if line.startswith("{"):
                try:
                    line = json.loads(line).get("message", "")
                except (ValueError, AttributeError):
                    continue
            if not isinstance(line, str):
                continue
            event = next((item for item in EVENTS[service]
                          if re.search(r"(?:^|\s)(?:event=)?" + item + r"(?:\s|$)", line)), None)
            if event is None:
                continue
            code = CODE.search(line)
            error_code = code[1] if code and code[1] in ERROR_CODES else "unclassified"
            evidence.append({"timestamp": _rfc3339(at), "event": event,
                             "error_code": error_code, "count": 1})
    if len(json.dumps(evidence, separators=(",", ":")).encode()) > 16 * 1024:
        raise BridgeError("budget")
    return evidence


def _credentials():
    url = os.environ.get("WOTB_HEALTH_GRAFANA_URL", "")
    address = urlsplit(url)
    loopback = address.hostname in {"localhost", "127.0.0.1", "::1"}
    if (not address.hostname or address.username or address.password or address.query
            or address.fragment or not (address.scheme == "https" or (loopback and address.scheme == "http"))):
        raise BridgeError("policy")
    token_file = Path(os.environ.get("WOTB_HEALTH_TOKEN_FILE", ""))
    if not token_file.is_absolute() or not token_file.is_file():
        raise BridgeError("unavailable")
    if os.name == "posix" and stat.S_IMODE(token_file.stat().st_mode) & 0o077:
        raise BridgeError("policy")
    with token_file.open(encoding="ascii") as handle:
        token = handle.read(4097).strip()
    if not re.fullmatch(r"[A-Za-z0-9._=-]{1,4096}", token):
        raise BridgeError("policy")
    return url, token


def _launch():
    binary = Path(os.environ.get("WOTB_HEALTH_MCP_BINARY", ""))
    if not binary.is_absolute() or not binary.is_file():
        raise BridgeError("unavailable")
    with binary.open("rb") as handle:
        digest = hashlib.file_digest(handle, "sha256").hexdigest()
    platform = "windows" if os.name == "nt" else "linux"
    if digest != BINARY_SHA256[platform]:
        raise BridgeError("policy")
    url, token = _credentials()
    # Start from an empty environment. In particular no proxy, MCP config, alternate
    # targets, Grafana auth, tracing, caller PATH, or CI credentials are inherited.
    env = {"GRAFANA_URL": url, "GRAFANA_SERVICE_ACCOUNT_TOKEN": token}
    if os.name == "nt":
        env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]
    return subprocess.Popen(
        [str(binary), "--transport", "stdio", "--config", str(CONFIG),
         "--disable-write", "--disable-api", "--loki-enforced-matchers", MATCHERS,
         "--loki-label-enumeration-fallback", "reject", "--loki-guardrail-mode", "enforce",
         "--loki-guardrail-max-range", "30m", "--loki-guardrail-max-bytes", "33554432",
         "--loki-guardrail-on-estimate-failure", "block", "--max-loki-log-limit", "50",
         "--prometheus-guardrail-mode", "enforce", "--prometheus-guardrail-max-range", "30m",
         "--grafana-timeout", "5s", "--usage-stats", "disabled"],
        env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
    )


class GrafanaMCP:
    def __enter__(self):
        self.process = None
        self.worker = ThreadPoolExecutor(max_workers=1)
        self.seq = 0
        try:
            self.process = _launch()
            hello = self._request("initialize", {
                "protocolVersion": "2025-06-18", "capabilities": {},
                "clientInfo": {"name": "wotb-production-health", "version": "1"},
            })
            if (hello.get("protocolVersion") != "2025-06-18"
                    or hello.get("serverInfo", {}).get("version") not in {"v2.4.0", "2.4.0"}):
                raise BridgeError("policy")
            self._send({"jsonrpc": "2.0", "method": "notifications/initialized"})
            inventory = self._request("tools/list", {})
            names = [tool["name"] for tool in inventory["tools"]]
            if inventory.get("nextCursor") or len(names) != len(TOOLS) or set(names) != TOOLS.keys():
                raise BridgeError("policy")
        except BridgeError:
            self.__exit__(None, None, None)
            raise
        except (KeyError, ValueError, OSError, TypeError, AttributeError):
            self.__exit__(None, None, None)
            raise BridgeError("unavailable") from None
        return self

    def __exit__(self, *_):
        if self.process:
            self.process.kill()
            self.process.wait()
            self.process.stdin.close()
            self.process.stdout.close()
        self.worker.shutdown(wait=True)

    def _send(self, message):
        self.process.stdin.write(json.dumps(message, separators=(",", ":")).encode() + b"\n")
        self.process.stdin.flush()

    def _exchange(self, method, params):
        self.seq += 1
        self._send({"jsonrpc": "2.0", "id": self.seq, "method": method, "params": params})
        line = self.process.stdout.readline(WIRE_BYTES + 1)
        if len(line) > WIRE_BYTES:
            self.process.kill()
            raise BridgeError("budget")
        reply = json.loads(line)
        if (reply.get("jsonrpc") != "2.0" or reply.get("id") != self.seq
                or not isinstance(reply.get("result"), dict)):
            raise BridgeError("response")
        return reply["result"]

    def _request(self, method, params):
        try:
            return self.worker.submit(self._exchange, method, params).result(timeout=5)
        except TimeoutError:
            self.process.kill()
            raise BridgeError("timeout") from None
        except (OSError, ValueError, TypeError, AttributeError, RecursionError):
            raise BridgeError("unavailable") from None

    def _query(self, tool, args):
        if tool not in TOOLS or args.get("datasourceUid") != TOOLS[tool]:
            raise BridgeError("policy")
        result = self._request("tools/call", {"name": tool, "arguments": args})
        try:
            blocks = result["content"]
            if result.get("isError") or len(blocks) != 1 or blocks[0]["type"] != "text":
                raise BridgeError("unavailable")
            data = json.loads(blocks[0]["text"])
            if not isinstance(data, dict):
                raise BridgeError("response")
            return data
        except (IndexError, KeyError, TypeError, ValueError, RecursionError):
            raise BridgeError("response") from None

    def instant(self, expr, at):
        if not allowed_instant(expr) or not _valid_time(at, datetime.now(UTC)):
            raise BridgeError("policy")
        if expr == FIRING:
            return _single_firing_read(at)
        # Keep legitimate empty vectors from triggering v2.4.0's metadata hint
        # lookups. The enum templates reserve this label and all produce vectors.
        fallback = 'label_replace(vector(-1), "wotb_health_empty", "1", "", "")'
        data = self._query("query_prometheus", {
            "datasourceUid": "prometheus", "expr": f"({expr}) or on() {fallback}",
            "endTime": _rfc3339(at), "queryType": "instant",
        })
        rows = _vector(data.get("data"))
        if data.get("warnings"):
            raise BridgeError("response")
        try:
            if (len(rows) == 1 and rows[0]["metric"] == {"wotb_health_empty": "1"}
                    and rows[0]["value"][1] == "-1"):
                return []
            if any("wotb_health_empty" in row["metric"] for row in rows):
                raise BridgeError("response")
        except (IndexError, KeyError, TypeError):
            raise BridgeError("response") from None
        return rows

    def logs(self, service, start, end):
        now = datetime.now(UTC)
        if (service not in SERVICES or not isinstance(start, datetime) or start.utcoffset() is None
                or not _valid_time(end, now) or start >= end or end - start > LOOKBACK
                or start < now - LOOKBACK - timedelta(seconds=60)):
            raise BridgeError("policy")
        # The round can spend up to 60s fetching metrics before asking for logs.
        # Keep an inclusive 30m setting usable without sending a lookback beyond 30m.
        start = max(start, now - LOOKBACK)
        # Grafana MCP accepts at most millisecond precision. Round the lower
        # bound inward so serialization never expands the permitted range.
        start += timedelta(microseconds=(-start.microsecond) % 1000)
        if start >= end:
            raise BridgeError("policy")
        # Service is a member of a closed enum. The bridge independently adds
        # its process-wide matchers to every selector sent to native Loki.
        events = "|".join(EVENTS[service])
        payload = self._query("query_loki_logs", {
            "datasourceUid": "loki", "logql": f'{{container_name="{service}",compliance!="security"}} |~ "{events}"',
            "startRfc3339": _rfc3339(start), "endRfc3339": _rfc3339(end),
            "limit": 50, "direction": "backward", "queryType": "range", "format": "loki",
        })
        try:
            return _project(service, payload, start, end)
        except (KeyError, ValueError, TypeError, AttributeError, OverflowError):
            raise BridgeError("response") from None



class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _firing_probe(at):
    """Fixed Grafana datasource API for the one-read path. v2.4.0 MCP probes empty results."""
    if not _valid_time(at, datetime.now(UTC)):
        raise BridgeError("policy")
    url, token = _credentials()
    query = urlencode({"query": FIRING, "time": _rfc3339(at)})
    endpoint = url.rstrip("/") + "/api/datasources/proxy/uid/prometheus/api/v1/query?" + query
    request = Request(endpoint, headers={"Authorization": "Bearer " + token})
    opener = build_opener(ProxyHandler({}), _NoRedirect())
    with opener.open(request, timeout=5) as response:
        raw = response.read(WIRE_BYTES + 1)
    if len(raw) > WIRE_BYTES:
        raise BridgeError("budget")
    payload = json.loads(raw)
    if (payload.get("status") != "success" or payload.get("warnings")
            or payload["data"]["resultType"] != "vector"):
        raise BridgeError("response")
    return _vector(payload["data"]["result"])


def _single_firing_read(at):
    # A subprocess deadline also bounds DNS, partial HTTP responses and TLS negotiation.
    # The child receives only the configured URL and token file location.
    env = {key: os.environ[key] for key in ("WOTB_HEALTH_GRAFANA_URL", "WOTB_HEALTH_TOKEN_FILE",
                                            "SYSTEMROOT") if key in os.environ}
    try:
        probe = subprocess.run([sys.executable, "-S", "-B", __file__, "--firing", _rfc3339(at)], env=env,
                               stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                               timeout=5, check=False)
    except subprocess.TimeoutExpired:
        raise BridgeError("timeout") from None
    if probe.returncode != 0:
        reason = next((name for name, code in PROBE_EXITS.items() if code == probe.returncode), "unavailable")
        raise BridgeError(reason)
    return json.loads(probe.stdout)


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] != "--firing":
        sys.exit(2)
    try:
        result = _firing_probe(datetime.fromisoformat(sys.argv[2]))
        print(json.dumps(result, separators=(",", ":")))
    except BridgeError as exc:
        sys.exit(PROBE_EXITS.get(str(exc), 1))
    except TimeoutError:
        sys.exit(PROBE_EXITS["timeout"])
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError):
        sys.exit(PROBE_EXITS["response"])
    except (HTTPError, OSError):
        sys.exit(PROBE_EXITS["unavailable"])
