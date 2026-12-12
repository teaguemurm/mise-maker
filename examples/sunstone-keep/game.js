import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const DIRECTOR_API = 'http://127.0.0.1:4174';
const DEG_TO_RAD = Math.PI / 180;

const mount = document.getElementById('viewport');
const toastEl = document.getElementById('toast');
const liveBadgeEl = document.getElementById('live-badge');

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
}

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
mount.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#131924');
scene.fog = new THREE.Fog('#131924', 18, 42);

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 150);
camera.position.set(0, 7.5, 11);

const orbit = new OrbitControls(camera, renderer.domElement);
orbit.enableDamping = true;
orbit.dampingFactor = 0.08;
orbit.maxPolarAngle = Math.PI * 0.48;

const hemi = new THREE.HemisphereLight('#dce9ff', '#2d3240', 1.15);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff2da', 1.45);
sun.position.set(10, 16, 8);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
scene.add(sun);

// Ground courtyard slab + subtle grid
const floorMesh = new THREE.Mesh(
  new THREE.BoxGeometry(14, 0.4, 14),
  new THREE.MeshStandardMaterial({ color: '#2b3240', roughness: 0.85, flatShading: true })
);
floorMesh.position.y = -0.2;
floorMesh.receiveShadow = true;
scene.add(floorMesh);

const grid = new THREE.GridHelper(14, 14, '#414c61', '#232936');
grid.position.y = 0.01;
scene.add(grid);

const objectsRoot = new THREE.Group();
scene.add(objectsRoot);

const loader = new GLTFLoader();
const glbCache = new Map();
const groupById = new Map();
const lightById = new Map();
const keys = new Set();

let sceneData = null;
let heroGroup = null;
let heroSpawnPos = [0, 0, 3.5];

async function loadGlb(assetRel) {
  if (!glbCache.has(assetRel)) {
    glbCache.set(
      assetRel,
      loader
        .loadAsync(`/assets/${assetRel.replace(/^assets\//, '')}`)
        .then((gltf) => {
          gltf.scene.traverse((c) => {
            if (c.isMesh) {
              c.castShadow = true;
              c.receiveShadow = true;
            }
          });
          return gltf.scene;
        })
        .catch(() => null)
    );
  }
  const tpl = await glbCache.get(assetRel);
  return tpl ? tpl.clone(true) : null;
}

async function rebuildScene(data) {
  sceneData = data;
  while (objectsRoot.children.length > 0) {
    objectsRoot.remove(objectsRoot.children[0]);
  }
  groupById.clear();
  lightById.clear();
  heroGroup = null;

  for (const obj of data.objects || []) {
    const grp = new THREE.Group();
    grp.userData.id = obj.id;
    grp.userData.meta = obj;
    const pos = obj.position || [0, 0, 0];
    const rot = obj.rotation || [0, 0, 0];
    const scl = obj.scale || [1, 1, 1];
    grp.position.set(pos[0] || 0, pos[1] || 0, pos[2] || 0);
    grp.rotation.set((rot[0] || 0) * DEG_TO_RAD, (rot[1] || 0) * DEG_TO_RAD, (rot[2] || 0) * DEG_TO_RAD);
    grp.scale.set(scl[0] || 1, scl[1] || 1, scl[2] || 1);

    if (obj.asset) {
      const model = await loadGlb(obj.asset);
      if (model) {
        grp.add(model);
      } else {
        const box = new THREE.Mesh(
          new THREE.BoxGeometry(0.9, 0.9, 0.9),
          new THREE.MeshStandardMaterial({ color: obj.color || '#58d1eb', flatShading: true })
        );
        box.position.y = 0.45;
        grp.add(box);
      }
    } else if (obj.kind === 'light' || obj.shape === 'light') {
      const orb = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 12, 10),
        new THREE.MeshStandardMaterial({
          color: obj.color || '#ff9438',
          emissive: obj.color || '#ff9438',
          emissiveIntensity: 0.9,
        })
      );
      grp.add(orb);
      const pl = new THREE.PointLight(obj.color || '#ff9438', Number(obj.lightIntensity ?? 2.2), 12);
      grp.add(pl);
      lightById.set(obj.id, pl);
    }

    objectsRoot.add(grp);
    groupById.set(obj.id, grp);
    if (obj.kind === 'player' || obj.id === 'hero_spawn') {
      heroGroup = grp;
      heroSpawnPos = [...pos];
    }
  }
}

