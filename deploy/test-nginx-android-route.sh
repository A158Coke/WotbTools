#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FIXTURE="$(mktemp -d)"
HTML_ROOT="$FIXTURE/html"
CONTAINER=""
cleanup() {
  if [[ -n "$CONTAINER" ]]; then docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; fi
  rm -rf "$FIXTURE"
}
trap cleanup EXIT

mkdir -p "$HTML_ROOT/download/"{android,windows} "$HTML_ROOT/.well-known"
printf '<!doctype html><html><body>SPA-index</body></html>' > "$HTML_ROOT/index.html"
printf '{"latestVersionName":"1.0.0","apkUrl":"/download/android/wotbtools-android-v1.0.0.apk"}\n' > "$HTML_ROOT/download/android/version.json"
printf '{"enabled":false}\n' > "$HTML_ROOT/windows-trust.json"
printf '[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"com.wotbtools.app","sha256_cert_fingerprints":["BD:1B:66:9D:79:93:51:A4:E5:96:BC:11:6B:8F:AE:08:43:29:AC:74:7A:F7:8D:EF:61:97:48:FC:B4:28:06:CE"]}}]\n' > "$HTML_ROOT/.well-known/assetlinks.json"
APK=download/android/wotbtools-android-v1.0.0.apk
head -c 2048 /dev/urandom > "$HTML_ROOT/$APK"
chmod -R a+rX "$HTML_ROOT"

# Render only the two upstream placeholders, leaving nginx's runtime variables intact.
sed -e 's|${BACKEND_UPSTREAM}|http://wotb-backend:8090|g' -e 's|${AI_UPSTREAM}|http://127.0.0.1:8089|g' \
  "$ROOT/deploy/tx/nginx/frontend.conf.template" > "$FIXTURE/tx.conf"

request() {
  local expected="$1" path="$2" host="${3:-wotbtools.com}" status
  status="$(curl -sS -D "$FIXTURE/headers" -o "$FIXTURE/body" -w '%{http_code}' -H "Host: $host" "http://$ADDRESS/$path")"
  [[ "$status" == "$expected" ]] || { echo "FAIL ($CONFIG): /$path returned $status, expected $expected" >&2; exit 1; }
}

assert_header() {
  grep -qi "$1" "$FIXTURE/headers" || { echo "FAIL ($CONFIG): expected header $1" >&2; exit 1; }
}

for CONFIG in generic tx; do
  CFG="$ROOT/deploy/nginx/nginx.conf"
  if [[ "$CONFIG" == tx ]]; then CFG="$FIXTURE/tx.conf"; fi
  ARGS=(--add-host grafana:127.0.0.1 --add-host keycloak:127.0.0.1
        --add-host wotb-backend:127.0.0.1 --add-host caddy:127.0.0.1
        -v "$CFG:/etc/nginx/conf.d/default.conf:ro"
        -v "$HTML_ROOT:/usr/share/nginx/html:ro")
  docker run --rm "${ARGS[@]}" --entrypoint nginx nginx:alpine -t
  CONTAINER="$(docker run -d "${ARGS[@]}" -p 127.0.0.1::80 nginx:alpine)"
  ADDRESS="$(docker port "$CONTAINER" 80/tcp)"
  for _ in $(seq 1 30); do
    if curl -fsS -o /dev/null -H 'Host: wotbtools.com' "http://$ADDRESS/index.html" 2>/dev/null; then break; fi
    sleep 1
  done

  for path in download download/ download/android download/android/ download/windows download/windows/; do
    request 200 "$path"
    assert_header 'cache-control: no-cache, no-store, must-revalidate'
    assert_header 'content-type: text/html'
    cmp "$HTML_ROOT/index.html" "$FIXTURE/body"
  done
  for path in download/android/version.json windows-trust.json; do
    request 200 "$path"
    assert_header 'cache-control: no-store'
    assert_header 'content-type: application/json'
    cmp "$HTML_ROOT/$path" "$FIXTURE/body"
    mv "$HTML_ROOT/$path" "$FIXTURE/metadata.json"
    request 404 "$path"
    ! grep -q SPA-index "$FIXTURE/body" || exit 1
    mv "$FIXTURE/metadata.json" "$HTML_ROOT/$path"
  done
  request 200 "$APK"
  cmp "$HTML_ROOT/$APK" "$FIXTURE/body"
  request 404 download/android/nonexistent.apk
  ! grep -q SPA-index "$FIXTURE/body" || exit 1

  if [[ "$CONFIG" == generic ]]; then
    request 200 .well-known/assetlinks.json auth.wotbtools.com
    assert_header 'content-type: application/json'
    cmp "$HTML_ROOT/.well-known/assetlinks.json" "$FIXTURE/body"
  fi

  docker rm -f "$CONTAINER" >/dev/null
  CONTAINER=""
  echo "OK ($CONFIG): SPA routes, cache headers, real JSON and APK, static 404s"
done
