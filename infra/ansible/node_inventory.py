"""Parse reviewed node metadata before passing a single host to Ansible."""
import base64
import ipaddress
import json
import re
from pathlib import Path
from urllib.parse import urlsplit

FIELDS = set("""
    name role host port user host_key management_cidr wg_address wg_public_key
    peer_public_key peer_endpoint peer_address peer_host peer_port peer_user
    peer_host_key mtu core_url loki_push_url loki_query_url core_public_key
""".split())


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique_keys(items):
    result = {}
    for key, value in items:
        require(key not in result, f"duplicate JSON key: {key}")
        result[key] = value
    return result


def decode(value, field):
    try:
        return base64.b64decode(value, validate=True)
    except (ValueError, TypeError):
        raise ValueError(f"invalid base64 in {field}") from None


def validate(node, expected_name, reserved):
    require(isinstance(node, dict) and node.keys() == FIELDS,
            f"{expected_name}: inventory fields do not match the app-worker schema")
    name = node["name"]
    require(isinstance(name, str) and re.fullmatch(r"[a-z][a-z0-9-]{0,62}", name)
            and name == expected_name and name not in reserved, "unknown or reserved node name")
    require(node["role"] == "app-worker", "unsupported role")
    for field in FIELDS - {"port", "peer_port", "mtu"}:
        value = node[field]
        require(isinstance(value, str) and value.isascii() and value.isprintable()
                and not any(c in value for c in "{}%"), f"invalid {field}")
    for field in ("user", "peer_user"):
        require(re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", node[field]), f"invalid {field}")
    for field in ("port", "peer_port"):
        require(type(node[field]) is int and 1 <= node[field] <= 65535, f"invalid {field}")
    require(type(node["mtu"]) is int and 68 <= node["mtu"] <= 65535, "invalid MTU")
    for field in ("host", "peer_host", "peer_address"):
        addr = ipaddress.IPv4Address(node[field])
        require(not (addr.is_unspecified or addr.is_multicast), f"invalid {field}")
    source = ipaddress.IPv4Network(node["management_cidr"])
    require(source.prefixlen > 0, "scope the SSH management CIDR")
    overlay = ipaddress.IPv4Interface(node["wg_address"])
    require(overlay.network.prefixlen == 32 and not (overlay.ip.is_loopback or
            overlay.ip.is_multicast or overlay.ip.is_unspecified), "expected a unicast WireGuard /32")
    endpoint_host, sep, port = node["peer_endpoint"].partition(":")
    require(sep and port.isdecimal() and 0 < int(port) <= 65535, "invalid WireGuard endpoint")
    endpoint = ipaddress.IPv4Address(endpoint_host)
    peer = ipaddress.IPv4Address(node["peer_address"])
    require(str(peer) == "10.20.0.2", "the shared Periphery verifier requires Core on 10.20.0.2")
    require(peer not in source and overlay.ip not in source and
            not {peer, overlay.ip}.intersection({ipaddress.IPv4Address(node["host"]), endpoint})
            and peer != overlay.ip, "overlay collides with management or peer routes")
    require((node["host"], node["port"]) != (node["peer_host"], node["peer_port"]),
            "the independent peer needs its own SSH endpoint")
    for field in ("wg_public_key", "peer_public_key"):
        key = decode(node[field], field)
        require(len(key) == 32 and any(key), f"invalid {field}")
    require(node["wg_public_key"] != node["peer_public_key"], "reused WireGuard identity")
    prefix = b"\0\0\0\x0bssh-ed25519\0\0\0\x20"
    for field in ("host_key", "peer_host_key"):
        kind, _, blob = node[field].partition(" ")
        raw = decode(blob, field)
        require(kind == "ssh-ed25519" and raw.startswith(prefix) and len(raw) == len(prefix) + 32,
                f"expected a complete Ed25519 SSH key for {field}")
    require(node["host_key"] != node["peer_host_key"], "worker and peer SSH identities coincide")
    core_key = decode(node["core_public_key"], "core_public_key")
    require(len(core_key) == 44 and core_key.startswith(bytes.fromhex("302a300506032b656e032100")),
            "expected an X25519 SubjectPublicKeyInfo from Core")
    for field in ("core_url", "loki_push_url", "loki_query_url"):
        url = urlsplit(node[field])
        require(url.scheme in {"http", "https"} and url.hostname and url.username is None
                and url.password is None and not url.query and not url.fragment
                and re.fullmatch(r"[A-Za-z0-9./:_-]+", node[field]), f"invalid {field}")
        require(url.scheme == "https" or url.hostname in {"127.0.0.1", "localhost", str(peer)},
                f"{field} requires TLS outside loopback or the WireGuard peer")
        require(url.port is None or 0 < url.port <= 65535, f"invalid port in {field}")
        if field == "loki_push_url":
            require(url.path.endswith("/loki/api/v1/push"), "expected the Loki push endpoint")


def reserved_names(root):
    profiles = (root / "deploy/periphery/targets").iterdir()
    return {"ali-sh-asset-01"} | {path.name for path in profiles if path.is_dir()}


def encrypted_envelope(path):
    require(path.is_file(), f"missing encrypted node envelope: {path.name}")
    envelope = json.loads(path.read_text(), object_pairs_hook=unique_keys)
    require(isinstance(envelope, dict) and isinstance(envelope.get("sops"), dict)
            and envelope["sops"].get("age"), "expected a SOPS envelope with an age recipient")
    fields = {key: value for key, value in envelope.items() if key != "sops"}
    mandatory = {"wg_private_key", "core_api_key", "core_api_secret"}
    require(mandatory <= fields.keys() <= mandatory | {"onboarding_key"}
            and all(isinstance(v, str) and v.startswith("ENC[AES256_GCM,") for v in fields.values()),
            f"{path.name}: the node envelope must contain only SOPS ciphertext")


def load_nodes(directory, reserved):
    nodes = {}
    endpoints, host_keys, wg_keys, overlay_ips = set(), set(), set(), set()
    for path in sorted(Path(directory).glob("*.json")):
        if path.name.endswith(".sops.json"):
            continue
        node = json.loads(path.read_text(), object_pairs_hook=unique_keys)
        validate(node, path.stem, reserved)
        for seen, identity in ((endpoints, (node["host"], node["port"])),
                               (host_keys, node["host_key"]), (wg_keys, node["wg_public_key"]),
                               (overlay_ips, node["wg_address"])):
            require(identity not in seen, f"{path.name}: duplicate worker address or identity")
            seen.add(identity)
        nodes[path.stem] = node
    for node in nodes.values():
        require((node["peer_host"], node["peer_port"]) not in endpoints and node["peer_host_key"] not in host_keys
                and node["peer_public_key"] not in wg_keys, "a managed worker cannot be its own independent peer")
    return nodes