async function loadSceneFromDisk() {
  const data = await fetch('/data/scenes/courtyard.json', { cache: 'no-store' }).then((r) => r.json());
  await rebuildScene(data);
  showToast('Loaded data/scenes/courtyard.json');
}

function applyLiveTransform(msg) {
  if (msg.file && !msg.file.includes('courtyard')) return;
  const grp = groupById.get(msg.entityId);
  if (!grp) return;
  if (Array.isArray(msg.position) && msg.position.length >= 3) {
    grp.position.set(msg.position[0], msg.position[1], msg.position[2]);
  }
  if (Array.isArray(msg.rotation) && msg.rotation.length >= 3) {
    grp.rotation.set(
      msg.rotation[0] * DEG_TO_RAD,
      msg.rotation[1] * DEG_TO_RAD,
      msg.rotation[2] * DEG_TO_RAD
    );
  }
  if (Array.isArray(msg.scale) && msg.scale.length >= 3) {
    grp.scale.set(msg.scale[0], msg.scale[1], msg.scale[2]);
  }
  if (msg.props && typeof msg.props === 'object') {
    const pl = lightById.get(msg.entityId);
    if (pl) {
      if (typeof msg.props.lightIntensity === 'number') pl.intensity = msg.props.lightIntensity;
      if (typeof msg.props.color === 'string') pl.color.set(msg.props.color);
    }
  }
  showToast(`Live sync: ${msg.entityId}`);
}

function connectDirectorLiveSync() {
  if (typeof EventSource === 'undefined') return;
  try {
    const es = new EventSource(`${DIRECTOR_API}/api/scene/events`);
    es.onopen = () => {
      liveBadgeEl.textContent = '● Live Sync Connected';
      liveBadgeEl.style.color = '#3fb950';
    };
    es.onerror = () => {
      liveBadgeEl.textContent = '○ Console Offline';
      liveBadgeEl.style.color = '#8b949e';
    };
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'data_saved') {
          void loadSceneFromDisk();
        } else if (msg.type === 'transform') {
          applyLiveTransform(msg);
        }
      } catch {
        // ignore
      }
    };
  } catch {
    // ignore
  }
}

async function sendCapture(paused) {
  try {
    renderer.render(scene, camera);
    const pngBase64 = renderer.domElement.toDataURL('image/png');
    const meta = {
      source: 'hotkey',
      paused_on_capture: paused,
      level_id: sceneData?.id || 'courtyard',
      camera: { x: Math.round(camera.position.x * 100) / 100, y: Math.round(camera.position.z * 100) / 100, zoom: 1 },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      player: heroGroup ? { x: heroGroup.position.x, y: heroGroup.position.z } : undefined,
    };
    const r = await fetch(`${DIRECTOR_API}/api/captures/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pngBase64, namePrefix: 'sunstone_keep', meta }),
    });
    if (r.ok) {
      const j = await r.json();
      showToast(`Captured ${j.rel} → Director Console`);
    }
  } catch {
    showToast('Director Console offline on :4174');
  }
}

window.addEventListener('keydown', (e) => {
  if (e.code === 'Backslash') { void sendCapture(false); return; }
  if (e.code === 'F10') { e.preventDefault(); void sendCapture(true); return; }
  keys.add(e.code);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

document.getElementById('btn-reload').onclick = () => void loadSceneFromDisk();
document.getElementById('btn-capture').onclick = () => void sendCapture(false);
document.getElementById('btn-reset').onclick = () => {
  if (heroGroup) heroGroup.position.set(heroSpawnPos[0], heroSpawnPos[1], heroSpawnPos[2]);
};

let last = performance.now();
function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (heroGroup) {
    const speed = 4.2 * dt;
    let dx = 0;
    let dz = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) dz -= 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) dz += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) dx -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) dx += 1;
    if (dx !== 0 || dz !== 0) {
      const len = Math.hypot(dx, dz);
      heroGroup.position.x = Math.max(-6, Math.min(6, heroGroup.position.x + (dx / len) * speed));
      heroGroup.position.z = Math.max(-6, Math.min(6, heroGroup.position.z + (dz / len) * speed));
      heroGroup.rotation.y = Math.atan2(dx, dz);
    }
  }

  // Gentle spin on coins
  const coin = groupById.get('gold_coin_1');
  if (coin) coin.rotation.y += dt * 1.6;

  orbit.update();
  renderer.render(scene, camera);
}

connectDirectorLiveSync();
void loadSceneFromDisk();
requestAnimationFrame(animate);
