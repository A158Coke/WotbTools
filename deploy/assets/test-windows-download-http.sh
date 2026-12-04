#!/usr/bin/env bash
set -euo pipefail
base=$1/windows/stable/x64
dir=$2/stable/x64
mkdir -p "$dir/1.0.0"
file=WoTBTools-1.0.0-x64-Setup.exe
printf 'fixture installer bytes' > "$dir/$file"
printf '{}' > "$dir/1.0.0/release.json"
printf '{}' > "$dir/download.json"
printf '{}' > "$dir/latest.yml"
printf 'private' > "$dir/acceptance.json"
headers=$(curl -fsS -D - -o /dev/null -H 'Origin: https://wotbtools.com' -r 0-6 "$base/$file")
grep -qi '206 Partial Content' <<<"$headers"
grep -qi 'content-type: application/octet-stream' <<<"$headers"
grep -qi 'cache-control: .*immutable' <<<"$headers"
grep -qi 'access-control-allow-origin: https://wotbtools.com' <<<"$headers"
cmp "$dir/$file" <(curl -fsS "$base/$file")
curl -fsSI "$base/1.0.0/release.json" | grep -qi 'cache-control: .*immutable'
for pointer in latest.yml download.json; do
  curl -fsSI "$base/$pointer" | grep -qi 'cache-control: no-store'
done
for path in acceptance.json missing.exe 1.0.0/other.json; do
  test "$(curl -sS -o /dev/null -w '%{http_code}' "$base/$path")" = 404
done

preview=$2/preview/x64
mkdir -p "$preview"
printf '{}' > "$preview/download.json"
cp "$dir/$file" "$preview/WoTBTools-preview-0.9.0-x64-Setup.exe"
curl -fsSI "$1/windows/preview/x64/download.json" | grep -qi 'cache-control: no-store'
cmp "$dir/$file" <(curl -fsS "$1/windows/preview/x64/WoTBTools-preview-0.9.0-x64-Setup.exe")
test "$(curl -sS -o /dev/null -w '%{http_code}' "$1/windows/preview/x64/latest.yml")" = 404
