#!/usr/bin/env bash
# Verifies JSON compression at the asset origin against the pinned Caddy image.
# Every representation (identity, gzip, zstd) must carry Vary: Accept-Encoding
# alongside Origin; compressed responses must decompress to the exact source
# bytes; and clients that did not ask for compression must stay unencoded.
set -euo pipefail

base=${1:?usage: test-json-compression.sh <base-url> <url-path> <fixture>}
path=${2:?usage: test-json-compression.sh <base-url> <url-path> <fixture>}
fixture=${3:?usage: test-json-compression.sh <base-url> <url-path> <fixture>}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Caddy's default minimum_length is 512 bytes; the fixture must clear it.
test "$(wc -c < "$fixture")" -gt 512

request() {
  local label=$1 encoding=$2
  if [ "$encoding" = none ]; then
    curl -fsS --max-time 10 -D "$work/$label.headers" -o "$work/$label.body" "$base$path"
  else
    curl -fsS --max-time 10 -H "Accept-Encoding: $encoding" \
      -D "$work/$label.headers" -o "$work/$label.body" "$base$path"
  fi
  # Caddy v2.10.2 only adds Vary: Accept-Encoding when it actually encodes
  # (encode.go init), so the explicit header must also cover identity responses.
  grep -Eqi '^vary:.*accept-encoding' "$work/$label.headers"
  grep -Eqi '^vary:.*origin' "$work/$label.headers"
}

assert_no_content_encoding() {
  local label=$1
  if grep -Eqi '^content-encoding:' "$work/$label.headers"; then
    echo "unexpected Content-Encoding for $label representation" >&2
    exit 1
  fi
}

request identity identity
assert_no_content_encoding identity
cmp "$fixture" "$work/identity.body"

request gzip gzip
grep -Eqi '^content-encoding: gzip[[:space:]]*$' "$work/gzip.headers"
gzip -dc "$work/gzip.body" > "$work/gzip.decoded"
cmp "$fixture" "$work/gzip.decoded"

request zstd zstd
grep -Eqi '^content-encoding: zstd[[:space:]]*$' "$work/zstd.headers"
zstd -dc "$work/zstd.body" > "$work/zstd.decoded"
cmp "$fixture" "$work/zstd.decoded"

request plain none
assert_no_content_encoding plain
cmp "$fixture" "$work/plain.body"

echo "JSON compression and Vary: PASS"