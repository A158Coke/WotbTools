set -eu
fail() { echo "Worker preflight: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail "root or non-interactive sudo is required"
stage=/run/wotb-worker-network
if [ -e /var/lib/wotb-worker/network-rollback ] || [ -L /var/lib/wotb-worker/network-rollback ]; then
    fail "Network recovery is pending; inspect the host timer or wotb-worker-network-recovery.service"
fi
if [ -e "$stage" ] || [ -L "$stage" ]; then
    [ ! -L "$stage" ] && [ -d "$stage" ] && [ "$(stat -c '%u:%g:%a' "$stage")" = 0:0:700 ] ||
        fail "unsafe network recovery directory"
    if findmnt -rn -o TARGET | grep -Eq '^/run/wotb-worker-network(/|$)'; then
        fail "mounted filesystem in network recovery workspace"
    fi
    if [ -e "$stage/armed" ] || [ -L "$stage/armed" ]; then
        fail "Network recovery is pending; wait for the host timer or inspect the existing recovery transaction"
    fi
    if [ -e "$stage/timer" ]; then
        [ -f "$stage/timer" ] && [ ! -L "$stage/timer" ] || fail "unsafe network recovery timer file"
        timer=$(cat "$stage/timer")
        printf '%s\n' "$timer" | grep -Eq '^wotb-worker-network-rollback-[0-9]+$' || fail "invalid recovery timer identifier"
        if systemctl is-active --quiet "$timer.timer" || systemctl is-active --quiet "$timer.service"; then
            fail "Network recovery is pending; wait for the existing host timer"
        fi
    fi
    [ -f /var/lib/wotb-worker/identity ] || fail "unowned network recovery directory"
    # Only a root-owned snapshot interrupted before arming can be discarded.
    unsafe=$(find "$stage" -xdev \( ! -user root -o ! -group root -o -perm /022 \
        -o \( ! -type f ! -type d \) -o \( -type f -links +1 \) \
        -o \( -type d ! -path "$stage" ! -path "$stage/old" \) \) -print -quit)
    [ -z "$unsafe" ] || fail "unsafe type or permissions in interrupted network staging"
    for entry in "$stage"/* "$stage"/.[!.]* "$stage"/..?*; do
        [ -e "$entry" ] || continue
        case "${entry##*/}" in
            old) [ -d "$entry" ] || fail "unsafe backup directory";;
            transaction|changes|timer) [ -f "$entry" ] || fail "unsafe network staging file";;
            *) fail "unexpected file in interrupted network staging: ${entry##*/}";;
        esac
    done
    echo staging-unarmed
fi
. /etc/os-release
[ "$ID:$VERSION_ID:$(uname -m)" = ubuntu:24.04:x86_64 ] || fail "expected Ubuntu 24.04 amd64"
[ "$(cat /proc/1/comm)" = systemd ] || fail "systemd must be PID 1"
for cmd in apt-get ip ss systemctl findmnt; do command -v "$cmd" >/dev/null || fail "missing $cmd"; done
[ "$(findmnt -no FSTYPE /run)" = tmpfs ] || fail "/run must be tmpfs"
[ "$(df -Pk /var/lib | awk 'END {print $4}')" -ge 1048576 ] || fail "less than 1 GiB free under /var/lib"
state=/var/lib/wotb-worker
for path in /var/lib "$state" "$state/identity" "$state/network-transaction" /etc/ssh/sshd_config.d /etc/wireguard /etc/wireguard/wg-worker.conf /etc/systemd/system/wotb-worker-firewall.service /etc/systemd/system/wotb-worker-network-recovery.service; do
    [ ! -L "$path" ] || fail "unexpected symlink at $path"
