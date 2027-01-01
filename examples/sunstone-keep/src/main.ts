import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { CourtyardCollisionWorld } from './collision.ts';
import { attachMiseBridge, type MiseSceneEvent } from './miseBridge.ts';
import { sfx } from './sfx.ts';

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
  patrolRadius?: number;
  destructible?: boolean;
  locked?: boolean;
  loot?: string;
  value?: number;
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

interface GlbTemplate {
  scene: THREE.Object3D;
  animations: THREE.AnimationClip[];
}

interface AnimatedActor {
  mixer: THREE.AnimationMixer;
  actions: Map<string, THREE.AnimationAction>;
  current: string;
  lockTimer: number;
}

interface Particle3D {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  gravity: number;
  life: number;
  maxLife: number;
}

interface FloatingPopup {
  el: HTMLDivElement;
  worldPos: THREE.Vector3;
  life: number;
  maxLife: number;
}

const DEG_TO_RAD = Math.PI / 180;
const HERO_RADIUS = 0.42;
const ORC_RADIUS = 0.46;

const mount = document.getElementById('viewport')!;
const toastEl = document.getElementById('toast');
const liveBadgeEl = document.getElementById('live-badge');
const heartsPillEl = document.getElementById('hearts-pill');
const coinsPillEl = document.getElementById('coins-pill');
const relicPillEl = document.getElementById('relic-pill');
const objectiveEl = document.getElementById('objective-text');
const promptEl = document.getElementById('prompt-el') as HTMLDivElement | null;
const orcHpEl = document.getElementById('orc-hp-el') as HTMLDivElement | null;
const orcHpFillEl = document.getElementById('orc-hp-fill') as HTMLDivElement | null;
const worldOverlayEl = document.getElementById('world-overlay') as HTMLDivElement | null;
const modalBackdropEl = document.getElementById('modal-backdrop') as HTMLDivElement | null;
const modalTitleEl = document.getElementById('modal-title');
const modalBodyEl = document.getElementById('modal-body');
const btnCamEl = document.getElementById('btn-cam');

let toastTimer: number | null = null;
function showToast(msg: string): void {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2400);
}

// Renderer & Atmospheric Twilight Scene
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.18;
mount.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#182032');
scene.fog = new THREE.Fog('#182032', 17, 42);

const camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.1, 160);
camera.position.set(0, 7.6, 11.4);

const orbit = new OrbitControls(camera, renderer.domElement);
orbit.enableDamping = true;
orbit.dampingFactor = 0.08;
orbit.maxPolarAngle = Math.PI * 0.46;
orbit.minDistance = 4.5;
orbit.maxDistance = 22;

const hemi = new THREE.HemisphereLight('#bfd9ff', '#2b3042', 1.15);
scene.add(hemi);

const sun = new THREE.DirectionalLight('#ffdca8', 1.65);
sun.position.set(11, 17, 9);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.near = 2;
sun.shadow.camera.far = 48;
sun.shadow.camera.left = -11;
sun.shadow.camera.right = 11;
sun.shadow.camera.top = 11;
sun.shadow.camera.bottom = -11;
sun.shadow.bias = -0.0005;
scene.add(sun);

// Rim light from behind the north keep arch for crisp silhouettes
const moonRim = new THREE.DirectionalLight('#5fa8ff', 0.45);
moonRim.position.set(-8, 9, -12);
scene.add(moonRim);

// @mise-floor Base courtyard plinth & parapet apron (tiled floor slabs sit cleanly on top)
const plinthMesh = new THREE.Mesh(
  new THREE.BoxGeometry(15.2, 0.7, 15.2),
  new THREE.MeshStandardMaterial({ color: '#262d3d', roughness: 0.9, flatShading: true })
);
plinthMesh.position.y = -0.36;
plinthMesh.receiveShadow = true;
scene.add(plinthMesh);

const floorTilesRoot = new THREE.Group();
scene.add(floorTilesRoot);

const objectsRoot = new THREE.Group();
scene.add(objectsRoot);

const fxRoot = new THREE.Group();
scene.add(fxRoot);

// Sword slash crescent VFX mesh (attached dynamically when attacking)
const slashGeom = new THREE.RingGeometry(0.45, 1.38, 18, 1, -Math.PI * 0.42, Math.PI * 0.84);
const slashMat = new THREE.MeshBasicMaterial({
  color: '#ffe07a',
  transparent: true,
  opacity: 0,
  side: THREE.DoubleSide,
  depthWrite: false,
});
const slashMesh = new THREE.Mesh(slashGeom, slashMat);
slashMesh.rotation.x = -Math.PI / 2;
slashMesh.position.y = 0.75;
fxRoot.add(slashMesh);

// Ground beacon ring under the Relic Chest & Aggro ring under Sentry
const beaconRing = new THREE.Mesh(
  new THREE.RingGeometry(0.72, 0.96, 32),
  new THREE.MeshBasicMaterial({ color: '#f6c94c', transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false })
);
beaconRing.rotation.x = -Math.PI / 2;
beaconRing.position.y = 0.04;
fxRoot.add(beaconRing);

const sentryAggroRing = new THREE.Mesh(
  new THREE.RingGeometry(2.85, 3.0, 40),
  new THREE.MeshBasicMaterial({ color: '#f85149', transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false })
);
sentryAggroRing.rotation.x = -Math.PI / 2;
sentryAggroRing.position.y = 0.03;
fxRoot.add(sentryAggroRing);

// Ambient golden fireflies
const fireflies: Array<{ mesh: THREE.Mesh; base: THREE.Vector3; phase: number; speed: number }> = [];
{
  const ffGeom = new THREE.SphereGeometry(0.055, 6, 6);
  const ffMat = new THREE.MeshBasicMaterial({ color: '#ffd978', transparent: true, opacity: 0.75 });
  for (let i = 0; i < 18; i++) {
    const m = new THREE.Mesh(ffGeom, ffMat);
    const base = new THREE.Vector3((Math.random() - 0.5) * 11, 0.65 + Math.random() * 2.1, (Math.random() - 0.5) * 10);
    m.position.copy(base);
    fxRoot.add(m);
    fireflies.push({ mesh: m, base, phase: Math.random() * Math.PI * 2, speed: 0.7 + Math.random() * 0.9 });
  }
}

const loader = new GLTFLoader();
const glbCache = new Map<string, Promise<GlbTemplate | null>>();
const groupById = new Map<string, THREE.Group>();
const metaById = new Map<string, SceneObjectDef>();
const lightById = new Map<string, THREE.PointLight>();
const mixerById = new Map<string, THREE.AnimationMixer>();
const clipsById = new Map<string, THREE.AnimationClip[]>();
const keys = new Set<string>();
const collisionWorld = new CourtyardCollisionWorld();

let sceneData: CourtyardSceneDoc | null = null;
let tuning: TuningDoc = { player_move_speed: 4.5, camera_distance: 9.5, camera_height: 7.0 };
let followCamEnabled = true;

// Gameplay State
let heroGroup: THREE.Group | null = null;
let heroActor: AnimatedActor | null = null;
let heroSpawnPos: [number, number, number] = [0, 0, 3.6];
let heroSpawnRot: [number, number, number] = [0, 180, 0];
let heroHp = 3;
const heroMaxHp = 3;
let heroInvulnTimer = 0;
let heroAttackCooldown = 0;
let heroAttackActiveTimer = 0;
let heroDashTimer = 0;
let heroDashCooldown = 0;
const heroDashDir = new THREE.Vector3(0, 0, -1);
const heroKnockback = new THREE.Vector3();

