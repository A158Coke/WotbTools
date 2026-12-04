"""Ubuntu cloud images with independent kernels, private disks and a point-to-point NIC."""

import contextlib
import hashlib
import json
import os
import shlex
import socket
import subprocess
import tempfile
import time
from pathlib import Path


EGRESS = ("10.0.2.0/24", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16")

IMAGE_SHA = "04e8f2461a16a44e78a370284471f29616cdd9baf1893df25807b71f985b6c94"
IMAGE_URL = ("https://cloud-images.ubuntu.com/releases/noble/release-20261017/"
             "ubuntu-24.04-server-cloudimg-amd64.img")


def run(*args, data=None, quiet=False, **kwargs):
    result = subprocess.run([str(a) for a in args], input=data, text=True, check=True,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL if quiet else None,
                            **kwargs)
    return result.stdout.strip()


def public_key(path):
    return " ".join(path.read_text().split()[:2])


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def check_image(image):
    if not image.exists():
        image.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=image.parent, suffix=".download") as download:
            run("curl", "-fLSs", "--retry", "3", "-o", download.name, IMAGE_URL)
            if hashlib.file_digest(download, "sha256").hexdigest() != IMAGE_SHA:
                raise ValueError("Ubuntu download checksum mismatch")
            # A completed, verified download can be shared by concurrent runs.
            try:
                os.link(download.name, image)
            except FileExistsError:
                pass
    with image.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != IMAGE_SHA:
            raise ValueError(f"Unexpected Ubuntu image checksum at {image}")


