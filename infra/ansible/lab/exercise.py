"""Exercise the operator entry point against a newly provisioned guest pair."""

import argparse
import base64
import hashlib
import json
import os
import re
import signal
import subprocess
import time
from pathlib import Path
from urllib.parse import urlsplit
from urllib import request

from control import setup, wait_loki
from faults import fresh_arch_fault, network_faults
from machines import IMAGE_SHA, guests, public_key, run


REPO = Path(__file__).resolve().parents[3]


CANARY_FILES = ("/etc/systemd/system/wotb-worker-canary.service", "/etc/systemd/system/wotb-worker-canary.timer")
FILES = (
    "/etc/wireguard/wg-worker.conf", "/etc/ssh/sshd_config.d/00-wotb-worker.conf",
    "/var/lib/wotb-worker/firewall.nft", "/etc/systemd/system/wotb-worker-firewall.service",
    "/etc/komodo/keys/periphery.key", "/etc/komodo/keys/core.pub", "/etc/komodo/keys/onboarding-complete",
    "/etc/komodo/periphery.config.toml", "/usr/local/bin/periphery", "/etc/systemd/system/periphery.service",
    "/opt/wotb-worker/alloy/config.alloy", "/etc/systemd/system/wotb-worker-alloy.service",
    *CANARY_FILES,
)
SERVICES = ("docker", "wg-quick@wg-worker", "periphery", "wotb-worker-alloy", "wotb-worker-firewall")


def snapshot(worker):
    return {
        "content": worker.ssh("sudo", "sha256sum", *FILES),
        "metadata": worker.ssh("sudo", "stat", "-c", "%n %a %u %g %y", *FILES),
        "wireguard": worker.ssh("sudo", "wg", "show", "wg-worker", "public-key"),
        "services": worker.ssh("systemctl", "show", *SERVICES, "-p", "Id", "-p", "NRestarts",
                               "-p", "ActiveEnterTimestampMonotonic"),
    }


def encrypt(path, material, recipient):
    ciphertext = run("sops", "encrypt", "--age", recipient, "--input-type", "json", "--output-type",
                     "json", "/dev/stdin", data=json.dumps(material), quiet=True)
    path.write_text(ciphertext + "\n")


def scan_public_outputs(paths, secrets):
    patterns = [value.encode() for value in secrets]
    overlap = max(map(len, patterns)) - 1
    for path in paths:
        if not path.is_file():
            raise RuntimeError(f"missing public artifact for sentinel scan: {path.name}")
        carry = b""
        with path.open("rb") as source:
            while chunk := source.read(1024 * 1024):
                block = carry + chunk
                if any(pattern in block for pattern in patterns):
                    raise RuntimeError(f"secret found in public artifact: {path.name}")
                carry = block[-overlap:]


def scan_git(repo, sentinels):
    # Send values on stdin. Only matching filenames may enter the public receipt.
    result = subprocess.run(["git", "grep", "--name-only", "--fixed-strings", "-f", "-", "HEAD", "--",
                             "ops/add-node", "infra/ansible", "deploy/periphery"],
                            cwd=repo, input="\n".join(sentinels), text=True, capture_output=True)
    if result.returncode == 0:
        raise RuntimeError("secret found in Git bootstrap files: " + result.stdout.strip())
    if result.returncode != 1:
        raise RuntimeError(f"Git secret scan failed with exit {result.returncode}")


