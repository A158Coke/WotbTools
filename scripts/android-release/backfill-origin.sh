#!/usr/bin/env bash
# Read Android metadata and atomically compare-and-swap the live manifest under the host deploy lock.
set -euo pipefail
action="$1"; dir="$2"; lock="$3"; name="$4"; wait_secs="$5"
[[ "$name" == version.json || "$name" =~ ^wotbtools-android-v[0-9]+\.[0-9]+\.[0-9]+(\.delta-[0-9]+)?\.staging\.json$ ]] || exit 2
[[ "$wait_secs" =~ ^[1-9][0-9]*$ ]] || exit 2
[ -f "$lock" ] && [ -w "$lock" ] || exit 2
exec 9>>"$lock"
flock -w "$wait_secs" 9
[ -d "$dir" ] && [ -x "$dir" ] || exit 2
path="$dir/$name"
[ -f "$path" ] && [ ! -L "$path" ] && [ -s "$path" ] && [ "$(stat -c %s -- "$path")" -le 32768 ] || exit 2
case "$action" in
  read)
    [ "$#" -eq 5 ] || exit 2
    base64 -w0 -- "$path"
    ;;
  write)
    [ "$#" -eq 8 ] && [ "$name" = version.json ] || exit 2
    before="$6"; after="$7"; payload="$8"
    [[ "$before" =~ ^[a-f0-9]{64}$ && "$after" =~ ^[a-f0-9]{64}$ ]] || exit 2
    actual="$(sha256sum < "$path")"; actual="${actual%% *}"
    [ "$actual" = "$after" ] && exit 0
    if [ "$actual" != "$before" ]; then
      echo "Production manifest changed after readback" >&2
      exit 65
    fi
    tmp="$(mktemp "$dir/.android-manifest.XXXXXXXX")"
    trap 'rm -f -- "$tmp"' EXIT
    printf '%s' "$payload" | base64 -d > "$tmp"
    actual="$(sha256sum < "$tmp")"; actual="${actual%% *}"
    [ "$actual" = "$after" ] && [ -s "$tmp" ] && [ "$(stat -c %s -- "$tmp")" -le 32768 ] || exit 2
    chmod 0644 "$tmp"
    mv -T -- "$tmp" "$path"
    ;;
  *) exit 2 ;;
esac
