"""Joining 16 kHz mono 16-bit WAV pieces into one file (spec 005 FR-002; research R4). Pure functions."""

from __future__ import annotations

import struct

HEADER_BYTES = 44
BYTES_PER_SECOND = 32000
MIN_UPLOAD_PART = 5 * 1024 * 1024  # S3 minimum for every multipart part except the last


def header(data_bytes: int) -> bytes:
    return (b"RIFF" + struct.pack("<I", 36 + data_bytes) + b"WAVEfmt "
            + struct.pack("<IHHIIHH", 16, 1, 1, 16000, BYTES_PER_SECOND, 2, 16)
            + b"data" + struct.pack("<I", data_bytes))


def data_bytes(head: bytes, file_size: int):
    """Audio bytes after the header, or None if this is not a WAV file as written by the app."""
    if len(head) < HEADER_BYTES or file_size <= HEADER_BYTES:
        return None
    expected = header(0)
    if head[:4] != expected[:4] or head[8:40] != expected[8:40]:
        return None
    return (file_size - HEADER_BYTES) // 2 * 2


def join_plan(segments, min_part: int = MIN_UPLOAD_PART) -> list:
    """Plan a multipart upload that joins `segments`, a list of (key or None for silence, data bytes).

    Returns steps: ("buffer", [segments]) is assembled in memory, ("copy", segment) is copied inside S3. The
    first step also carries the file header. Every step except the last holds at least `min_part` bytes.
    """
    if not segments:
        return []
    steps, buffered, size = [], [segments[0]], HEADER_BYTES + segments[0][1]
    for n, seg in enumerate(segments[1:], 1):
        key, length = seg
        if size < min_part:
            buffered.append(seg)
            size += length
            continue
        if buffered:
            steps.append(("buffer", buffered))
            buffered = []
        if key is not None and (length >= min_part or n == len(segments) - 1):
            steps.append(("copy", seg))
            size = min_part  # nothing pending
        else:
            buffered, size = [seg], length
    if buffered:
        steps.append(("buffer", buffered))
    return steps
