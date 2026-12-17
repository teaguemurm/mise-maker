import * as THREE from 'three';

const TEXTURE_SLOTS = [
  'map',
  'alphaMap',
  'aoMap',
  'bumpMap',
  'clearcoatMap',
  'clearcoatNormalMap',
  'clearcoatRoughnessMap',
  'displacementMap',
  'emissiveMap',
  'envMap',
  'iridescenceMap',
  'iridescenceThicknessMap',
  'lightMap',
  'metalnessMap',
  'normalMap',
  'roughnessMap',
  'sheenColorMap',
  'sheenRoughnessMap',
  'specularColorMap',
  'specularIntensityMap',
  'thicknessMap',
  'transmissionMap',
] as const;

export function disposeMaterialAndTextures(mat: THREE.Material): void {
  const rec = mat as unknown as Record<string, unknown>;
  for (const slot of TEXTURE_SLOTS) {
    const tex = rec[slot];
    if (tex && typeof (tex as THREE.Texture).dispose === 'function') {
      (tex as THREE.Texture).dispose();
    }
  }
  mat.dispose();
}

/**
 * Safely disposes Three.js geometries, materials, and attached textures inside `root`.
 * When `disposeSharedResources` is `false` (default), skips any subtree tagged with
 * `userData.usesSharedAsset === true` so deleting one cloned GLB/FBX/OBJ instance never
 * corrupts sibling clones or the cached template in GPU memory.
 */
export function disposeObject3D(
  root: THREE.Object3D,
  opts: { disposeSharedResources?: boolean } = {}
): void {
  const disposeShared = Boolean(opts.disposeSharedResources);
  const visitedGeos = new Set<THREE.BufferGeometry>();
  const visitedMats = new Set<THREE.Material>();

  const walk = (node: THREE.Object3D) => {
    if (!disposeShared && node.userData?.usesSharedAsset) {
      return;
    }
    const obj = node as THREE.Mesh & THREE.Line & THREE.Points;
    if (obj.geometry && !visitedGeos.has(obj.geometry)) {
      visitedGeos.add(obj.geometry);
      obj.geometry.dispose();
    }
    const mat = obj.material;
    if (Array.isArray(mat)) {
      for (const m of mat) {
        if (m && !visitedMats.has(m)) {
          visitedMats.add(m);
          disposeMaterialAndTextures(m);
        }
      }
    } else if (mat && !visitedMats.has(mat)) {
      visitedMats.add(mat);
      disposeMaterialAndTextures(mat);
    }
    for (const child of node.children) {
      walk(child);
    }
  };

  walk(root);
}
