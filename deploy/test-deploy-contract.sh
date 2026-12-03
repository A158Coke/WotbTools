#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/incoming/deploy" "$WORK/bin"
cp "$ROOT/deploy/deploy.sh" "$ROOT/deploy/docker-compose.prod.yml" "$ROOT/deploy/record-running-deployment.py" "$WORK/incoming/deploy/"
sed -i 's/\r$//' "$WORK/incoming/deploy/"*.sh "$WORK/incoming/deploy/"*.yml
cat > "$WORK/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
  "container inspect")
    printf 'true %s %s sha256:%s ai-service\n' "$FAKE_CONTAINER" "${FAKE_CONTAINER:0:12}" "$FAKE_CONTAINER"
    exit 0 ;;
  "image inspect")
    case "$4" in
      *RepoDigests*)
        echo "ghcr.io/a158coke/ai-service@${FAKE_IMAGE_DIGEST:-$WOTB_AI_DEPLOY_DIGEST}"
        if [ -n "${FAKE_AMBIGUOUS_DIGEST:-}" ]; then echo "ghcr.io/a158coke/ai-service@$FAKE_AMBIGUOUS_DIGEST"; fi ;;
      *BUILD_COMMIT*) echo "BUILD_COMMIT=${FAKE_IMAGE_REVISION:-$WOTB_DEPLOY_CONFIG_SHA}" ;;
      *) exit 1 ;;
    esac
    exit 0 ;;
esac
[ "${1:-}" = compose ] || exit 0
shift
while [ "${1:-}" = -f ]; do shift 2; done
verb="${1:-}"; shift || true
printf '%s %s\n' "$verb" "$*" >> "$FAKE_DOCKER_LOG"
if [ "$verb $*" = "ps -q ai-service" ]; then echo "$FAKE_CONTAINER"; fi
DOCKER
chmod 700 "$WORK/bin/docker"
cat > "$WORK/bin/curl" <<'CURL'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$FAKE_CURL_LOG"
[[ "$*" == *'http://10.20.0.2:8089/actuator/health/readiness'* && "${FAKE_FAIL_HEALTH:-0}" = 0 ]]
CURL
chmod 700 "$WORK/bin/curl"
SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
deploy_run() {
  local service="$1"
  shift
  env -i PATH="$WORK/bin:$PATH" HOME="$WORK" WOTB_DIR="$WORK" WOTB_INCOMING_DIR="$WORK/incoming" \
    FAKE_CONTAINER="$(printf 'c%.0s' {1..64})" WOTB_AI_DEPLOY_DIGEST="sha256:$(printf 'b%.0s' {1..64})" \
    WOTB_DEPLOY_SERVICE="$service" WOTB_DEPLOY_CONFIG_SHA="$SHA" \
    WOTB_HEALTH_ATTEMPTS=1 WOTB_HEALTH_INTERVAL_SEC=1 WOTB_PULL_ATTEMPTS=1 \
    FAKE_DOCKER_LOG="$WORK/docker.log" FAKE_CURL_LOG="$WORK/curl.log" "$@" \
    bash "$WORK/incoming/deploy/deploy.sh"
}

! grep -Eq '^  parser-worker:' "$ROOT/deploy/docker-compose.prod.yml"
! grep -Eiq 'rabbitmq|minio|parser-worker' "$ROOT/deploy/docker-compose.prod.yml" "$ROOT/deploy/deploy.sh"
if deploy_run parser-worker >/dev/null 2>&1; then echo 'retired parser-worker was accepted' >&2; exit 1; fi

