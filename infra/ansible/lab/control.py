"""Set up only the throwaway WireGuard peer, Komodo and Loki control plane."""

import hashlib
import json
import os
import shlex
import subprocess
import tempfile
import secrets
import time
import urllib.error
import urllib.request
from pathlib import Path

import yaml

from machines import run


REPO = Path(__file__).resolve().parents[3]
WORKER_IP = "10.20.0.3"
PEER_IP = "10.20.0.2"


def api(base, route, params, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = token
    request = urllib.request.Request(base + route, headers=headers, data=json.dumps(params).encode())
    # All lab RPCs go to loopback QEMU forwards even on controllers with a global proxy.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(request, timeout=12) as response:
        return json.load(response)


def write_remote(peer, path, content):
    peer.ssh("sudo", "install", "-m", "0600", "/dev/stdin", path, data=content)


def wg_pair():
    private = run("wg", "genkey")
    return private, run("wg", "pubkey", data=private + "\n")


def wait_loki(base):
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(60):
        try:
            with client.open(base + "/ready", timeout=5) as result:
                if result.read().strip() == b"ready":
                    return
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            pass
        time.sleep(2)
    raise TimeoutError("independent Loki readiness timed out")


def cache_peer_images(peer, images, cache_dir, publish=False):
    """Cache only content-addressed distribution images; never export a VM or container state."""
    if not cache_dir:
        return
    cache_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    required = {image.split("@")[1] for image in images}
    cache_key = hashlib.sha256("\n".join(sorted(images)).encode()).hexdigest()
    archive = cache_dir / (cache_key + ".oci.tar")
    prefix = ["sudo", "ctr", "-n", "moby", "images"]
    if not publish:
        if archive.exists():
            print("Importing pinned OCI images into the disposable peer", flush=True)
            with archive.open("rb") as stream:
                subprocess.run(peer.login + [shlex.join(prefix + [
                    "import", "--platform", "linux/amd64", "--no-unpack", "-"])],
                    stdin=stream, stdout=subprocess.DEVNULL, check=True)
        else:
            return
    found = {}
    for row in peer.ssh(*prefix, "ls").splitlines()[1:]:
        fields = row.split()
        if len(fields) >= 3 and fields[2] in required:
            found[fields[2]] = fields[0]
    if set(found) != required:
        raise ValueError("peer image store has not resolved every pinned registry digest")
    if publish and not archive.exists():
        with tempfile.NamedTemporaryFile(dir=cache_dir) as temp:
            subprocess.run(peer.login + [shlex.join(prefix + [
                "export", "--platform", "linux/amd64", "-", *found.values()])],
                stdout=temp, check=True)
            temp.flush()
            try:
                os.link(temp.name, archive)
            except FileExistsError:
                pass
    return archive


def setup(peer, worker, private, cache_dir=None):
    print("Configuring disposable peer and control plane", flush=True)
    peer.ssh("sudo", "apt-get", "-o", "Acquire::Retries=2", "update")
    peer.ssh("sudo", "env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "-y",
             "--no-install-recommends", "install", "docker.io", "docker-compose-v2", "wireguard-tools")
    wg_private, wg_public = wg_pair()
    peer_private, peer_public = wg_pair()
    write_remote(peer, "/etc/wireguard/wg0.conf",
                 f"[Interface]\nAddress={PEER_IP}/32\nPrivateKey={peer_private}\nListenPort=51820\n"
                 f"MTU=1380\n[Peer]\nPublicKey={wg_public}\nAllowedIPs={WORKER_IP}/32\n")
    peer.ssh("sudo", "systemctl", "enable", "--now", "wg-quick@wg0", "docker")

    # Take the Core, Mongo and Loki releases from their existing repository owners.
    compose = yaml.safe_load((REPO / "deploy/komodo/compose.yml").read_text())
    core = compose["services"]["core"]
    core["environment"]["KOMODO_HOST"] = "http://127.0.0.1:9120"
    # In this one-node fixture an enabled, non-admin service user may read the sole Server.
    core["environment"]["KOMODO_TRANSPARENT_MODE"] = "true"
    core["volumes"] = ["core-keys:/config/keys"]
    core["ports"] = ["9120:9120"]
    observability = yaml.safe_load((REPO / "deploy/docker-compose.prod.yml").read_text())
    loki_image = observability["services"]["loki"]["image"]
    if loki_image != "grafana/loki:3.3.2":
        raise ValueError("update the lab digest to match the deployed Loki release")
    compose["services"]["loki"] = {
        "image": loki_image + "@sha256:8af2de1abbdd7aa92b27c9bcc96f0f4140c9096b507c77921ffddf1c6ad6c48f",
        "command": ["-config.file=/etc/loki/local-config.yaml"],
        "ports": ["3100:3100"],
    }
    peer.ssh("sudo", "install", "-d", "-m", "0700", "/run/worker766")
    compose_path = "/run/worker766/compose.json"
    write_remote(peer, compose_path, json.dumps(compose))
    admin = secrets.token_urlsafe(28)
    envfile = "/run/worker766/fixture.env"
    values = {"KOMODO_INIT_ADMIN_PASSWORD": admin, "KOMODO_DATABASE_PASSWORD": secrets.token_hex(32),
              "KOMODO_JWT_SECRET": secrets.token_hex(32), "KOMODO_WEBHOOK_SECRET": secrets.token_hex(32)}
    write_remote(peer, envfile, "".join(f"{k}={v}\n" for k, v in values.items()))
    images = [service["image"] for service in compose["services"].values()]
    cache_peer_images(peer, images, cache_dir)
    peer.ssh("sudo", "docker", "compose", "--progress", "quiet", "--env-file", envfile, "-f", compose_path, "up", "-d")
    archive = cache_peer_images(peer, images, cache_dir, publish=True)
    for image in images:
        resolved = json.loads(peer.ssh("sudo", "docker", "image", "inspect", "--format",
                                       "{{json .RepoDigests}}", image))
        digest = image.split("@", 1)[1]
        if not any(ref.endswith("@" + digest) for ref in resolved):
            raise ValueError(f"running fixture does not have the pinned image for {image}")
        print(f"Control-plane image: {image}", flush=True)
    wait_loki(f"http://127.0.0.1:{peer.loki_port}")
    core_url = f"http://127.0.0.1:{peer.core_port}"
    for attempt in range(90):
        try:
            login = api(core_url, "/auth/login/LoginLocalUser", {"username": "admin", "password": admin})
            break
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            time.sleep(2)
    else:
        raise TimeoutError("disposable Komodo admin login timed out")
    jwt = login["data"]["jwt"]
    server = "worker766"
    # A non-privileged onboarding key may register a new name but cannot replace an existing identity.
    enrollment = api(core_url, "/write/CreateOnboardingKey", {
        "name": "worker766-single-use", "expires": int((time.time() + 7200) * 1000),
        "privileged": False}, jwt)
    service_user = api(core_url, "/write/CreateServiceUser",
                       {"username": "worker-reader", "description": "Observe disposable worker"}, jwt)
    token = api(core_url, "/write/CreateApiKeyForServiceUser",
                {"name": "worker766-read", "user_id": service_user["_id"]["$oid"]}, jwt)
    pem = api(core_url, "/read/GetCoreInfo", {}, jwt)["public_key"]
    core_key = "".join(line.strip() for line in pem.splitlines() if not line.startswith("-----"))
    node = {
        "name": server, "role": "app-worker", "host": "127.0.0.1", "port": worker.port,
        "user": "ubuntu", "host_key": worker.host_key, "management_cidr": "10.0.2.2/32",
        "wg_address": WORKER_IP + "/32", "wg_public_key": wg_public, "mtu": 1380,
        "peer_public_key": peer_public, "peer_endpoint": "192.0.2.1:51820",
        "peer_address": PEER_IP, "peer_host": "127.0.0.1", "peer_port": peer.port,
        "peer_user": "ubuntu", "peer_host_key": peer.host_key, "core_public_key": core_key,
        "core_url": core_url, "loki_push_url": f"http://{PEER_IP}:3100/loki/api/v1/push",
        "loki_query_url": f"http://127.0.0.1:{peer.loki_port}",
    }
    (private / (server + ".json")).write_text(json.dumps(node, indent=2) + "\n")
    material = {"wg_private_key": wg_private, "onboarding_key": enrollment["private_key"],
                "core_api_key": token["key"], "core_api_secret": token["secret"]}
    def revoke():
        api(core_url, "/write/DeleteOnboardingKey", {"public_key": enrollment["created"]["public_key"]}, jwt)

    return node, material, revoke, [archive] if archive else [], [peer_private, jwt, *values.values()]
