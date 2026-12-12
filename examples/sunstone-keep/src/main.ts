import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { attachMiseBridge, type MiseSceneEvent } from './miseBridge.ts';

interface SceneObjectDef {
  id: string;
  label?: string;
  kind?: string;
  shape?: string;
  asset?: string;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
  color?: string;
  lightIntensity?: number;
}

interface CourtyardSceneDoc {
  id: string;
  name?: string;
  objects?: SceneObjectDef[];
}

interface TuningDoc {
  player_move_speed?: number;
  camera_distance?: number;
  camera_height?: number;
  ambient_light?: number;
  sun_intensity?: number;
}

const DEG_TO_RAD = Math.PI / 180;

const mount = document.getElementById('viewport')!;
const toastEl = document.getElementById('toast');
const liveBadgeEl = document.getElementById('live-badge');

let toastTimer: number | null = null;
function showToast(msg: string): void {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2200);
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
const glbCache = new Map<string, Promise<THREE.Object3D | null>>();
const groupById = new Map<string, THREE.Group>();
const lightById = new Map<string, THREE.PointLight>();
const keys = new Set<string>();

let sceneData: CourtyardSceneDoc | null = null;
let tuning: TuningDoc = { player_move_speed: 4.2 };
let heroGroup: THREE.Group | null = null;
let heroSpawnPos: [number, number, number] = [0, 0, 3.5];
let heroSpawnRot: [number, number, number] = [0, 180, 0];

async function loadGlb(assetRel: string): Promise<THREE.Object3D | null> {
  if (!glbCache.has(assetRel)) {
    glbCache.set(
      assetRel,
      loader
        .loadAsync(`/assets/${assetRel.replace(/^assets\//, '')}`)
        .then((gltf) => {
          gltf.scene.traverse((c) => {
            if ((c as THREE.Mesh).isMesh) {
              c.castShadow = true;
              c.receiveShadow = true;
            }
          });
          return gltf.scene;
        })
        .catch((err) => {
          bridge.reportError(
            `Failed to load GLB "${assetRel}": ${err instanceof Error ? err.message : String(err)}`,
            'gltf'
          );
          return null;
        })
    );
  }
  const tpl = await glbCache.get(assetRel)!;
  return tpl ? cloneSkeleton(tpl) : null;
}

async function rebuildScene(data: CourtyardSceneDoc): Promise<void> {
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
        const fallback = new THREE.Mesh(
          new THREE.BoxGeometry(0.9, 0.9, 0.9),
          new THREE.MeshStandardMaterial({ color: obj.color || '#6e88b5' })
        );
        fallback.position.y = 0.45;
        grp.add(fallback);
      }
    } else if (obj.shape === 'light' || obj.kind === 'light') {
      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.18, 12, 12),
        new THREE.MeshBasicMaterial({ color: obj.color || '#ff9438' })
      );
      grp.add(bulb);
      const pl = new THREE.PointLight(obj.color || '#ff9438', Number(obj.lightIntensity ?? 2.4), 12);
      grp.add(pl);
      lightById.set(obj.id, pl);
    } else {
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ color: obj.color || '#7c8ba1' })
      );
      box.position.y = 0.5;
      grp.add(box);
    }

    objectsRoot.add(grp);
    groupById.set(obj.id, grp);
    if (obj.id === 'hero_spawn' || obj.kind === 'player') {
      heroGroup = grp;
      heroSpawnPos = [pos[0] || 0, pos[1] || 0, pos[2] || 0];
      heroSpawnRot = [rot[0] || 0, rot[1] || 0, rot[2] || 0];
    }
  }
}

async function loadSceneFromDisk(): Promise<void> {
  try {
    const [sceneResp, tuningResp] = await Promise.all([
      fetch('/data/scenes/courtyard.json', { cache: 'no-store' }),
      fetch('/data/tuning.json', { cache: 'no-store' }),
    ]);
    if (tuningResp.ok) {
      tuning = (await tuningResp.json()) as TuningDoc;
      if (typeof tuning.ambient_light === 'number') hemi.intensity = tuning.ambient_light;
      if (typeof tuning.sun_intensity === 'number') sun.intensity = tuning.sun_intensity;
    }
    if (sceneResp.ok) {
      const data = (await sceneResp.json()) as CourtyardSceneDoc;
      await rebuildScene(data);
    }
  } catch {
    showToast('Failed to load courtyard.json');
  }
}