let orcGroup: THREE.Group | null = null;
let orcActor: AnimatedActor | null = null;
let orcHome = new THREE.Vector3(2.2, 0, -1.2);
let orcPatrolRadius = 2.2;
let orcPatrolAngle = 0;
let orcHp = 3;
const orcMaxHp = 3;
let orcAlive = true;
let orcAttackCooldown = 0;
let orcHitFlashTimer = 0;
const orcKnockback = new THREE.Vector3();

let coinsCollected = 0;
let totalCoins = 0;
let hasVaultKey = false;
let chestOpened = false;
let gateOpened = false;
let gameOutcome: 'playing' | 'victory' | 'defeat' = 'playing';
let runElapsedSec = 0;
let hitStopTimer = 0;
let camShakeTimer = 0;
let camShakeMag = 0;
let floorBuilt = false;

const activeCoins = new Set<string>();
const intactBarrels = new Set<string>();
const particles: Particle3D[] = [];
const popups: FloatingPopup[] = [];

async function loadGlb(assetRel: string): Promise<{ object: THREE.Object3D; animations: THREE.AnimationClip[] } | null> {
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
          return { scene: gltf.scene, animations: gltf.animations || [] };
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
  if (!tpl) return null;
  return { object: cloneSkeleton(tpl.scene), animations: tpl.animations };
}

function createAnimatedActor(root: THREE.Object3D, clips: THREE.AnimationClip[]): AnimatedActor {
  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map<string, THREE.AnimationAction>();
  for (const clip of clips) {
    actions.set(clip.name, mixer.clipAction(clip));
  }
  const actor: AnimatedActor = { mixer, actions, current: '', lockTimer: 0 };
  playAnim(actor, 'idle', true);
  return actor;
}

function playAnim(actor: AnimatedActor | null, name: string, loop = true, lockDuration = 0): void {
  if (!actor) return;
  if (actor.lockTimer > 0 && lockDuration === 0 && name !== 'die') return;
  if (actor.current === name && loop) return;
  const next = actor.actions.get(name);
  if (!next) return;
  const prev = actor.actions.get(actor.current);
  next.reset();
  next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
  next.clampWhenFinished = !loop;
  if (prev && prev !== next) {
    next.crossFadeFrom(prev, 0.14, false);
  }
  next.play();
  actor.current = name;
  if (lockDuration > 0) actor.lockTimer = lockDuration;
}

function playOneShotObjectAnim(id: string, clipName: string): void {
  const mixer = mixerById.get(id);
  const clips = clipsById.get(id);
  if (!mixer || !clips) return;
  const clip = clips.find((c) => c.name === clipName) || clips[0];
  if (!clip) return;
  const action = mixer.clipAction(clip);
  action.reset();
  action.setLoop(THREE.LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
}

async function buildStoneFloor(): Promise<void> {
  if (floorBuilt) return;
  floorBuilt = true;
  const tileTpl = await loadGlb('models/floor.glb');
  const gridHalf = 7;
  // @mise-floor Courtyard flagstone paving tiles
  const slabGeom = new THREE.BoxGeometry(0.94, 0.12, 0.94);
  const stoneLight = new THREE.MeshStandardMaterial({ color: '#465268', roughness: 0.86, flatShading: true });
  const stoneDark = new THREE.MeshStandardMaterial({ color: '#394356', roughness: 0.9, flatShading: true });
  const pathWarm = new THREE.MeshStandardMaterial({ color: '#6b635a', roughness: 0.82, flatShading: true });
  const pathAccent = new THREE.MeshStandardMaterial({ color: '#7a7062', roughness: 0.8, flatShading: true });

  for (let gx = -gridHalf; gx < gridHalf; gx++) {
    for (let gz = -gridHalf; gz < gridHalf; gz++) {
      const cx = gx + 0.5;
      const cz = gz + 0.5;
      const onCenterPath = Math.abs(cx) <= 1.1 && cz >= -5.5 && cz <= 5.5;
      const checker = (gx + gz) & 1;

      const slab = new THREE.Mesh(
        slabGeom,
        onCenterPath ? (checker ? pathWarm : pathAccent) : checker ? stoneLight : stoneDark
      );
      slab.position.set(cx, -0.055 + (checker ? 0.008 : 0), cz);
      slab.receiveShadow = true;
      floorTilesRoot.add(slab);
    }
  }

  // Keep floor.glb cached/used along the raised north arch threshold & exit corridor
  if (tileTpl) {
    for (let z = -5; z >= -8; z--) {
      for (let x = -1; x <= 1; x++) {
        const threshold = cloneSkeleton(tileTpl.object);
        threshold.position.set(x, -0.04, z);
        threshold.scale.set(1.0, 0.14, 1.0);
        threshold.traverse((c) => {
          if ((c as THREE.Mesh).isMesh) {
            c.castShadow = false;
            c.receiveShadow = true;
          }
        });
        floorTilesRoot.add(threshold);
      }
    }
  }
}

function spawnParticles(
  origin: THREE.Vector3,
  color: string,
  count: number,
  speed: number,
  size = 0.14,
  gravity = 9.5
): void {
  // @mise-fx Ephemeral combat/barrel particle cubes
  const geom = new THREE.BoxGeometry(size, size, size);
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.2 });
  for (let i = 0; i < count; i++) {
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.copy(origin);
    mesh.position.y += 0.35 + Math.random() * 0.35;
    mesh.castShadow = true;
    fxRoot.add(mesh);
    const ang = Math.random() * Math.PI * 2;
    const spd = speed * (0.4 + Math.random() * 0.8);
    particles.push({
      mesh,
      vel: new THREE.Vector3(Math.cos(ang) * spd, 2.2 + Math.random() * 3.2, Math.sin(ang) * spd),
      rotVel: new THREE.Vector3(Math.random() * 8, Math.random() * 8, Math.random() * 8),
      gravity,
      life: 0.45 + Math.random() * 0.4,
      maxLife: 0.85,
    });
  }
}

function spawnPopup(worldPos: THREE.Vector3, text: string, color = '#ffe58f'): void {
  if (!worldOverlayEl) return;
  const el = document.createElement('div');
  el.className = 'float-popup';
  el.textContent = text;
  el.style.color = color;
  worldOverlayEl.appendChild(el);
  popups.push({
    el,
    worldPos: worldPos.clone().add(new THREE.Vector3(0, 1.35, 0)),
    life: 1.05,
    maxLife: 1.05,
  });
}

function projectToScreen(worldPos: THREE.Vector3): { x: number; y: number; visible: boolean } {
  const v = worldPos.clone().project(camera);
  return {
    x: (v.x * 0.5 + 0.5) * window.innerWidth,
    y: (-v.y * 0.5 + 0.5) * window.innerHeight,
    visible: v.z < 1 && v.z > -1,
  };
}

