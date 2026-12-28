import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const form = document.getElementById("upload-form");
const input = document.getElementById("file-input");
const dropZone = document.getElementById("drop-zone");
const dropText = document.getElementById("drop-text");
const preview = document.getElementById("preview");
const submit = document.getElementById("submit");
const statusEl = document.getElementById("status");
const details = document.getElementById("details");
const download = document.getElementById("download");
const viewerEl = document.getElementById("viewer");

const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED = ["image/png", "image/jpeg", "image/webp"];

let selectedFile = null;
let previewUrl = null;

// ---- 3D viewer -------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
viewerEl.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(getComputedStyle(viewerEl).backgroundColor || "#e9ecf2");

const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
camera.position.set(0, 0.3, 3);

scene.add(new THREE.HemisphereLight(0xffffff, 0x667788, 1.6));
const keyLight = new THREE.DirectionalLight(0xffffff, 1.6);
keyLight.position.set(1.5, 2, 3);
scene.add(keyLight);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.target.set(0, 0, 0);

let avatar = null;

function resizeViewer() {
  const width = viewerEl.clientWidth;
  const height = viewerEl.clientHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", resizeViewer);
resizeViewer();

renderer.setAnimationLoop(() => {
  controls.update();
  renderer.render(scene, camera);
});

function showModel(url) {
  const loader = new GLTFLoader();
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (gltf) => {
        if (avatar) {
          scene.remove(avatar);
          avatar.traverse((child) => {
            if (child.geometry) child.geometry.dispose();
            if (child.material) child.material.dispose();
          });
        }
        avatar = gltf.scene;
        const box = new THREE.Box3().setFromObject(avatar);
        const center = box.getCenter(new THREE.Vector3());
        avatar.position.sub(center);
        const size = box.getSize(new THREE.Vector3()).length() || 1;
        camera.position.set(0, 0.3 * size, 2.2 * size);
        controls.target.set(0, 0, 0);
        controls.update();
        scene.add(avatar);
        resolve();
      },
      undefined,
      reject,
    );
  });
}

// ---- file selection --------------------------------------------------
function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

function chooseFile(file) {
  if (!file) return;
  if (!ALLOWED.includes(file.type)) {
    setStatus("Please choose a PNG, JPEG or WebP image.", true);
    return;
  }
  if (file.size > MAX_BYTES) {
    setStatus("That file is larger than 10 MB.", true);
    return;
  }
  selectedFile = file;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(file);
  preview.src = previewUrl;
  preview.hidden = false;
  dropText.hidden = true;
  submit.disabled = false;
  setStatus("");
}

input.addEventListener("change", () => chooseFile(input.files[0]));

["dragenter", "dragover"].forEach((type) =>
  dropZone.addEventListener(type, (event) => {
    event.preventDefault();
    dropZone.classList.add("dragover");
  }),
);
["dragleave", "drop"].forEach((type) =>
  dropZone.addEventListener(type, (event) => {
    event.preventDefault();
    dropZone.classList.remove("dragover");
  }),
);
dropZone.addEventListener("drop", (event) => chooseFile(event.dataTransfer.files[0]));

// ---- upload ----------------------------------------------------------
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!selectedFile) return;

  submit.disabled = true;
  download.hidden = true;
  details.hidden = true;
  setStatus("Creating 3D avatar…");

  try {
    const response = await fetch("/api/avatars", {
      method: "POST",
      headers: { "Content-Type": selectedFile.type },
      body: selectedFile,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload.error || `Upload failed (HTTP ${response.status})`);
    }

    await showModel(payload.model_url);

    document.getElementById("detail-source").textContent =
      { alpha: "Transparent background", background: "Detected from background", ellipse: "Centred oval (no clear subject)" }[payload.mask_source] || payload.mask_source;
    document.getElementById("detail-vertices").textContent = payload.vertices.toLocaleString();
    document.getElementById("detail-triangles").textContent = payload.triangles.toLocaleString();
    details.hidden = false;
    download.href = payload.model_url;
    download.hidden = false;
    setStatus("Avatar ready. Drag the model to look at it from other sides.");
  } catch (error) {
    setStatus(error.message || "Something went wrong.", true);
  } finally {
    submit.disabled = false;
  }
});
