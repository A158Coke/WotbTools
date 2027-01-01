"""WGC Windows full installs only. Never use torrent trackers or peer discovery."""
import hashlib
import http.client
import ipaddress
import os
import re
import socket
import ssl
import time
from urllib.parse import urlsplit
import xml.etree.ElementTree as ET

from wg_asset_candidate import digest
from wg_asset_source import CHANNEL, ContractError, safe_path

PATCHES = ("https://wgus-eu.wargaming.net/api/v1/patches_chain/?game_id=" + CHANNEL +
           "&protocol_version=1.11&metadata_version=20250723130540&metadata_protocol_version=7.10"
           "&client_type=full&lang=EN&chain_id=f4&game_installation=true&gc_publisher=wargaming"
           "&client_current_version=0")
CDN = "https://dl-wotb-gc.wargaming.net/wotb.ww.production/wds_default/patches/"
LANG = "https://stufficons.wgcdn.co/localizations/"
GIB = 1024 ** 3


def require(ok, detail):
    if not ok:
        raise ContractError(10, "OFFICIAL_SOURCE_INVALID", detail)


def fetch(url, limit, *, byte_range=None):
    parsed = urlsplit(url)
    require(url == PATCHES or url.startswith((CDN, LANG)), "origin")
    host = parsed.hostname
    addresses = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    require(addresses and all(ipaddress.ip_address(a[4][0]).is_global
                              and not ipaddress.ip_address(a[4][0]).is_multicast for a in addresses),
            "non-public address")
    headers = {"Accept-Encoding": "identity", "Cache-Control": "no-cache"}
    if byte_range:
        start, end, total = byte_range
        headers["Range"] = f"bytes={start}-{end}"
    proxy = urlsplit(os.getenv("WG_LOCAL_PROXY", ""))
    if proxy.netloc:
        require(proxy.scheme == "http" and proxy.hostname in ("127.0.0.1", "localhost")
                and proxy.port and not proxy.username and not proxy.password, "proxy")
    for attempt in range(3):
        conn = http.client.HTTPSConnection(host, timeout=45)
        # Resolve once. Keep the original DNS name for TLS SNI and certificate checks.
        ip = addresses[attempt % len(addresses)][4][0]
        try:
            if proxy.netloc:
                tunnel = http.client.HTTPConnection(proxy.hostname, proxy.port, timeout=45)
                tunnel.set_tunnel(ip, 443)
                tunnel.connect()
                sock = tunnel.sock
            else:
                sock = socket.create_connection((ip, 443), timeout=45)
            conn.sock = ssl.create_default_context().wrap_socket(sock, server_hostname=host)
            conn.request("GET", parsed.path + ("?" + parsed.query if parsed.query else ""), headers=headers)
            response = conn.getresponse()
            if response.status in (429, 500, 502, 503, 504):
                raise ConnectionError(response.status)
            require(response.status == (206 if byte_range else 200), f"HTTP {response.status}")
            if byte_range:
                require(response.getheader("Content-Range") == f"bytes {start}-{end}/{total}", "range")
            if response.length is not None:
                require(0 < response.length <= limit, "response budget")
            data = response.read(limit + 1)
            if response.length:
                raise http.client.IncompleteRead(data, response.length)
            require(0 < len(data) <= limit and not data.lstrip().lower().startswith((b"<html", b"<!doctype")), "body")
            if byte_range and len(data) != limit:
                raise http.client.IncompleteRead(data, limit - len(data))
            return data
        except ssl.SSLError:
            raise
        except (OSError, http.client.IncompleteRead):
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)
        finally:
            conn.close()


def bdecode(data):
    """Bounded subset used by the official .torrent sidecar."""
    pos = 0

    def parse(depth):
        nonlocal pos
        require(depth <= 10 and pos < len(data), "torrent depth/length")
        marker = data[pos:pos + 1]
        if marker in (b"d", b"l"):
            pos += 1
            result = {} if marker == b"d" else []
            while data[pos:pos + 1] != b"e":
                require(len(result) < 256, "torrent entries")
                item = parse(depth + 1)
                if marker == b"d":
                    require(isinstance(item, bytes) and item not in result, "torrent key")
                    result[item] = parse(depth + 1)
                else:
                    result.append(item)
            pos += 1
            return result
        if marker == b"i":
            end = data.index(b"e", pos + 1)
            value = int(data[pos + 1:end])
            pos = end + 1
            return value
        start = data.index(b":", pos) + 1
        length = data[pos:start - 1]
        require(length.isdigit() and len(length) <= 8, "torrent string")
        pos = start + int(length)
        require(pos <= len(data), "torrent truncated")
        return data[start:pos]

    result = parse(0)
    require(pos == len(data), "trailing data")
    return result


