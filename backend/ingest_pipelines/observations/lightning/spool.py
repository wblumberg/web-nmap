#!/usr/bin/env python3
"""Spool one LDM PIPE -close -metadata product without database dependencies."""

import argparse
import os
import struct
import sys
import tempfile
import uuid
from pathlib import Path
from typing import BinaryIO

MAX_METADATA = 65536
MAX_PRODUCT = 64 * 1024 * 1024


def read_exact(stream: BinaryIO, size: int) -> bytes:
    chunks = bytearray()
    while len(chunks) < size:
        chunk = stream.read(size - len(chunks))
        if not chunk:
            raise ValueError("truncated LDM product")
        chunks.extend(chunk)
    return bytes(chunks)


def spool_product(stream: BinaryIO, spool: Path, *, group_readable: bool = False) -> Path:
    """Validate LDM framing and atomically publish a durable product."""
    first = read_exact(stream, 4)
    metadata_size = struct.unpack("=I", first)[0]
    if not 52 <= metadata_size <= MAX_METADATA:
        raise ValueError(f"invalid LDM metadata length: {metadata_size}")
    metadata = read_exact(stream, metadata_size - 4)
    size = struct.unpack_from("=I", metadata, 16)[0]
    if not 0 < size <= MAX_PRODUCT:
        raise ValueError(f"invalid LDM product size: {size}")
    # Validate both variable-length metadata fields before reading the payload.
    offset = 40
    for _ in range(2):
        if offset + 4 > len(metadata):
            raise ValueError("truncated LDM metadata")
        length = struct.unpack_from("=I", metadata, offset)[0]
        offset += 4 + length
        if offset > len(metadata):
            raise ValueError("truncated LDM metadata string")
    if offset != len(metadata):
        raise ValueError("unexpected bytes in LDM metadata")

    fd, temporary = tempfile.mkstemp(prefix=".lightning-", suffix=".part", dir=spool)
    tmp = Path(temporary)
    try:
        with os.fdopen(fd, "wb") as output:
            remaining = size
            while remaining:
                chunk = stream.read(min(remaining, 1024 * 1024))
                if not chunk:
                    raise ValueError("truncated LDM product")
                output.write(chunk)
                remaining -= len(chunk)
            if stream.read(1):
                raise ValueError("extra data after LDM product; use PIPE -close")
            output.flush()
            if group_readable:
                # A setgid spool directory selects the consumer's shared group.
                # mkstemp otherwise creates private 0600 files regardless of umask.
                os.fchmod(output.fileno(), 0o640)
            os.fsync(output.fileno())
        ready = spool / f"{uuid.uuid4().hex}.ready"
        os.rename(tmp, ready)
        directory = os.open(spool, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
        return ready
    finally:
        tmp.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--spool", required=True, type=Path)
    parser.add_argument('--group-readable', action='store_true',
                        help='Publish files with mode 0640 for a consumer sharing the spool directory group')
    args = parser.parse_args()
    try:
        path = spool_product(sys.stdin.buffer, args.spool, group_readable=args.group_readable)
    except (OSError, ValueError) as exc:
        print(f"lightning spool failed: {exc}", file=sys.stderr, flush=True)
        return 1
    print(f"lightning spooled: {path}", file=sys.stderr, flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