def validate(private, operator, peer, worker, node, material, revoke, public_paths=(), extra_secrets=()):
    for ref in ("HEAD", "HEAD:infra/ansible", "HEAD:ops/add-node", "HEAD:deploy/periphery"):
        print(f"Git {ref}={run('git', 'rev-parse', ref, cwd=REPO)}", flush=True)
    inventory = private / "inventory"
    inventory.mkdir()
    name = node["name"]
    metadata = inventory / (name + ".json")
    (private / (name + ".json")).rename(metadata)
    age = private / "age.key"
    run("age-keygen", "-o", age, quiet=True)
    recipient = run("age-keygen", "-y", age)
    envelope = inventory / (name + ".sops.json")
    env = dict(os.environ, SOPS_AGE_KEY_FILE=str(age), PYTHONDONTWRITEBYTECODE="1")
    tracked_secrets = [*material.values(), *extra_secrets]
    tracked_secrets += [line for line in age.read_text().splitlines() if line.startswith("AGE-SECRET-")]
    for identity in (operator, private / "peer/host", private / "worker/host"):
        tracked_secrets += [line for line in identity.read_text().splitlines()[2:-1] if len(line) >= 40]
    base = [str(REPO / "ops/add-node"), "--inventory-dir", str(inventory), "--name", name,
            "--role", "app-worker", "--host", node["host"], "--user", node["user"], "--key", str(operator)]

    def periphery_fingerprint():
        req = request.Request(node["core_url"] + "/read/GetServer",
                              data=json.dumps({"server": name}).encode(), headers={
                                  "Content-Type": "application/json", "X-Api-Key": material["core_api_key"],
                                  "X-Api-Secret": material["core_api_secret"]})
        with request.build_opener(request.ProxyHandler({})).open(req, timeout=10) as response:
            server = json.load(response)
        encoded = "".join(line.strip() for line in server["info"]["public_key"].splitlines()
                          if not line.startswith("-----"))
        return hashlib.sha256(base64.b64decode(encoded, validate=True)).hexdigest()

    def invocation(label, *flags, expected=True, zero=False, reason=None):
        result = subprocess.run(base + list(flags), cwd=REPO, env=env, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True, timeout=1800)
        if any(secret in result.stdout for secret in tracked_secrets):
            raise RuntimeError(f"{label}: secret sentinel found in output; transcript withheld")
        if expected != (result.returncode == 0):
            # Keep failures actionable without copying the complete play output into evidence.
            print("\n".join(result.stdout.splitlines()[-15:]), flush=True)
            raise RuntimeError(f"{label}: unexpected exit {result.returncode}")
        if reason:
            errors = re.split(r"(?m)^(?=\[ERROR\]|fatal:|add-node:|@{10,})", result.stdout)
            detail = "\n".join(errors[1:]) if len(errors) > 1 else result.stdout
            if not re.search(reason, detail, re.IGNORECASE):
                print("\n".join(detail.splitlines()[-12:]), flush=True)
                raise RuntimeError(f"{label}: failure did not match the expected stage")
        recap = re.findall(r"^candidate\s*:\s+ok=.*$", result.stdout, re.MULTILINE)
        if zero and (not recap or not all(re.search(rf"\b{k}=0\b", recap[-1])
                                          for k in ("changed", "unreachable", "failed"))):
            raise RuntimeError(f"{label}: expected a zero-change successful recap, got {recap}")
        print(f"{label}: exit={result.returncode} " + (recap[-1] if recap else ""), flush=True)
        # Print only recognised success evidence, never the complete task result.
        if expected:
            for host_proof in re.findall(r"Host ready: [a-z0-9-]+ at [a-f0-9]{40}", result.stdout):
                print(host_proof, flush=True)
            for proof in re.findall(r"Control-plane managed: [a-z0-9-]+; 3 live Core RPCs, Loki canary=[0-9a-f-]{36}",
                                    result.stdout):
                print(proof, flush=True)

    invocation.argv = base
    invocation.env = env
    invocation.cwd = REPO
    encrypted = dict(material)
    del encrypted["onboarding_key"]
    encrypt(envelope, encrypted, recipient)
    invocation("fresh host rejects missing enrollment", expected=False, reason="onboarding|enrollment")
    encrypt(envelope, material, recipient)

    # Preserve the candidate key shape, substitute the operator's public key, then restore inventory.
    metadata.write_text(json.dumps(dict(node, host_key=public_key(operator.with_suffix(".pub")))))
    invocation("wrong host key", expected=False, reason="host key|host identification|identification has changed")
    metadata.write_text(json.dumps(node))
    key_arg = base.index("--key") + 1
    # This fixture-generated identity is valid Ed25519 but is absent from authorized_keys.
    base[key_arg] = str(private / "peer/host")
    try:
        invocation("wrong SSH client identity", expected=False, reason="permission denied|publickey")
    finally:
        base[key_arg] = str(operator)
    worker.ssh("test", "!", "-e", "/var/lib/wotb-worker")

    for distro, version in (("debian", "12"), ("ubuntu", "22.04")):
        worker.ssh("sudo", "install", "-m", "0600", "/dev/stdin", "/run/worker766-bad-os",
                   data=f"ID={distro}\nVERSION_ID={version}\n")
        worker.ssh("sudo", "mount", "--bind", "/run/worker766-bad-os", "/etc/os-release")
        try:
            invocation(f"unsupported {distro} {version}", expected=False, reason="unsupported|24.04")
        finally:
            worker.ssh("sudo", "umount", "/etc/os-release")
        worker.ssh("test", "!", "-e", "/var/lib/wotb-worker")
    fresh_arch_fault(worker, invocation)

    worker.ssh("sudo", "sh", "-ec", "test ! -e /var/lib/wotb-worker; test ! -e /var/lib/docker; "
               "! command -v docker")
    print("Fresh SSH confirms no worker owner marker, Docker binary or Docker state directory", flush=True)
    invocation("first bootstrap")
    print(worker.ssh("dpkg-query", "-W", "docker.io", "docker-compose-v2"), flush=True)
    before = snapshot(worker)
    first_identity = periphery_fingerprint()
    print(f"Core registered Periphery public key SHA256={first_identity}", flush=True)
    handshake = peer.ssh("sudo", "wg", "show", "wg0", "latest-handshakes").split()
    if len(handshake) != 2 or handshake[0] != node["wg_public_key"] or int(handshake[1]) <= 0:
        raise RuntimeError("independent peer did not report a handshake for the enrolled worker")
    print(f"Independent peer: wg0 public peer={handshake[0]} handshake={handshake[1]}", flush=True)
    revoke()
    encrypt(envelope, encrypted, recipient)
    invocation("credential-free second run", zero=True)
    if snapshot(worker) != before or periphery_fingerprint() != first_identity:
        raise RuntimeError("credential-free run changed content, metadata, identity or service lifetime")

    # A comment leaves the loaded heartbeat working. Verification must still reject
    # each on-disk unit independently, before it can trust a fresh Loki event.
    for path in CANARY_FILES:
        unit = Path(path).name
        backup = "/run/" + unit + ".lab-backup"
        worker.ssh("sudo", "cp", "-p", path, backup)
        try:
            worker.ssh("sudo", "tee", "-a", path, data="\n# lab drift\n")
            invocation(f"modified {unit}", "--verify-only", expected=False,
                       reason=r"failed: \[candidate\] \(item=[^\n]*" + re.escape(path))
        finally:
            worker.ssh("sudo", "cp", "-p", backup, path)
            worker.ssh("sudo", "rm", "-f", backup)

    # Exercise a real package failure on the now disposable enrolled host. Keep Docker running.
    worker.ssh("sudo", "dpkg", "--remove", "docker-compose-v2")
    worker.ssh("sudo", "install", "-d", "/run/worker766-debs/partial")
    apt_fault = "/etc/apt/apt.conf.d/99-worker766-fault"
    worker.ssh("sudo", "install", "-m", "0644", "/dev/stdin", apt_fault,
               data='Acquire::Retries "0";\nAcquire::http::Proxy "http://127.0.0.1:9";\n'
                    'Acquire::https::Proxy "http://127.0.0.1:9";\nDir::Cache::archives "/run/worker766-debs";\n')
    try:
        invocation("unreachable APT endpoint", expected=False, reason="APT|package")
    finally:
        worker.ssh("sudo", "rm", "-f", apt_fault)
    invocation("recover pinned Compose after APT outage")
    invocation("recovered package idempotency", zero=True)
    network_faults(worker, peer, invocation)

    # Changing just this file exercises the SSH transaction, validates an independent login and
    # preserves the exact expected digest and all unrelated service start timestamps.
    ssh_config = "/etc/ssh/sshd_config.d/00-wotb-worker.conf"
    worker.ssh("sudo", "sh", "-c", "echo '# injected drift' >> " + ssh_config)
    invocation("single-file drift")
    if snapshot(worker)["content"] != before["content"]:
        raise RuntimeError("drift repair left divergent managed files")
    invocation("post-repair second run", zero=True)

    boot_id = worker.ssh("cat", "/proc/sys/kernel/random/boot_id")
    worker.ssh("sudo", "systemctl", "reboot", "--no-block")
    # The connection can briefly succeed on the old boot during an asynchronous reboot.
    for _ in range(90):
        try:
            if worker.ssh("cat", "/proc/sys/kernel/random/boot_id", quiet=True) != boot_id:
                break
        except subprocess.CalledProcessError:
            pass
        time.sleep(2)
    else:
        raise TimeoutError("fresh post-reboot SSH login timed out")
    worker.check_egress()
    print("Reboot restored all five private-uplink traffic-control rules", flush=True)
    invocation("read-only verification after reboot", "--verify-only", zero=True)
    after_reboot = snapshot(worker)
    if after_reboot["wireguard"] != before["wireguard"] or after_reboot["content"] != before["content"]:
        raise RuntimeError("worker identity or managed file contents changed after reboot")
    print(f"Rebooted: old boot={boot_id}, new boot={worker.ssh('cat', '/proc/sys/kernel/random/boot_id')}",
          flush=True)

    peer.ssh("sudo", "docker", "stop", "komodo-loki-1")
    try:
        invocation("independent Loki unavailable", "--verify-only", expected=False)
    finally:
        peer.ssh("sudo", "docker", "start", "komodo-loki-1")
    wait_loki(node["loki_query_url"])
    invocation("recovered control plane", "--verify-only", zero=True)
    scan_git(REPO, tracked_secrets)
    manifest = (REPO / "deploy/periphery/periphery.release").read_text()
    pin = re.search(r"^PERIPHERY_SHA256=([0-9a-f]{64})$", manifest, re.MULTILINE).group(1)
    binary = Path.home() / ".cache/wotb-worker/periphery" / pin
    scan_public_outputs([metadata, envelope, binary, *public_paths], tracked_secrets)
    print("Sentinel scan passed for operator output, Git bootstrap files, inventory and pinned caches", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", type=Path, default=Path.home() / ".cache/wotb-worker766/noble.img")
    parser.add_argument("--guest-proxy", help="optional unauthenticated egress HTTP proxy reachable by guests")
    parser.add_argument("--ubuntu-mirror", help="optional HTTPS mirror of signed Ubuntu archives")
    parser.add_argument("--peer-image-cache", type=Path, default=Path.home() / ".cache/wotb-worker766/peer",
                        help="directory for content-addressed OCI images shared by fresh peer VMs")
    parser.add_argument("--rebuild", action="store_true", help="destroy both guests and repeat the exercise")
    args = parser.parse_args()
    for url, schemes in ((args.guest_proxy, ("http",)), (args.ubuntu_mirror, ("https",))):
        if url:
            parsed = urlsplit(url)
            if not parsed.hostname or parsed.scheme not in schemes or parsed.username or parsed.password:
                parser.error("mirror and proxy URLs must be credential-free")
    signal.signal(signal.SIGTERM, lambda *_: exit(143))
    os.umask(0o077)
    print(f"Ubuntu noble amd64 SHA256={IMAGE_SHA}", flush=True)
    for iteration in range(1 + int(args.rebuild)):
        print(f"Fresh fixture {iteration + 1}", flush=True)
        with guests(args.image.absolute(), args.guest_proxy, args.ubuntu_mirror) as (private, key, peer, worker):
            validate(private, key, peer, worker, *setup(peer, worker, private, args.peer_image_cache))
        print("Both guests, disks, enrollment and private tmpfs material destroyed", flush=True)


if __name__ == "__main__":
    main()
