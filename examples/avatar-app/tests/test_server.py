import email
import http.client
import io
import json
import shutil
import socket
import tempfile
import threading
import unittest
from pathlib import Path

from PIL import Image, ImageDraw

from avatar_app.server import AvatarStore, make_handler, make_server, sniff_image_type


def png_bytes(size=(200, 260)) -> bytes:
    img = Image.new("RGBA", size, (0, 0, 0, 0))
    ImageDraw.Draw(img).ellipse((30, 20, 170, 240), fill=(180, 120, 90, 255))
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


class FakeResponse:
    def __init__(self, raw: bytes):
        head, _, self.body = raw.partition(b"\r\n\r\n")
        lines = head.decode("latin-1").split("\r\n")
        self.status = int(lines[0].split(" ")[1])
        self.headers = {}
        for line in lines[1:]:
            key, _, value = line.partition(":")
            self.headers[key.strip().lower()] = value.strip()


class InProcessClient:
    """Drives the real request handler without opening a network socket."""

    def __init__(self, store: AvatarStore):
        self.handler_class = make_handler(store)

    def request(self, method, path, body=b"", headers=None, declared_length=None):
        handler = self.handler_class.__new__(self.handler_class)
        handler.rfile = io.BytesIO(body)
        handler.wfile = io.BytesIO()
        handler.command = method
        handler.path = path
        handler.request_version = "HTTP/1.1"
        handler.requestline = f"{method} {path} HTTP/1.1"
        handler.close_connection = True
        handler._headers_buffer = []
        message = email.message_from_string("")
        for key, value in (headers or {}).items():
            message[key] = value
        if declared_length is not None:
            message["Content-Length"] = str(declared_length)
        elif body and "Content-Length" not in message:
            message["Content-Length"] = str(len(body))
        handler.headers = message
        getattr(handler, f"do_{method}")()
        return FakeResponse(handler.wfile.getvalue())


class HandlerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.client = InProcessClient(AvatarStore(self.tmp / "avatars"))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_index_page_served(self):
        response = self.client.request("GET", "/")
        self.assertEqual(response.status, 200)
        self.assertIn("text/html", response.headers["content-type"])
        self.assertIn(b"Image to 3D Avatar", response.body)

    def test_static_assets_served(self):
        response = self.client.request("GET", "/static/app.js")
        self.assertEqual(response.status, 200)
        self.assertIn(b"upload-form", response.body)

    def test_static_path_traversal_blocked(self):
        self.assertEqual(self.client.request("GET", "/static/../pipeline.py").status, 404)
        self.assertEqual(self.client.request("GET", "/static/%2e%2e/pipeline.py").status, 404)

    def test_upload_creates_avatar_and_serves_glb(self):
        response = self.client.request(
            "POST", "/api/avatars", body=png_bytes(), headers={"Content-Type": "image/png"}
        )
        self.assertEqual(response.status, 201, response.body)
        record = json.loads(response.body)
        self.assertEqual(record["mask_source"], "alpha")
        self.assertGreater(record["triangles"], 100)
        self.assertEqual(record["model_url"], f"/api/avatars/{record['id']}/model.glb")

        glb = self.client.request("GET", record["model_url"])
        self.assertEqual(glb.status, 200)
        self.assertEqual(glb.headers["content-type"], "model/gltf-binary")
        self.assertEqual(glb.body[:4], b"glTF")
        self.assertEqual(int(glb.headers["content-length"]), len(glb.body))

        meta = self.client.request("GET", f"/api/avatars/{record['id']}")
        self.assertEqual(meta.status, 200)
        self.assertEqual(json.loads(meta.body)["id"], record["id"])

    def test_rejects_non_image_upload(self):
        response = self.client.request(
            "POST", "/api/avatars", body=b"hello world, not an image", headers={"Content-Type": "text/plain"}
        )
        self.assertEqual(response.status, 415)
        self.assertIn(b"PNG, JPEG or WebP", response.body)

    def test_rejects_corrupt_image_with_png_signature(self):
        corrupt = b"\x89PNG\r\n\x1a\n" + b"garbage" * 20
        response = self.client.request("POST", "/api/avatars", body=corrupt)
        self.assertEqual(response.status, 400)
        self.assertIn(b"error", response.body)

    def test_rejects_oversized_upload_without_reading_it(self):
        response = self.client.request("POST", "/api/avatars", declared_length=11 * 1024 * 1024)
        self.assertEqual(response.status, 413)

    def test_requires_content_length(self):
        response = self.client.request("POST", "/api/avatars", body=b"")
        self.assertEqual(response.status, 411)

    def test_unknown_avatar_and_bad_ids(self):
        self.assertEqual(self.client.request("GET", "/api/avatars/" + "0" * 32).status, 404)
        self.assertEqual(self.client.request("GET", "/api/avatars/..%2F..%2Fetc").status, 404)
        self.assertEqual(self.client.request("GET", "/api/avatars/not-an-id/model.glb").status, 404)
        self.assertEqual(self.client.request("GET", "/nope").status, 404)

    def test_sniff_image_type(self):
        self.assertEqual(sniff_image_type(png_bytes()), "image/png")
        self.assertEqual(sniff_image_type(b"\xff\xd8\xff\xe0rest"), "image/jpeg")
        self.assertEqual(sniff_image_type(b"RIFF\x00\x00\x00\x00WEBPVP8 "), "image/webp")
        self.assertIsNone(sniff_image_type(b"<html>"))


def _can_bind_localhost() -> bool:
    try:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
        return True
    except OSError:
        return False


@unittest.skipUnless(_can_bind_localhost(), "sandbox does not allow binding a local socket")
class LiveSocketTests(unittest.TestCase):
    """End-to-end over a real TCP connection (only runs where sockets are allowed)."""

    def test_upload_over_http(self):
        tmp = Path(tempfile.mkdtemp())
        try:
            server = make_server("127.0.0.1", 0, tmp / "avatars")
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=30)
                data = png_bytes()
                conn.request("POST", "/api/avatars", body=data, headers={"Content-Type": "image/png"})
                response = conn.getresponse()
                self.assertEqual(response.status, 201)
                record = json.loads(response.read())
                conn.request("GET", record["model_url"])
                glb = conn.getresponse().read()
                self.assertEqual(glb[:4], b"glTF")
                conn.close()
            finally:
                server.shutdown()
                server.server_close()
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
