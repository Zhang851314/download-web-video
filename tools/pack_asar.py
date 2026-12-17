"""Deterministic Electron ASAR packer with SHA-256 integrity metadata.

Usage: python pack_asar.py <source_dir> <output.asar>
"""
import hashlib
import json
import os
import struct
import sys

BLOCK = 4 * 1024 * 1024


def build_node(directory, rel, offset_ref):
    node = {"files": {}}
    for name in sorted(os.listdir(directory)):
        full = os.path.join(directory, name)
        if os.path.isdir(full):
            node["files"][name] = build_node(full, rel + "/" + name if rel else name, offset_ref)
        elif os.path.isfile(full):
            with open(full, "rb") as f:
                data = f.read()
            digest = hashlib.sha256(data).hexdigest()
            blocks = [hashlib.sha256(data[i:i + BLOCK]).hexdigest() for i in range(0, len(data), BLOCK)] or [hashlib.sha256(b"").hexdigest()]
            entry = {
                "size": len(data),
                "offset": str(offset_ref[0]),
                "integrity": {
                    "algorithm": "SHA256",
                    "hash": digest,
                    "blockSize": BLOCK,
                    "blocks": blocks,
                },
            }
            offset_ref[0] += len(data)
            node["files"][name] = entry
    return node


def main():
    source = os.path.abspath(sys.argv[1])
    output = os.path.abspath(sys.argv[2])
    offset_ref = [0]
    header = build_node(source, "", offset_ref)
    header["files"] = dict(sorted(header["files"].items()))
    raw = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    aligned = (len(raw) + 3) & ~3
    payload_size = 4 + aligned
    outer_size = 4 + payload_size
    prefix = struct.pack("<IIII", 4, outer_size, payload_size, len(raw))
    os.makedirs(os.path.dirname(output), exist_ok=True)
    with open(output, "wb") as out:
        out.write(prefix)
        out.write(raw)
        out.write(b"\x00" * (aligned - len(raw)))
        # Preserve the exact same sorted traversal order used for offsets.
        def emit(directory):
            for name in sorted(os.listdir(directory)):
                full = os.path.join(directory, name)
                if os.path.isdir(full):
                    emit(full)
                elif os.path.isfile(full):
                    with open(full, "rb") as f:
                        while True:
                            chunk = f.read(4 * 1024 * 1024)
                            if not chunk:
                                break
                            out.write(chunk)
        emit(source)
    print(f"packed {source} -> {output}")
    print(f"json={len(raw)} aligned={aligned} data_offset={16 + aligned} data_size={offset_ref[0]} total={os.path.getsize(output)}")


if __name__ == "__main__":
    main()