def probe():
    raw = fetch(PATCHES, 256 * 1024)
    root = ET.fromstring(raw)
    require(root.tag == "protocol" and root.get("name") == "patches_chain" and root.get("version") == "1.11"
            and root.findtext("meta_need_update") == "False" and root.findtext("delay_preload") == "False"
            and len(root.findall("patches_chain")) == 1 and len(root.findall("patches_chain/patch")) == 1,
            "incomplete or unsupported update")
    patch = root.find("patches_chain[@type='install']/patch")
    require(patch is not None and patch.findtext("part") == "client" and patch.findtext("version_from") == "0",
            "not a full client")
    build = patch.findtext("version_to", "")
    require(re.fullmatch(r"\d+\.\d+\.\d+\.\d+", build) and root.findtext("version_name") == build.rsplit(".", 1)[0],
            "client version")
    prefix = f"{build}/wotb_{build}_client"
    url = patch.findtext("torrent/urls/url")
    require(url == CDN + prefix + ".torrent" and root.findtext("web_seeds/url") in (CDN, CDN.replace("https:", "http:")),
            "unrecognized CDN")
    torrent = fetch(url, 2 ** 20)
    require(digest(torrent) == patch.findtext("torrent/hash"), "torrent SHA256")
    info = bdecode(torrent)[b"info"]
    require(info[b"name"] == build.encode() and 0 < len(info[b"files"]) <= 16, "torrent identity")
    parts = []
    expanded = 0
    for i, (item, row) in enumerate(zip(info[b"files"], patch.findall("files/file"), strict=True), 1):
        name = f"{prefix}.wgpkg.{i:03d}"
        size = int(row.findtext("size"))
        unpacked = int(row.findtext("unpacked_size"))
        require(row.findtext("name") == name and item[b"path"] == [name.split("/")[1].encode()]
                and item[b"length"] == size and 0 < size <= 5 * GIB and unpacked >= 0
                and len(item[b"sha1"]) == 20, "split identity")
        parts.append({"name": name, "size": size, "sha1": item[b"sha1"].hex()})
        expanded += unpacked
    size = sum(p["size"] for p in parts)
    piece = info[b"piece length"]
    require(0 < expanded <= 40 * GIB and size <= 32 * GIB and 0 < piece <= 16 * 1024 ** 2
            and len(info[b"pieces"]) == 20 * ((size + piece - 1) // piece), "size or piece budget")
    manifest = {"channel": CHANNEL, "build": build, "parts": parts, "expanded": expanded,
                "torrent": digest(torrent), "piece": piece, "pieces": info[b"pieces"].hex()}
    return manifest, digest(raw)


def acquire(manifest, path):
    """Only reuse complete authenticated pieces. Split boundaries need not align to pieces."""
    length = manifest["piece"]
    hashes = bytes.fromhex(manifest["pieces"])
    total = sum(p["size"] for p in manifest["parts"])
    require(not path.is_symlink(), "partial symlink")
    with path.open("r+b" if path.exists() else "x+b") as out:
        for index, offset in enumerate(range(0, total, length)):
            size = min(length, total - offset)
            expected = hashes[20 * index:20 * index + 20]
            chunk = out.read(size)
            if len(chunk) == size and hashlib.sha1(chunk).digest() == expected:
                continue
            out.seek(offset)
            out.truncate()
            chunk = b""
            pos = 0
            for part in manifest["parts"]:
                start = max(0, offset - pos)
                end = min(part["size"], offset + size - pos)
                if end > start:
                    chunk += fetch(CDN + part["name"], end - start, byte_range=(start, end - 1, part["size"]))
                pos += part["size"]
            require(hashlib.sha1(chunk).digest() == expected, f"piece {index}")
            out.write(chunk)
        require(out.tell() == total and out.read(1) == b"", "archive length")
        out.seek(0)
        for part in manifest["parts"]:
            sha = hashlib.sha1()
            remaining = part["size"]
            while remaining:
                block = out.read(min(remaining, length))
                require(block, "truncated archive")
                sha.update(block)
                remaining -= len(block)
            require(sha.hexdigest() == part["sha1"], "split SHA1")


def unpack(archive, dest, expanded):
    # libarchive only supplies bytes. Do not delegate path creation or link handling.
    import importlib.metadata
    import libarchive
    require(importlib.metadata.version("libarchive-c") == "5.3", "extractor version")
    seen = set()
    total = 0
    with libarchive.file_reader(str(archive), format_name="7zip") as entries:
        for entry in entries:
            rel = entry.pathname.rstrip("/")
            path = safe_path(dest, rel)
            require(rel.casefold() not in seen and len(seen) < 120000 and not entry.linkpath, "path or link")
            seen.add(rel.casefold())
            if entry.isdir:
                continue
            require(entry.isfile and 0 <= entry.size <= 3 * GIB and total + entry.size <= expanded, "archive entry")
            total += entry.size
            if not rel.startswith("Data/"):
                continue
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as out:
                for block in entry.get_blocks():
                    require(out.tell() + len(block) <= entry.size, "expanded size")
                    out.write(block)
                require(out.tell() == entry.size, "short entry")
    require(total == expanded and (dest / "Data/version.txt.dvpl").is_file(), "incomplete Data")
