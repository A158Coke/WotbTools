"""Fault injection restricted to the two disposable QEMU guests created by this lab."""

import base64
import concurrent.futures
import json
from pathlib import Path
import re
import subprocess
import time


def fresh_arch_fault(worker, invocation):
    inventory = Path(invocation.argv[invocation.argv.index("--inventory-dir") + 1])
    name = invocation.argv[invocation.argv.index("--name") + 1]
    profile = inventory / (name + ".json")
    original = profile.read_bytes()
    node = json.loads(original)
    key = bytearray(base64.b64decode(node["peer_public_key"], validate=True))
    key[0] ^= 1
    node["peer_public_key"] = base64.b64encode(key).decode()
    profile.write_text(json.dumps(node))
    try:
        invocation("wrong peer key on the authorizing interface", expected=False,
                   reason=r"WireGuard peer public key differs on the interface")
    finally:
        profile.write_bytes(original)
    worker.ssh("test", "!", "-e", "/var/lib/wotb-worker")

    # Run the actual uname binary with the kernel's linux32 personality in this guest.
    # No package or boot image changes are needed to exercise the architecture check.
    worker.ssh("sudo", "bash", "-ec", """
        install -d -m 0700 /usr/local/lib/worker766-arch
        install -m 0755 /usr/bin/uname /usr/local/lib/worker766-arch/native-uname
        printf '%s\n' '#!/bin/sh' 'exec /usr/bin/setarch linux32 /usr/local/lib/worker766-arch/native-uname "$@"' \
            > /usr/local/lib/worker766-arch/compat-uname
        chmod 0755 /usr/local/lib/worker766-arch/compat-uname
        mount --bind /usr/local/lib/worker766-arch/compat-uname /usr/bin/uname
    """)
    try:
        if worker.ssh("sudo", "-n", "uname", "-m") not in ("i686", "i386"):
            raise RuntimeError("lab did not activate the linux32 architecture fault")
        invocation("unsupported machine architecture", expected=False,
                   reason=r"Worker preflight: expected Ubuntu 24\.04 amd64")
    finally:
        worker.ssh("sudo", "umount", "/usr/bin/uname")
        worker.ssh("sudo", "rm", "-f", "/usr/local/lib/worker766-arch/compat-uname", "/usr/local/lib/worker766-arch/native-uname")
        worker.ssh("sudo", "rmdir", "/usr/local/lib/worker766-arch")
    worker.ssh("test", "!", "-e", "/var/lib/wotb-worker")

    worker.ssh("sudo", "systemd-run", "--quiet", "--collect", "--unit=worker766-loopback",
               "/usr/bin/python3", "-c", "import socket,time; s=socket.socket(); "
               "s.bind(('127.0.0.1',8120)); s.listen(); time.sleep(300)")
    try:
        worker.ssh("timeout", "15", "bash", "-c",
                   'until (echo >/dev/tcp/127.0.0.1/8120) 2>/dev/null; do sleep .2; done')
        invocation("occupied loopback agent port", expected=False,
                   reason=r"unexpected TCP listeners: [^\n]*127\.0\.0\.1:8120")
    finally:
        worker.ssh("sudo", "systemctl", "stop", "worker766-loopback")
    worker.ssh("test", "!", "-e", "/var/lib/wotb-worker")


def concurrent_apply(worker, invocation):
    # Observe the real remote writer in /proc/locks without briefly acquiring its lock.
    probe = """
import os
from pathlib import Path
s = os.stat("/etc/machine-id")
for entry in Path("/proc/locks").read_text().splitlines():
    fields = entry.split()
    if len(fields) < 6 or fields[1:4] != ["FLOCK", "ADVISORY", "WRITE"]:
        continue
    major, minor, inode = fields[5].split(":")
    if (int(major, 16), int(minor, 16), int(inode)) == (os.major(s.st_dev), os.minor(s.st_dev), s.st_ino):
        print("held")
        break
"""
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as executor:
        writer = executor.submit(invocation, "first concurrent operator", zero=True)
        for _ in range(90):
            if writer.done():
                writer.result()
                raise RuntimeError("first operator finished without an observed worker lock")
            if worker.ssh("sudo", "python3", "-c", probe) == "held":
                break
            time.sleep(0.5)
        else:
            raise TimeoutError("first operator never acquired its worker lock")
        invocation("second concurrent operator", expected=False, reason=r"could not acquire worker lock")
        writer.result()


