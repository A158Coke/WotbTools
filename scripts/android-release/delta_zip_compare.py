"""Explain archive layout differences after a measured oversize candidate."""
from collections import Counter
import hashlib
from pathlib import Path
import re
import struct
import zipfile

CHUNK = 1024 * 1024


def range_hash(stream, start, size):
    stream.seek(start)
    digest = hashlib.sha256()
    while size:
        block = stream.read(min(size, CHUNK))
        if not block:
            raise ValueError("truncated APK")
        digest.update(block)
        size -= len(block)
    return digest.hexdigest()


def category(name):
    if name.endswith(".wasm"):
        return "wasm"
    if name.startswith("assets/web/"):
        return "frontend"
    if re.fullmatch(r"classes(?:\d+)?\.dex", name):
        return "dex"
    if name.startswith("lib/") or "omni.ja" in name:
        return "gecko_native"
    if name == "resources.arsc" or name.startswith(("res/", "assets/")):
        return "resources"
    return "other"


def signing_region(raw, central):
    if central < 24:
        return None
    raw.seek(central - 24)
    size, magic = struct.unpack("<Q16s", raw.read(24))
    if magic != b"APK Sig Block 42":
        return None
    start = central - size - 8
    if start < 0 or size < 24:
        raise ValueError("invalid APK signing block")
    raw.seek(start)
    if struct.unpack("<Q", raw.read(8))[0] != size:
        raise ValueError("APK signing block length mismatch")
    return {"offset": start, "bytes": size + 8, "sha256": range_hash(raw, start, size + 8)}


def layout(apk):
    entries = {}
    physical_ranges = []
    with zipfile.ZipFile(apk) as zf, Path(apk).open("rb") as raw:
        for order, info in enumerate(zf.infolist()):
            if info.filename in entries:
                raise ValueError("duplicate APK member")
            raw.seek(info.header_offset)
            header = raw.read(30)
            if len(header) != 30 or header[:4] != b"PK\x03\x04":
                raise ValueError("invalid ZIP local header")
            name_len, extra_len = struct.unpack_from("<HH", header, 26)
            raw.seek(name_len, 1)
            local_extra = raw.read(extra_len)
            payload_start = raw.tell()
            compressed = range_hash(raw, payload_start, info.compress_size)
            digest = hashlib.sha256()
            with zf.open(info) as src:
                for chunk in iter(lambda: src.read(CHUNK), b""):
                    digest.update(chunk)
            entries[info.filename] = {
                "order": order, "offset": info.header_offset, "payloadOffset": payload_start,
                "timestamp": info.date_time, "method": info.compress_type,
                "compressedBytes": info.compress_size, "uncompressedBytes": info.file_size,
                "sha256": digest.hexdigest(), "compressedSha256": compressed,
                "localExtraBytes": extra_len, "localExtraSha256": hashlib.sha256(local_extra).hexdigest(),
                "centralExtraSha256": hashlib.sha256(info.extra).hexdigest(),
            }
            physical_ranges.append((info.header_offset, payload_start + info.compress_size))
        signing = signing_region(raw, zf.start_dir)
        limit = signing["offset"] if signing else zf.start_dir
        previous_end, gaps = 0, []
        for start, end in sorted(physical_ranges) + [(limit, limit)]:
            if start < previous_end:
                raise ValueError("overlapping APK regions")
            if start > previous_end:
                gaps.append({"offset": previous_end, "bytes": start - previous_end,
                             "sha256": range_hash(raw, previous_end, start - previous_end)})
            previous_end = end
        return entries, {"signingBlock": signing, "centralDirectoryOffset": zf.start_dir,
                         "otherGapsIncludingDataDescriptors": gaps}


def compare_apks(base, target):
    old, old_regions = layout(base)
    new, new_regions = layout(target)
    rows, summary = [], Counter()
    for name in sorted(old.keys() | new.keys()):
        before, after = old.get(name), new.get(name)
        if before == after:
            continue
        if before is None:
            change = "added"
        elif after is None:
            change = "removed"
        elif before["sha256"] != after["sha256"]:
            change = "content"
        elif before["compressedSha256"] != after["compressedSha256"]:
            change = "recompressed"
        else:
            change = "layout_or_metadata"
        group = category(name)
        summary[(group, change)] += 1
        rows.append({"name": name, "group": group, "change": change, "base": before, "target": after})
    return {"baseRegions": old_regions, "targetRegions": new_regions,
            "counts": [{"group": group, "change": change, "entries": count}
                       for (group, change), count in sorted(summary.items())], "changedEntries": rows}
