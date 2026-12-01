#!/usr/bin/env bash
# Exercise the production transaction with a service failure and simulated timer expiry.
# The private mount and network namespaces isolate every absolute path it owns.
set -euo pipefail
if [[ ${1:-} != --inside ]]; then
    exec unshare --mount --net --propagation private -- bash "$0" --inside
fi
[[ "$(readlink /proc/self/ns/mnt)" != "$(readlink /proc/1/ns/mnt)" ]]
[[ "$(readlink /proc/self/ns/net)" != "$(readlink /proc/1/ns/net)" ]]
[[ "$(findmnt -no PROPAGATION /)" == private ]]
source_dir=$(cd "$(dirname "$0")/../roles/worker_network/files" && pwd)
for target in /etc /run /var/lib /usr/sbin; do mount -t tmpfs tmpfs "$target"; done
# Ubuntu Noble mounts /run noexec; exercise the same interpreter invocation as the role.
mount -o remount,noexec /run
printf 'root:x:0:0:root:/root:/bin/bash\n' > /etc/passwd
printf 'root:x:0:\n' > /etc/group
stage=/run/wotb-worker-network
state=/var/lib/wotb-worker
mock=/usr/sbin/worker-test
mkdir -p "$stage" "$state" "$mock" /etc/systemd/system /etc/wireguard /etc/ssh/sshd_config.d
export PATH="$mock:/usr/bin:/bin"
printf '#!/bin/bash\nexit 0\n' > /usr/sbin/sshd
printf '#!/bin/bash\nexit 0\n' > "$mock/wg-quick"
cat > "$mock/systemctl" <<'MOCK'
#!/bin/bash
set -eu
service=${!#}
marker=/usr/sbin/worker-test/$service
case "$1" in
    is-active) test -e "$marker.active";;
    show) if [[ -e /usr/sbin/worker-test/$2.active ]]; then echo waiting; else echo dead; fi;;
    is-enabled) test -e "$marker.enabled";;
    start|restart|reload-or-restart)
        if [[ -e "$marker.fail-once" ]]; then rm "$marker.fail-once"; exit 1; fi
        touch "$marker.active"
        if [[ $service == wotb-worker-firewall ]]; then nft -f /var/lib/wotb-worker/firewall.nft; fi
        ;;
    daemon-reload|reload) ;;
    stop) rm -f "$marker.active";;
    enable) touch "$marker.enabled";;
    disable) rm -f "$marker.enabled";;
    *) exit 2;;
esac
MOCK
cat > "$mock/systemd-run" <<'MOCK'
#!/bin/bash
set -eu
for arg in "$@"; do
    case "$arg" in --unit=*) touch "/usr/sbin/worker-test/${arg#--unit=}.timer.active";; esac
done
[[ "${*: -3:2}" == '/run/wotb-worker-network/transaction restore' && "${!#}" == wotb-worker-network-rollback-* ]]
MOCK
cat > "$mock/nft" <<'MOCK'
#!/bin/bash
set -eu
table=/usr/sbin/worker-test/owned-table
case "$1" in
    list|-s) cat "$table";;
    -c) test -r "$3";;
    -f) sed -n '/^table inet wotb_worker/,$p' "$2" > "$table";;
    *) exit 2;;
esac
MOCK
chmod 755 "$mock"/{systemctl,systemd-run,nft,wg-quick} /usr/sbin/sshd
install -m 700 "$source_dir/network-transaction" "$stage/transaction"
wg=/etc/wireguard/wg-worker.conf
ssh=/etc/ssh/sshd_config.d/00-wotb-worker.conf
unit=/etc/systemd/system/wotb-worker-firewall.service
printf 'prior identity\n' > "$wg"
printf 'prior SSH policy\n' > "$ssh"
printf 'table inet wotb_worker { # prior live policy\n}\n' > "$mock/owned-table"
cp "$mock/owned-table" "$state/firewall.live"
touch "$mock/wg-quick@wg-worker.enabled" "$mock/wg-quick@wg-worker.active"
/bin/bash "$stage/transaction" arm 1 1 1
timer=$(cat "$stage/timer")
test -e "$mock/$timer.timer.active"
printf 'new WG config\n' > "$stage/wg.conf"
printf 'new SSH policy\n' > "$stage/sshd.conf"
printf 'table inet wotb_worker { # candidate\n}\n' > "$stage/firewall.nft"
cp "$source_dir/firewall.service" "$stage/firewall.service"
touch "$mock/wg-quick@wg-worker.fail-once"
if /bin/bash "$stage/transaction" apply; then echo 'injected WG failure was missed' >&2; exit 1; fi
grep -qx 'new SSH policy' "$ssh"
grep -q candidate "$mock/owned-table"
test -e "$mock/wotb-worker-firewall.enabled"
# No new SSH session is available. This is the exact command scheduled locally.
/bin/bash "$stage/transaction" restore different-transaction
test -e "$stage/armed"
/bin/bash "$stage/transaction" restore "$timer"
grep -qx 'prior identity' "$wg"
grep -qx 'prior SSH policy' "$ssh"
cmp -s "$mock/owned-table" "$state/firewall.live"
test -e "$mock/wg-quick@wg-worker.enabled" && test -e "$mock/wg-quick@wg-worker.active"
test ! -e "$mock/wotb-worker-firewall.enabled" && test ! -e "$unit"
test ! -e "$mock/$timer.timer.active" && test ! -e "$stage"
echo 'Worker network rollback restored SSH, WireGuard and the prior live firewall after injected WG failure.'
