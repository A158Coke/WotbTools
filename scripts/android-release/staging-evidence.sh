#!/usr/bin/env bash
set -Eeuo pipefail

if [ "${1:-}" = read ] || [ "${1:-}" = read-patch ]; then
  action="$1"
  dir="$2"; lock="$3"; name="$4"
  if [ "$action" = read ]; then
    [[ "$name" =~ ^wotbtools-android-v[0-9]+\.[0-9]+\.[0-9]+\.staging\.json$ ]] || exit 2
  else
    [[ "$name" =~ ^wotbtools-android-delta-[0-9]+-[0-9]+-[0-9a-f]{64}\.vcdiff$ ]] || exit 2
  fi
  [ -f "$lock" ] && [ -w "$lock" ] || exit 2
  wait_secs="${EVIDENCE_LOCK_WAIT_SEC:-25}"
  [[ "$wait_secs" =~ ^[0-9]+$ ]] || exit 2
  exec 9>>"$lock"
  flock -w "$wait_secs" 9 || exit 2
  [ -d "$dir" ] && [ -r "$dir" ] && [ -x "$dir" ] || exit 2
  path="$dir/$name"
  if [ ! -e "$path" ] && [ ! -L "$path" ]; then exit 44; fi
  [ -f "$path" ] && [ ! -L "$path" ] && [ -s "$path" ] && [ -r "$path" ] || exit 2
  if [ "$action" = read-patch ]; then
    expected_sha="$5"; expected_size="$6"
    [[ "$expected_sha" =~ ^[0-9a-f]{64}$ && "$expected_size" =~ ^[0-9]+$ ]] || exit 2
    [ "$(sha256sum "$path" | awk '{print $1}')" = "$expected_sha" ] && [ "$(stat -c '%s' "$path")" = "$expected_size" ] || exit 2
    exit 0
  fi
  cat -- "$path"
  exit
fi

mode="${1:-}"
if { [ "$mode" != collect ] && [ "$mode" != collect-required ]; } || [ $# -ne 3 ]; then
  echo 'usage: staging-evidence.sh collect <name> <output>' >&2; exit 2
fi
name="$2"; output="$3"
[[ "$name" =~ ^wotbtools-android-v[0-9]+\.[0-9]+\.[0-9]+\.staging\.json$ ]] || exit 2
tmp="$(mktemp -d "${RUNNER_TEMP:?}/staging-origins.XXXXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT
deadline=$((SECONDS + 240))
read_replica() {
  local label="$1" action="$2" artifact="$3" sha="${4:-}" size="${5:-}"
  local host user port key host_key dir lock left rc=0
  if [ "$label" = tx1 ]; then
    host="${TX1_SSH_HOST:-}"; user="${TX1_SSH_USER:-}"; port="${TX1_SSH_PORT:-}"
    key="${TX1_SSH_KEY:-}"; host_key="${TX1_SSH_HOST_KEY:-}"
    dir=/opt/wotb-tx/android-release; lock=/opt/wotb-tx/.deploy.lock
  else
    host="${TX2_SSH_HOST:-}"; user="${TX2_SSH_USER:-}"; port="${TX2_SSH_PORT:-}"
    key="${TX2_SSH_KEY:-}"; host_key="${TX2_SSH_HOST_KEY:-}"
    dir=/opt/wotb-tx2/runtime-content/android-release; lock=/opt/wotb-tx2/.deploy.lock
  fi
  [[ $host && $user && $key && $port =~ ^[0-9]{1,5}$ && $host_key =~ ^ssh-ed25519\ [A-Za-z0-9+/]+=*$ ]] || {
    echo "$label: UNREACHABLE (missing or invalid pinned SSH configuration)" >&2; return 1;
  }
  left=$((deadline - SECONDS))
  (( left > 4 )) || return 1
  if (( left > 40 )); then left=40; fi
  umask 077
  printf '%s\n' "$key" > "$tmp/key"
  printf '%s %s\n' "$label-android-origin" "$host_key" > "$tmp/known_hosts"
  timeout -k 1 "$left" ssh -F /dev/null -T -i "$tmp/key" -p "$port" \
    -o IdentitiesOnly=yes -o BatchMode=yes -o ForwardAgent=no -o StrictHostKeyChecking=yes \
    -o "HostKeyAlias=$label-android-origin" -o "UserKnownHostsFile=$tmp/known_hosts" \
    -o GlobalKnownHostsFile=/dev/null -o ConnectTimeout=10 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 \
    -- "$user@$host" "timeout -k 1 $((left - 2)) env EVIDENCE_LOCK_WAIT_SEC=$((left - 4)) bash -s -- '$action' '$dir' '$lock' '$artifact' '$sha' '$size'" \
    < "$0" || rc=$?
  return "$rc"
}
for node in tx1 tx2; do
  rc=0
  read_replica "$node" read "$name" > "$tmp/$node" || rc=$?
  case "$rc" in
    0) python3 -m json.tool "$tmp/$node" >/dev/null || { echo "$node: PRESENT_INVALID" >&2; exit 1; }; echo "$node: PRESENT" >&2 ;;
    44) rm -f "$tmp/$node"; echo "$node: MISSING" >&2 ;;
    *) echo "$node: UNREACHABLE or PRESENT_INVALID (rc=$rc)" >&2; exit 1 ;;
  esac
done
if [ "$mode" = collect-required ] && { [ ! -f "$tmp/tx1" ] || [ ! -f "$tmp/tx2" ]; }; then
  echo 'both origins must contain immutable evidence' >&2; exit 1
fi
if [ -f "$tmp/tx1" ] && [ -f "$tmp/tx2" ]; then
  cmp -s "$tmp/tx1" "$tmp/tx2" || { echo 'CONFLICT: origin staging evidence differs' >&2; exit 3; }
fi
if [ "$mode" = collect-required ]; then
  PYTHONPATH=scripts/android-release python3 - "$tmp/tx1" > "$tmp/patches" <<'PY'
import json, sys
from delta_artifact import validate
with open(sys.argv[1], encoding='utf-8') as stream:
    staged = json.load(stream)
if 'apkSizeBytes' in staged or staged.get('patches', []) != []:
    for patch in validate(staged, staged['versionCode'], staged['sha256'], staged.get('apkSizeBytes')):
        print(patch['url'].rsplit('/', 1)[-1], patch['sha256'], patch['size'])
PY
  while read -r patch sha size; do
    for node in tx1 tx2; do
      read_replica "$node" read-patch "$patch" "$sha" "$size" \
        || { echo "$node: immutable patch unavailable or mismatched" >&2; exit 1; }
    done
  done < "$tmp/patches"
fi
if [ -f "$tmp/tx1" ]; then cp "$tmp/tx1" "$output"; echo 200
elif [ -f "$tmp/tx2" ]; then cp "$tmp/tx2" "$output"; echo 200
else rm -f -- "$output"; echo 404
fi
