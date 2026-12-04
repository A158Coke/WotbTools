"""Select one reviewed profile, pin SSH identities and invoke the Ansible owner."""
import argparse
import contextlib
import hashlib
import json
import os
import re
from pathlib import Path
import select
import shlex
import signal
import subprocess
import sys
import tempfile

BASE = Path(__file__).resolve().parent
ROOT = BASE.parents[1]
sys.path.insert(0, str(BASE))
from node_inventory import encrypted_envelope, load_nodes, require, reserved_names, unique_keys  # noqa: E402


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory-dir", type=Path, default=BASE / "inventory")
    parser.add_argument("--secrets-dir", type=Path, help="separately managed directory of SOPS node envelopes")
    for field in ("name", "host", "user", "role"):
        parser.add_argument("--" + field, required=True)
    parser.add_argument("--key", type=Path, help="local SSH identity (otherwise use ssh-agent)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--verify-only", action="store_true")
    mode.add_argument("--check", action="store_true")
    return parser.parse_args()


def decrypt(path, output, node):
    encrypted_envelope(path)
    with output.open("xb") as handle:
        subprocess.run(["sops", "decrypt", "--output-type", "json", str(path)],
                       stdout=handle, stderr=subprocess.DEVNULL, check=True)
    secrets = json.loads(output.read_text(), object_pairs_hook=unique_keys)
    mandatory = {"wg_private_key", "core_api_key", "core_api_secret"}
    require(isinstance(secrets, dict) and mandatory <= secrets.keys() <= mandatory | {"onboarding_key"},
            "invalid envelope: require wg_private_key, core_api_key and core_api_secret")
    require(all(isinstance(v, str) and v and len(v) <= 8192 and v.isascii() and v.isprintable()
                for v in secrets.values()), "empty or malformed envelope value")
    derived = subprocess.run(["wg", "pubkey"], input=secrets["wg_private_key"] + "\n", text=True,
                             capture_output=True, check=False)
    require(derived.returncode == 0 and derived.stdout.strip() == node["wg_public_key"],
            "envelope WireGuard identity differs from the reviewed node public key")


def ssh_options(known_hosts, alias, identity):
    options = ["-F", "/dev/null", "-o", "StrictHostKeyChecking=yes", "-o", "GlobalKnownHostsFile=/dev/null",
               "-o", f"UserKnownHostsFile={known_hosts}", "-o", f"HostKeyAlias={alias}",
               "-o", "BatchMode=yes", "-o", "PreferredAuthentications=publickey",
               "-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "ConnectTimeout=10",
               "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=2", "-o", "ForwardAgent=no"]
    if identity:
        options.extend(["-o", "IdentitiesOnly=yes", "-i", str(identity)])
    return options


@contextlib.contextmanager
def host_lock(ssh, root_login):
    # A pre-existing per-host inode lets unsupported hosts fail without creating a lockfile.
    # Closing stdin (including controller exit) releases flock. Concurrent operators fail fast.
    command = "flock -n -E 75 /etc/machine-id sh -c 'echo locked; cat >/dev/null'"
    if not root_login:
        command = "sudo -n " + command
    # OpenSSH may set nonblocking I/O on its stderr while this long-lived session is open.
    # Give the lease its own descriptor so Ansible can still write to a piped transcript.
    with tempfile.TemporaryFile(dir="/dev/shm") as diagnostics, subprocess.Popen(
            [*ssh, command], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=diagnostics) as proc:
        try:
            readable, _, _ = select.select([proc.stdout], [], [], 25)
            if not readable or proc.stdout.readline() != b"locked\n":
                diagnostics.seek(0)
                detail = diagnostics.read(2048).decode(errors="replace").strip()
                raise ValueError("could not acquire worker lock: " +
                                 (detail or "check concurrent runs, SSH fingerprint and sudo"))
            yield proc
        finally:
            proc.stdin.close()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


@contextlib.contextmanager
def remote_tmp(ssh):
    command = "test \"$(stat -f -c %T /dev/shm)\" = tmpfs && mktemp -d /dev/shm/wotb-ansible.XXXXXXXXXX"
    path = subprocess.check_output([*ssh, command], text=True).strip()
    require(re.fullmatch(r"/dev/shm/wotb-ansible\.[a-zA-Z0-9]{10}", path),
            "could not allocate a private tmpfs directory for the SSH user")
    try:
        yield path
    finally:
        cleanup = subprocess.run([*ssh, "rm -rf -- " + shlex.quote(path)], timeout=25, check=False)
        if cleanup.returncode:
            print("SSH cleanup deferred: remove the task's private tmpfs directory after recovery: " + path,
                  file=sys.stderr)