function applyLiveTransform(msg: MiseSceneEvent): void {
  if (!msg.entityId) return;
  const grp = groupById.get(msg.entityId);
  if (!grp) return;
  if (Array.isArray(msg.position) && msg.position.length >= 3) {
    grp.position.set(Number(msg.position[0]) || 0, Number(msg.position[1]) || 0, Number(msg.position[2]) || 0);
  }
  if (Array.isArray(msg.rotation) && msg.rotation.length >= 3) {
    grp.rotation.set(
      (Number(msg.rotation[0]) || 0) * DEG_TO_RAD,
      (Number(msg.rotation[1]) || 0) * DEG_TO_RAD,
      (Number(msg.rotation[2]) || 0) * DEG_TO_RAD
    );
  }
  if (Array.isArray(msg.scale) && msg.scale.length >= 3) {
    grp.scale.set(Number(msg.scale[0]) || 1, Number(msg.scale[1]) || 1, Number(msg.scale[2]) || 1);
  }
  if (msg.props && typeof msg.props === 'object') {
    const light = lightById.get(msg.entityId);
    if (light) {
      if (typeof msg.props.color === 'string') light.color.set(msg.props.color);
      if (typeof msg.props.lightIntensity === 'number') light.intensity = msg.props.lightIntensity;
    }
  }
  showToast(`Live sync: ${msg.entityId}`);
}

const bridge = attachMiseBridge({
  renderer,
  scene,
  camera,
  namePrefix: 'sunstone_keep',
  getMeta: () => ({
    level_id: sceneData?.id || 'courtyard',
    camera: {
      x: Math.round(camera.position.x * 100) / 100,
      y: Math.round(camera.position.z * 100) / 100,
      zoom: 1,
    },
    player: heroGroup ? { x: heroGroup.position.x, y: heroGroup.position.z } : undefined,
  }),
  onToast: showToast,
  onLiveBadge: (connected) => {
    if (!liveBadgeEl) return;
    liveBadgeEl.textContent = connected ? '● Live Sync Connected' : '○ Mise Maker Offline';
    liveBadgeEl.style.color = connected ? '#3fb950' : '#8b949e';
  },
  onLiveTransform: applyLiveTransform,
  onDataSaved: () => void loadSceneFromDisk(),
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyR') {
    void loadSceneFromDisk();
    return;
  }
  keys.add(e.code);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

document.getElementById('btn-reload')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement | null)?.blur();
  void loadSceneFromDisk();
});
document.getElementById('btn-capture')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement | null)?.blur();
  void bridge.capture(false);
});
document.getElementById('btn-reset')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement | null)?.blur();
  if (heroGroup) {
    heroGroup.position.set(heroSpawnPos[0], heroSpawnPos[1], heroSpawnPos[2]);
    heroGroup.rotation.set(
      heroSpawnRot[0] * DEG_TO_RAD,
      heroSpawnRot[1] * DEG_TO_RAD,
      heroSpawnRot[2] * DEG_TO_RAD
    );
  }
});

let last = performance.now();
function animate(now: number): void {
  requestAnimationFrame(animate);
  const deltaMs = now - last;
  bridge.recordFrameMs(deltaMs);
  const dt = Math.min(0.05, deltaMs / 1000);
  last = now;

  if (heroGroup) {
    const speed = (tuning.player_move_speed ?? 4.2) * dt;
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

  const coin = groupById.get('gold_coin_1');
  if (coin) coin.rotation.y += dt * 1.6;

  orbit.update();
  renderer.render(scene, camera);
}

void loadSceneFromDisk();
requestAnimationFrame(animate);
