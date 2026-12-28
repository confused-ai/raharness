"""Turn a 2D image into a 3D avatar mesh.

Method (offline, no ML model):
1. Find the subject: the alpha channel if the image is transparent, otherwise
   the pixels that differ from the border colour, otherwise a centred oval.
2. Crop to the subject and downsample to a grid of at most `max_side` cells.
3. Give every subject pixel a depth from its distance to the silhouette edge,
   so the figure is round in the middle and flat at the outline ("inflated" relief).
4. Build a front and a back surface over the grid, joined at the outline, and
   colour every vertex with the photo pixel under it.

This produces a 3D relief/bust-style avatar from one photo. It is not a true
multi-view reconstruction and cannot see the back of the subject.
"""

from __future__ import annotations

import io
from dataclasses import dataclass

import numpy as np
from PIL import Image, ImageOps

from avatar_app.glb import Mesh

MAX_INPUT_PIXELS = 4096 * 4096
DEFAULT_MAX_SIDE = 160
DEPTH_RATIO = 0.25  # half-thickness relative to the longer side of the avatar
BG_THRESHOLD = 40.0  # colour distance from the background to count as subject


class ImageError(ValueError):
    """The uploaded data is not a usable image."""


@dataclass
class AvatarResult:
    mesh: Mesh
    width: int
    height: int
    mask_source: str  # "alpha", "background" or "ellipse"


def load_image(data: bytes) -> Image.Image:
    if not data:
        raise ImageError("The file is empty.")
    try:
        probe = Image.open(io.BytesIO(data))
        probe.verify()
        img = Image.open(io.BytesIO(data))
        img = ImageOps.exif_transpose(img)
        img.load()
    except Image.DecompressionBombError as error:
        raise ImageError("The image is too large.") from error
    except Exception as error:  # Pillow raises many exception types for bad input
        raise ImageError("The file is not a readable image (PNG, JPEG or WebP).") from error
    if img.width * img.height > MAX_INPUT_PIXELS:
        raise ImageError("The image is too large.")
    return img.convert("RGBA")


def _ellipse_mask(height: int, width: int) -> np.ndarray:
    yy, xx = np.mgrid[0:height, 0:width]
    cx, cy = (width - 1) / 2, (height - 1) / 2
    return ((xx - cx) / (0.42 * width)) ** 2 + ((yy - cy) / (0.46 * height)) ** 2 <= 1.0


def subject_mask(rgba: np.ndarray) -> tuple[np.ndarray, str]:
    """Return a boolean subject mask and a label saying how it was found."""
    height, width = rgba.shape[:2]
    alpha = rgba[..., 3]
    transparent_share = float(np.mean(alpha < 250))
    if transparent_share > 0.01:
        mask = alpha >= 128
        if mask.any():
            return mask, "alpha"

    rgb = rgba[..., :3].astype(np.float32)
    border = np.concatenate([rgb[0], rgb[-1], rgb[:, 0], rgb[:, -1]])
    background = np.median(border, axis=0)
    distance = np.linalg.norm(rgb - background, axis=2)
    mask = distance > BG_THRESHOLD
    share = float(mask.mean())
    if 0.02 <= share <= 0.9:
        return mask, "background"
    return _ellipse_mask(height, width), "ellipse"


def _crop_to_mask(img: Image.Image, mask: np.ndarray) -> tuple[Image.Image, np.ndarray]:
    ys, xs = np.nonzero(mask)
    height, width = mask.shape
    margin_x = max(1, int(0.02 * (xs.max() - xs.min() + 1)))
    margin_y = max(1, int(0.02 * (ys.max() - ys.min() + 1)))
    left = max(0, int(xs.min()) - margin_x)
    right = min(width, int(xs.max()) + 1 + margin_x)
    top = max(0, int(ys.min()) - margin_y)
    bottom = min(height, int(ys.max()) + 1 + margin_y)
    return img.crop((left, top, right, bottom)), mask[top:bottom, left:right]


def _erode(mask: np.ndarray) -> np.ndarray:
    padded = np.pad(mask, 1, constant_values=False)
    out = np.ones_like(mask)
    h, w = mask.shape
    for dy in range(3):
        for dx in range(3):
            out &= padded[dy : dy + h, dx : dx + w]
    return out


def _distance_to_edge(mask: np.ndarray) -> np.ndarray:
    """Chebyshev distance from each subject pixel to the outside (1 on the outline)."""
    distance = np.zeros(mask.shape, dtype=np.float32)
    current = mask.copy()
    while current.any():
        distance += current
        current = _erode(current)
    return distance


