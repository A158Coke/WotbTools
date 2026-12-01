#!/usr/bin/env bash
# Run from repo root against the CI-built AI image. All endpoints and images stay local.
set -euo pipefail
image="${1:?AI image}" revision="${2:?build SHA}"
work="$(mktemp -d)"
service=ai-service
label="wotb-fact-$$"
cleanup() {
  docker rm -f "$label" "$label-registry" "$label-source" >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT
docker run -d --name "$label-registry" -p 127.0.0.1::5000 \
  registry:3.0.0@sha256:6c5666b861f3505b116bb9aa9b25175e71210414bd010d92035ff64018f9457e >/dev/null
host="$(docker port "$label-registry" 5000/tcp)"
repo="$host/ai-service"
curl -fsS --retry 15 --retry-all-errors --retry-delay 1 --retry-max-time 30 --max-time 5 \
  "http://$host/v2/" >/dev/null

# The second image changes only the build revision, producing a distinct manifest and image ID.
previous="$(printf '9%.0s' {1..40})"
docker create --name "$label-source" "$image" >/dev/null
docker commit --change "ENV BUILD_COMMIT=$previous" "$label-source" "$repo:previous" >/dev/null
docker tag "$image" "$repo:current"
for tag in previous current; do docker push "$repo:$tag" >/dev/null; done
digest_for() {
  curl -fsSI -H 'Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.index.v1+json' \
    "http://$host/v2/ai-service/manifests/$1" | awk 'tolower($1)=="docker-content-digest:" {gsub("\r", "", $2);print $2}'
}
now_digest="$(digest_for current)"
old_digest="$(digest_for previous)"
[[ "$now_digest" =~ ^sha256:[a-f0-9]{64}$ && "$old_digest" =~ ^sha256:[a-f0-9]{64}$ && "$now_digest" != "$old_digest" ]]
directory="$work/facts"
mkdir "$directory"
ready() {
  endpoint="http://$(docker port "$label" 8080/tcp)/actuator"
  curl -fsS --retry 60 --retry-all-errors --retry-delay 1 --retry-max-time 120 \
    "$endpoint/health/readiness" | jq -e '.status == "UP"' >/dev/null
}
start() {
  cid="$(docker run -d --name "$label" --label "com.docker.compose.service=$service" \
    -e AI_API_KEY=fixture -e KEYCLOAK_ISSUER_URI=http://127.0.0.1/realms/test \
    -p 127.0.0.1::8080 -v "$directory:/run/wotb/deployment-facts:ro" "$repo@$1")"
  ready
}
write_fact() {
  python3 deploy/record-running-deployment.py "$directory" "$service" "$cid" "$1" "$repo@$2"
}
sample() {
  curl -fsS "$endpoint/prometheus" | awk '/^wotb_deployment_timestamp_seconds\{/ {print}'
}
assert_matches() {
  local actual
  actual="$(sample)"
  [[ "$actual" == *"runtime_instance=\"${cid:0:12}\""* && "$actual" == *"revision=\"$1\""* &&
     "$actual" == *"digest=\"$2\""* && "$actual" == *'source="running_container"'* ]]
  python3 - "${actual##* }" "$directory/${cid:0:12}.properties" <<'PY'
from datetime import datetime
from pathlib import Path
import sys
fact = dict(line.split("=", 1) for line in Path(sys.argv[2]).read_text().splitlines())
assert abs(float(sys.argv[1]) - datetime.fromisoformat(fact["deployed_at"].replace("Z", "+00:00")).timestamp()) < 0.001
PY
}
start "$old_digest"
test -z "$(sample)"
write_fact "$previous" "$old_digest"
assert_matches "$previous" "$old_digest"
first="$(sample)"
write_fact "$previous" "$old_digest"
docker restart "$label" >/dev/null
ready
test "$(sample)" = "$first"
docker rm -f "$label" >/dev/null

start "$now_digest"
test -z "$(sample)"
# A merge/build that didn't deploy and a moved latest/digest cannot create a fact.
if write_fact "$previous" "$now_digest" || write_fact "$revision" "$old_digest"; then exit 1; fi
test -z "$(sample)"
write_fact "$revision" "$now_digest"
assert_matches "$revision" "$now_digest"
docker rm -f "$label" >/dev/null

start "$old_digest"
test -z "$(sample)"
write_fact "$previous" "$old_digest"
assert_matches "$previous" "$old_digest"
last="$(sample)"
python3 - "${first##* }" "${last##* }" <<'PY'
import sys
assert float(sys.argv[2]) > float(sys.argv[1])
PY
echo "PASS: runtime digest, revision, empty failures, restart, duplicate observation and rollback generation"
