import * as THREE from 'three';

export interface ObbCollider {
  id: string;
  cx: number;
  cz: number;
  hx: number;
  hz: number;
  /** Y rotation in radians */
  yaw: number;
  solid: boolean;
}

export interface WalkableRamp {
  id: string;
  cx: number;
  cz: number;
  hx: number;
  hz: number;
  /** Y rotation in radians; local +Z is low entry, local -Z is high top */
  yaw: number;
  minY: number;
  maxY: number;
}

export interface ColliderBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  northGateOpen: boolean;
  gateOpeningCenterX: number;
  gateOpeningHalfWidth: number;
  gateOpenMaxNorthZ: number;
}

const DEFAULT_BOUNDS: ColliderBounds = {
  minX: -6.35,
  maxX: 6.35,
  minZ: -5.25,
  maxZ: 6.35,
  northGateOpen: false,
  gateOpeningCenterX: 0,
  gateOpeningHalfWidth: 1.05,
  gateOpenMaxNorthZ: -7.2,
};

/**
 * Spatial 2D/3D sliding collision solver for Sunstone Keep.
 * Builds oriented bounding boxes from Three.js objects and updates live on SSE transforms.
 */
export class CourtyardCollisionWorld {
  private readonly colliders = new Map<string, ObbCollider[]>();
  private readonly ramps = new Map<string, WalkableRamp>();
  public bounds: ColliderBounds = { ...DEFAULT_BOUNDS };

  public clear(): void {
    this.colliders.clear();
    this.ramps.clear();
    this.bounds = { ...DEFAULT_BOUNDS };
  }

  public remove(id: string): void {
    this.colliders.delete(id);
    this.ramps.delete(id);
  }

  public setNorthGateOpen(open: boolean, gateCenterX = 0): void {
    this.bounds.northGateOpen = open;
    this.bounds.gateOpeningCenterX = gateCenterX;
  }

  /**
   * Computes local-space extents of a Three.js Group (temporarily ignoring world rotation)
   * and registers one or more OBB colliders matching the object's transform & role.
   */
  public upsertFromObject(
    id: string,
    group: THREE.Object3D,
    opts: { kind?: string; asset?: string; isOpenGate?: boolean; solid?: boolean }
  ): void {
    this.remove(id);
    const kind = (opts.kind || '').toLowerCase();
    const asset = (opts.asset || '').toLowerCase();

    // Non-blocking decorative, collectible, or high overhead architecture (lintels, roofs)
    if (
      kind === 'player' ||
      kind === 'enemy' ||
      kind === 'light' ||
      asset.includes('coin.glb') ||
      asset.includes('banner.glb') ||
      opts.solid === false ||
      group.position.y >= 1.35
    ) {
      return;
    }

    // Measure unrotated local bounds by resetting rotation temporarily
    const savedRot = group.rotation.clone();
    group.rotation.set(0, 0, 0);
    group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(group);
    group.rotation.copy(savedRot);
    group.updateMatrixWorld(true);

    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    if (box.isEmpty()) {
      size.set(1, 1, 1);
      center.copy(group.position);
    } else {
      box.getSize(size);
      box.getCenter(center);
    }

    // Transform local center offset by yaw around group.position
    const yaw = group.rotation.y;
    const offX = center.x - group.position.x;
    const offZ = center.z - group.position.z;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const worldCx = group.position.x + offX * cos + offZ * sin;
    const worldCz = group.position.z - offX * sin + offZ * cos;

    // Walkable stairs ramp with yaw-aware slope + solid side cheeks & back stop so actors never clip sideways
    if (asset.includes('stairs.glb') || id.includes('stairs')) {
      const rampHx = Math.max(0.45, size.x * 0.5);
      const rampHz = Math.max(0.45, size.z * 0.5);
      this.ramps.set(id, {
        id,
        cx: worldCx,
        cz: worldCz,
        hx: rampHx,
        hz: rampHz,
        yaw,
        minY: 0,
        maxY: Math.max(0.45, size.y),
      });

      // Local-to-world helper matching Three.js Y-rotation convention
      const toWorld = (lx: number, lz: number) => ({
        x: worldCx + lx * cos + lz * sin,
        z: worldCz - lx * sin + lz * cos,
      });
      const cheekThickness = 0.14;
      const cheekHalfDepth = rampHz * 0.72;
      const cheekLocalZ = -rampHz * 0.28; // covers raised upper ~72% of stair sides, leaving low front open
      const leftPos = toWorld(-rampHx + cheekThickness * 0.4, cheekLocalZ);
      const rightPos = toWorld(rampHx - cheekThickness * 0.4, cheekLocalZ);
      const backPos = toWorld(0, -rampHz + cheekThickness * 0.4);

      this.colliders.set(id, [
        { id: `${id}_cheek_l`, cx: leftPos.x, cz: leftPos.z, hx: cheekThickness, hz: cheekHalfDepth, yaw, solid: true },
        { id: `${id}_cheek_r`, cx: rightPos.x, cz: rightPos.z, hx: cheekThickness, hz: cheekHalfDepth, yaw, solid: true },
        { id: `${id}_back`, cx: backPos.x, cz: backPos.z, hx: rampHx, hz: cheekThickness, yaw, solid: true },
      ]);
      return;
    }

    // Arch gate: split into two side jambs when open so player walks cleanly through the center!
    if (asset.includes('gate.glb') || id === 'north_gate') {
      const halfW = Math.max(1.1, size.x * 0.48);
      const halfD = Math.max(0.35, size.z * 0.36);
      if (opts.isOpenGate) {
        const jambW = 0.36;
        const offset = Math.max(0.95, halfW - jambW * 0.5);
        const leftX = worldCx - offset * cos;
        const leftZ = worldCz + offset * sin;
        const rightX = worldCx + offset * cos;
        const rightZ = worldCz - offset * sin;
        this.colliders.set(id, [
          { id: `${id}_l`, cx: leftX, cz: leftZ, hx: jambW, hz: halfD, yaw, solid: true },
          { id: `${id}_r`, cx: rightX, cz: rightZ, hx: jambW, hz: halfD, yaw, solid: true },
        ]);
        this.setNorthGateOpen(true, worldCx);
      } else {
        this.colliders.set(id, [
          { id, cx: worldCx, cz: worldCz, hx: halfW, hz: halfD, yaw, solid: true },
        ]);
        this.setNorthGateOpen(false, worldCx);
      }
      return;
    }

    // Tuned padding per model type for snug, fair tactile feel
    let shrink = 0.86;
    if (asset.includes('wall.glb')) shrink = 0.94;
    else if (asset.includes('column.glb')) shrink = 0.78;
    else if (asset.includes('barrel.glb')) shrink = 0.76;
    else if (asset.includes('rocks.glb')) shrink = 0.78;
    else if (asset.includes('chest.glb')) shrink = 0.84;

    const hx = Math.max(0.28, size.x * 0.5 * shrink);
    const hz = Math.max(0.28, size.z * 0.5 * shrink);
    this.colliders.set(id, [{ id, cx: worldCx, cz: worldCz, hx, hz, yaw, solid: true }]);
  }

