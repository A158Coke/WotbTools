"""Privileged control side of the disposable, loopback-only drill. Synthetic data only."""
import base64
import json
import os
import sys
import time
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen


def request(url, payload=None, admin=False):
    headers = {"Content-Type": "application/json"}
    if admin:
        credentials = base64.b64encode(b"admin:synthetic-drill-admin").decode()
        headers["Authorization"] = "Basic " + credentials
    body = json.dumps(payload).encode() if payload is not None else None
    with urlopen(Request(url, data=body, headers=headers), timeout=5) as response:
        return json.loads(response.read() or b"null")


def prepare(grafana, loki, token_file):
    if any(urlsplit(url).hostname != "127.0.0.1" for url in (grafana, loki)):
        raise ValueError("fixtures require isolated loopback endpoints")
    account = request(grafana + "/api/serviceaccounts", {"name": "drill-health", "role": "Viewer"}, True)
    assert account["role"] == "Viewer"
    token = request(grafana + f"/api/serviceaccounts/{account['id']}/tokens", {"name": "drill"}, True)
    with open(os.open(token_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as out:
        out.write(token["key"])
    ts = time.time_ns()
    streams = []
    for restricted in (False, True):
        labels = {"container_name": "ai-service"}
        code = "SERVICE_UNAVAILABLE"
        if restricted:
            labels["compliance"] = "security"
            code = "INTERNAL_ERROR"
        streams.append({"stream": labels, "values": [[str(ts), f"event=ai_review_error errorCode={code}"]]})
    request(loki + "/loki/api/v1/push", {"streams": streams})
    params = urlencode({"query": '{container_name="ai-service",compliance="security"}',
                        "start": ts - 1_000_000_000, "end": ts + 1_000_000_000})
    for _ in range(30):
        result = request(grafana + "/api/datasources/proxy/uid/loki/loki/api/v1/query_range?" + params,
                         admin=True)
        if any("errorCode=INTERNAL_ERROR" in line for row in result["data"]["result"]
               for _, line in row["values"]):
            print("Independent control identity confirmed the security sentinel.")
            return
        time.sleep(1)
    raise RuntimeError("missing control sentinel")


if __name__ == "__main__":
    prepare(*sys.argv[1:])