class Guest:
    def __init__(self, name, private, disks, image, operator, link_port, proxy, mirror):
        self.name = name
        self.port = free_port()
        peer = name == "peer"
        index = 1 if peer else 2
        prefix = private / name
        prefix.mkdir(mode=0o700)
        host = prefix / "host"
        run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", host)
        self.host_key = public_key(host.with_suffix(".pub"))
        self.login = [
            "ssh", "-F", "/dev/null", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
            "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=5", "-o", "LogLevel=ERROR",
            "-o", f"UserKnownHostsFile={prefix / 'known_hosts'}",
            "-i", str(operator), "-p", str(self.port), "ubuntu@127.0.0.1",
        ]
        (prefix / "known_hosts").write_text(f"[127.0.0.1]:{self.port} {self.host_key}\n")
        data = {
            "users": ["default"], "ssh_pwauth": False,
            "ssh_authorized_keys": [public_key(operator.with_suffix(".pub"))],
            "ssh_keys": {"ed25519_private": host.read_text(),
                         "ed25519_public": self.host_key},
            "ssh_genkeytypes": ["ed25519"],
        }
        # Optional lab egress simulates site DNS/HTTP infrastructure on restricted runners.
        files = []
        if mirror:
            data["apt"] = {"primary": [{"arches": ["default"], "uri": mirror}],
                           "security": [{"arches": ["default"], "uri": mirror}]}
        if proxy:
            env = ("http_proxy=" + proxy + "\nhttps_proxy=" + proxy + "\n"
                   "no_proxy=localhost,127.0.0.1,10.20.0.2,192.0.2.1,192.0.2.2\n")
            files.append({"path": "/etc/environment", "content": env, "append": True})
            files.append({"path": "/etc/apt/apt.conf.d/80lab-proxy",
                          "content": f'Acquire::http::Proxy "{proxy}";\nAcquire::https::Proxy "{proxy}";\n'})
            files.append({"path": "/etc/systemd/system/docker.service.d/lab-egress.conf",
                          "content": "[Service]\nEnvironmentFile=/etc/environment\n"})
        # Keep private destinations off the NAT NIC on every boot. The other NIC is a private link.
        unit = ["[Unit]", "DefaultDependencies=no", "Wants=network-pre.target",
                "Requires=sys-subsystem-net-devices-wan0.device",
                "After=sys-subsystem-net-devices-wan0.device local-fs.target",
                "Before=network-pre.target shutdown.target", "Conflicts=shutdown.target",
                "[Service]", "Type=oneshot", "RemainAfterExit=yes",
                "ExecStart=/usr/sbin/tc qdisc replace dev wan0 clsact"]
        for priority, subnet in enumerate(EGRESS, 1):
            action = "pass" if priority == 1 else "drop"
            unit.append(f"ExecStart=/usr/sbin/tc filter add dev wan0 egress protocol ip pref {priority} "
                        f"flower dst_ip {subnet} action {action}")
        unit.extend(("[Install]", "WantedBy=sysinit.target", ""))
        files.append({"path": "/etc/systemd/system/worker766-egress.service", "content": "\n".join(unit)})
        data["write_files"] = files
        data["runcmd"] = [["systemctl", "daemon-reload"],
                          ["systemctl", "enable", "--now", "worker766-egress.service"]]
        nat_mac = f"52:54:00:76:60:0{index}"
        link_mac = f"52:54:00:76:61:0{index}"
        network = {"version": 2, "ethernets": {
            "wan": {"match": {"macaddress": nat_mac}, "set-name": "wan0", "dhcp4": True},
            "lab": {"match": {"macaddress": link_mac}, "addresses": [f"192.0.2.{index}/30"]},
        }}
        (prefix / "network").write_text(json.dumps(network))
        (prefix / "user-data").write_text("#cloud-config\n" + json.dumps(data))
        (prefix / "meta-data").write_text(json.dumps({"instance-id": f"766-{name}",
                                                       "local-hostname": name}))
        seed = prefix / "seed.iso"
        run("cloud-localds", "-N", prefix / "network", seed, prefix / "user-data",
            prefix / "meta-data")
        disk = disks / (name + ".qcow2")
        run("qemu-img", "create", "-q", "-f", "qcow2", "-F", "qcow2", "-b", image, disk, "16G")
        forward = f"user,id=nat,hostfwd=tcp:127.0.0.1:{self.port}-:22"
        self.core_port = self.loki_port = None
        if peer:
            self.core_port, self.loki_port = free_port(), free_port()
            forward += (f",hostfwd=tcp:127.0.0.1:{self.core_port}-:9120"
                        f",hostfwd=tcp:127.0.0.1:{self.loki_port}-:3100")
        transport = "listen" if peer else "connect"
        self.process = subprocess.Popen([
            "qemu-system-x86_64", "-enable-kvm", "-cpu", "host", "-smp", "2",
            "-m", "4096" if peer else "2048", "-nodefaults", "-display", "none",
            "-serial", f"file:{disks / (name + '.serial')}",
            "-drive", f"file={disk},if=virtio,format=qcow2",
            "-drive", f"file={seed},if=virtio,format=raw,readonly=on",
            "-netdev", forward, "-device", f"virtio-net-pci,netdev=nat,mac={nat_mac}",
            "-netdev", f"socket,id=link,{transport}=127.0.0.1:{link_port}",
            "-device", f"virtio-net-pci,netdev=link,mac={link_mac}",
        ], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)

    def ssh(self, command, *args, **kwargs):
        return run(*self.login, shlex.join([command, *map(str, args)]), **kwargs)

    def wait_ssh(self):
        for _ in range(100):
            if self.process.poll() is not None:
                raise RuntimeError(f"{self.name} QEMU exited ({self.process.returncode})")
            try:
                self.ssh("true", quiet=True)
                return
            except subprocess.CalledProcessError:
                time.sleep(3)
        raise TimeoutError(f"{self.name} failed to accept a fresh SSH connection")

    def check_egress(self):
        self.ssh("systemctl", "is-active", "--quiet", "worker766-egress.service")
        filters = json.loads(self.ssh("sudo", "tc", "-j", "filter", "show", "dev", "wan0", "egress"))
        rules = {(f["pref"], f["options"]["keys"]["dst_ip"], f["options"]["actions"][0]["control_action"]["type"])
                 for f in filters if f.get("kind") == "flower" and "options" in f}
        expected = {(i, net, "pass" if i == 1 else "drop") for i, net in enumerate(EGRESS, 1)}
        if rules != expected:
            raise RuntimeError("guest private-network egress isolation is incomplete")

    def stop(self):
        self.process.terminate()
        try:
            self.process.wait(timeout=20)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()


@contextlib.contextmanager
def guests(image, proxy, mirror):
    if not os.access("/dev/kvm", os.R_OK | os.W_OK):
        raise RuntimeError("Linux x86_64 runner requires access to /dev/kvm")
    if run("findmnt", "-n", "-o", "FSTYPE", "--target", "/dev/shm") != "tmpfs":
        raise RuntimeError("lab private material requires tmpfs at /dev/shm")
    check_image(image)
    with tempfile.TemporaryDirectory(prefix="wotb-766-") as disks, \
            tempfile.TemporaryDirectory(prefix="wotb-766-", dir="/dev/shm") as memory, \
            contextlib.ExitStack() as cleanup:
        private = Path(memory)
        operator = private / "operator"
        run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", operator)
        link_port = free_port()
        peer = Guest("peer", private, Path(disks), image, operator, link_port, proxy, mirror)
        cleanup.callback(peer.stop)
        # Wait for QEMU's socket listener to exist before connecting the second guest.
        peer.wait_ssh()
        worker = Guest("worker", private, Path(disks), image, operator, link_port, proxy, mirror)
        cleanup.callback(worker.stop)
        worker.wait_ssh()
        for vm in (peer, worker):
            vm.ssh("sudo", "cloud-init", "status", "--wait")
            vm.check_egress()
        yield private, operator, peer, worker
