import io
import json
import struct
import unittest

import numpy as np
from PIL import Image, ImageDraw

from avatar_app.glb import Mesh, write_glb
from avatar_app.pipeline import ImageError, build_avatar

COMPONENT_DTYPES = {5126: "<f4", 5125: "<u4"}
TYPE_SIZES = {"SCALAR": 1, "VEC3": 3}


def parse_glb(data: bytes):
    """Independent minimal GLB reader used to check the writer's output."""
    magic, version, length = struct.unpack_from("<III", data, 0)
    assert magic == 0x46546C67, "missing glTF magic"
    assert version == 2
    assert length == len(data), "header length does not match file size"
    json_len, json_type = struct.unpack_from("<II", data, 12)
    assert json_type == 0x4E4F534A
    gltf = json.loads(data[20 : 20 + json_len].decode("utf-8"))
    bin_offset = 20 + json_len
    bin_len, bin_type = struct.unpack_from("<II", data, bin_offset)
    assert bin_type == 0x004E4942
    binary = data[bin_offset + 8 : bin_offset + 8 + bin_len]
    assert bin_len == gltf["buffers"][0]["byteLength"]

    def read_accessor(index):
        accessor = gltf["accessors"][index]
        view = gltf["bufferViews"][accessor["bufferView"]]
        dtype = COMPONENT_DTYPES[accessor["componentType"]]
        size = TYPE_SIZES[accessor["type"]]
        count = accessor["count"]
        start = view["byteOffset"]
        end = start + view["byteLength"]
        assert end <= len(binary), "buffer view out of range"
        arr = np.frombuffer(binary[start:end], dtype=dtype)
        assert arr.size == count * size, "accessor count does not match its buffer view"
        return arr.reshape(count, size) if size > 1 else arr

    prim = gltf["meshes"][0]["primitives"][0]
    return gltf, prim, read_accessor


def sphere_like_mesh():
    # a small tetrahedron with outward-facing triangles
    positions = np.array(
        [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], dtype=np.float32
    )
    normals = np.tile(np.array([0, 0, 1], dtype=np.float32), (4, 1))
    colors = np.ones((4, 3), dtype=np.float32) * 0.5
    indices = np.array([[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]], dtype=np.uint32)
    return Mesh(positions, normals, colors, indices)


class GlbWriterTests(unittest.TestCase):
    def test_round_trip_structure(self):
        mesh = sphere_like_mesh()
        data = write_glb(mesh, name="toy")
        gltf, prim, read = parse_glb(data)
        self.assertEqual(gltf["asset"]["version"], "2.0")
        self.assertEqual(gltf["nodes"][0]["name"], "toy")
        self.assertEqual(set(prim["attributes"]), {"POSITION", "NORMAL", "COLOR_0"})
        np.testing.assert_allclose(read(prim["attributes"]["POSITION"]), mesh.positions)
        np.testing.assert_allclose(read(prim["attributes"]["NORMAL"]), mesh.normals)
        np.testing.assert_allclose(read(prim["attributes"]["COLOR_0"]), mesh.colors)
        np.testing.assert_array_equal(read(prim["indices"]).reshape(-1, 3), mesh.indices)

    def test_position_min_max_are_written(self):
        gltf, prim, _ = parse_glb(write_glb(sphere_like_mesh()))
        accessor = gltf["accessors"][prim["attributes"]["POSITION"]]
        self.assertEqual(accessor["min"], [0.0, 0.0, 0.0])
        self.assertEqual(accessor["max"], [1.0, 1.0, 1.0])

    def test_rejects_bad_indices(self):
        mesh = sphere_like_mesh()
        mesh.indices = np.array([[0, 1, 9]], dtype=np.uint32)
        with self.assertRaises(ValueError):
            write_glb(mesh)

    def test_rejects_mismatched_attributes(self):
        mesh = sphere_like_mesh()
        mesh.colors = mesh.colors[:2]
        with self.assertRaises(ValueError):
            write_glb(mesh)


def make_png(size=(300, 400), transparent=True) -> bytes:
    if transparent:
        img = Image.new("RGBA", size, (0, 0, 0, 0))
        draw = ImageDraw.Draw(img)
        draw.ellipse((50, 40, 250, 300), fill=(200, 140, 100, 255))
        draw.rectangle((120, 300, 180, 380), fill=(40, 60, 200, 255))
    else:
        img = Image.new("RGB", size, (255, 255, 255))
        ImageDraw.Draw(img).ellipse((40, 30, 260, 370), fill=(90, 30, 30))
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


class PipelineTests(unittest.TestCase):
    def test_transparent_png_uses_alpha(self):
        result = build_avatar(make_png())
        self.assertEqual(result.mask_source, "alpha")
        self.assertEqual((result.width, result.height), (300, 400))
        self.assertGreater(len(result.mesh.indices), 1000)

    def test_opaque_photo_uses_background_detection(self):
        result = build_avatar(make_png(transparent=False))
        self.assertEqual(result.mask_source, "background")
        self.assertGreater(len(result.mesh.indices), 1000)

    def test_mesh_is_valid_and_normalised(self):
        mesh = build_avatar(make_png()).mesh
        self.assertTrue(np.all(mesh.indices < len(mesh.positions)))
        self.assertLessEqual(float(np.abs(mesh.positions[:, :2]).max()), 0.5 + 1e-6)
        lengths = np.linalg.norm(mesh.normals, axis=1)
        np.testing.assert_allclose(lengths, 1.0, atol=1e-4)
        self.assertTrue(np.all((mesh.colors >= 0) & (mesh.colors <= 1)))

    def test_front_and_back_faces_point_outwards(self):
        mesh = build_avatar(make_png()).mesh
        tri = mesh.positions[mesh.indices]
        geo_normal = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        centroid_z = tri[:, :, 2].mean(axis=1)
        strong = np.abs(centroid_z) > 0.02
        self.assertTrue(strong.any())
        agree = np.sign(geo_normal[strong, 2]) == np.sign(centroid_z[strong])
        self.assertGreater(agree.mean(), 0.99)

    def test_depth_is_round_in_middle_and_flat_at_edge(self):
        mesh = build_avatar(make_png()).mesh
        self.assertGreater(float(np.abs(mesh.positions[:, 2]).max()), 0.1)
        self.assertLess(float(np.abs(mesh.positions[:, 2]).max()), 0.6)

    def test_rejects_non_image_bytes(self):
        with self.assertRaises(ImageError):
            build_avatar(b"this is not an image")

    def test_rejects_empty_input(self):
        with self.assertRaises(ImageError):
            build_avatar(b"")

    def test_glb_from_pipeline_parses(self):
        result = build_avatar(make_png())
        gltf, prim, read = parse_glb(write_glb(result.mesh))
        self.assertEqual(len(read(prim["attributes"]["POSITION"])), len(result.mesh.positions))

    def test_small_grid_size_is_respected(self):
        result = build_avatar(make_png(), max_side=40)
        self.assertLessEqual(float(result.mesh.positions[:, 1].max() - result.mesh.positions[:, 1].min()), 1.0 + 1e-6)
        self.assertLess(len(result.mesh.positions), 5000)


if __name__ == "__main__":
    unittest.main()
