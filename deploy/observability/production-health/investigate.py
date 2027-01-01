"""One bounded DSH production-health investigation. All report fields are projections."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time

import openai_analysis as ai
from health_contract import DETECTORS, FIRING, SERVICES, queue_snapshot, version_query


COLLECTION_SECONDS = 60
ROUND_SECONDS = COLLECTION_SECONDS + ai.TIMEOUT + 5
MAX_ALERTS = 3
COOLDOWN = 1800
SEVERITY = {"warning": 1, "critical": 2}


def utc(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="milliseconds")


def fingerprint(text):
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def project_alerts(rows):
    selected = {}
    unknown = {}
    for row in rows:
        labels = row["metric"]
        if labels.get("alertstate") != "firing" or float(row["value"][1]) != 1:
            raise ValueError("invalid firing vector")
        name, service = labels.get("alertname"), labels.get("service")
        rule = DETECTORS.get((name, service))
        severity = labels.get("severity")
        if (not rule or severity not in SEVERITY or labels.get("operation") != rule.operation
                or labels.get("signal") != rule.signal or labels.get("owner") != "production-anomaly"):
            # Unknown labels can contain private, user-controlled values.
            fields = [labels.get(k, "") for k in ("alertname", "severity", "service", "operation", "signal")]
            identifier = fingerprint(json.dumps(fields))
            unknown[identifier] = dict(id=identifier, severity=severity if severity in SEVERITY else "unknown",
                                       service=service if service in SERVICES else "unknown")
            continue
        key = f"{name}/{service}"
        if key not in selected or SEVERITY[severity] > SEVERITY[selected[key]["severity"]]:
            selected[key] = dict(alertname=name, severity=severity, service=service,
                                 operation=rule.operation, signal=rule.signal)
    return selected, [unknown[k] for k in sorted(unknown)]


def version_facts(rows, now):
    facts = []
    for row in rows:
        labels = row["metric"]
        target = fingerprint(labels.get("instance", ""))
        deployed = float(row["value"][1])
        instance = labels.get("runtime_instance", "")
        revision = labels.get("revision", "")
        digest = labels.get("digest", "")
        if (not 0 < deployed <= now or not re.fullmatch(r"[0-9a-f]{12}", instance)
                or not re.fullmatch(r"[0-9a-f]{40}", revision)
                or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest)
                or labels.get("source") != "running_container"):
            facts.append(dict(target=target, status="unknown"))
            continue
        facts.append(dict(target=target, runtime_instance=instance, revision=revision,
                          digest=digest, deployed_at=utc(deployed), source="running_container",
                          observed_at=utc(now), status="verified"))
    return facts


def measurements(rows):
    result = []
    for row in rows:
        value = float(row["value"][1])
        if not math.isfinite(value) or value < 0:
            raise ValueError("invalid measurement")
        item = {"value": value}
        if instance := row["metric"].get("instance"):
            item["target"] = fingerprint(instance)
        result.append(item)
    return result


def investigate(bridge, alert, at, start, deadline):
    rule = DETECTORS[alert["alertname"], alert["service"]]
    gaps = []
    evidence = {}

    def read(name, action):
        if deadline - time.monotonic() < 5:
            gaps.append(name + ":round_budget")
            return []
        try:
            result = action()
            if not result:
                gaps.append(name + ":no_samples")
            return result
        except (RuntimeError, ValueError, OSError, KeyError, IndexError, TypeError) as exc:
            # Only these fixed transport categories may leave the trusted process.
            reason = str(exc) if str(exc) in {"timeout", "budget", "response", "policy"} else "unavailable"
            gaps.append(name + ":" + reason)
            return []

    for field, expr in rule.metrics:
        evidence[field] = read(field, lambda: measurements(bridge.instant(expr, at)))
    if alert["signal"] == "queue_pressure":
        _, gap = queue_snapshot(evidence)
        if gap:
            gaps.append(gap)
    if alert["signal"] == "error_rate" and len(evidence["requests_5m"]) == len(evidence["errors_5m"]) == 1:
        requests = evidence["requests_5m"][0]["value"]
        if requests:
            evidence["error_ratio"] = evidence["errors_5m"][0]["value"] / requests
    service = alert["service"]
    logs = read("ordinary_events", lambda: bridge.logs(service, start, at))
    versions = read("deployment", lambda: version_facts(
        bridge.instant(version_query(service), at), at.timestamp()))
    if any(v["status"] == "unknown" for v in versions):
        gaps.append("deployment:identity_or_freshness_unverified")
    if len({v.get("revision") for v in versions if v["status"] == "verified"}) > 1:
        gaps.append("deployment:mixed_revisions")
    # Event counts corroborate ordinary diagnostic activity, not the cause of the alert.
    return dict(alert=alert, scope={"service": service, "window_start": start.isoformat(),
                                   "window_end": at.isoformat()},
                detector={"threshold": rule.threshold, "for_seconds": rule.duration_seconds},
                measurements=evidence, ordinary_events=logs, deployment=versions,
                confidence="partial" if gaps else "corroborated_observations",
                reason="证据存在缺口，详见 gaps。" if gaps else "已分别读取指标、普通事件和运行实例版本。",
                possible_explanation="触发条件描述该窗口内的症状，根因待核对。",
                gaps=gaps, recommendation=rule.next_check)


def run_round(bridge, state, at, deadline, window_minutes=15):
    if not 1 <= window_minutes <= 30:
        raise ValueError("window must be between 1 and 30 minutes")
    now = int(at.timestamp())
    report = dict(observed_at=at.isoformat(), investigations=[])
    try:
        alerts, unknown = project_alerts(bridge.instant(FIRING, at))
    except (RuntimeError, ValueError, OSError, KeyError, IndexError, TypeError) as exc:
        category = str(exc) if str(exc) in {"timeout", "budget", "response", "policy"} else "unavailable"
        return {**report, "status": "monitor_unavailable", "reason": category}, state

    # A successful snapshot is authoritative for recovery, even when every row is unknown.
    active = {}
    due = []
    for key, alert in alerts.items():
        previous = state.get(key, {})
        last = previous.get("last", 0)
        severity = SEVERITY[alert["severity"]]
        escalated = severity > previous.get("severity", 0)
        active[key] = {**previous, "severity": severity}
        if not last or escalated or "waiting_since" in previous or now - last >= COOLDOWN or now < last:
            # Overdue/deferred alerts precede newly eligible work. Equal-age alerts use severity.
            eligible_since = previous.get("waiting_since", now)
            active[key]["waiting_since"] = min(eligible_since, now)
            due.append((active[key]["waiting_since"], -severity, key))
    start = at - timedelta(minutes=window_minutes)
    report.update(status="firing" if alerts or unknown else "no_alerts",
                  unknown_count=len(unknown), unknown_alerts=unknown[:50])
    completed = 0
    for _, _, key in sorted(due)[:MAX_ALERTS]:
        if deadline - time.monotonic() < 5:
            break
        report["investigations"].append(investigate(bridge, alerts[key], at, start, deadline))
        active[key]["last"] = now
        active[key].pop("waiting_since", None)
        completed += 1
    report.update(deferred=len(due) - completed, cooling_down=len(alerts) - len(due))
    return report, active


@contextmanager
def state_lock(directory):
    import fcntl
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    stat = directory.stat()
    if directory.is_symlink() or stat.st_uid != os.geteuid() or stat.st_mode & 0o077:
        raise ValueError("state directory must be private")
    with (directory / "round.lock").open("a") as stream:
        try:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
        else:
            yield True


def save_state(path, state):
    temporary = tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False)
    try:
        with temporary as stream:
            json.dump(state, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary.name, path)
    finally:
        Path(temporary.name).unlink(missing_ok=True)


def enrich(report, directory, deadline):
    """Under the scheduler lock, charge before sending. Keep deterministic results on failure."""
    items = report["investigations"]
    key = os.environ.get("WOTB_HEALTH_OPENAI_KEY_FILE")
    if not items or not key:
        return
    audit = report["model"] = {"name": ai.MODEL, "effort": ai.effort(items), "status": "unavailable"}
    if deadline - time.monotonic() < ai.TIMEOUT + 2:
        audit["status"] = "round_budget"
        return
    try:
        body = ai.request_body(items)
        if len(body) > 8192:
            audit["status"] = "input_budget"
            return
        path = directory / "model-attempts.json"
        now = int(time.time())
        attempts = json.loads(path.read_text()) if path.exists() else []
        if not isinstance(attempts, list) or any(type(t) is not int or t <= 0 for t in attempts):
            raise ValueError
        recent = [t for t in attempts if t > now - 86400]
        if len(recent) >= ai.MAX_ATTEMPTS:
            audit["status"] = "daily_budget"
            return
        save_state(path, [*recent, now])
        proc = subprocess.run([sys.executable, "-E", "-s", "-S", "-B", ai.__file__, key], env={},
                              input=body, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=ai.TIMEOUT)
        if proc.returncode:
            audit["status"] = {2: "credential", 3: "denied", 4: "rate_limited", 6: "response",
                               7: "timeout"}.get(proc.returncode, "unavailable")
            return
        analyses, usage = ai.parse(proc.stdout, items)
        for item, analysis in zip(items, analyses):
            item["model_analysis"] = analysis
        audit.update(status="completed", **usage)
    except subprocess.TimeoutExpired:
        audit["status"] = "timeout"
    except (ValueError, TypeError, KeyError, RecursionError, OverflowError):
        audit["status"] = "response"
    except OSError:
        audit["status"] = "unavailable"


def main():
    from grafana_mcp import GrafanaMCP
    parser = argparse.ArgumentParser()
    parser.add_argument("--state-dir", type=Path, required=True)
    parser.add_argument("--window-minutes", type=int, choices=range(1, 31), default=15)
    args = parser.parse_args()
    os.umask(0o077)
    started = time.monotonic()

    def expired(_signum, _frame):
        raise TimeoutError("round deadline")

    signal.signal(signal.SIGALRM, expired)
    signal.alarm(COLLECTION_SECONDS)
    try:
        with state_lock(args.state_dir) as locked:
            if not locked:
                print('{"status":"already_running"}')
                return 0
            path = args.state_dir / "active.json"
            state = json.loads(path.read_text()) if path.exists() else {}
            with GrafanaMCP() as bridge:
                report, current = run_round(bridge, state, datetime.now(timezone.utc),
                                            started + COLLECTION_SECONDS, args.window_minutes)
            if report["status"] != "monitor_unavailable":
                save_state(path, current)
                # Extend only the optional model phase. The MCP process has already exited.
                signal.alarm(ai.TIMEOUT + 5)
                enrich(report, args.state_dir, started + ROUND_SECONDS)
            print(json.dumps(report, ensure_ascii=False))
            return int(report["status"] == "monitor_unavailable")
    except (OSError, ValueError, RuntimeError, TypeError, AttributeError):
        print('{"status":"monitor_unavailable"}')
        return 1
    finally:
        signal.alarm(0)


if __name__ == "__main__":
    raise SystemExit(main())