function updateHud(): void {
  if (heartsPillEl) {
    heartsPillEl.textContent = '♥'.repeat(Math.max(0, heroHp)) + '♡'.repeat(Math.max(0, heroMaxHp - heroHp));
  }
  if (coinsPillEl) {
    coinsPillEl.textContent = `Coins: ${coinsCollected}/${totalCoins}`;
  }
  if (relicPillEl) {
    const chestMeta = metaById.get('relic_chest');
    if (chestOpened) relicPillEl.textContent = 'Relic: Claimed!';
    else if (hasVaultKey) relicPillEl.textContent = 'Key: Held';
    else if (chestMeta?.locked) relicPillEl.textContent = 'Chest: Locked';
    else relicPillEl.textContent = 'Relic: Sealed';
  }
  if (objectiveEl) {
    const chestMeta = metaById.get('relic_chest');
    if (gameOutcome === 'victory') {
      objectiveEl.textContent = 'VICTORY — You escaped Sunstone Keep with the Sunstone Signet!';
    } else if (gameOutcome === 'defeat') {
      objectiveEl.textContent = 'DEFEATED — Press [R] to retry the courtyard.';
    } else if (gateOpened) {
      objectiveEl.textContent = 'OBJECTIVE: Walk north through the opened Keep Arch Gate to escape!';
    } else if (chestMeta?.locked && !hasVaultKey) {
      objectiveEl.textContent = 'OBJECTIVE: Defeat the Orc Sentry or smash a barrel [Space] to find the Vault Key.';
    } else if (orcAlive) {
      objectiveEl.textContent = 'OBJECTIVE: Defeat or dodge the Courtyard Sentry [Space/Shift] & open the Relic Chest [E].';
    } else {
      objectiveEl.textContent = 'OBJECTIVE: Approach the Sunstone Relic Chest and press [E] to claim the Signet!';
    }
  }
}

function showEndModal(win: boolean): void {
  if (!modalBackdropEl || !modalTitleEl || !modalBodyEl) return;
  modalTitleEl.textContent = win ? 'SUNSTONE KEEP CLEARED!' : 'FALLEN IN THE COURTYARD';
  modalTitleEl.style.color = win ? '#f6c954' : '#ff6b6b';
  modalBodyEl.textContent = win
    ? `You claimed the Sunstone Signet and escaped through the Keep Arch Gate in ${runElapsedSec.toFixed(1)}s — Coins: ${coinsCollected}/${totalCoins} · Sentry: ${orcAlive ? 'Evaded' : 'Defeated'}.`
    : `The Courtyard Sentry overwhelmed you. Use [Shift] to dodge swings and [Space] to strike back!`;
  modalBackdropEl.classList.add('open');
}

function hideEndModal(): void {
  modalBackdropEl?.classList.remove('open');
}

function spawnBonusCoin(pos: THREE.Vector3, id: string): void {
  totalCoins += 1;
  void loadGlb('models/coin.glb').then((loaded) => {
    if (!loaded) return;
    const grp = new THREE.Group();
    grp.position.set(pos.x, 0.42, pos.z);
    grp.scale.set(1.2, 1.2, 1.2);
    grp.add(loaded.object);
    objectsRoot.add(grp);
    groupById.set(id, grp);
    metaById.set(id, { id, kind: 'pickup', asset: 'models/coin.glb', value: 10 });
    activeCoins.add(id);
    updateHud();
  });
}

async function rebuildScene(data: CourtyardSceneDoc): Promise<void> {
  sceneData = data;
  await buildStoneFloor();

  while (objectsRoot.children.length > 0) {
    objectsRoot.remove(objectsRoot.children[0]);
  }
  groupById.clear();
  metaById.clear();
  lightById.clear();
  mixerById.clear();
  clipsById.clear();
  collisionWorld.clear();
  activeCoins.clear();
  intactBarrels.clear();

  heroGroup = null;
  heroActor = null;
  orcGroup = null;
  orcActor = null;
  heroHp = heroMaxHp;
  heroInvulnTimer = 0;
  heroAttackCooldown = 0;
  heroAttackActiveTimer = 0;
  heroDashTimer = 0;
  heroDashCooldown = 0;
  heroKnockback.set(0, 0, 0);
  orcHp = orcMaxHp;
  orcAlive = true;
  orcAttackCooldown = 0;
  orcHitFlashTimer = 0;
  orcKnockback.set(0, 0, 0);
  coinsCollected = 0;
  totalCoins = 0;
  hasVaultKey = false;
  chestOpened = false;
  gateOpened = false;
  gameOutcome = 'playing';
  runElapsedSec = 0;
  hideEndModal();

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
      const loaded = await loadGlb(obj.asset);
      if (loaded) {
        grp.add(loaded.object);
        if (loaded.animations.length > 0) {
          clipsById.set(obj.id, loaded.animations);
          if (obj.id === 'hero_spawn' || obj.kind === 'player') {
            heroActor = createAnimatedActor(loaded.object, loaded.animations);
          } else if (obj.id === 'orc_sentry' || obj.kind === 'enemy') {
            orcActor = createAnimatedActor(loaded.object, loaded.animations);
          } else {
            mixerById.set(obj.id, new THREE.AnimationMixer(loaded.object));
          }
        }
      } else {
        const fallback = new THREE.Mesh(
          new THREE.BoxGeometry(0.9, 0.9, 0.9),
          new THREE.MeshStandardMaterial({ color: obj.color || '#6e88b5' })
        );
        fallback.position.y = 0.45;
        grp.add(fallback);
      }
    } else if (obj.shape === 'light' || obj.kind === 'light') {
      // Only add ground brazier pedestal for the courtyard brazier; wall/corridor lights use floating sconce flames
      if (obj.id === 'brazier_light') {
        const bowl = new THREE.Mesh(
          new THREE.CylinderGeometry(0.38, 0.24, 0.52, 8),
          new THREE.MeshStandardMaterial({ color: '#475166', roughness: 0.85, flatShading: true })
        );
        bowl.position.y = -pos[1] + 0.26;
        bowl.castShadow = true;
        grp.add(bowl);

        const flame = new THREE.Mesh(
          new THREE.DodecahedronGeometry(0.24, 0),
          new THREE.MeshBasicMaterial({ color: obj.color || '#ff9438' })
        );
        flame.position.y = -pos[1] + 0.68;
        grp.add(flame);
      } else {
        const ember = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.16, 0),
          new THREE.MeshBasicMaterial({ color: obj.color || '#ff9b42' })
        );
        grp.add(ember);
      }

      const pl = new THREE.PointLight(obj.color || '#ff9438', Number(obj.lightIntensity ?? 2.4), 12, 1.5);
      pl.castShadow = false;
      grp.add(pl);
      lightById.set(obj.id, pl);
    } else {
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ color: obj.color || '#7c8ba1', roughness: 0.86, flatShading: true })
      );
      box.position.y = 0.5;
      box.castShadow = true;
      box.receiveShadow = true;
      grp.add(box);
    }

    objectsRoot.add(grp);
    groupById.set(obj.id, grp);
    metaById.set(obj.id, obj);

    if (obj.id === 'hero_spawn' || obj.kind === 'player') {
      heroGroup = grp;
      heroSpawnPos = [pos[0] || 0, pos[1] || 0, pos[2] || 0];
      heroSpawnRot = [rot[0] || 0, rot[1] || 0, rot[2] || 0];
    } else if (obj.id === 'orc_sentry' || obj.kind === 'enemy') {
      orcGroup = grp;
      orcHome.set(pos[0] || 0, pos[1] || 0, pos[2] || 0);
      orcPatrolRadius = Number(obj.patrolRadius ?? 2.2);
    } else if (obj.asset?.includes('coin.glb')) {
      activeCoins.add(obj.id);
      totalCoins += 1;
    } else if (obj.destructible || obj.asset?.includes('barrel.glb')) {
      intactBarrels.add(obj.id);
    }

    // Register spatial collider automatically from loaded GLB bounds
    collisionWorld.upsertFromObject(obj.id, grp, {
      kind: obj.kind,
      asset: obj.asset,
      isOpenGate: false,
    });
  }

  // Register static perimeter keep walls (bounds match curtain walls in courtyard.json)
  collisionWorld.bounds.minX = -6.0;
  collisionWorld.bounds.maxX = 6.0;
  collisionWorld.bounds.minZ = -4.65;
  collisionWorld.bounds.maxZ = 6.05;
  collisionWorld.bounds.gateOpeningHalfWidth = 0.78;
  collisionWorld.bounds.gateOpenMaxNorthZ = -7.6;

  // Snap camera behind hero on load
  if (heroGroup) {
    const camDist = tuning.camera_distance ?? 9.5;
    const camH = tuning.camera_height ?? 7.0;
    orbit.target.set(heroGroup.position.x, 0.8, heroGroup.position.z - 1.2);
    camera.position.set(heroGroup.position.x, camH, heroGroup.position.z + camDist * 0.78);
  }

  updateHud();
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
      if (pendingVerifyJump) {
        const queued = pendingVerifyJump;
        pendingVerifyJump = null;
        applyVerifyJump(queued);
      }
    }
  } catch {
    showToast('Failed to load courtyard.json');
  }
}

