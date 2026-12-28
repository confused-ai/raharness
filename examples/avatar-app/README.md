# Image to 3D Avatar

Upload a 2D picture (PNG, JPEG or WebP, up to 10 MB) and get a 3D avatar you can
rotate in the browser and download as a `.glb` file (glTF binary, opens in Blender,
three.js, Unity, Windows 3D Viewer, and most other 3D tools).

## How it works

The app runs fully offline and uses no AI model:

1. **Find the subject.** Uses the transparent background if the image has one,
   otherwise the area that differs from the background colour, otherwise a
   centred oval.
2. **Build depth.** Pixels near the outline are flat, pixels in the middle bulge
   out, giving a rounded "inflated" shape.
3. **Build the mesh.** A front and a back surface are joined at the outline, and
   every vertex takes its colour from the photo.
4. **Export** a GLB file with normals and vertex colours.

Limits, so expectations are set correctly:

- This is a relief or bust-style avatar from one photo. It does not know what the
  back or sides of the person look like, and it does not produce a rigged or
  animated character.
- Best results: one person or character centred on a plain or transparent
  background (a cut-out PNG works best).
- For a realistic full-body or head avatar from a single photo, plug in a dedicated
  image-to-3D model (for example TripoSR or Hunyuan3D) in `pipeline.py`. The
  rest of the app (upload, viewer, GLB output) stays the same.

## Requirements

- Python 3.10 or newer
- Pillow and numpy (see `requirements.txt`)
- A modern browser (the viewer loads three.js from unpkg.com)

## Run it

```bash
cd avatar-app
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python -m avatar_app            # http://127.0.0.1:8000
python -m avatar_app --port 9000 --data-dir data/avatars
```

Open the printed address, choose an image, and press **Create avatar**.

Generated models are stored in `data/avatars/<id>/` (`model.glb` and `meta.json`).

## API

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/avatars` | Body = raw image bytes, `Content-Type: image/png`, `image/jpeg` or `image/webp`. Returns `201` with JSON metadata including `model_url`. |
| `GET` | `/api/avatars/<id>` | Metadata as JSON. |
| `GET` | `/api/avatars/<id>/model.glb` | The 3D model (`model/gltf-binary`). |

Errors come back as JSON `{"error": "..."}`:

| Status | Meaning |
| --- | --- |
| `400` | Not a readable image, too large, or no subject found |
| `411` | `Content-Length` header missing |
| `413` | File larger than 10 MB |
| `415` | Not a PNG, JPEG or WebP |

Example:

```bash
curl -X POST --data-binary @photo.png -H "Content-Type: image/png" http://127.0.0.1:8000/api/avatars
```

## Tests

```bash
cd avatar-app
python -m unittest discover -s tests -p "test_*.py" -v
```

The tests cover the GLB writer (checked with an independent reader), the image
pipeline, and the HTTP handlers. One end-to-end test over a real socket is skipped
automatically in environments that do not allow local sockets.

## Project layout

```
avatar-app/
  avatar_app/
    pipeline.py      image -> mesh (subject mask, depth, vertex colours)
    glb.py           minimal glTF 2.0 binary writer
    server.py        HTTP server, upload validation, storage
    static/          web page, viewer script, styles
  tests/             unit and HTTP tests
  requirements.txt
```
