#!/usr/bin/env bash
# Real but disposable stack; all published endpoints are on loopback.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/.." && pwd)"
health="$root/deploy/observability/production-health"
tmp="$(mktemp -d)"
stack="health775-$$"
containers=()
cleanup() {
  if ((${#containers[@]})); then docker rm -f "${containers[@]}" >/dev/null 2>&1 || true; fi
  docker network rm "$stack" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
run() {
  local name="$stack-$1" alias="$1"
  shift
  containers+=("$name")
  docker run -d --name "$name" --network "$stack" --network-alias "$alias" "$@" >/dev/null
}
endpoint() {
  local port
  port="$(docker port "$stack-$1" "$2/tcp")"
  [[ "$port" =~ ^127\.0\.0\.1:[0-9]+$ ]]
  printf 'http://%s' "$port"
}

archive="$tmp/mcp-grafana.tar.gz"
bash "$root/scripts/ci/run-with-network-retry.sh" "Download pinned Grafana MCP 2.4.0" \
  curl --fail --silent --show-error --location --max-time 180 \
  https://github.com/grafana/mcp-grafana/releases/download/v2.4.0/mcp-grafana_Linux_x86_64.tar.gz -o "$archive"
printf '%s  %s\n' 6758ec29de0c300f662a4c74682048e7ab34722515296095928dd0d9c9bfc01f "$archive" | sha256sum -c -
tar -xzf "$archive" -C "$tmp" mcp-grafana
export WOTB_HEALTH_MCP_BINARY="$tmp/mcp-grafana"

cat > "$tmp/prometheus.yml" <<'YAML'
global:
  scrape_interval: 15s
  evaluation_interval: 15s
rule_files: [/etc/prometheus/production-anomalies.yml]
scrape_configs:
  - job_name: wotb-backend
    static_configs:
      - targets: ['fixture:9180']
        labels: {service: wotb-backend}
  - job_name: ai-service
    static_configs:
      - targets: ['fixture:9180']
        labels: {service: ai-service}
YAML
chmod 644 "$tmp/prometheus.yml"
docker network create "$stack" >/dev/null
run fixture -p 127.0.0.1::9180 -v "$health/drill_fixture.py:/fixture.py:ro" python:3.13-alpine python /fixture.py
run prometheus -v "$tmp/prometheus.yml:/etc/prometheus/prometheus.yml:ro" \
  -v "$root/deploy/observability/prometheus/production-anomalies.yml:/etc/prometheus/production-anomalies.yml:ro" \
  prom/prometheus:v2.55.1 --config.file=/etc/prometheus/prometheus.yml
run loki -p 127.0.0.1::3100 -v "$root/deploy/observability/loki/loki-config.yml:/etc/loki/config.yml:ro" \
  grafana/loki:3.3.2 -config.file=/etc/loki/config.yml
run grafana -p 127.0.0.1::3000 -e GF_SECURITY_ADMIN_PASSWORD=synthetic-drill-admin \
  -e GF_AUTH_ANONYMOUS_ENABLED=false -e GF_ANALYTICS_REPORTING_ENABLED=false \
  -v "$root/deploy/observability/grafana/provisioning/datasources:/etc/grafana/provisioning/datasources:ro" \
  grafana/grafana:11.6.16
control="$(endpoint fixture 9180)"
grafana="$(endpoint grafana 3000)"
loki="$(endpoint loki 3100)"
export WOTB_HEALTH_DRILL_CONTROL="$control" WOTB_HEALTH_GRAFANA_URL="$grafana"
export WOTB_HEALTH_TOKEN_FILE="$tmp/viewer"
# Docker can publish the port before the service accepts HTTP (including TCP resets).
for ready_url in "$grafana/api/health" "$loki/ready"; do
  curl --retry 40 --retry-all-errors --retry-delay 2 --retry-max-time 90 --max-time 5 \
    -fsS "$ready_url" >/dev/null
done
python3 "$health/tests/drill_setup.py" "$grafana" "$loki" "$WOTB_HEALTH_TOKEN_FILE"
python3 "$health/tests/check_drill_boundary.py"
python3 "$health/drill.py"
