"""Controller-only checks for the Komodo 2.3 and Loki HTTP APIs."""
import base64
import json
from pathlib import Path
import re
import sys
import time
from urllib import error, parse, request


class NoRedirect(request.HTTPRedirectHandler):
    """Keep Core credentials on the explicitly configured origin."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class ProbeError(Exception):
    pass


class ServerAbsent(ProbeError):
    pass


def require(condition, message):
    if not condition:
        raise ProbeError(message)


def fetch(endpoint, payload=None, headers=None, absent_server=None):
    req = request.Request(endpoint, data=json.dumps(payload).encode() if payload is not None else None,
                          headers=headers or {})
    # Plain HTTP is allowed only on WireGuard or loopback. Keep credentials
    # inside those private paths even when the controller exports HTTP_PROXY.
    handlers = [NoRedirect()]
    if parse.urlsplit(endpoint).scheme == "http":
        handlers.append(request.ProxyHandler({}))
    try:
        with request.build_opener(*handlers).open(req, timeout=8) as result:
            return result.read(2_000_000)
    except error.HTTPError as exc:
        # The pinned Core looks up the resource before evaluating permissions.
        # Only its exact empty-result error may open the new-Server path.
        if absent_server and exc.code == 500:
            try:
                response = json.loads(exc.read(8192))
            except (ValueError, UnicodeError):
                response = None
            if response == {"error": f"Did not find any Server matching {absent_server}", "trace": []}:
                raise ServerAbsent("New Server name is available") from None
        raise ProbeError(f"Control-plane request to {parse.urlsplit(endpoint).path} returned HTTP {exc.code}") from None
    except (error.URLError, TimeoutError, OSError):
        raise ProbeError(f"Control-plane request to {parse.urlsplit(endpoint).path} failed") from None


def read_core(core, secrets, action, **params):
    raw = fetch(core.rstrip("/") + "/read/" + action, params,
                {"Content-Type": "application/json", "X-Api-Key": secrets["core_api_key"],
                 "X-Api-Secret": secrets["core_api_secret"]},
                absent_server=params.get("server") if action == "GetServer" else None)
    return json.loads(raw)


def der_key(value):
    value = "".join(line.strip() for line in value.splitlines() if not line.startswith("-----"))
    return base64.b64decode(value, validate=True)


def preflight(node, core, loki, secrets, expected_core, local_json):
    identity = json.loads(local_json)
    require(der_key(read_core(core, secrets, "GetCoreInfo")["public_key"]) == der_key(expected_core),
            "Core public key conflicts with the independently reviewed inventory")
    try:
        remote = read_core(core, secrets, "GetServer", server=node)
    except ServerAbsent:
        require(not identity["complete"], "Core lost the registered identity for this completed node")
    else:
        require(remote["name"] == node and remote["config"]["enabled"] and not remote["config"]["address"],
                "The existing Server must match the exact name and support outbound enrollment")
        require(not remote["info"].get("attempted_public_key"), "Resolve the conflicting Server identity on Core")
        registered = remote["info"].get("public_key")
        require(registered and der_key(registered) == der_key(identity["public_key"]),
                "An existing Server must already own this Periphery public key; reserve a fresh node name")
    if not identity["complete"]:
        key = secrets.get("onboarding_key")
        require(isinstance(key, str) and bool(re.fullmatch(r"[A-Za-z0-9._=+/:-]+", key)),
                "A fresh or interrupted enrollment requires a single-line onboarding_key")
    require(fetch(loki.rstrip("/") + "/ready").strip() == b"ready", "Loki query endpoint is not ready")


def verify(node, core, loki, secrets, bridge, canary_json):
    require(re.fullmatch(r"[0-9a-f]{64}", bridge), "Missing independent worker bridge identity")
    # GetSystemInformation and GetServerState use Core's cache. InspectNetwork
    # requires Ok and dispatches a read-only RPC to the named server every time.
    # Core fills its initial ServerState asynchronously after first enrollment.
    for attempt in range(18):
        try:
            result = read_core(core, secrets, "InspectNetwork", server=node, network="bridge")
            break
        except ProbeError:
            if attempt == 17:
                raise
            time.sleep(4)
    for index in range(3):
        if index:
            time.sleep(6)
            result = read_core(core, secrets, "InspectNetwork", server=node, network="bridge")
        require(result.get("Id") == bridge and result.get("Name") == "bridge",
                "Core's live RPC returned another host's Docker bridge")
    heartbeat = json.loads(canary_json)
    marker = heartbeat["MESSAGE"]
    require(re.fullmatch(r"[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}", marker), "Invalid local canary")
    # Loki may assign journal entries a different subsecond timestamp.
    start = int(heartbeat["__REALTIME_TIMESTAMP"]) * 1000 - 2_000_000_000
    query = '{node=' + json.dumps(node) + ',job="wotb-worker"} |= ' + json.dumps(marker)
    for _ in range(15):
        params = parse.urlencode({"query": query, "start": start, "end": time.time_ns(), "limit": 20})
        result = json.loads(fetch(loki.rstrip("/") + "/loki/api/v1/query_range?" + params))
        if result["status"] == "success":
            for stream in result["data"]["result"]:
                if stream["stream"].get("node") == node and stream["stream"].get("job") == "wotb-worker":
                    if any(line == marker and int(ts) >= start for ts, line, *_ in stream["values"]):
                        print(f"Control-plane managed: {node}; 3 live Core RPCs, Loki canary={marker}")
                        return
        time.sleep(2)
    raise ProbeError("Loki did not return this run's independently observed worker heartbeat")


def main():
    mode, node, core, loki, secret_file, *arguments = sys.argv[1:]
    secrets = json.loads(Path(secret_file).read_text())
    try:
        if mode == "preflight":
            preflight(node, core, loki, secrets, *arguments)
        elif mode == "verify":
            verify(node, core, loki, secrets, *arguments)
        else:
            raise ProbeError("Unknown control-plane check")
    except ProbeError as exc:
        sys.exit(str(exc))
    except (ValueError, KeyError, TypeError, IndexError):
        sys.exit("Invalid control-plane response, credentials or public identity format")


if __name__ == "__main__":
    main()
