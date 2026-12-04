#!/bin/sh
set -eu

# This independent Docker health check still runs when DSH has no firing alerts.
# A failed scrape produces a fresh up=0 sample and belongs to the availability rule.
group='rule_group="/etc/prometheus/production-anomalies.yml;wotb-production-anomalies",job="prometheus"'
jobs='job=~"wotb-backend|ai-service"'
query="vector(1)
  and on() (prometheus_rule_group_rules{$group} == 8)
  and on() (time() - prometheus_rule_group_last_evaluation_timestamp_seconds{$group} < 45)
  and on() (increase(prometheus_rule_evaluation_failures_total{$group}[2m]) == 0)
  and on() (count(count by(job) (up{$jobs})) == 2)
  and on() (max(time() - timestamp(up{$jobs})) < 45)
  unless on() ((wotb:backend_http_requests:increase5m >= 20) unless wotb:backend_http_p95_seconds:5m)"
result="$(promtool query --format=json instant http://127.0.0.1:9090 "$query")"
case "$result" in
  *'"value":'*) exit 0 ;;
  *) echo 'Insufficient detector evidence: check rules, evaluation failures, scrape freshness and HTTP buckets.' >&2; exit 1 ;;
esac
