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

mkdir -p "$HTML_ROOT/download/"{android,windows} "$HTML_ROOT/.well-known" "$HTML_ROOT/assets" "$HTML_ROOT/wasm/0123456789abcdef0123456789abcdef01234567"
printf '<!doctype html><html><body>SPA-index</body></html>' > "$HTML_ROOT/index.html"
python3 - "$HTML_ROOT" <<'PY'
import pathlib, sys
root = pathlib.Path(sys.argv[1])
pad = "wotbtools-" * 260
(root / "static-page.html").write_text(f"<!doctype html><html><body>{pad}</body></html>", encoding="utf-8")
(root / "assets/app.js").write_text(f"export const payload = {pad!r};\n", encoding="utf-8")
(root / "assets/app.css").write_text(f"/* {pad} */\nbody {{ margin: 0; }}\n", encoding="utf-8")
(root / "assets/locale.json").write_text(f'{{"payload":"{pad}"}}\n', encoding="utf-8")
(root / "wasm/0123456789abcdef0123456789abcdef01234567/engine.wasm").write_bytes(b"\x00asm\x01\x00\x00\x00" + b"WOTB" * 600)
PY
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

  # 核对静态 HTML/JS/CSS/WASM 经过代理（Via: 1.1 Caddy）时的 gzip、Vary 与 MIME 头。
  for spec in \
    "static-page.html|text/html" \
    "assets/app.js|(text|application)/javascript" \
    "assets/app.css|text/css" \
    "assets/locale.json|application/json" \
    "wasm/0123456789abcdef0123456789abcdef01234567/engine.wasm|application/wasm"; do
    path="${spec%%|*}"
    mime="${spec#*|}"
    status="$(curl -sS -D "$FIXTURE/headers" -o "$FIXTURE/body.gz" -w '%{http_code}' \
      -H "Host: wotbtools.com" -H "Accept-Encoding: gzip" -H "Via: 1.1 Caddy" "http://$ADDRESS/$path")"
    [[ "$status" == 200 ]] || { echo "FAIL ($CONFIG): gzip GET /$path returned $status" >&2; exit 1; }
    grep -qi '^content-encoding:.*gzip' "$FIXTURE/headers" || { echo "FAIL ($CONFIG): /$path missing Content-Encoding: gzip" >&2; exit 1; }
    grep -qi '^vary:.*accept-encoding' "$FIXTURE/headers" || { echo "FAIL ($CONFIG): /$path missing Vary: Accept-Encoding" >&2; exit 1; }
    grep -qiE "^content-type:.*($mime)" "$FIXTURE/headers" || { echo "FAIL ($CONFIG): /$path unexpected Content-Type (expected $mime)" >&2; exit 1; }
    gzip -dc "$FIXTURE/body.gz" | cmp - "$HTML_ROOT/$path" || { echo "FAIL ($CONFIG): /$path gunzipped payload mismatch" >&2; exit 1; }
  done

  # 核对 API / AI 反代块显式关闭 gzip（gzip 仅用于静态资源，不扩大到业务 API 与 SSE）。
  python3 - "$CFG" "$CONFIG" <<'PY'
import pathlib, re, sys
cfg_text = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")
config_name = sys.argv[2]

def extract_block(text, header_pattern):
    match = re.search(header_pattern, text)
    if not match:
        return None
    depth = 1
    idx = match.end()
    while idx < len(text) and depth > 0:
        ch = text[idx]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
        idx += 1
    return text[match.end():idx - 1] if depth == 0 else None

required_blocks = [r"location\s+/api/\s*\{"]
if config_name == "tx":
    required_blocks.append(r"location\s+\^~\s+/api/ai/\s*\{")
for pattern in required_blocks:
    body = extract_block(cfg_text, pattern)
    if body is None:
        sys.exit(f"FAIL ({config_name}): missing expected location block {pattern}")
    if not re.search(r"^\s*gzip\s+off\s*;", body, re.M):
        sys.exit(f"FAIL ({config_name}): {pattern} must explicitly declare 'gzip off;'")
    if "/api/ai/" in pattern and not re.search(r"^\s*proxy_buffering\s+off\s*;", body, re.M):
        sys.exit(f"FAIL ({config_name}): /api/ai/ must explicitly declare 'proxy_buffering off;'")
PY

  if [[ "$CONFIG" == generic ]]; then
    request 200 .well-known/assetlinks.json auth.wotbtools.com
    assert_header 'content-type: application/json'
    cmp "$HTML_ROOT/.well-known/assetlinks.json" "$FIXTURE/body"
  fi

  docker rm -f "$CONTAINER" >/dev/null
  CONTAINER=""
  echo "OK ($CONFIG): SPA routes, cache headers, real JSON and APK, static 404s"
done
