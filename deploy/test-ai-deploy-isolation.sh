#!/usr/bin/env bash
# Exercise Yecao file promotion and a rejected AI image on an isolated Compose network.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
export COMPOSE_PROJECT_NAME="ai-deploy-isolation-$RANDOM-$$"
export WOTB_DIR="$work" GRAFANA_ADMIN_USER=fixture GRAFANA_ADMIN_PASSWORD=fixture
live="$work/docker-compose.yml"
incoming="$work/deploy.incoming/deploy"
compose=(docker compose -f "$live")
cleanup() {
  if [[ -s "$live" ]]; then "${compose[@]}" down -v --remove-orphans >/dev/null || true; fi
  rm -rf -- "$work"
}
trap cleanup EXIT

mkdir -p "$work/deploy/observability" "$incoming" "$work/bin"
cp -a "$root/deploy/observability/prometheus" "$work/deploy/observability/"
cp "$root/deploy/"{deploy.sh,record-running-deployment.py} "$incoming/"
# Keep the production Prometheus mounts, command and healthcheck. The AI fixture
# serves real readiness but deliberately has the wrong running image identity.
docker compose --project-directory "$work" -f "$root/deploy/docker-compose.prod.yml" config --format json |
  jq '{services: {
    prometheus: (.services.prometheus | del(.networks,.depends_on) | .healthcheck.interval="2s"),
    "ai-service": {image:"python:3.13-alpine", command:["sh","-ec",
      "mkdir -p /tmp/www/actuator/health && echo UP >/tmp/www/actuator/health/readiness && exec python -m http.server 8080 --directory /tmp/www"]}
  }, volumes: {prometheus_data:{}}}' > "$live"
cp "$live" "$incoming/docker-compose.prod.yml"
# Route only the production readiness probe to this unpublished fixture port.
cat > "$work/bin/curl" <<'CURL'
#!/usr/bin/env bash
set -eu
[[ "${!#}" == http://10.20.0.2:8089/actuator/health/readiness ]]
exec docker compose -f "$WOTB_DIR/docker-compose.yml" exec -T ai-service \
  wget -qO- -T 5 http://127.0.0.1:8080/actuator/health/readiness
CURL
chmod +x "$work/bin/curl"

"${compose[@]}" up -d --wait --wait-timeout 120 prometheus
prometheus_id="$("${compose[@]}" ps -q prometheus)"
[[ -n "$prometheus_id" ]]
if PATH="$work/bin:$PATH" WOTB_DEPLOY_SERVICE=ai-service AI_API_KEY=fixture \
    WOTB_HEALTH_ATTEMPTS=15 WOTB_HEALTH_INTERVAL_SEC=1 WOTB_PULL_ATTEMPTS=1 \
    WOTB_DEPLOY_CONFIG_SHA="$(printf 'a%.0s' {1..40})" WOTB_AI_DEPLOY_DIGEST="sha256:$(printf 'b%.0s' {1..64})" \
    bash "$incoming/deploy.sh" >"$work/deployment.log" 2>&1; then
  echo 'AI deployment accepted the wrong image' >&2
  exit 1
fi
if ! grep -Fxq 'ai-service: PASS' "$work/deployment.log" ||
   ! grep -Fq 'ai-service deployment identity could not be recorded' "$work/deployment.log"; then
  cat "$work/deployment.log" >&2
  exit 1
fi
ai_id="$("${compose[@]}" ps -a -q ai-service)"
[[ "$(docker inspect -f '{{.State.Status}}' "$ai_id")" == exited ]]
[[ ! -e "$work/deployment-facts/ai-service/${ai_id:0:12}.properties" ]]
[[ "$("${compose[@]}" ps -q prometheus)" == "$prometheus_id" ]]
docker exec "$prometheus_id" promtool check config /etc/prometheus/prometheus.yml
docker exec "$prometheus_id" promtool check rules /etc/prometheus/production-anomalies.yml
docker exec "$prometheus_id" sh /etc/prometheus/check-detector.sh
[[ "$(docker inspect -f '{{.State.Health.Status}}' "$prometheus_id")" == healthy ]]
echo 'PASS: rejected ready AI container stopped; original Prometheus still reads its config, rules and healthcheck'