def play(node, args, temp, sha, mode):
    known = temp / "known_hosts"
    known.write_text(f"worker {node['host_key']}\nobserver {node['peer_host_key']}\n")
    identity = args.key.expanduser().resolve(strict=True) if args.key else None
    options = ssh_options(known, "worker", identity)
    ssh = ["ssh", *options, "-p", str(node["port"]), f"{node['user']}@{node['host']}"]
    peer_ssh = ["ssh", *ssh_options(known, "observer", identity), "-p", str(node["peer_port"]),
                f"{node['peer_user']}@{node['peer_host']}"]
    inputs = {"worker_" + k: v for k, v in node.items()}
    inputs.update(worker_sha=sha, worker_mode=mode, worker_ssh_argv=ssh, worker_peer_ssh_argv=peer_ssh,
                  worker_secret_file=str(temp / "envelope.json"))
    inputs.update(ansible_host=node["host"], ansible_user=node["user"], ansible_port=node["port"],
                  ansible_ssh_args=shlex.join(options),
                  ansible_become_flags="-n")
    inventory = temp / "inventory.yml"
    env = {k: v for k, v in os.environ.items() if not k.startswith("ANSIBLE_")}
    env.update(ANSIBLE_CONFIG=str(BASE / "ansible.cfg"), ANSIBLE_LOCAL_TEMP=str(temp / "ansible"),
               ANSIBLE_HOME=str(temp / "home"), ANSIBLE_NOCOLOR="1", PYTHONDONTWRITEBYTECODE="1")
    argv = ["ansible-playbook", "-i", str(inventory), str(BASE / "site.yml")]
    if mode == "check":
        argv.append("--check")
    lock = host_lock(ssh, node["user"] == "root") if mode == "apply" else contextlib.nullcontext()
    with lock as lease, remote_tmp(ssh) as scratch:
        inputs["ansible_remote_tmp"] = scratch
        inventory.write_text(json.dumps({"workers": {"hosts": {"candidate": inputs}}}))
        return run_playbook(argv, env, lease)


def run_playbook(argv, env, lease):
    with subprocess.Popen(argv, env=env, cwd=BASE, stdin=subprocess.DEVNULL, start_new_session=True) as process:
        try:
            while True:
                if lease is not None and lease.poll() is not None:
                    raise ValueError("lost the exclusive worker lock; check connectivity and rerun")
                try:
                    return process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    continue
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)


def main():
    args = arguments()
    nodes = load_nodes(args.inventory_dir, reserved_names(ROOT))
    require(args.name in nodes, "select one registered inventory node by its exact name")
    node = nodes[args.name]
    require(all(node[k] == getattr(args, k) for k in ("host", "user", "role")),
            "CLI host, user or role differs from inventory")
    paths = ["ops/add-node", "infra/ansible", "deploy/periphery"]
    dirty = subprocess.check_output(["git", "status", "--porcelain", "--", *paths], cwd=ROOT)
    require(not dirty, "commit the reviewed bootstrap files before applying or verifying a source SHA")
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    mode = "verify" if args.verify_only else "check" if args.check else "apply"
    filesystem = subprocess.check_output(["stat", "-f", "-c", "%T", "/dev/shm"], text=True)
    require(filesystem.strip() == "tmpfs", "controller requires Linux /dev/shm on tmpfs")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(dir="/dev/shm", prefix="wotb-worker-") as directory:
        temp = Path(directory)
        decrypt((args.secrets_dir or args.inventory_dir) / f"{args.name}.sops.json", temp / "envelope.json", node)
        digest = hashlib.sha256(json.dumps(node, sort_keys=True).encode()).hexdigest()
        print(f"node={args.name} commit={sha} profile_sha256={digest} mode={mode}", flush=True)
        return play(node, args, temp, sha, mode)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        sys.exit(main())
    except subprocess.CalledProcessError as exc:
        sys.exit(f"add-node: {exc.cmd[0]} failed (exit {exc.returncode}); check prerequisites and rerun")
    except (OSError, ValueError) as exc:
        sys.exit(f"add-node: {exc}")
