"""HTTP server: upload a 2D image, get back a 3D avatar (GLB).

Uses only the Python standard library for HTTP; Pillow and numpy do the image work.
Endpoints:
  GET  /                              the web page
  GET  /static/<file>                 page assets
  POST /api/avatars                   body = raw image bytes, Content-Type image/png|jpeg|webp
  GET  /api/avatars/<id>              JSON metadata
  GET  /api/avatars/<id>/model.glb    the generated 3D model
"""

from __future__ import annotations

import argparse
import json
import re
import threading
import uuid
from dataclasses import asdict, dataclass
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from avatar_app.glb import write_glb
from avatar_app.pipeline import ImageError, build_avatar

PACKAGE_DIR = Path(__file__).resolve().parent
STATIC_DIR = PACKAGE_DIR / "static"
MAX_UPLOAD_BYTES = 10 * 1024 * 1024
ID_PATTERN = re.compile(r"^[0-9a-f]{32}$")
CONTENT_TYPE_GLB = "model/gltf-binary"


def sniff_image_type(data: bytes) -> str | None:
    """Identify PNG, JPEG or WebP from the file's first bytes."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


@dataclass
class AvatarRecord:
    id: str
    width: int
    height: int
    mask_source: str
    vertices: int
    triangles: int

    @property
    def model_url(self) -> str:
        return f"/api/avatars/{self.id}/model.glb"


class AvatarStore:
    """Keeps generated models on disk, one folder per avatar."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def _dir(self, avatar_id: str) -> Path:
        if not ID_PATTERN.match(avatar_id):
            raise KeyError(avatar_id)
        return self.root / avatar_id

    def create(self, image_bytes: bytes) -> AvatarRecord:
        result = build_avatar(image_bytes)
        glb = write_glb(result.mesh)
        avatar_id = uuid.uuid4().hex
        record = AvatarRecord(
            id=avatar_id,
            width=result.width,
            height=result.height,
            mask_source=result.mask_source,
            vertices=len(result.mesh.positions),
            triangles=len(result.mesh.indices),
        )
        folder = self._dir(avatar_id)
        with self._lock:
            folder.mkdir(parents=True, exist_ok=False)
            (folder / "model.glb").write_bytes(glb)
            (folder / "meta.json").write_text(json.dumps(asdict(record)), encoding="utf-8")
        return record

    def get(self, avatar_id: str) -> AvatarRecord:
        meta = self._dir(avatar_id) / "meta.json"
        if not meta.is_file():
            raise KeyError(avatar_id)
        return AvatarRecord(**json.loads(meta.read_text(encoding="utf-8")))

    def model_path(self, avatar_id: str) -> Path:
        path = self._dir(avatar_id) / "model.glb"
        if not path.is_file():
            raise KeyError(avatar_id)
        return path


def make_handler(store: AvatarStore) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        server_version = "AvatarApp/1.0"

        def log_message(self, format: str, *args: object) -> None:  # quiet by default
            return

        # ----- helpers -------------------------------------------------
        def _send(self, status: int, body: bytes, content_type: str) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _json(self, status: int, payload: dict) -> None:
            self._send(status, json.dumps(payload).encode("utf-8"), "application/json; charset=utf-8")

        def _error(self, status: int, message: str) -> None:
            self._json(status, {"error": message})

        def _serve_static(self, relative: str) -> None:
            target = (STATIC_DIR / relative).resolve()
            if STATIC_DIR.resolve() not in target.parents or not target.is_file():
                self._error(HTTPStatus.NOT_FOUND, "Not found")
                return
            content_type = {
                ".html": "text/html; charset=utf-8",
                ".js": "text/javascript; charset=utf-8",
                ".css": "text/css; charset=utf-8",
            }.get(target.suffix, "application/octet-stream")
            self._send(HTTPStatus.OK, target.read_bytes(), content_type)

        # ----- routes --------------------------------------------------
        def do_GET(self) -> None:  # noqa: N802 (stdlib naming)
            path = self.path.split("?", 1)[0]
            if path in ("/", "/index.html"):
                self._serve_static("index.html")
                return
            if path.startswith("/static/"):
                self._serve_static(path[len("/static/") :])
                return
            parts = path.strip("/").split("/")
            if len(parts) >= 3 and parts[0] == "api" and parts[1] == "avatars":
                try:
                    if len(parts) == 3:
                        record = store.get(parts[2])
                        self._json(HTTPStatus.OK, {**asdict(record), "model_url": record.model_url})
                        return
                    if len(parts) == 4 and parts[3] == "model.glb":
                        self._send(HTTPStatus.OK, store.model_path(parts[2]).read_bytes(), CONTENT_TYPE_GLB)
                        return
                except KeyError:
                    self._error(HTTPStatus.NOT_FOUND, "Avatar not found")
                    return
            self._error(HTTPStatus.NOT_FOUND, "Not found")

        def do_POST(self) -> None:  # noqa: N802
            path = self.path.split("?", 1)[0]
            if path != "/api/avatars":
                self._error(HTTPStatus.NOT_FOUND, "Not found")
                return
            length_header = self.headers.get("Content-Length")
            if length_header is None or not length_header.isdigit():
                self._error(HTTPStatus.LENGTH_REQUIRED, "Content-Length header is required")
                return
            length = int(length_header)
            if length > MAX_UPLOAD_BYTES:
                self._error(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "File is larger than 10 MB")
                return
            body = self.rfile.read(length)
            if sniff_image_type(body) is None:
                self._error(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "Upload a PNG, JPEG or WebP image")
                return
            try:
                record = store.create(body)
            except ImageError as error:
                self._error(HTTPStatus.BAD_REQUEST, str(error))
                return
            self._json(HTTPStatus.CREATED, {**asdict(record), "model_url": record.model_url})

    return Handler


def make_server(host: str, port: int, data_dir: Path) -> ThreadingHTTPServer:
    store = AvatarStore(data_dir)
    return ThreadingHTTPServer((host, port), make_handler(store))


def main() -> None:
    parser = argparse.ArgumentParser(description="Image to 3D avatar web app")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--data-dir", type=Path, default=Path("data/avatars"))
    args = parser.parse_args()
    server = make_server(args.host, args.port, args.data_dir)
    print(f"Avatar app running at http://{args.host}:{server.server_port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