def network_snapshot(worker):
    paths = ("/etc/ssh/sshd_config.d/00-wotb-worker.conf", "/etc/wireguard/wg-worker.conf",
             "/var/lib/wotb-worker/firewall.nft", "/var/lib/wotb-worker/firewall.live")
    return (
        worker.ssh("sudo", "sha256sum", *paths), worker.ssh("sudo", "stat", "-c", "%n:%a:%u:%g:%y", *paths),
        worker.ssh("sudo", "nft", "-s", "list", "table", "inet", "wotb_worker"),
        worker.ssh("sudo", "wg", "show", "wg-worker", "public-key"),
        worker.ssh("sudo", "wg", "show", "wg-worker", "allowed-ips"),
        worker.ssh("cat", "/sys/class/net/wg-worker/mtu"),
    )


def interrupt_armed_controller(worker, invocation, *, reboot=False):
    # Observe the real apply after its persistent writes and before commit.
    with subprocess.Popen(invocation.argv, cwd=invocation.cwd, env=invocation.env,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as controller:
        try:
            for _ in range(180):
                if controller.poll() is not None:
                    raise RuntimeError("operator exited before the changed network controls were live")
                timer = worker.ssh("sudo", "sh", "-c", """
                    if test -f /run/wotb-worker-network/applied; then cat /run/wotb-worker-network/timer; fi
                """)
                if re.fullmatch(r"wotb-worker-network-rollback-[0-9]+", timer):
                    break
                time.sleep(0.5)
            else:
                raise TimeoutError("operator never reached the armed network transaction")
            if reboot:
                old_boot = worker.ssh("cat", "/proc/sys/kernel/random/boot_id")
                worker.ssh("sudo", "test", "-s", "/var/lib/wotb-worker/network-rollback/boot-id")
                # Only this disposable guest resets. Skip userspace shutdown and
                # its filesystem sync so the test exercises the helper's writes.
                worker.ssh("sudo", "systemd-run", "--quiet", "--on-active=1s",
                           "--timer-property=AccuracySec=100ms", "/bin/sh", "-c",
                           "echo b > /proc/sysrq-trigger")
        finally:
            controller.terminate()
            try:
                controller.wait(timeout=40)
            except subprocess.TimeoutExpired:
                controller.kill()
                controller.wait()
                raise RuntimeError("interrupted operator failed to release the SSH lock promptly")
    if reboot:
        for _ in range(90):
            try:
                if worker.ssh("cat", "/proc/sys/kernel/random/boot_id", quiet=True) != old_boot:
                    break
            except subprocess.CalledProcessError:
                pass
            time.sleep(2)
        else:
            raise TimeoutError("fresh SSH did not recover after reboot during network validation")
        worker.ssh("sudo", "sh", "-ec", """
            test ! -e /run/wotb-worker-network
            test ! -e /var/lib/wotb-worker/network-rollback
            unit=wotb-worker-network-recovery.service
            systemctl is-active --quiet "$unit"
            journalctl -b -u "$unit" --output=cat | grep -F 'Restored the last committed network configuration'
            recovered=$(systemctl show "$unit" -p ExecMainExitTimestampMonotonic --value)
            test "$recovered" -gt 0
            for service in ssh.socket ssh.service wg-quick@wg-worker.service wotb-worker-firewall.service; do
                systemctl is-active --quiet "$service" || continue
                case "$service" in
                    *.socket) stamp=ActiveEnterTimestampMonotonic ;;
                    *) stamp=ExecMainStartTimestampMonotonic ;;
                esac
                started=$(systemctl show "$service" -p "$stamp" --value)
                test "$recovered" -le "$started"
            done
        """)
        return
    # Without a reboot the independent timer must expire on its normal schedule.
    worker.ssh("sudo", "systemctl", "is-active", "--quiet", timer + ".timer")
    invocation("retry while recovery is pending", expected=False, reason=r"Network recovery is pending")
    invocation("verify during pending recovery", "--verify-only", expected=False, reason=r"Network recovery is pending")
    for _ in range(95):
        pending = worker.ssh("sudo", "sh", "-c",
                             "if test -e /run/wotb-worker-network; then echo pending; fi")
        if not pending:
            return
        time.sleep(4)
    raise TimeoutError("host-side timer failed to restore network after losing the operator")


def peer_failure(worker, peer, invocation):
    worker.ssh("sudo", "bash", "-ec", """
        for path in /etc/ssh/sshd_config.d/00-wotb-worker.conf /etc/wireguard/wg-worker.conf \
                    /var/lib/wotb-worker/firewall.nft; do
            echo '# lab rollback witness' >> "$path"
        done
        echo 'add rule inet wotb_worker input ip saddr 198.51.100.254 counter' >> /var/lib/wotb-worker/firewall.nft
        nft add rule inet wotb_worker input ip saddr 198.51.100.254 counter
    """)
    before = network_snapshot(worker)
    previous = peer.ssh("sysctl", "-n", "net.ipv4.icmp_echo_ignore_all")
    peer.ssh("sudo", "sysctl", "-w", "net.ipv4.icmp_echo_ignore_all=1")
    try:
        invocation("failed WireGuard MTU probe rolls back management changes", expected=False,
                   reason=r"Network transaction failed at [^\n]*Verify a recent authenticated handshake")
        # Guest.ssh starts a new pinned SSH process for every observation.
        worker.ssh("sudo", "-n", "true")
        if network_snapshot(worker) != before:
            raise RuntimeError("fresh SSH found different WireGuard, SSH or nftables state after rollback")
        worker.ssh("sudo", "test", "!", "-e", "/run/wotb-worker-network")
        interrupt_armed_controller(worker, invocation)
        worker.ssh("sudo", "-n", "true")
        if network_snapshot(worker) != before:
            raise RuntimeError("host timer failed to restore the exact pre-transaction network state")
        print("Fresh SSH confirmed the autonomous host timer restored WG, SSH and nftables after controller exit.", flush=True)
        interrupt_armed_controller(worker, invocation, reboot=True)
        if network_snapshot(worker) != before:
            raise RuntimeError("reboot during apply loaded different WG, SSH or firewall controls")
        print("Reboot before commit restored the previous controls before network services started.", flush=True)
    finally:
        peer.ssh("sudo", "sysctl", "-w", f"net.ipv4.icmp_echo_ignore_all={previous}")
    invocation("reconcile after removing peer fault")


def service_failure(worker, name, invocation):
    # The runtime-only drop-in fails this service during start, even if Ansible tries to repair it.
    directory = f"/run/systemd/system/{name}.service.d"
    path = directory + "/worker766-fault.conf"
    worker.ssh("sudo", "install", "-d", "-m", "0755", directory)
    worker.ssh("sudo", "install", "-m", "0644", "/dev/stdin", path,
               data="[Service]\nExecStartPre=/usr/bin/false\n")
    units = ["docker.socket", "docker.service"] if name == "docker" else [name + ".service"]
    try:
        worker.ssh("sudo", "systemctl", "daemon-reload")
        worker.ssh("sudo", "systemctl", "stop", *units)
        invocation(f"{name} fails to start", expected=False,
                   reason=r"(?:Unable to start service|Failed to start|Job for) " + name + r"(?:\.service)?")
    finally:
        worker.ssh("sudo", "rm", "-f", path)
        worker.ssh("sudo", "systemctl", "daemon-reload")
        worker.ssh("sudo", "systemctl", "reset-failed", *units)
    invocation(f"{name} reconciles after fixing startup")


def network_faults(worker, peer, invocation):
    concurrent_apply(worker, invocation)
    peer_failure(worker, peer, invocation)
    for name in ("docker", "wotb-worker-alloy"):
        service_failure(worker, name, invocation)

    peer.ssh("sudo", "docker", "stop", "komodo-core-1")
    try:
        invocation("Core RPC endpoint unavailable", "--verify-only", expected=False,
                   reason=r"Control-plane request to /read/GetCoreInfo (?:failed|returned HTTP)")
    finally:
        peer.ssh("sudo", "docker", "start", "komodo-core-1")
    peer.ssh("timeout", "90", "bash", "-c",
             'until curl -fsS --noproxy "*" http://127.0.0.1:9120/ >/dev/null; do sleep 2; done')
    invocation("independent Core recovery", "--verify-only", zero=True)