let pendingVerifyJump: Record<string, unknown> | null = null;

function applyVerifyJump(params: Record<string, unknown>): void {
  if (!heroGroup) {
    pendingVerifyJump = params;
    return;
  }
  const cp = typeof params.checkpoint === 'string' ? params.checkpoint : '';
  if (cp === 'courtyard_spawn') {
    heroHp = heroMaxHp;
    heroGroup.position.set(0, 0, 5.2);
    followCamEnabled = true;
  } else if (cp === 'sentry_duel' && orcGroup) {
    orcAlive = true;
    orcHp = orcMaxHp;
    orcGroup.visible = true;
    orcGroup.position.copy(orcHome);
    heroGroup.position.set(orcHome.x, 0, orcHome.z + 2.2);
    followCamEnabled = true;
  } else if (cp === 'low_hp_test') {
    heroHp = Math.max(10, Math.round(heroMaxHp * 0.2));
  }
  if (Array.isArray(params.position)) {
    if (params.position.length >= 3) {
      heroGroup.position.set(Number(params.position[0]) || 0, Number(params.position[1]) || 0, Number(params.position[2]) || 0);
    } else if (params.position.length >= 2) {
      heroGroup.position.set(Number(params.position[0]) || 0, heroGroup.position.y, Number(params.position[1]) || 0);
    }
  }
  if (params.camera && typeof params.camera === 'object') {
    const cam = params.camera as Record<string, unknown>;
    followCamEnabled = false;
    if (Array.isArray(cam.position) && cam.position.length >= 3) {
      camera.position.set(Number(cam.position[0]) || 0, Number(cam.position[1]) || 0, Number(cam.position[2]) || 0);
    }
    if (Array.isArray(cam.target) && cam.target.length >= 3) {
      orbit.target.set(Number(cam.target[0]) || 0, Number(cam.target[1]) || 0, Number(cam.target[2]) || 0);
    }
    if (typeof cam.fov === 'number' && Number.isFinite(cam.fov)) {
      camera.fov = cam.fov;
      camera.updateProjectionMatrix();
    }
    orbit.update();
  }
  livePaused = false;
  updateHud();
  const label = typeof params.label === 'string' && params.label ? params.label : cp || 'Verify target';
  showToast(`Verify Jump: ${label}`);
}

function applyLiveTransform(msg: MiseSceneEvent): void {
  if (!msg.entityId) return;
  const grp = groupById.get(msg.entityId);
  const meta = metaById.get(msg.entityId);
  if (!grp) return;
  if (Array.isArray(msg.position) && msg.position.length >= 3) {
    grp.position.set(Number(msg.position[0]) || 0, Number(msg.position[1]) || 0, Number(msg.position[2]) || 0);
    if (msg.entityId === 'orc_sentry') orcHome.copy(grp.position);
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
    if (meta) Object.assign(meta, msg.props);
    const light = lightById.get(msg.entityId);
    if (light) {
      if (typeof msg.props.color === 'string') light.color.set(msg.props.color);
      if (typeof msg.props.lightIntensity === 'number') light.intensity = msg.props.lightIntensity;
    }
    if (msg.entityId === 'orc_sentry' && typeof msg.props.patrolRadius === 'number') {
      orcPatrolRadius = Math.max(0.4, msg.props.patrolRadius);
    }
  }
  // Keep 3D collider live-synced with Mise Maker World & Scene edits!
  collisionWorld.upsertFromObject(msg.entityId, grp, {
    kind: meta?.kind,
    asset: meta?.asset,
    isOpenGate: msg.entityId === 'north_gate' && gateOpened,
  });
  updateHud();
  showToast(`Live sync: ${msg.entityId}`);
}

let livePaused = false;
let liveStepFrames = 0;
let liveGodMode = false;
let liveShowGizmos = false;
const debugOverlayGroup = new THREE.Group(); // @mise-fx
debugOverlayGroup.visible = false;
scene.add(debugOverlayGroup);

function rebuildDebugOverlays(): void {
  while (debugOverlayGroup.children.length > 0) {
    debugOverlayGroup.remove(debugOverlayGroup.children[0]);
  }
  const ringGeo = new THREE.RingGeometry(Math.max(0.4, orcPatrolRadius * 0.63), orcPatrolRadius * 0.67, 32); // @mise-fx
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x4ecdc4, side: THREE.DoubleSide, transparent: true, opacity: 0.75 }); // @mise-fx
  const patrolRing = new THREE.Mesh(ringGeo, ringMat); // @mise-fx
  patrolRing.rotation.x = -Math.PI / 2;
  patrolRing.position.set(orcHome.x, 0.08, orcHome.z);
  debugOverlayGroup.add(patrolRing);

  const heroRingGeo = new THREE.RingGeometry(HERO_RADIUS - 0.03, HERO_RADIUS + 0.03, 24); // @mise-fx
  const heroRingMat = new THREE.MeshBasicMaterial({ color: 0xf4c430, side: THREE.DoubleSide }); // @mise-fx
  const heroRing = new THREE.Mesh(heroRingGeo, heroRingMat); // @mise-fx
  heroRing.name = 'hero_collider_ring';
  heroRing.rotation.x = -Math.PI / 2;
  heroRing.position.y = 0.09;
  debugOverlayGroup.add(heroRing);
  debugOverlayGroup.visible = liveShowGizmos;
}