# Both owners preflight the staged writer and interpreter before even invoking Docker.
mkdir -p "$WORK/incoming/deploy/tx"
cp "$ROOT/deploy/tx/"{deploy.sh,deploy-stage.sh,deploy-health.sh} "$WORK/incoming/deploy/tx/"
sed -i 's/\r$//' "$WORK/incoming/deploy/tx/"*.sh
tx_run() {
  env -i PATH="$WORK/bin:$PATH" HOME="$WORK" WOTB_TX_DIR="$WORK/tx-live" \
    WOTB_TX_INCOMING_DIR="$WORK/incoming/deploy/tx" WOTB_DEPLOY_SERVICE=business-api WOTB_DEPLOY_CONFIG_SHA="$SHA" \
    TX_BUSINESS_API_IMAGE_REF="ccr.ccs.tencentyun.com/wotbtools/wotbtools-business-api@sha256:$(printf 'b%.0s' {1..64})" \
    TX_BUSINESS_DB_NAME=test TX_BUSINESS_DB_USERNAME=test TX_BUSINESS_DB_PASSWORD=test KEYCLOAK_ADMIN_CLIENT_SECRET=test \
    bash "$WORK/incoming/deploy/tx/deploy.sh"
}
writer="$WORK/incoming/deploy/record-running-deployment.py"
mv "$writer" "$WORK/writer"
for failure in missing_writer unavailable_python; do
  if [ "$failure" = unavailable_python ]; then
    mv "$WORK/writer" "$writer"
    printf '#!/bin/sh\nexit 127\n' > "$WORK/bin/python3"
    chmod 700 "$WORK/bin/python3"
  fi
  for service in ai-service business-api; do
    command=(tx_run)
    if [ "$service" = ai-service ]; then command=(deploy_run ai-service AI_API_KEY=test); fi
    if "${command[@]}" >"$WORK/failure" 2>&1; then exit 1; fi
    grep -Fq 'readable staged record-running-deployment.py' "$WORK/failure"
    test ! -e "$WORK/docker.log" && test ! -e "$WORK/docker-compose.yml" && test ! -e "$WORK/tx-live"
  done
done
rm "$WORK/bin/python3"

if deploy_run ai-service AI_API_KEY= >/dev/null 2>&1; then echo 'AI service accepted a missing API key' >&2; exit 1; fi
deploy_run ai-service AI_API_KEY=test >/dev/null
grep -q '^pull ai-service$' "$WORK/docker.log"
grep -q '^up -d --no-deps --force-recreate ai-service$' "$WORK/docker.log"
grep -Fq 'ghcr.io/a158coke/ai-service:latest' "$WORK/docker-compose.yml"
grep -Fq '10.20.0.2:8089:8080' "$WORK/docker-compose.yml"
grep -Fq 'http://10.20.0.2:8089/actuator/health/readiness' "$WORK/curl.log"
record="$WORK/deployment-facts/ai-service/cccccccccccc.properties"
grep -Fxq "revision=$SHA" "$record"
before="$(cat "$record")"
exporter_image="ghcr.io/a158coke/dev-metrics-exporter:${SHA}@sha256:$(printf 'b%.0s' {1..64})"
sed -i "s|^    image: \${DEV_METRICS_IMAGE:-ghcr.io/a158coke/dev-metrics-exporter:unconfigured}$|    image: $exporter_image|" "$WORK/docker-compose.yml"
deploy_run ai-service AI_API_KEY=test >/dev/null
grep -Fq "image: $exporter_image" "$WORK/docker-compose.yml"
[ "$(cat "$record")" = "$before" ]
if grep -q '^stop ' "$WORK/docker.log"; then echo 'healthy deployment stopped a service' >&2; exit 1; fi
candidate="$(printf 'd%.0s' {1..64})"
for failure in "FAKE_FAIL_HEALTH=1" "FAKE_IMAGE_REVISION=$(printf 'f%.0s' {1..40})" \
    "FAKE_IMAGE_DIGEST=sha256:$candidate" "FAKE_AMBIGUOUS_DIGEST=sha256:$candidate"; do
  : > "$WORK/docker.log"
  if deploy_run ai-service AI_API_KEY=test FAKE_CONTAINER="$candidate" "$failure" >/dev/null 2>&1; then
    echo "Failed deployment or ambiguous identity produced a record: $failure" >&2
    exit 1
  fi
  [ "$(grep '^stop ' "$WORK/docker.log")" = 'stop ai-service' ]
  [ ! -f "$WORK/deployment-facts/ai-service/${candidate:0:12}.properties" ]
  [ "$(cat "$record")" = "$before" ]
done
# Re-deploying a prior revision creates a distinct, independently identified generation.
deploy_run ai-service AI_API_KEY=test FAKE_CONTAINER="$candidate" >/dev/null
new_record="$WORK/deployment-facts/ai-service/${candidate:0:12}.properties"
grep -Fxq "revision=$SHA" "$new_record"
test "$(grep '^deployed_at=' "$new_record")" != "$(grep '^deployed_at=' "$record")"

if deploy_run dev-metrics-exporter DEV_METRICS_IMAGE=ghcr.io/a158coke/dev-metrics-exporter:latest >/dev/null 2>&1; then
  echo 'exporter accepted mutable latest image authority' >&2
  exit 1
fi
echo 'Yecao unrelated deployment preserves exporter digest and rejects latest: PASS'
echo 'Yecao verifies latest against its frozen identity and preserves the deployment timestamp: PASS'
