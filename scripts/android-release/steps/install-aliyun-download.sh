#!/usr/bin/env bash
# Stage and Repair upload the already verified release-staging bytes.
# The dedicated SSH key is limited to the host installer's --receive command.
set -Eeuo pipefail
observe_delta=false
if [[ -n ${DELTA_DIAGNOSTICS:-} && ${DOWNLOAD_NAME:-} == *.vcdiff ]]; then
  source scripts/android-release/delta-observe.sh
  observe_delta=true
  delta_diag record delta_aliyun started
  trap 'delta_diag_exit delta_aliyun "$?"' EXIT
fi
umask 077
: "${ALI_HOST:?}" "${ALI_USER:?}" "${ALI_KEY:?}" "${ALI_HOST_KEY:?}"
[[ $ALI_HOST_KEY =~ ^ssh-ed25519\ [A-Za-z0-9+/]+=*$ ]]
[[ $ALI_PORT =~ ^[0-9]+$ ]]
name=${DOWNLOAD_NAME:?}
sha=${DOWNLOAD_SHA:?}
[[ $name =~ ^wotbtools-android-(v[0-9]+\.[0-9]+\.[0-9]+\.apk|delta-[0-9]+-[0-9]+-[0-9a-f]{64}\.vcdiff)$ ]]
[[ $sha =~ ^[a-f0-9]{64}$ ]]
file="release-staging/$name"
size=$(stat -c %s "$file")
[[ $size -gt 0 && ! -L $file && -f $file ]]
tmp=$(mktemp -d "${RUNNER_TEMP:?}/aliyun-upload.XXXXXXXX")
cleanup() {
  local rc=$?
  rm -rf -- "$tmp"
  if [[ $observe_delta == true ]]; then delta_diag_exit delta_aliyun "$rc"; fi
}
trap cleanup EXIT
printf '%s\n' "$ALI_KEY" > "$tmp/key"
unset ALI_KEY
printf 'android-download-origin %s\n' "$ALI_HOST_KEY" > "$tmp/known_hosts"
install_rc=0
timeout --foreground 25m ssh -F /dev/null -T -p "$ALI_PORT" -l "$ALI_USER" -i "$tmp/key" \
  -o IdentitiesOnly=yes -o BatchMode=yes -o ForwardAgent=no -o StrictHostKeyChecking=yes \
  -o HostKeyAlias=android-download-origin -o "UserKnownHostsFile=$tmp/known_hosts" \
  -o GlobalKnownHostsFile=/dev/null -o ConnectTimeout=15 -o ServerAliveInterval=30 \
  -o ServerAliveCountMax=3 -- "$ALI_HOST" "install $name $size $sha" < "$file" || install_rc=$?
if (( install_rc )) && [[ $name != *.vcdiff ]]; then exit "$install_rc"; fi
verify_rc=0
bash deploy/assets/verify-android-download.sh --replica aliyun "$name" "$size" "$sha" || verify_rc=$?
if (( verify_rc == 65 )); then exit "$verify_rc"; fi
if (( install_rc )); then exit "$install_rc"; fi
exit "$verify_rc"