const bridge = attachMiseBridge({
  renderer,
  scene,
  camera,
  namePrefix: 'sunstone_keep',
  getMeta: () => ({
    level_id: sceneData?.id || 'courtyard',
    coins: coinsCollected,
    hp: heroHp,
    chest_opened: chestOpened,
    gate_opened: gateOpened,
    camera: {
      position: [
        Math.round(camera.position.x * 100) / 100,
        Math.round(camera.position.y * 100) / 100,
        Math.round(camera.position.z * 100) / 100,
      ],
      target: [
        Math.round(orbit.target.x * 100) / 100,
        Math.round(orbit.target.y * 100) / 100,
        Math.round(orbit.target.z * 100) / 100,
      ],
      fov: camera.fov,
      aspect: Number(camera.aspect.toFixed(3)),
    },
    player: heroGroup
      ? {
          world_pos: [
            Number(heroGroup.position.x.toFixed(2)),
            Number(heroGroup.position.y.toFixed(2)),
            Number(heroGroup.position.z.toFixed(2)),
          ],
          x: Number(heroGroup.position.x.toFixed(2)),
          y: Number(heroGroup.position.y.toFixed(2)),
          z: Number(heroGroup.position.z.toFixed(2)),
        }
      : undefined,
  }),
  getLiveState: () => ({
    engine: 'three',
    level_id: sceneData?.id || 'courtyard',
    paused: livePaused,
    show_gizmos: liveShowGizmos,
    god_mode: liveGodMode,
    capabilities: [
      'pause',
      'step_frame',
      'debug_overlays',
      'god_mode',
      'refill_vitals',
      'respawn_enemies',
      'follow_player',
      'reload_data',
      'jump_to',
      'teleport_player',
      'teleport_camera',
    ],
    checkpoints: [
      { id: 'courtyard_spawn', label: 'Courtyard Spawn', scene: sceneData?.id || 'courtyard' },
      { id: 'sentry_duel', label: 'Sentry Duel', scene: sceneData?.id || 'courtyard' },
      { id: 'low_hp_test', label: 'Low HP Test', scene: sceneData?.id || 'courtyard' },
    ],
    player: heroGroup
      ? {
          x: Number(heroGroup.position.x.toFixed(2)),
          y: Number(heroGroup.position.z.toFixed(2)),
          hp: heroHp,
          max_hp: heroMaxHp,
        }
      : undefined,
    camera: { x: Number(camera.position.x.toFixed(2)), y: Number(camera.position.z.toFixed(2)), zoom: 1 },
  }),
  onToast: showToast,
  onLiveBadge: (connected) => {
    if (!liveBadgeEl) return;
    liveBadgeEl.textContent = connected ? '● Live Sync Connected' : '○ Mise Maker Offline';
    liveBadgeEl.style.color = connected ? '#3fb950' : '#8b949e';
  },
  onLiveTransform: applyLiveTransform,
  onDataSaved: () => void loadSceneFromDisk(),
  onLiveCommand: ({ method, params }) => {
    if (method === 'mise/set_debug') {
      if (typeof params.paused === 'boolean') livePaused = params.paused;
      if (typeof params.god_mode === 'boolean') liveGodMode = params.god_mode;
      if (typeof params.show_gizmos === 'boolean') {
        liveShowGizmos = params.show_gizmos;
        rebuildDebugOverlays();
      }
      showToast(
        livePaused ? 'Paused via Mise Maker' : liveGodMode ? 'Invincible mode active' : liveShowGizmos ? 'Debug overlays ON' : 'Live debug updated'
      );
    } else if (method === 'mise/step_frame') {
      livePaused = true;
      liveStepFrames += Math.max(1, Number(params.frames ?? 1) || 1);
      showToast('Stepped +1 frame');
    } else if (method === 'mise/refill_vitals') {
      heroHp = heroMaxHp;
      if (gameOutcome === 'defeat') {
        gameOutcome = 'playing';
        if (modalBackdropEl) modalBackdropEl.style.display = 'none';
      }
      updateHud();
      showToast('Health refilled!');
    } else if (method === 'mise/respawn_enemies') {
      orcHp = orcMaxHp;
      orcAlive = true;
      if (orcGroup) {
        orcGroup.visible = true;
        orcGroup.position.copy(orcHome);
        playAnim(orcActor, 'idle', true);
      }
      showToast('Courtyard Sentry respawned');
    } else if (method === 'mise/teleport_camera' && params.follow_player) {
      followCamEnabled = true;
      if (btnCamEl) btnCamEl.textContent = 'Follow Cam';
      showToast('Camera: Follow Hero');
    } else if (method === 'mise/reload_data') {
      void loadSceneFromDisk();
    } else if (method === 'mise/teleport_player' && heroGroup) {
      const pos = Array.isArray(params.position) ? params.position : null;
      if (pos && pos.length >= 3) {
        heroGroup.position.set(Number(pos[0]) || 0, Number(pos[1]) || 0, Number(pos[2]) || 0);
      } else {
        const nx = Number(pos?.[0] ?? params.x);
        const nz = Number(pos?.[1] ?? params.z ?? params.y);
        if (Number.isFinite(nx) && Number.isFinite(nz)) {
          heroGroup.position.set(nx, heroGroup.position.y, nz);
        }
      }
      showToast('Hero teleported');
    } else if (method === 'mise/teleport_camera' && !params.follow_player) {
      followCamEnabled = false;
      if (Array.isArray(params.position) && params.position.length >= 3) {
        camera.position.set(Number(params.position[0]) || 0, Number(params.position[1]) || 0, Number(params.position[2]) || 0);
      }
      if (Array.isArray(params.target) && params.target.length >= 3) {
        orbit.target.set(Number(params.target[0]) || 0, Number(params.target[1]) || 0, Number(params.target[2]) || 0);
      }
      if (typeof params.fov === 'number' && Number.isFinite(params.fov)) {
        camera.fov = params.fov;
        camera.updateProjectionMatrix();
      }
      orbit.update();
    } else if (method === 'mise/jump_to') {
      applyVerifyJump(params);
    }
  },
});

function triggerHeroAttack(): void {
  if (!heroGroup || gameOutcome !== 'playing' || heroAttackCooldown > 0) return;
  sfx.unlock();
  sfx.slash();
  heroAttackCooldown = 0.42;
  heroAttackActiveTimer = 0.18;
  playAnim(heroActor, 'attack-melee-right', false, 0.34);

  const forward = new THREE.Vector3(Math.sin(heroGroup.rotation.y), 0, Math.cos(heroGroup.rotation.y));
  const hitOrigin = heroGroup.position.clone().addScaledVector(forward, 0.95);

  // Position glowing sword crescent arc in front of hero
  slashMesh.position.set(heroGroup.position.x, heroGroup.position.y + 0.72, heroGroup.position.z);
  slashMesh.rotation.z = -heroGroup.rotation.y + Math.PI / 2;
  slashMat.opacity = 0.92;

  // 1. Check destructible barrels
  for (const barrelId of Array.from(intactBarrels)) {
    const bGrp = groupById.get(barrelId);
    if (!bGrp) continue;
    const d = Math.hypot(bGrp.position.x - hitOrigin.x, bGrp.position.z - hitOrigin.z);
    if (d < 1.38) {
      intactBarrels.delete(barrelId);
      collisionWorld.remove(barrelId);
      const bPos = bGrp.position.clone();
      objectsRoot.remove(bGrp);
      sfx.barrelSmash();
      spawnParticles(bPos, '#b57b45', 14, 4.2, 0.15);
      spawnParticles(bPos, '#ffd43b', 6, 3.0, 0.1);
      camShakeTimer = 0.14;
      camShakeMag = 0.16;

      const chestMeta = metaById.get('relic_chest');
      if (chestMeta?.locked && !hasVaultKey) {
        hasVaultKey = true;
        spawnPopup(bPos, 'VAULT KEY FOUND!', '#58d1eb');
        showToast('Found the Vault Key inside the barrel!');
      } else {
        spawnBonusCoin(bPos, `bonus_coin_${barrelId}_${Date.now()}`);
        spawnPopup(bPos, 'SMASH! +COIN', '#ffd43b');
      }
      updateHud();
    }
  }

  // 2. Check Orc Sentry melee hit
  if (orcGroup && orcAlive) {
    const d = Math.hypot(orcGroup.position.x - hitOrigin.x, orcGroup.position.z - hitOrigin.z);
    if (d < 1.48) {
      orcHp -= 1;
      orcHitFlashTimer = 0.18;
      hitStopTimer = 0.045;
      camShakeTimer = 0.16;
      camShakeMag = 0.22;
      sfx.hitEnemy();

      const push = orcGroup.position.clone().sub(heroGroup.position).setY(0).normalize();
      orcKnockback.copy(push.multiplyScalar(6.5));
      spawnParticles(orcGroup.position, '#ff6b6b', 12, 4.5, 0.12);
      spawnPopup(orcGroup.position, orcHp <= 0 ? 'SENTRY DEFEATED!' : '-1 HIT!', orcHp <= 0 ? '#ffd43b' : '#ff7b6b');

      if (orcHp <= 0) {
        orcAlive = false;
        playAnim(orcActor, 'die', false, 999);
        sentryAggroRing.visible = false;
        hasVaultKey = true;
        spawnBonusCoin(orcGroup.position.clone(), `orc_drop_coin_${Date.now()}`);
        showToast('Courtyard Sentry defeated! Claim the Sunstone Relic Chest [E].');
        updateHud();
      }
    }
  }
}

