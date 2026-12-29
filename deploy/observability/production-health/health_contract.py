"""Finite detector and evidence contracts shared by the runner and MCP transport."""
from dataclasses import dataclass
import os
from pathlib import Path
import stat

FIRING = 'ALERTS{alertstate="firing"}'
SERVICES = ("wotb-backend", "ai-service")


@dataclass(frozen=True)
class Detector:
    operation: str
    signal: str
    metrics: tuple
    threshold: str
    duration_seconds: int
    next_check: str


def detectors():
    entries = {}
    for service in SERVICES:
        scrape = (("up", f'up{{job="{service}"}}'),)
        entries["WotbTargetDown", service] = Detector(
            "scrape", "availability", scrape, "up == 0", 120,
            "核对该抓取目标的就绪状态与 Prometheus 到目标的网络。")
        entries["WotbTargetMissing", service] = Detector(
            "scrape", "telemetry_missing", scrape, "expected target absent", 120,
            "核对服务发现、抓取配置和最近成功的样本。")
    count = ("requests_5m", "wotb:backend_http_requests:increase5m")
    entries["WotbBackendHighErrorRate", SERVICES[0]] = Detector(
        "http", "error_rate", (("errors_5m", "wotb:backend_http_5xx_requests:increase5m"), count),
        "5xx / requests > 0.05 and requests >= 20 over 5m", 300,
        "核对受影响操作的错误码与同一窗口的请求量。")
    entries["WotbBackendHighLatency", SERVICES[0]] = Detector(
        "http", "latency", (("p95_seconds", "wotb:backend_http_p95_seconds:5m"), count),
        "p95 > 2s and requests >= 20 over 5m", 300,
        "检查慢请求对应的依赖耗时，并核对 histogram 样本覆盖。")
    entries["WotbAiQueuePressure", SERVICES[1]] = Detector(
        "ai_review", "queue_pressure",
        (("queue_depth", 'wotb_ai_review_queue_depth{job="ai-service"}'),
         ("in_flight", 'wotb_ai_review_in_flight{job="ai-service"}')),
        "queue_depth > 0 and in_flight > 0", 300,
        "核对 worker 完成速率、队列等待和上游请求耗时。")
    return entries


DETECTORS = detectors()


def queue_snapshot(evidence):
    """Pair vectors by scrape identity, never by position. Return only anonymous pairs."""
    vectors = {}
    for field in ("queue_depth", "in_flight"):
        values = vectors[field] = {}
        for row in evidence[field]:
            target = row.get("target")
            if not target or target in values:
                return [], "queue:ambiguous_instance"
            values[target] = row["value"]
    depths, running = vectors["queue_depth"], vectors["in_flight"]
    if not depths or depths.keys() != running.keys():
        return [], "queue:unpaired_instances"
    pairs = [{"queue_depth": depths[k], "in_flight": running[k]} for k in sorted(depths)]
    if not any(row["queue_depth"] > 0 and row["in_flight"] > 0 for row in pairs):
        return pairs, "queue:condition_not_observed"
    return pairs, None


def version_query(service):
    if service not in SERVICES:
        raise ValueError("unknown service")
    job = f'{{job="{service}"}}'
    fact = "wotb_deployment_timestamp_seconds" + job
    up = "up" + job
    # Instant selectors otherwise reuse the last sample for up to five minutes.
    # Keep an explicit unknown row for each target that has no verified fresh fact.
    return (f"({fact} and (time() - timestamp({fact}) < 60) "
            f"and on(job, instance) (({up} == 1) and (time() - timestamp({up}) < 60))) "
            f"or on(job, instance) (0 * {up})")


INSTANT_QUERIES = {FIRING, *(version_query(s) for s in SERVICES),
                   *(expr for rule in DETECTORS.values() for _, expr in rule.metrics)}


def allowed_instant(expr):
    return isinstance(expr, str) and expr in INSTANT_QUERIES


def private_credential(path):
    if not path.is_absolute() or path.is_symlink() or not path.is_file():
        return False
    if os.name != "posix":
        return True
    info = path.stat()
    mode = stat.S_IMODE(info.st_mode)
    if not mode & 0o077:
        return True
    # systemd 255 grants the dynamic UID read access via a named ACL. Its
    # mask appears as group read on the root-owned, read-only credential mount.
    return (mode == 0o440 and info.st_uid == info.st_gid == 0
            and path.parent.parent == Path("/run/credentials") and path.resolve() == path
            and bool(os.statvfs(path).f_flag & os.ST_RDONLY))
