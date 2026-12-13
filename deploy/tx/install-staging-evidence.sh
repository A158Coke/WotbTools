#!/usr/bin/env bash
set -Eeuo pipefail

fail(){ echo "install staging evidence: FAIL: $*" >&2; exit 1; }
for cmd in flock ln chmod sha256sum stat mktemp cp cmp; do command -v "$cmd" >/dev/null || fail "missing command: $cmd"; done

source_file=''; dest_dir=''; lock_file=''; expected_sha=''; expected_size=''; preflight=false
wait_secs="${EVIDENCE_LOCK_WAIT_SEC:-900}"
while [ $# -gt 0 ]; do
  case "$1" in
    --source) source_file="${2:-}"; shift 2 ;;
    --dest-dir) dest_dir="${2:-}"; shift 2 ;;
    --lock) lock_file="${2:-}"; shift 2 ;;
    --expect-sha) expected_sha="${2:-}"; shift 2 ;;
    --expect-size) expected_size="${2:-}"; shift 2 ;;
    --preflight) preflight=true; shift ;;
    *) fail "unknown argument: $1" ;;
  esac
done
[ -n "$source_file" ] && [ -n "$dest_dir" ] && [ -n "$lock_file" ] \
  || fail "usage: --source <file> --dest-dir <served dir> --lock <host lock>"

case "${source_file##*/}" in
  *.staging.json) kind=evidence ;;
  wotbtools-android-delta-*.vcdiff)
    [[ "${source_file##*/}" =~ ^wotbtools-android-delta-[0-9]+-[0-9]+-[0-9a-f]{64}\.vcdiff$ ]] \
      || fail "invalid immutable delta name: $source_file"
    kind=delta ;;
  *) fail "refusing to install a non-evidence file: $source_file" ;;
esac
[[ "$wait_secs" =~ ^[0-9]+$ ]] || fail "invalid lock deadline"
if [ "$kind" = delta ]; then
  address="${source_file%.vcdiff}"; address="${address##*-}"
  [ -z "$expected_sha" ] || [ "$expected_sha" = "$address" ] || fail "delta address and expected digest differ"
  expected_sha="$address"
fi
if [[ -n $expected_size ]]; then
  [[ "$expected_size" =~ ^[1-9][0-9]{0,9}$ && "$expected_sha" =~ ^[0-9a-f]{64}$ ]] || fail "invalid expected bytes"
elif [[ $preflight == true || ( $kind = evidence && -n $expected_sha ) ]]; then
  fail "expected bytes are required"
fi
if [[ $preflight == false ]]; then
  [ -f "$source_file" ] && [ ! -L "$source_file" ] && [ -s "$source_file" ] \
    || fail "incoming evidence is missing, empty or not a regular file"
fi
[ -f "$lock_file" ] && [ -w "$lock_file" ] || fail "host deploy lock is missing or not writable: $lock_file"
name="${source_file##*/}"
dest="$dest_dir/$name"
exec 9>>"$lock_file"
flock -w "$wait_secs" 9 \
  || fail "timed out after ${wait_secs}s waiting for $lock_file (holder diagnostics: deploy/tx/with-deploy-lock.sh)"
[ -d "$dest_dir" ] || fail "served destination directory is missing after acquiring the lock: $dest_dir"
[ ! "$source_file" -ef "$dest" ] || fail "incoming scratch aliases the served artifact"
if [ -n "$expected_size" ] && { [ -e "$dest" ] || [ -L "$dest" ]; }; then
  if ! { [ -f "$dest" ] && [ ! -L "$dest" ] && [ "$(stat -c %s "$dest")" = "$expected_size" ] &&
      [ "$(sha256sum "$dest" | awk '{print $1}')" = "$expected_sha" ]; }; then
    echo "immutable $kind conflict: $dest" >&2
    exit 65
  fi
fi

check_capacity() {
  local incoming_size=$1 total=0 size existing
  if [ "$kind" != delta ] || [ -e "$dest" ]; then return 0; fi
  for existing in "$dest_dir"/wotbtools-android-delta-*.vcdiff; do
    [ -f "$existing" ] || continue
    size="$(stat -c '%s' "$existing")"
    total=$((total + size))
    [ "$total" -le 1073741824 ] || fail "immutable delta storage limit exceeded"
  done
  [ "$incoming_size" -le $((1073741824 - total)) ] || fail "immutable delta storage limit exceeded"
}

if [ "$preflight" = true ]; then
  check_capacity "$expected_size"
  exit 0
fi
tmp="$(mktemp "$dest_dir/.android-evidence.XXXXXXXX")"
trap 'rm -f -- "$tmp"' EXIT
cp -- "$source_file" "$tmp"
chmod 0644 "$tmp"
incoming_size="$(stat -c '%s' "$tmp")"
if [ -n "$expected_size" ]; then
  [ "$incoming_size" = "$expected_size" ] || fail "incoming artifact has the wrong length"
fi
if [ -n "$expected_sha" ]; then
  [ "$(sha256sum "$tmp" | awk '{print $1}')" = "$expected_sha" ] || fail "incoming artifact has the wrong SHA-256"
fi
check_capacity "$incoming_size"
if ! ln -T -- "$tmp" "$dest" 2>/dev/null; then
  if ! { [ -f "$dest" ] && [ ! -L "$dest" ] && cmp -s "$tmp" "$dest"; }; then
    if [ -e "$dest" ] || [ -L "$dest" ]; then echo "immutable $kind conflict: $dest" >&2; exit 65; fi
    fail "cannot link immutable $kind to $dest"
  fi
fi
rm -f -- "$source_file"
echo "staging artifact installed: $dest sha256=$(sha256sum "$dest" | awk '{print $1}')"