function triggerHeroDash(): void {
  if (!heroGroup || gameOutcome !== 'playing' || heroDashCooldown > 0) return;
  sfx.unlock();
  sfx.dash();
  heroDashTimer = 0.19;
  heroDashCooldown = 0.85;
  heroInvulnTimer = Math.max(heroInvulnTimer, 0.26);
  heroDashDir.set(Math.sin(heroGroup.rotation.y), 0, Math.cos(heroGroup.rotation.y)).normalize();
  playAnim(heroActor, 'sprint', true, 0.19);
  spawnParticles(heroGroup.position, '#8ecae6', 8, 2.4, 0.1, 2.0);
}

function triggerInteract(): void {
  if (!heroGroup || gameOutcome !== 'playing') return;
  sfx.unlock();
  const chestGrp = groupById.get('relic_chest');
  const chestMeta = metaById.get('relic_chest');
  if (!chestGrp || chestOpened) return;

  const dist = Math.hypot(heroGroup.position.x - chestGrp.position.x, heroGroup.position.z - chestGrp.position.z);
  if (dist > 2.2) return;

  if (chestMeta?.locked && !hasVaultKey) {
    sfx.locked();
    spawnPopup(chestGrp.position, 'LOCKED — FIND KEY', '#ff9f43');
    showToast('Relic Chest is locked! Defeat the Orc Sentry or smash a barrel for the Vault Key.');
    return;
  }

  chestOpened = true;
  gateOpened = true;
  playAnim(heroActor, 'interact-right', false, 0.45);
  playOneShotObjectAnim('relic_chest', 'open');
  playOneShotObjectAnim('north_gate', 'open');
  sfx.chestOpen();
  window.setTimeout(() => sfx.gateOpen(), 260);

  // Open the north gate archway collider so hero can walk right through!
  const gateGrp = groupById.get('north_gate');
  const gateMeta = metaById.get('north_gate');
  if (gateGrp) {
    collisionWorld.upsertFromObject('north_gate', gateGrp, {
      kind: gateMeta?.kind,
      asset: gateMeta?.asset,
      isOpenGate: true,
    });
  }

  spawnParticles(chestGrp.position, '#ffd43b', 24, 5.2, 0.14);
  spawnPopup(chestGrp.position, `${chestMeta?.loot || 'SUNSTONE SIGNET'} CLAIMED!`, '#58d1eb');
  showToast('Sunstone Signet claimed! The Keep Arch Gate is open — walk north to escape!');
  updateHud();
}

window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyR') {
    void loadSceneFromDisk();
    return;
  }
  if (e.code === 'Space' || e.code === 'KeyJ') {
    e.preventDefault();
    triggerHeroAttack();
    return;
  }
  if (e.code === 'KeyE') {
    triggerInteract();
    return;
  }
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    triggerHeroDash();
  }
  keys.add(e.code);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));

// Left click on canvas without dragging triggers melee slash
let ptrDownX = 0;
let ptrDownY = 0;
renderer.domElement.addEventListener('pointerdown', (e) => {
  ptrDownX = e.clientX;
  ptrDownY = e.clientY;
  sfx.unlock();
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (e.button === 0 && Math.hypot(e.clientX - ptrDownX, e.clientY - ptrDownY) < 6) {
    triggerHeroAttack();
  }
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

btnCamEl?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement | null)?.blur();
  followCamEnabled = !followCamEnabled;
  if (btnCamEl) btnCamEl.textContent = followCamEnabled ? 'Follow Cam' : 'Free Orbit';
  showToast(followCamEnabled ? 'Camera: Follow Hero (drag to orbit)' : 'Camera: Free Orbit');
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
  void loadSceneFromDisk();
});
document.getElementById('btn-modal-replay')?.addEventListener('click', () => {
  void loadSceneFromDisk();
});

const camForward = new THREE.Vector3();
const camRight = new THREE.Vector3();
const moveVec = new THREE.Vector3();
let last = performance.now();