  public getAllColliders(): ObbCollider[] {
    const out: ObbCollider[] = [];
    for (const list of this.colliders.values()) out.push(...list);
    return out;
  }

  /**
   * Resolves a moving circle (radius `r`) against every active OBB collider and courtyard bounds.
   */
  public resolveCircleMovement(targetX: number, targetZ: number, r: number): { x: number; z: number; hit: boolean } {
    let x = targetX;
    let z = targetZ;
    let hit = false;

    // 3 relaxation passes guarantee clean corner sliding
    for (let iter = 0; iter < 3; iter++) {
      for (const list of this.colliders.values()) {
        for (const c of list) {
          if (!c.solid) continue;
          const res = pushCircleOutOfObb(x, z, r, c);
          if (res.collided) {
            x = res.x;
            z = res.z;
            hit = true;
          }
        }
      }

      // Courtyard outer walls / parapet clamp (with north archway cutout when gate is open)
      if (x < this.bounds.minX + r) {
        x = this.bounds.minX + r;
        hit = true;
      } else if (x > this.bounds.maxX - r) {
        x = this.bounds.maxX - r;
        hit = true;
      }

      const inArchOpening =
        this.bounds.northGateOpen &&
        Math.abs(x - this.bounds.gateOpeningCenterX) < this.bounds.gateOpeningHalfWidth;
      const northLimit = inArchOpening ? this.bounds.gateOpenMaxNorthZ : this.bounds.minZ + r;

      if (z < northLimit) {
        z = northLimit;
        hit = true;
      } else if (z > this.bounds.maxZ - r) {
        z = this.bounds.maxZ - r;
        hit = true;
      }
    }

    return { x, z, hit };
  }

  public sampleGroundY(x: number, z: number): number {
    for (const ramp of this.ramps.values()) {
      const dx = x - ramp.cx;
      const dz = z - ramp.cz;
      const cos = Math.cos(ramp.yaw);
      const sin = Math.sin(ramp.yaw);
      const lx = dx * cos - dz * sin;
      const lz = dx * sin + dz * cos;
      if (Math.abs(lx) <= ramp.hx && Math.abs(lz) <= ramp.hz) {
        // Local +hz is low stair entrance (minY), local -hz is raised top step (maxY)
        const t = Math.max(0, Math.min(1, (ramp.hz - lz) / Math.max(0.01, ramp.hz * 2)));
        return ramp.minY + (ramp.maxY - ramp.minY) * t;
      }
    }
    return 0;
  }
}

export function pushCircleOutOfObb(
  px: number,
  pz: number,
  r: number,
  obb: ObbCollider
): { x: number; z: number; collided: boolean } {
  // Transform circle center into OBB local space
  const dx = px - obb.cx;
  const dz = pz - obb.cz;
  const cos = Math.cos(obb.yaw);
  const sin = Math.sin(obb.yaw);
  const lx = dx * cos - dz * sin;
  const lz = dx * sin + dz * cos;

  const clampedX = Math.max(-obb.hx, Math.min(obb.hx, lx));
  const clampedZ = Math.max(-obb.hz, Math.min(obb.hz, lz));

  const diffX = lx - clampedX;
  const diffZ = lz - clampedZ;
  const distSq = diffX * diffX + diffZ * diffZ;

  if (distSq >= r * r) {
    return { x: px, z: pz, collided: false };
  }

  let pushLx = 0;
  let pushLz = 0;

  if (distSq > 1e-8) {
    const dist = Math.sqrt(distSq);
    const overlap = r - dist;
    pushLx = (diffX / dist) * overlap;
    pushLz = (diffZ / dist) * overlap;
  } else {
    // Center is inside box — push out along shallowest axis
    const penX = obb.hx - Math.abs(lx) + r;
    const penZ = obb.hz - Math.abs(lz) + r;
    if (penX < penZ) {
      pushLx = lx >= 0 ? penX : -penX;
    } else {
      pushLz = lz >= 0 ? penZ : -penZ;
    }
  }

  // Rotate push vector back to world space
  const wx = pushLx * cos + pushLz * sin;
  const wz = -pushLx * sin + pushLz * cos;
  return { x: px + wx, z: pz + wz, collided: true };
}