done
if [ -e "$state/identity" ]; then
    [ "$(stat -c '%u:%g:%a' "$state")" = 0:0:700 ] || fail "unsafe ownership directory"
    [ "$(stat -c '%u:%g:%a:%F' "$state/identity")" = '0:0:600:regular file' ] || fail "unsafe identity file"
    [ "$(cat "$state/identity")" = "$node $public_key" ] || fail "node identity differs from the registered identity"
    if [ -e /etc/wireguard/wg-worker.conf ]; then
        installed_pub=$(awk -F ' = ' '$1=="PrivateKey" {print $2}' /etc/wireguard/wg-worker.conf | wg pubkey) || fail "invalid persistent WireGuard identity"
        [ "$installed_pub" = "$public_key" ] || fail "persistent WireGuard identity differs; rotation needs separate approval"
    fi
    if ip link show wg-worker >/dev/null 2>&1; then
        live_pub=$(wg show wg-worker public-key) || fail "unrecognized wg-worker interface"
        [ "$live_pub" = "$public_key" ] || fail "live wg-worker identity differs from the registered identity"
    fi
    echo owned
else
    for path in /var/lib/postgresql /var/lib/mysql /var/lib/redis /var/lib/mongodb /var/lib/rabbitmq \
        /var/lib/kubelet /etc/kubernetes /var/lib/containers/storage "$state" /etc/komodo /var/lib/docker /etc/docker/daemon.json /var/lib/containerd \
        /usr/local/bin/periphery /etc/alloy/config.alloy /etc/ssh/sshd_config.d/00-wotb-worker.conf \
        /etc/systemd/system/wotb-worker-firewall.service /etc/systemd/system/wotb-worker-network-recovery.service /etc/wireguard/*.conf /opt/wotb-*; do
        [ ! -e "$path" ] && [ ! -L "$path" ] || fail "unowned host state: $path"
    done
    ! ip link show wg-worker >/dev/null 2>&1 || fail "wg-worker already exists"
    if command -v nft >/dev/null && nft list table inet wotb_worker >/dev/null 2>&1; then
        fail "unowned nftables table inet wotb_worker"
    fi
    # Ubuntu's DNS stub and SSH socket activation are expected. Other loopback
    # listeners (including local databases and :8120) still indicate prior ownership.
    foreign=$(ss -Hlnpt | awk -v port="$port" '
        $4 ~ (":" port "$") && /"sshd"|"systemd",pid=1,/ {next}
        /"systemd-resolved?"/ && ($4 ~ /^127\.0\.0\.(53|54)(%lo)?:53$/ || $4 ~ /:535[35]$/) {next}
        {print $4}')
    [ -z "$foreign" ] || fail "unexpected TCP listeners: $foreign"
    ephemeral_range=$(cat /proc/sys/net/ipv4/ip_local_port_range)
    foreign=$(ss -Hlnup | awk -v ephemeral="$ephemeral_range" '
        BEGIN {split(ephemeral, limits, /[[:space:]]+/)}
        {n=split($4, addr, ":"); local_port=addr[n]+0}
        /"systemd-resolved?"|"chronyd"|"systemd-timesync?d?"/ && local_port >= limits[1] && local_port <= limits[2] {next}
        /"systemd-resolved?"/ && ($4 ~ /^127\.0\.0\.(53|54)(%lo)?:53$/ || $4 ~ /:535[35]$/) {next}
        /"systemd-networkd?"|"dhclient"|"NetworkManager"/ && $4 ~ /:(68|546)$/ {next}
        /"chronyd"|"systemd-timesync?d?"/ && $4 ~ /:(123|323)$/ {next}
        {print $4}')
    [ -z "$foreign" ] || fail "unexpected UDP listeners: $foreign"
    echo fresh
fi
sources=$(apt-get --print-uris -o Debug::NoLocking=1 update | sed -n "s|^'https\{0,1\}://\([^/':]*\).*|\1|p" | sort -u)
[ -n "$sources" ] || fail "no HTTP(S) APT source is configured"
for server in $sources; do getent ahostsv4 "$server" >/dev/null || fail "cannot resolve APT source $server"; done
date +%s