function animate(now: number): void {
  requestAnimationFrame(animate);
  const deltaMs = now - last;
  bridge.recordFrameMs(deltaMs);
  last = now;

  if (livePaused) {
    if (liveStepFrames <= 0) {
      renderer.render(scene, camera);
      return;
    }
    liveStepFrames -= 1;
  }

  let dt = livePaused ? 1 / 60 : Math.min(0.05, deltaMs / 1000);
  if (liveShowGizmos && heroGroup) {
    const hr = debugOverlayGroup.getObjectByName('hero_collider_ring');
    if (hr) hr.position.set(heroGroup.position.x, 0.09, heroGroup.position.z);
  }

  if (hitStopTimer > 0) {
    hitStopTimer -= dt;
    dt *= 0.15;
  }

  const elapsed = now * 0.001;
  if (gameOutcome === 'playing') runElapsedSec += dt;

  // Update all skeletal & prop AnimationMixers
  if (heroActor) {
    if (heroActor.lockTimer > 0) heroActor.lockTimer = Math.max(0, heroActor.lockTimer - dt);
    heroActor.mixer.update(dt);
  }
  if (orcActor) {
    if (orcActor.lockTimer > 0) orcActor.lockTimer = Math.max(0, orcActor.lockTimer - dt);
    orcActor.mixer.update(dt);
  }
  for (const m of mixerById.values()) m.update(dt);

  // Flicker brazier point light
  const brazier = lightById.get('brazier_light');
  if (brazier) {
    const baseI = Number(metaById.get('brazier_light')?.lightIntensity ?? 2.8);
    brazier.intensity = baseI + Math.sin(elapsed * 9.5) * 0.35 + Math.cos(elapsed * 15.2) * 0.2;
  }

  // Sword slash arc fade
  if (heroAttackActiveTimer > 0) {
    heroAttackActiveTimer = Math.max(0, heroAttackActiveTimer - dt);
    slashMat.opacity = (heroAttackActiveTimer / 0.18) * 0.88;
    slashMesh.rotation.z += dt * 7.5;
  } else {
    slashMat.opacity = 0;
  }

  // Hero Movement + Camera-Relative Input + Full Sliding Colliders
  if (heroGroup && gameOutcome === 'playing') {
    if (heroInvulnTimer > 0) {
      heroInvulnTimer = Math.max(0, heroInvulnTimer - dt);
      heroGroup.visible = Math.floor(elapsed * 22) % 2 === 0;
    } else {
      heroGroup.visible = true;
    }
    if (heroAttackCooldown > 0) heroAttackCooldown = Math.max(0, heroAttackCooldown - dt);
    if (heroDashCooldown > 0) heroDashCooldown = Math.max(0, heroDashCooldown - dt);

    const prevX = heroGroup.position.x;
    const prevZ = heroGroup.position.z;

    let stepX = heroKnockback.x * dt;
    let stepZ = heroKnockback.z * dt;
    heroKnockback.multiplyScalar(Math.pow(0.015, dt));

    let moving = false;
    if (heroDashTimer > 0) {
      heroDashTimer = Math.max(0, heroDashTimer - dt);
      const dashSpeed = (tuning.player_move_speed ?? 4.5) * 2.55;
      stepX += heroDashDir.x * dashSpeed * dt;
      stepZ += heroDashDir.z * dashSpeed * dt;
      moving = true;
    } else {
      let inX = 0;
      let inZ = 0;
      if (keys.has('KeyW') || keys.has('ArrowUp')) inZ += 1;
      if (keys.has('KeyS') || keys.has('ArrowDown')) inZ -= 1;
      if (keys.has('KeyA') || keys.has('ArrowLeft')) inX -= 1;
      if (keys.has('KeyD') || keys.has('ArrowRight')) inX += 1;

      if (inX !== 0 || inZ !== 0) {
        camera.getWorldDirection(camForward);
        camForward.y = 0;
        if (camForward.lengthSq() < 1e-4) camForward.set(0, 0, -1);
        camForward.normalize();
        camRight.set(-camForward.z, 0, camForward.x);
        moveVec.set(0, 0, 0).addScaledVector(camForward, inZ).addScaledVector(camRight, inX).normalize();

        const spd = tuning.player_move_speed ?? 4.5;
        stepX += moveVec.x * spd * dt;
        stepZ += moveVec.z * spd * dt;
        const targetYaw = Math.atan2(moveVec.x, moveVec.z);
        const diff = Math.atan2(Math.sin(targetYaw - heroGroup.rotation.y), Math.cos(targetYaw - heroGroup.rotation.y));
        heroGroup.rotation.y += diff * Math.min(1, dt * 14);
        moving = true;
      }
    }

    const resolved = collisionWorld.resolveCircleMovement(
      heroGroup.position.x + stepX,
      heroGroup.position.z + stepZ,
      HERO_RADIUS
    );
    heroGroup.position.x = resolved.x;
    heroGroup.position.z = resolved.z;

    // Push away from living Orc body so characters never overlap
    if (orcGroup && orcAlive) {
      const dx = heroGroup.position.x - orcGroup.position.x;
      const dz = heroGroup.position.z - orcGroup.position.z;
      const d = Math.hypot(dx, dz);
      const minSep = HERO_RADIUS + ORC_RADIUS;
      if (d > 0.001 && d < minSep) {
        const push = (minSep - d) * 0.65;
        const sep = collisionWorld.resolveCircleMovement(
          heroGroup.position.x + (dx / d) * push,
          heroGroup.position.z + (dz / d) * push,
          HERO_RADIUS
        );
        heroGroup.position.x = sep.x;
        heroGroup.position.z = sep.z;
      }
    }

    // Smooth ground height (walkable south steps!)
    const groundY = collisionWorld.sampleGroundY(heroGroup.position.x, heroGroup.position.z);
    heroGroup.position.y += (groundY - heroGroup.position.y) * Math.min(1, dt * 15);

    playAnim(heroActor, moving ? (heroDashTimer > 0 ? 'sprint' : 'walk') : 'idle', true);

    // Smooth camera follow (moves orbit target + camera delta together so user can orbit freely!)
    if (followCamEnabled) {
      const movedX = heroGroup.position.x - prevX;
      const movedZ = heroGroup.position.z - prevZ;
      orbit.target.x += movedX;
      orbit.target.z += movedZ;
      camera.position.x += movedX;
      camera.position.z += movedZ;
    }

    // Victory check: walked north through opened Keep Arch Gate!
    if (gateOpened && heroGroup.position.z < -5.35) {
      gameOutcome = 'victory';
      playAnim(heroActor, 'emote-yes', true, 999);
      sfx.victory();
      spawnParticles(heroGroup.position, '#ffd43b', 30, 5.5, 0.15);
      updateHud();
      showEndModal(true);
    }
  }

  // Orc Sentry AI: Patrol -> Aggro Chase -> Melee Attack
  if (orcGroup && orcAlive && heroGroup && gameOutcome === 'playing') {
    if (orcAttackCooldown > 0) orcAttackCooldown = Math.max(0, orcAttackCooldown - dt);
    if (orcHitFlashTimer > 0) orcHitFlashTimer = Math.max(0, orcHitFlashTimer - dt);

    const distToHero = Math.hypot(heroGroup.position.x - orcGroup.position.x, heroGroup.position.z - orcGroup.position.z);
    const aggroRange = Math.max(3.1, orcPatrolRadius + 1.15);

    let desiredX = orcGroup.position.x;
    let desiredZ = orcGroup.position.z;
    let chasing = false;

    if (distToHero < aggroRange) {
      chasing = true;
      const dirX = (heroGroup.position.x - orcGroup.position.x) / Math.max(0.01, distToHero);
      const dirZ = (heroGroup.position.z - orcGroup.position.z) / Math.max(0.01, distToHero);
      const targetYaw = Math.atan2(dirX, dirZ);
      const diff = Math.atan2(Math.sin(targetYaw - orcGroup.rotation.y), Math.cos(targetYaw - orcGroup.rotation.y));
      orcGroup.rotation.y += diff * Math.min(1, dt * 10);

      if (distToHero > 1.15) {
        const chaseSpd = 2.65;
        desiredX += dirX * chaseSpd * dt;
        desiredZ += dirZ * chaseSpd * dt;
        playAnim(orcActor, 'sprint', true);
      } else if (orcAttackCooldown <= 0) {
        orcAttackCooldown = 1.25;
        playAnim(orcActor, 'attack-melee-right', false, 0.45);
        if (heroInvulnTimer <= 0 && !liveGodMode) {
          heroHp = Math.max(0, heroHp - 1);
          heroInvulnTimer = 1.15;
          camShakeTimer = 0.22;
          camShakeMag = 0.28;
          sfx.hurt();
          heroKnockback.set(dirX * 7.5, 0, dirZ * 7.5);
          spawnParticles(heroGroup.position, '#ff595e', 12, 4.0, 0.12);
          spawnPopup(heroGroup.position, '-1 HEART!', '#ff6b6b');
          updateHud();
          if (heroHp <= 0) {
            gameOutcome = 'defeat';
            heroGroup.visible = true;
            playAnim(heroActor, 'die', false, 999);
            showEndModal(false);
          }
        }
      }
    } else {
      // Smooth circular patrol around orcHome using patrolRadius
      orcPatrolAngle += dt * 0.78;
      const targetPx = orcHome.x + Math.cos(orcPatrolAngle) * orcPatrolRadius * 0.65;
      const targetPz = orcHome.z + Math.sin(orcPatrolAngle) * orcPatrolRadius * 0.65;
      const dx = targetPx - orcGroup.position.x;
      const dz = targetPz - orcGroup.position.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.08) {
        const patrolSpd = 1.65;
        desiredX += (dx / d) * patrolSpd * dt;
        desiredZ += (dz / d) * patrolSpd * dt;
        const targetYaw = Math.atan2(dx, dz);
        const diff = Math.atan2(Math.sin(targetYaw - orcGroup.rotation.y), Math.cos(targetYaw - orcGroup.rotation.y));
        orcGroup.rotation.y += diff * Math.min(1, dt * 7);
        playAnim(orcActor, 'walk', true);
      } else {
        playAnim(orcActor, 'idle', true);
      }
    }

    desiredX += orcKnockback.x * dt;
    desiredZ += orcKnockback.z * dt;
    orcKnockback.multiplyScalar(Math.pow(0.012, dt));

    const orcResolved = collisionWorld.resolveCircleMovement(desiredX, desiredZ, ORC_RADIUS);
    orcGroup.position.x = orcResolved.x;
    orcGroup.position.z = orcResolved.z;
    const orcGroundY = collisionWorld.sampleGroundY(orcGroup.position.x, orcGroup.position.z);
    orcGroup.position.y += (orcGroundY - orcGroup.position.y) * Math.min(1, dt * 15);

    sentryAggroRing.visible = true;
    sentryAggroRing.position.set(orcGroup.position.x, 0.03, orcGroup.position.z);
    (sentryAggroRing.material as THREE.MeshBasicMaterial).opacity = chasing ? 0.5 : 0.22;
  } else {
    sentryAggroRing.visible = false;
  }

  // Spin & collect Sun Coins magnetically
  for (const coinId of Array.from(activeCoins)) {
    const cGrp = groupById.get(coinId);
    if (!cGrp) continue;
    cGrp.rotation.y += dt * 2.4;
    cGrp.position.y = 0.44 + Math.sin(elapsed * 3.4 + cGrp.position.x) * 0.1;

    if (heroGroup && gameOutcome === 'playing') {
      const dist = Math.hypot(heroGroup.position.x - cGrp.position.x, heroGroup.position.z - cGrp.position.z);
      if (dist < 1.5) {
        cGrp.position.x += (heroGroup.position.x - cGrp.position.x) * Math.min(1, dt * 11);
        cGrp.position.z += (heroGroup.position.z - cGrp.position.z) * Math.min(1, dt * 11);
      }
      if (dist < 0.72) {
        activeCoins.delete(coinId);
        const pos = cGrp.position.clone();
        objectsRoot.remove(cGrp);
        coinsCollected += 1;
        sfx.coin();
        spawnParticles(pos, '#ffd43b', 10, 3.2, 0.1);
        spawnPopup(pos, '+10 GOLD', '#ffd43b');
        updateHud();
      }
    }
  }

  // Chest beacon ring pulse
  const chestGrp = groupById.get('relic_chest');
  if (chestGrp && !chestOpened) {
    beaconRing.visible = true;
    beaconRing.position.set(chestGrp.position.x, 0.04, chestGrp.position.z);
    const pulse = 1 + Math.sin(elapsed * 4) * 0.1;
    beaconRing.scale.set(pulse, pulse, 1);
  } else {
    beaconRing.visible = false;
  }

  // Ambient fireflies & combat particles
  for (const ff of fireflies) {
    ff.mesh.position.x = ff.base.x + Math.sin(elapsed * ff.speed + ff.phase) * 0.65;
    ff.mesh.position.y = ff.base.y + Math.cos(elapsed * ff.speed * 1.2 + ff.phase) * 0.35;
    ff.mesh.position.z = ff.base.z + Math.cos(elapsed * ff.speed * 0.8 + ff.phase) * 0.65;
  }
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    p.vel.y -= p.gravity * dt;
    p.mesh.position.addScaledVector(p.vel, dt);
    if (p.mesh.position.y < 0.07) {
      p.mesh.position.y = 0.07;
      p.vel.y *= -0.35;
      p.vel.x *= 0.7;
      p.vel.z *= 0.7;
    }
    p.mesh.rotation.x += p.rotVel.x * dt;
    p.mesh.rotation.y += p.rotVel.y * dt;
    const s = Math.max(0.01, p.life / p.maxLife);
    p.mesh.scale.setScalar(s);
    if (p.life <= 0) {
      fxRoot.remove(p.mesh);
      particles.splice(i, 1);
    }
  }

  // Update 3D-projected floating prompts, Orc HP bar & damage popups
  if (promptEl && heroGroup && gameOutcome === 'playing') {
    let promptShown = false;
    if (chestGrp && !chestOpened) {
      const d = Math.hypot(heroGroup.position.x - chestGrp.position.x, heroGroup.position.z - chestGrp.position.z);
      if (d < 2.35) {
        const scr = projectToScreen(chestGrp.position.clone().add(new THREE.Vector3(0, 1.45, 0)));
        if (scr.visible) {
          const locked = Boolean(metaById.get('relic_chest')?.locked) && !hasVaultKey;
          promptEl.textContent = locked ? '[E] Locked — Defeat Sentry for Key' : '[E] Open Sunstone Relic Chest';
          promptEl.style.left = `${scr.x}px`;
          promptEl.style.top = `${scr.y}px`;
          promptEl.style.display = 'block';
          promptShown = true;
        }
      }
    }
    if (!promptShown) {
      for (const barrelId of intactBarrels) {
        const bGrp = groupById.get(barrelId);
        if (!bGrp) continue;
        const d = Math.hypot(heroGroup.position.x - bGrp.position.x, heroGroup.position.z - bGrp.position.z);
        if (d < 1.95) {
          const scr = projectToScreen(bGrp.position.clone().add(new THREE.Vector3(0, 1.2, 0)));
          if (scr.visible) {
            promptEl.textContent = '[Space / Click] Smash Barrel';
            promptEl.style.left = `${scr.x}px`;
            promptEl.style.top = `${scr.y}px`;
            promptEl.style.display = 'block';
            promptShown = true;
            break;
          }
        }
      }
    }
    if (!promptShown) promptEl.style.display = 'none';
  } else if (promptEl) {
    promptEl.style.display = 'none';
  }

  if (orcHpEl && orcHpFillEl && orcGroup && orcAlive) {
    const scr = projectToScreen(orcGroup.position.clone().add(new THREE.Vector3(0, 1.85, 0)));
    if (scr.visible) {
      orcHpEl.style.display = 'block';
      orcHpEl.style.left = `${scr.x}px`;
      orcHpEl.style.top = `${scr.y}px`;
      orcHpFillEl.style.width = `${Math.max(0, (orcHp / orcMaxHp) * 100)}%`;
    } else {
      orcHpEl.style.display = 'none';
    }
  } else if (orcHpEl) {
    orcHpEl.style.display = 'none';
  }

  for (let i = popups.length - 1; i >= 0; i--) {
    const pp = popups[i];
    pp.life -= dt;
    pp.worldPos.y += dt * 1.1;
    const scr = projectToScreen(pp.worldPos);
    pp.el.style.left = `${scr.x}px`;
    pp.el.style.top = `${scr.y}px`;
    pp.el.style.opacity = String(Math.max(0, pp.life / pp.maxLife));
    if (pp.life <= 0) {
      pp.el.remove();
      popups.splice(i, 1);
    }
  }

  // Camera shake & render
  orbit.update();
  if (camShakeTimer > 0) {
    camShakeTimer = Math.max(0, camShakeTimer - dt);
    const mag = camShakeMag * (camShakeTimer * 4);
    camera.position.x += (Math.random() - 0.5) * mag;
    camera.position.y += (Math.random() - 0.5) * mag;
  }
  renderer.render(scene, camera);
}

void loadSceneFromDisk();
requestAnimationFrame(animate);
