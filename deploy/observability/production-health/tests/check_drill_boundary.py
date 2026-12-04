"""Check both layers against the disposable stack, including official MCP matcher enforcement."""
from datetime import UTC, datetime, timedelta
import os
from pathlib import Path
import sys
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from grafana_mcp import GrafanaMCP


def verify():
    if urlsplit(os.environ["WOTB_HEALTH_GRAFANA_URL"]).hostname != "127.0.0.1":
        raise ValueError("boundary exercise requires the local synthetic stack")
    end = datetime.now(UTC)
    start = end - timedelta(minutes=2)
    with GrafanaMCP() as bridge:
        normal = bridge.logs("ai-service", start, end)
        assert {row["error_code"] for row in normal} == {"SERVICE_UNAVAILABLE"}
        # Exercise the *official server* independently of the production template.
        # The fixture uses the same container label and timestamp for both streams.
        # Each selector below deliberately omits the global security matcher.
        def tool_query(expr, kind):
            return bridge._query("query_loki_logs", {
                "datasourceUid": "loki", "logql": expr, "queryType": kind, "format": "loki",
                "startRfc3339": start.isoformat(timespec="milliseconds"),
                "endRfc3339": end.isoformat(timespec="milliseconds"), "limit": 50,
            })["data"]

        streams = tool_query('{container_name="ai-service"} |= "event=ai_review_error"', "range")
        lines = [line for row in streams["result"] for _, line in row["values"]]
        assert len(lines) == 1 and "errorCode=SERVICE_UNAVAILABLE" in lines[0]
        assert all(row["stream"].get("compliance") != "security" for row in streams["result"])
        # Both terms select the same service. A security row contributing to the
        # second term would increase the sum from one to two.
        count = 'sum(count_over_time({container_name="ai-service"} |= "errorCode=%s"[2m]))'
        expr = (count % "SERVICE_UNAVAILABLE") + " + (" + (count % "INTERNAL_ERROR") + " or vector(0))"
        data = tool_query(expr, "instant")
        assert data["resultType"] == "vector" and len(data["result"]) == 1
        assert float(data["result"][0]["value"][1]) == 1
    print("Viewer bridge observed only the ordinary sentinel, including the compound selector.")


if __name__ == "__main__":
    verify()
