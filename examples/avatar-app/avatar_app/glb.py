"""Minimal glTF 2.0 binary (GLB) writer for a single triangle mesh with vertex colors."""

from __future__ import annotations

import json
import struct
from dataclasses import dataclass

import numpy as np

_MAGIC = 0x46546C67  # "glTF"
_VERSION = 2
_CHUNK_JSON = 0x4E4F534A  # "JSON"
_CHUNK_BIN = 0x004E4942  # "BIN\0"

_FLOAT = 5126
_UINT32 = 5125
_ARRAY_BUFFER = 34962
_ELEMENT_ARRAY_BUFFER = 34963


@dataclass
class Mesh:
    positions: np.ndarray  # (N, 3) float
    normals: np.ndarray  # (N, 3) float
    colors: np.ndarray  # (N, 3) float in [0, 1]
    indices: np.ndarray  # (M, 3) integer vertex indices


def _pad(data: bytes, multiple: int, fill: bytes) -> bytes:
    remainder = len(data) % multiple
    if remainder == 0:
        return data
    return data + fill * (multiple - remainder)


def write_glb(mesh: Mesh, name: str = "avatar") -> bytes:
    """Serialize a Mesh as a GLB (binary glTF) byte string."""
    positions = np.ascontiguousarray(mesh.positions, dtype="<f4")
    normals = np.ascontiguousarray(mesh.normals, dtype="<f4")
    colors = np.ascontiguousarray(mesh.colors, dtype="<f4")
    indices = np.ascontiguousarray(mesh.indices, dtype="<u4").reshape(-1)

    if positions.ndim != 2 or positions.shape[1] != 3 or len(positions) == 0:
        raise ValueError("positions must be a non-empty (N, 3) array")
    if normals.shape != positions.shape or colors.shape != positions.shape:
        raise ValueError("normals and colors must match positions")
    if indices.size == 0 or indices.size % 3 != 0:
        raise ValueError("indices must be a non-empty list of triangles")
    if int(indices.max()) >= len(positions):
        raise ValueError("indices reference a missing vertex")

    blobs = [positions.tobytes(), normals.tobytes(), colors.tobytes(), indices.tobytes()]
    buffer_views = []
    offset = 0
    for blob, target in zip(blobs, [_ARRAY_BUFFER, _ARRAY_BUFFER, _ARRAY_BUFFER, _ELEMENT_ARRAY_BUFFER]):
        buffer_views.append(
            {"buffer": 0, "byteOffset": offset, "byteLength": len(blob), "target": target}
        )
        offset += len(blob)  # every blob is a multiple of 4 bytes

    binary = b"".join(blobs)
    gltf = {
        "asset": {"version": "2.0", "generator": "avatar-app"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": name}],
        "meshes": [
            {
                "name": name,
                "primitives": [
                    {
                        "attributes": {"POSITION": 0, "NORMAL": 1, "COLOR_0": 2},
                        "indices": 3,
                        "material": 0,
                        "mode": 4,
                    }
                ],
            }
        ],
        "materials": [
            {
                "name": "avatar-material",
                "doubleSided": True,
                "pbrMetallicRoughness": {
                    "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                    "metallicFactor": 0.0,
                    "roughnessFactor": 0.8,
                },
            }
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": _FLOAT,
                "count": len(positions),
                "type": "VEC3",
                "min": [float(v) for v in positions.min(axis=0)],
                "max": [float(v) for v in positions.max(axis=0)],
            },
            {"bufferView": 1, "componentType": _FLOAT, "count": len(normals), "type": "VEC3"},
            {"bufferView": 2, "componentType": _FLOAT, "count": len(colors), "type": "VEC3"},
            {"bufferView": 3, "componentType": _UINT32, "count": len(indices), "type": "SCALAR"},
        ],
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(binary)}],
    }

    json_bytes = _pad(json.dumps(gltf, separators=(",", ":")).encode("utf-8"), 4, b" ")
    binary = _pad(binary, 4, b"\0")

    total_length = 12 + 8 + len(json_bytes) + 8 + len(binary)
    header = struct.pack("<III", _MAGIC, _VERSION, total_length)
    json_chunk = struct.pack("<II", len(json_bytes), _CHUNK_JSON) + json_bytes
    bin_chunk = struct.pack("<II", len(binary), _CHUNK_BIN) + binary
    return header + json_chunk + bin_chunk
