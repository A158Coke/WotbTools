"""Publish only dashboard-safe summaries from the dedicated health journal."""
import http.client
import json
import math
import os
from pathlib import Path
import re
import subprocess
import time

from health_contract import DETECTORS, queue_snapshot

# A lost ACK may leave all or part of the batch in the stream. Keep every retry
# comfortably within Loki's one-hour out-of-order window, even across a long outage.
BATCH_US = 30 * 60 * 1_000_000
STATE = Path("/var/lib/wotb-health-report/last-us")
MODEL_STATES = {"completed", "unavailable", "credential", "denied", "rate_limited",
                "response", "timeout", "daily_budget", "round_budget", "input_budget"}
UNSAFE = re.compile(r"https?://|sk-|glsa_|bearer|[a-f0-9]{12,}|(?:\d{1,3}\.){3}\d{1,3}|[\w.-]+:\d{2,5}", re.I)


def number(n):
    return type(n) in (int, float) and math.isfinite(n) and n >= 0


def facts(rule, data):
    if rule.signal == "queue_pressure":
        pairs, gap = queue_snapshot(data)
        if gap:
            return "同一实例的排队压力未获证实"
        return " · ".join(f"等待 {p['queue_depth']:g} / 执行 {p['in_flight']:g}"
                          for p in pairs[:5] if all(number(n) for n in p.values()))
    parts = []
    for key, _ in rule.metrics:
        values = [f"{r['value']:.4g}" for r in data.get(key, [])[:5] if number(r.get("value"))]
        if values:
            parts.append(key + " = " + ", ".join(values))
    return " · ".join(parts) or "缺少可用样本"


def describe(item, model):
    alert = item["alert"]
    name, service = alert["alertname"], alert["service"]
    rule = DETECTORS.get((name, service))
    if rule is None:
        return None
    severity = "严重" if alert["severity"] == "critical" else "警告"
    lines = [f"{service}  ·  {name}  ·  {severity}",
             f"触发条件  {rule.threshold}，持续 {rule.duration_seconds // 60} 分钟",
             "观测  " + facts(rule, item["measurements"])]
    if item["gaps"]:
        lines.append("证据不完整，请核对指标、普通事件和部署记录。")
    analysis = item.get("model_analysis") or {}
    confidence = analysis.get("confidence")
    texts = [analysis.get(k) for k in ("conclusion", "reason", "recommendation")]
    if (model == "completed" and confidence in ("low", "medium")
            and all(isinstance(v, str) and 0 < len(v) <= 240 and v.isprintable()
                    and not UNSAFE.search(v) for v in texts)):
        label = "低" if confidence == "low" else "中"
        lines.extend([f"AI 结论（置信度{label}）  {texts[0]}", "依据  " + texts[1], "建议  " + texts[2]])
    else:
        lines.extend([f"规则报告  ·  模型状态 {model}", "建议  " + rule.next_check])
    return "\n".join(lines)


def summary(report, stamp):
    status = report.get("status")
    if status not in ("no_alerts", "firing", "monitor_unavailable"):
        return None
    model = report.get("model", {}).get("status")
    model = model if model in MODEL_STATES else "not_called"
    items = report.get("investigations", []) if status == "firing" else []
    lines = [describe(item, model) for item in items[:3]]
    reports = [line for line in lines if line]
    return dict(status=status, model=model, time_ms=stamp // 1000, reports=len(reports),
                completed=int(model == "completed"), details="\n\n".join(reports))


def push(values):
    body = json.dumps({"streams": [{"stream": {"job": "wotb-health", "component": "investigations"},
                                    "values": values}]}).encode()
    conn = http.client.HTTPConnection("10.20.0.2", 3100, timeout=5)
    try:
        conn.request("POST", "/loki/api/v1/push", body, {"Content-Type": "application/json"})
        if conn.getresponse().status != 204:
            raise RuntimeError("summary delivery failed")
    finally:
        conn.close()


def deliver(batch, state, last):
    push(batch)
    # Persist each ACK before a newer batch can move Loki's stream watermark.
    tmp = state.with_suffix(".next")
    with tmp.open("w") as out:
        out.write(str(last))
        out.flush()
        os.fsync(out.fileno())
    tmp.replace(state)
    if os.name == "posix":
        directory = os.open(state.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)


def publish(entries, last, state):
    batch = []
    count = 0
    first = 0
    for entry in entries:
        stamp = int(entry["__REALTIME_TIMESTAMP"])
        if stamp <= last:
            continue
        try:
            report = json.loads(entry["MESSAGE"])
            data = summary(report, stamp)
        except (ValueError, TypeError, KeyError, AttributeError, OverflowError, RecursionError):
            continue
        if data is None:
            continue
        if batch and (stamp - first >= BATCH_US or len(batch) >= 64):
            deliver(batch, state, last)
            batch = []
        if not batch:
            first = stamp
        count += 1
        batch.append([str(stamp * 1000), json.dumps(data, ensure_ascii=False, separators=(",", ":"))])
        last = stamp
    if batch:
        deliver(batch, state, last)
    return count


def main():
    # Read a bounded backlog. Do not use journalctl --cursor-file: it would advance before Loki ACK.
    last = int(STATE.read_text()) if STATE.exists() else 0
    since = max(last // 1_000_000, int(time.time()) - 7 * 86400 + 60)
    result = subprocess.run(
        ["/usr/bin/journalctl", "--directory=/var/log/health", "--unit=wotb-health.service",
         "--since=@" + str(since), "--output=json", "--output-fields=MESSAGE",
         "--no-pager", "--quiet", "--all"], check=True, capture_output=True, timeout=12)
    entries = [json.loads(line) for line in result.stdout.splitlines()]
    print("Published rounds:", publish(entries, last, STATE))


if __name__ == "__main__":
    main()