def _depth_profile(mask: np.ndarray) -> np.ndarray:
    """Front-surface height in [0, 1]: 0 on the outline, 1 at the thickest point."""
    distance = _distance_to_edge(mask)
    max_distance = float(distance.max())
    if max_distance <= 1.0:
        return np.zeros(mask.shape, dtype=np.float32)
    t = np.clip((distance - 1.0) / (max_distance - 1.0), 0.0, 1.0)
    # Quarter-circle profile: steep near the edge, flat in the middle of the subject.
    height = np.sqrt(1.0 - (1.0 - t) ** 2)
    return np.where(mask, height, 0.0).astype(np.float32)


def build_avatar(data: bytes, max_side: int = DEFAULT_MAX_SIDE) -> AvatarResult:
    """Build an avatar mesh from raw image bytes."""
    if max_side < 8:
        raise ValueError("max_side must be at least 8")
    img = load_image(data)
    mask, source = subject_mask(np.asarray(img))
    if not mask.any():
        raise ImageError("No subject found in the image.")

    crop, crop_mask = _crop_to_mask(img, mask)
    width, height = crop.size
    scale = min(1.0, max_side / max(width, height))
    grid_w = max(2, round(width * scale))
    grid_h = max(2, round(height * scale))
    grid_img = np.asarray(crop.resize((grid_w, grid_h), Image.Resampling.LANCZOS))[..., :3]
    grid_mask_img = Image.fromarray((crop_mask * 255).astype(np.uint8)).resize(
        (grid_w, grid_h), Image.Resampling.BILINEAR
    )
    grid_mask = np.asarray(grid_mask_img) >= 128
    if not grid_mask.any():
        raise ImageError("No subject found in the image.")

    depth = _depth_profile(grid_mask)
    mesh = _grid_to_mesh(grid_mask, depth, grid_img)
    if len(mesh.indices) == 0:
        raise ImageError("The subject is too small to build an avatar.")
    return AvatarResult(mesh=mesh, width=int(img.width), height=int(img.height), mask_source=source)


def _grid_to_mesh(mask: np.ndarray, depth: np.ndarray, colors: np.ndarray) -> Mesh:
    grid_h, grid_w = mask.shape
    longest = float(max(grid_w, grid_h))
    # Normalise so the longer side spans 1.0 unit, centred on the origin.
    xs = (np.arange(grid_w, dtype=np.float32) + 0.5 - grid_w / 2) / longest
    ys = -(np.arange(grid_h, dtype=np.float32) + 0.5 - grid_h / 2) / longest
    gx, gy = np.meshgrid(xs, ys)
    z_front = depth * DEPTH_RATIO
    n = grid_h * grid_w

    positions = np.concatenate(
        [
            np.stack([gx, gy, z_front], axis=-1).reshape(-1, 3),
            np.stack([gx, gy, -z_front], axis=-1).reshape(-1, 3),
        ]
    ).astype(np.float32)
    rgb = (colors.reshape(-1, 3).astype(np.float32)) / 255.0
    vertex_colors = np.concatenate([rgb, rgb])

    # Quads where all four corners are subject pixels.
    a_idx = np.arange(n).reshape(grid_h, grid_w)
    cell = (
        mask[:-1, :-1] & mask[:-1, 1:] & mask[1:, :-1] & mask[1:, 1:]
    )
    a = a_idx[:-1, :-1][cell]
    b = a_idx[:-1, 1:][cell]
    c = a_idx[1:, :-1][cell]
    d = a_idx[1:, 1:][cell]
    front = np.concatenate([np.stack([a, c, b], -1), np.stack([b, c, d], -1)])
    back = front[:, ::-1] + n  # reversed winding so the back faces outwards
    triangles = np.concatenate([front, back]).astype(np.uint32)

    # Compact: keep only vertices that are used by a triangle.
    used, inverse = np.unique(triangles, return_inverse=True)
    triangles = inverse.reshape(-1, 3).astype(np.uint32)
    positions = positions[used]
    vertex_colors = vertex_colors[used]

    normals = _vertex_normals(positions, triangles)
    return Mesh(positions=positions, normals=normals, colors=vertex_colors, indices=triangles)


def _vertex_normals(positions: np.ndarray, triangles: np.ndarray) -> np.ndarray:
    p0 = positions[triangles[:, 0]]
    p1 = positions[triangles[:, 1]]
    p2 = positions[triangles[:, 2]]
    face_normals = np.cross(p1 - p0, p2 - p0)
    normals = np.zeros_like(positions)
    for k in range(3):
        np.add.at(normals, triangles[:, k], face_normals)
    lengths = np.linalg.norm(normals, axis=1, keepdims=True)
    lengths[lengths == 0] = 1.0
    return (normals / lengths).astype(np.float32)
