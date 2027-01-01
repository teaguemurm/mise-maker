import Phaser from 'phaser';
import { attachMiseBridge, type MiseSceneEvent } from './miseBridge.ts';

interface MovementData {
  move_speed: number;
  accel: number;
  decel: number;
  air_control: number;
  jump_velocity: number;
  gravity: number;
  fall_gravity_multiplier: number;
  coyote_ms: number;
  jump_buffer_ms: number;
  dash_speed: number;
  dash_duration_ms: number;
  dash_cooldown_ms: number;
}

interface StageEntity {
  id: string;
  kind: string;
  label?: string;
  col: number;
  row: number;
}

interface StageData {
  id: string;
  name: string;
  tileSize: number;
  width: number;
  height: number;
  layers: Array<{ name: string; grid: number[][] }>;
  entities: StageEntity[];
}

interface AttackDef {
  id: string;
  kind: 'melee' | 'ranged';
  damage: number;
  reach_px: number;
  windup_frames: number;
  active_frames: number;
  recovery_frames: number;
  projectile_speed?: number;
}

interface WeaponsData {
  weapons: Array<{ id: string; attacks: AttackDef[] }>;
}

const DEFAULT_MOVEMENT: MovementData = {
  move_speed: 245,
  accel: 1900,
  decel: 2300,
  air_control: 0.78,
  jump_velocity: 520,
  gravity: 1480,
  fall_gravity_multiplier: 1.45,
  coyote_ms: 110,
  jump_buffer_ms: 120,
  dash_speed: 580,
  dash_duration_ms: 140,
  dash_cooldown_ms: 520,
};

const toastEl = document.getElementById('toast');
const liveBadgeEl = document.getElementById('live-badge');
let toastTimer: number | null = null;

function showToast(msg: string): void {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2100);
}

class CinderHopScene extends Phaser.Scene {
  private movement: MovementData = { ...DEFAULT_MOVEMENT };
  private stage: StageData | null = null;
  private meleeAttack: AttackDef | null = null;
  private rangedAttack: AttackDef | null = null;

  private tileLayerGroup!: Phaser.GameObjects.Group;
  private hero!: Phaser.GameObjects.Sprite;
  private knight!: Phaser.GameObjects.Sprite;
  private shrine!: Phaser.GameObjects.Image;
  private slashGraphic!: Phaser.GameObjects.Graphics;
  private hudText!: Phaser.GameObjects.Text;

  private px = 80;
  private py = 320;
  private vx = 0;
  private vy = 0;
  private facing = 1;
  private onGround = false;
  private coyoteMs = 0;
  private jumpBufferMs = 0;
  private dashMs = 0;
  private dashCooldownMs = 0;
  private slashFrame = 0;
  private slashTotal = 0;
  private slashActiveStart = 6;
  private slashActiveEnd = 10;
  private heroHp = 100;
  private knightX = 480;
  private knightY = 320;
  private knightBaseX = 480;
  private knightDir = 1;
  private knightHp = 60;
  private shrineX = 672;
  private shrineY = 320;
  private shrineReached = false;
  private paused = false;
  private stepFrames = 0;
  private godMode = false;
  private showGizmos = false;
  private debugGraphic?: Phaser.GameObjects.Graphics;
  private pendingVerifyJump: Record<string, unknown> | null = null;

  private bolts: Array<{ sprite: Phaser.GameObjects.Arc; vx: number; life: number }> = [];
  private keys!: {
    left: Phaser.Input.Keyboard.Key;
    right: Phaser.Input.Keyboard.Key;
    a: Phaser.Input.Keyboard.Key;
    d: Phaser.Input.Keyboard.Key;
    up: Phaser.Input.Keyboard.Key;
    w: Phaser.Input.Keyboard.Key;
    space: Phaser.Input.Keyboard.Key;
    shift: Phaser.Input.Keyboard.Key;
    j: Phaser.Input.Keyboard.Key;
    l: Phaser.Input.Keyboard.Key;
    r: Phaser.Input.Keyboard.Key;
  };
  public onFrameSample?: (ms: number) => void;
  public onAssetError?: (msg: string) => void;

  constructor() {
    super('CinderHopScene');
  }

  preload(): void {
    this.load.on('loaderror', (file: { key?: string; url?: string }) => {
      this.onAssetError?.(`Failed to load asset "${file?.key || 'unknown'}" (${file?.url || ''})`);
    });
    this.load.spritesheet('hero', '/assets/sprites/hero_sheet.png', { frameWidth: 24, frameHeight: 24 });
    this.load.spritesheet('knight', '/assets/sprites/knight_sheet.png', { frameWidth: 24, frameHeight: 24 });
    this.load.image('tile_grass', '/assets/textures/grass_tile.png');
    this.load.image('tile_stone', '/assets/textures/stone_tile.png');
    this.load.image('tile_platform', '/assets/textures/platform_tile.png');
    this.load.image('tile_spikes', '/assets/textures/spikes.png');
    this.load.image('shrine', '/assets/textures/cinder_shrine.png');
    this.load.audio('sfx_jump', '/assets/audio/jump.ogg');
    this.load.audio('sfx_slash', '/assets/audio/slash.ogg');
    this.load.audio('sfx_hit', '/assets/audio/hit.ogg');
  }

  create(): void {
    this.cameras.main.setBackgroundColor('#121724');
    this.tileLayerGroup = this.add.group();

    this.anims.create({
      key: 'hero_idle',
      frames: this.anims.generateFrameNumbers('hero', { frames: [0, 1] }),
      frameRate: 4,
      repeat: -1,
    });
    this.anims.create({
      key: 'hero_run',
      frames: this.anims.generateFrameNumbers('hero', { frames: [0, 1] }),
      frameRate: 10,
      repeat: -1,
    });
    this.anims.create({
      key: 'hero_jump',
      frames: [{ key: 'hero', frame: 2 }],
      frameRate: 6,
      repeat: 0,
    });
    this.anims.create({
      key: 'hero_slash',
      frames: this.anims.generateFrameNumbers('hero', { frames: [0, 3, 1] }),
      frameRate: 14,
      repeat: 0,
    });
    this.anims.create({
      key: 'knight_patrol',
      frames: this.anims.generateFrameNumbers('knight', { frames: [0, 1] }),
      frameRate: 5,
      repeat: -1,
    });

    this.shrine = this.add.image(this.shrineX, this.shrineY, 'shrine').setOrigin(0.5, 1).setScale(1.35);
    this.knight = this.add.sprite(this.knightX, this.knightY, 'knight', 0).setOrigin(0.5, 1).setScale(1.5);
    this.knight.play('knight_patrol');
    this.hero = this.add.sprite(this.px, this.py, 'hero', 0).setOrigin(0.5, 1).setScale(1.5);
    this.hero.play('hero_idle');

    this.slashGraphic = this.add.graphics();
    this.hudText = this.add
      .text(12, 10, 'Cinder Hop (Phaser 3)', {
        fontFamily: 'ui-monospace, monospace',
        fontSize: '12px',
        color: '#c9d1d9',
      })
      .setDepth(20);

    const kb = this.input.keyboard!;
    this.keys = {
      left: kb.addKey(Phaser.Input.Keyboard.KeyCodes.LEFT),
      right: kb.addKey(Phaser.Input.Keyboard.KeyCodes.RIGHT),
      a: kb.addKey(Phaser.Input.Keyboard.KeyCodes.A),
      d: kb.addKey(Phaser.Input.Keyboard.KeyCodes.D),
      up: kb.addKey(Phaser.Input.Keyboard.KeyCodes.UP),
      w: kb.addKey(Phaser.Input.Keyboard.KeyCodes.W),
      space: kb.addKey(Phaser.Input.Keyboard.KeyCodes.SPACE),
      shift: kb.addKey(Phaser.Input.Keyboard.KeyCodes.SHIFT),
      j: kb.addKey(Phaser.Input.Keyboard.KeyCodes.J),
      l: kb.addKey(Phaser.Input.Keyboard.KeyCodes.L),
      r: kb.addKey(Phaser.Input.Keyboard.KeyCodes.R),
    };

    void this.reloadData();
  }

  public async reloadData(): Promise<void> {
    try {
      const [movRes, stageRes, wepRes] = await Promise.all([
        fetch('/data/movement.json', { cache: 'no-store' }),
        fetch('/data/levels/stage_01.json', { cache: 'no-store' }),
        fetch('/data/combat/weapons.json', { cache: 'no-store' }),
      ]);
      if (movRes.ok) this.movement = { ...DEFAULT_MOVEMENT, ...((await movRes.json()) as Partial<MovementData>) };
      if (stageRes.ok) this.stage = (await stageRes.json()) as StageData;
      if (wepRes.ok) {
        const w = (await wepRes.json()) as WeaponsData;
        const attacks = w.weapons?.[0]?.attacks || [];
        this.meleeAttack = attacks.find((a) => a.kind === 'melee') || null;
        this.rangedAttack = attacks.find((a) => a.kind === 'ranged') || null;
      }
      this.rebuildStage();
      showToast('Reloaded data/ JSON');
      if (this.pendingVerifyJump) {
        const queued = this.pendingVerifyJump;
        this.pendingVerifyJump = null;
        this.applyLiveCommand('mise/jump_to', queued);
      }
    } catch {
      showToast('Failed to load stage data');
    }
  }

  public resetRun(): void {
    this.paused = false;
    this.heroHp = 100;
    this.knightHp = 60;
    this.shrineReached = false;
    this.vx = 0;
    this.vy = 0;
    this.applyStageEntities();
    if (!this.debugGraphic) {
      this.debugGraphic = this.add.graphics().setDepth(99);
    }
    this.debugGraphic.clear();
    if (this.showGizmos) {
      this.debugGraphic.lineStyle(1.5, 0xf4c430, 0.9);
      this.debugGraphic.strokeRect(this.px - 10, this.py - 26, 20, 26);
      if (this.knightHp > 0) {
        this.debugGraphic.lineStyle(1.5, 0x4ecdc4, 0.85);
        this.debugGraphic.strokeRect(this.knightX - 11, this.knightY - 26, 22, 26);
        this.debugGraphic.lineBetween(this.knightBaseX - 64, this.knightY - 2, this.knightBaseX + 64, this.knightY - 2);
      }
    }

    this.updateHudText();
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public setPaused(p: boolean): void {
    this.paused = p;
    this.updateHudText();
    showToast(p ? 'Paused (press F10 to resume)' : 'Resumed');
  }

  private respawnPlayer(): void {
    const ts = this.stage?.tileSize || 32;
    const spawn = this.stage?.entities.find((e) => e.kind === 'spawn' || e.id === 'spawn_player');
    this.px = spawn ? (spawn.col + 0.5) * ts : 80;
    this.py = spawn ? (spawn.row + 1) * ts : 320;
    this.vx = 0;
    this.vy = 0;
    this.dashMs = 0;
    this.hero.setPosition(this.px, this.py);
  }

  private updateHudText(): void {
    if (!this.hudText) return;
    const pauseBadge = this.paused ? '  ·  PAUSED (F10)' : '';
    this.hudText.setText(
      `HP ${this.heroHp}/100  ·  Ash Knight ${this.knightHp > 0 ? `${this.knightHp} HP` : 'Defeated'}  ·  ${
        this.shrineReached ? 'Shrine Lit ✓' : 'Reach Cinder Shrine →'
      }${pauseBadge}`
    );
  }

  public applyLiveTransform(ev: MiseSceneEvent): void {
    if (!this.stage || !ev.entityId) return;
    const ts = this.stage.tileSize || 32;
    const ent = this.stage.entities.find((e) => e.id === ev.entityId);
    const col = typeof ev.col === 'number' ? ev.col : ent?.col;
    const row = typeof ev.row === 'number' ? ev.row : ent?.row;
    if (ent && typeof col === 'number' && typeof row === 'number') {
      ent.col = col;
      ent.row = row;
    }
    if (typeof col !== 'number' || typeof row !== 'number') return;
    const wx = (col + 0.5) * ts;
    const wy = (row + 1) * ts;
    if (ev.entityId === 'spawn_player') {
      this.px = wx;
      this.py = wy;
      this.vx = 0;
      this.vy = 0;
    } else if (ev.entityId === 'ash_knight_1') {
      this.knightBaseX = wx;
      this.knightX = wx;
      this.knightY = wy;
    } else if (ev.entityId === 'cinder_shrine') {
      this.shrineX = wx;
      this.shrineY = wy;
      this.shrine.setPosition(wx, wy);
    }
    showToast(`Live sync: ${ev.entityId}`);
  }

  public getSnapshotMeta(): Record<string, unknown> {
    return {
      level_id: this.stage?.id || 'stage_01',
      camera: { x: 384, y: 208, zoom: 1 },
      player: {
        x: Math.round(this.px),
        y: Math.round(this.py),
        elevation: 0,
        hp: this.heroHp,
        max_hp: 100,
        stamina: 100,
        weapon: 'ember_blade',
        state: this.slashFrame > 0 ? 'slash' : this.onGround ? (Math.abs(this.vx) > 10 ? 'run' : 'idle') : 'air',
      },
      entities: [
        { id: 'ash_knight_1', kind: 'enemy', x: Math.round(this.knightX), y: Math.round(this.knightY), hp: this.knightHp },
        { id: 'cinder_shrine', kind: 'goal', x: Math.round(this.shrineX), y: Math.round(this.shrineY) },
      ],
      repro: {
        seed: 42,
        level_id: this.stage?.id || 'stage_01',
        state: {
          player: { x: Math.round(this.px), y: Math.round(this.py), hp: this.heroHp },
          knight: { x: Math.round(this.knightX), y: Math.round(this.knightY), hp: this.knightHp },
          shrine_reached: this.shrineReached,
        },
      },
    };
  }

  private rebuildStage(): void {
    this.tileLayerGroup.clear(true, true);
    if (!this.stage) return;
    const ts = this.stage.tileSize || 32;
    const grid = this.stage.layers[0]?.grid || [];
    for (let r = 0; r < grid.length; r++) {
      for (let c = 0; c < grid[r].length; c++) {
        const v = grid[r][c];
        if (!v) continue;
        const key =
          v === 1 ? 'tile_grass' : v === 2 ? 'tile_stone' : v === 3 ? 'tile_platform' : 'tile_spikes';
        const tile = this.add.image(c * ts, r * ts, key).setOrigin(0, 0).setDisplaySize(ts, ts);
        this.tileLayerGroup.add(tile);
      }
    }
    this.applyStageEntities();
  }

  private applyStageEntities(): void {
    if (!this.stage) return;
    const ts = this.stage.tileSize || 32;
    for (const ent of this.stage.entities) {
      const wx = (ent.col + 0.5) * ts;
      const wy = (ent.row + 1) * ts;
      if (ent.kind === 'spawn' || ent.id === 'spawn_player') {
        this.px = wx;
        this.py = wy;
      } else if (ent.kind === 'enemy' || ent.id === 'ash_knight_1') {
        this.knightBaseX = wx;
        this.knightX = wx;
        this.knightY = wy;
      } else if (ent.kind === 'goal' || ent.id === 'cinder_shrine') {
        this.shrineX = wx;
        this.shrineY = wy;
        this.shrine.setPosition(wx, wy);
      }
    }
  }

  public getLiveState() {
    return {
      engine: 'phaser',
      level_id: this.stage?.id || 'stage_01',
      paused: this.paused,
      show_gizmos: this.showGizmos,
      god_mode: this.godMode,
      capabilities: [
        'pause',
        'step_frame',
        'debug_overlays',
        'god_mode',
        'refill_vitals',
        'respawn_enemies',
        'reload_data',
        'jump_to',
        'teleport_player',
      ],
      checkpoints: [
        { id: 'stage_start', label: 'Stage Start', scene: this.stage?.id || 'stage_01' },
        { id: 'ash_patrol', label: 'Ash Knight Patrol', scene: this.stage?.id || 'stage_01' },
        { id: 'cinder_shrine', label: 'Cinder Shrine Approach', scene: this.stage?.id || 'stage_01' },
      ],
      player: { x: Math.round(this.px), y: Math.round(this.py), hp: this.heroHp, max_hp: 100 },
    };
  }

  public applyLiveCommand(method: string, params: Record<string, unknown>): void {
    if (method === 'mise/set_debug') {
      if (typeof params.paused === 'boolean') this.paused = params.paused;
      if (typeof params.god_mode === 'boolean') this.godMode = params.god_mode;
      if (typeof params.show_gizmos === 'boolean') this.showGizmos = params.show_gizmos;
      showToast(
        this.paused ? 'Paused via Mise Maker' : this.godMode ? 'Invincible mode ON' : this.showGizmos ? 'Debug hitboxes ON' : 'Live debug updated'
      );
      this.updateHudText();
    } else if (method === 'mise/step_frame') {
      this.paused = true;
      this.stepFrames += Math.max(1, Number(params.frames ?? 1) || 1);
      showToast('Stepped +1 frame');
    } else if (method === 'mise/refill_vitals') {
      this.heroHp = 100;
      this.updateHudText();
      showToast('Hero HP refilled (100/100)');
    } else if (method === 'mise/respawn_enemies') {
      this.knightHp = 60;
      this.knightX = this.knightBaseX;
      this.knight?.setVisible(true).setPosition(this.knightX, this.knightY);
      this.updateHudText();
      showToast('Ash Patrol respawned');
    } else if (method === 'mise/reload_data') {
      void this.reloadData();
    } else if (method === 'mise/teleport_player') {
      const pos = Array.isArray(params.position) ? params.position : null;
      const nx = Number(pos?.[0] ?? params.x);
      const ny = Number(pos?.[1] ?? params.y);
      if (Number.isFinite(nx) && Number.isFinite(ny)) {
        this.px = nx;
        this.py = ny;
        this.vx = 0;
        this.vy = 0;
        this.hero?.setPosition(this.px, this.py);
        showToast(`Teleported to (${Math.round(nx)}, ${Math.round(ny)})`);
      }
    } else if (method === 'mise/jump_to') {
      if (!this.stage || !this.hero) {
        this.pendingVerifyJump = params;
        return;
      }
      const cp = typeof params.checkpoint === 'string' ? params.checkpoint : '';
      if (cp === 'stage_start') {
        this.shrineReached = false;
        this.heroHp = 100;
        this.respawnPlayer();
      } else if (cp === 'ash_patrol') {
        this.knightHp = 60;
        this.px = this.knightBaseX - 72;
        this.py = this.knightY;
        this.hero?.setPosition(this.px, this.py);
      } else if (cp === 'cinder_shrine') {
        this.shrineReached = false;
        this.px = this.shrineX - 54;
        this.py = this.shrineY;
        this.hero?.setPosition(this.px, this.py);
      }
      if (Array.isArray(params.position) && params.position.length >= 2) {
        const nx = Number(params.position[0]);
        const ny = Number(params.position[1]);
        if (Number.isFinite(nx) && Number.isFinite(ny)) {
          this.px = nx;
          this.py = ny;
          this.vx = 0;
          this.vy = 0;
          this.hero?.setPosition(this.px, this.py);
        }
      }
      this.paused = false;
      this.updateHudText();
      const label = typeof params.label === 'string' && params.label ? params.label : cp || 'Verify target';
      showToast(`Verify Jump: ${label}`);
    }
  }

  private isSolid(col: number, row: number): number {
    if (!this.stage) return 0;
    const grid = this.stage.layers[0]?.grid;
    if (!grid || row < 0 || row >= grid.length || col < 0 || col >= grid[row].length) return 0;
    return grid[row][col] || 0;
  }

  update(_time: number, deltaMs: number): void {
    this.onFrameSample?.(deltaMs);
    if (Phaser.Input.Keyboard.JustDown(this.keys.r)) {
      void this.reloadData();
    }
    if (this.paused) {
      if (this.stepFrames <= 0) return;
      this.stepFrames -= 1;
    }

    const dt = this.paused ? 1 / 60 : Math.min(0.05, deltaMs / 1000);
    const ts = this.stage?.tileSize || 32;
    const mv = this.movement;

    const leftDown = this.keys.left.isDown || this.keys.a.isDown;
    const rightDown = this.keys.right.isDown || this.keys.d.isDown;
    const dir = (rightDown ? 1 : 0) - (leftDown ? 1 : 0);
    if (dir !== 0) this.facing = dir;

    if (
      Phaser.Input.Keyboard.JustDown(this.keys.space) ||
      Phaser.Input.Keyboard.JustDown(this.keys.w) ||
      Phaser.Input.Keyboard.JustDown(this.keys.up)
    ) {
      this.jumpBufferMs = mv.jump_buffer_ms;
    } else {
      this.jumpBufferMs = Math.max(0, this.jumpBufferMs - deltaMs);
    }

    this.dashCooldownMs = Math.max(0, this.dashCooldownMs - deltaMs);
    if (Phaser.Input.Keyboard.JustDown(this.keys.shift) && this.dashCooldownMs <= 0) {
      this.dashMs = mv.dash_duration_ms;
      this.dashCooldownMs = mv.dash_cooldown_ms;
      this.vx = this.facing * mv.dash_speed;
      this.vy = 0;
    }

    if (this.dashMs > 0) {
      this.dashMs -= deltaMs;
    } else {
      const control = this.onGround ? 1 : mv.air_control;
      if (dir !== 0) {
        const target = dir * mv.move_speed;
        const step = mv.accel * control * dt;
        this.vx = this.vx < target ? Math.min(target, this.vx + step) : Math.max(target, this.vx - step);
      } else {
        const step = mv.decel * control * dt;
        this.vx = Math.abs(this.vx) <= step ? 0 : this.vx - Math.sign(this.vx) * step;
      }

      const grav = this.vy > 0 ? mv.gravity * mv.fall_gravity_multiplier : mv.gravity;
      this.vy = Math.min(920, this.vy + grav * dt);
    }

    if (this.onGround) this.coyoteMs = mv.coyote_ms;
    else this.coyoteMs = Math.max(0, this.coyoteMs - deltaMs);

    if (this.jumpBufferMs > 0 && this.coyoteMs > 0) {
      this.vy = -mv.jump_velocity;
      this.onGround = false;
      this.coyoteMs = 0;
      this.jumpBufferMs = 0;
      if (this.cache.audio.exists('sfx_jump')) this.sound.play('sfx_jump', { volume: 0.35 });
    }

    // Horizontal step + bounds
    this.px = Phaser.Math.Clamp(this.px + this.vx * dt, 16, 752);

    // Vertical step + tile/platform landing
    const prevY = this.py;
    this.py += this.vy * dt;
    this.onGround = false;
    const footCol = Math.floor(this.px / ts);
    const footRow = Math.floor(this.py / ts);
    const tile = this.isSolid(footCol, footRow);
    if (this.vy >= 0 && (tile === 1 || tile === 2 || (tile === 3 && prevY <= footRow * ts + 6))) {
      this.py = footRow * ts;
      this.vy = 0;
      this.onGround = true;
    } else if (tile === 4 && !this.godMode) {
      this.heroHp = Math.max(0, this.heroHp - 20);
      if (this.cache.audio.exists('sfx_hit')) this.sound.play('sfx_hit', { volume: 0.45 });
      if (this.heroHp <= 0) {
        showToast('Defeated by spikes! Resetting run.');
        this.resetRun();
      } else {
        showToast(`Spikes! -20 HP (${this.heroHp}/100)`);
        this.respawnPlayer();
      }
    } else if (this.py > 416) {
      this.respawnPlayer();
    }

    // Melee slash (J)
    if (Phaser.Input.Keyboard.JustDown(this.keys.j) && this.slashFrame <= 0) {
      const atk = this.meleeAttack;
      this.slashActiveStart = atk?.windup_frames ?? 6;
      this.slashActiveEnd = this.slashActiveStart + (atk?.active_frames ?? 4);
      this.slashTotal = this.slashActiveEnd + (atk?.recovery_frames ?? 10);
      this.slashFrame = 1;
      this.hero.play('hero_slash');
      if (this.cache.audio.exists('sfx_slash')) this.sound.play('sfx_slash', { volume: 0.4 });
    }

    // Ranged Spark Bolt (L)
    if (Phaser.Input.Keyboard.JustDown(this.keys.l)) {
      const speed = this.rangedAttack?.projectile_speed ?? 560;
      const bolt = this.add.circle(this.px + this.facing * 16, this.py - 16, 5, 0xf0883e);
      this.bolts.push({ sprite: bolt, vx: this.facing * speed, life: 1.1 });
      if (this.cache.audio.exists('sfx_jump')) this.sound.play('sfx_jump', { volume: 0.25 });
    }

    // Update slash arc
    this.slashGraphic.clear();
    if (this.slashFrame > 0) {
      this.slashFrame += dt * 60;
      if (this.slashFrame >= this.slashActiveStart && this.slashFrame <= this.slashActiveEnd) {
        const reach = this.meleeAttack?.reach_px ?? 48;
        this.slashGraphic.fillStyle(0xf0883e, 0.38);
        this.slashGraphic.fillCircle(this.px + this.facing * (reach * 0.55), this.py - 16, reach * 0.42);
        if (this.knightHp > 0 && Math.abs(this.knightX - (this.px + this.facing * 26)) < reach && Math.abs(this.knightY - this.py) < 36) {
          this.knightHp = Math.max(0, this.knightHp - (this.meleeAttack?.damage ?? 18));
          if (this.cache.audio.exists('sfx_hit')) this.sound.play('sfx_hit', { volume: 0.4 });
          this.slashFrame = this.slashActiveEnd + 1;
        }
      }
      if (this.slashFrame > this.slashTotal) {
        this.slashFrame = 0;
      }
    }

    // Update Spark Bolts
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      b.sprite.x += b.vx * dt;
      b.life -= dt;
      if (this.knightHp > 0 && Phaser.Math.Distance.Between(b.sprite.x, b.sprite.y, this.knightX, this.knightY - 14) < 22) {
        this.knightHp = Math.max(0, this.knightHp - (this.rangedAttack?.damage ?? 14));
        if (this.cache.audio.exists('sfx_hit')) this.sound.play('sfx_hit', { volume: 0.35 });
        b.life = 0;
      }
      if (b.life <= 0) {
        b.sprite.destroy();
        this.bolts.splice(i, 1);
      }
    }

    // Patrol Ash Knight
    if (this.knightHp > 0) {
      this.knightX += this.knightDir * 56 * dt;
      if (Math.abs(this.knightX - this.knightBaseX) > 64) this.knightDir *= -1;
      this.knight.setVisible(true).setPosition(this.knightX, this.knightY).setFlipX(this.knightDir < 0);
    } else {
      this.knight.setVisible(false);
    }

    // Goal Shrine check
    if (!this.shrineReached && Phaser.Math.Distance.Between(this.px, this.py, this.shrineX, this.shrineY) < 30) {
      this.shrineReached = true;
      showToast('Shrine lit! Press Reset or keep testing.');
    }

    // Hero sprite + anim
    this.hero.setPosition(this.px, this.py).setFlipX(this.facing < 0);
    if (this.slashFrame <= 0) {
      const targetAnim = !this.onGround ? 'hero_jump' : Math.abs(this.vx) > 15 ? 'hero_run' : 'hero_idle';
      if (this.hero.anims.currentAnim?.key !== targetAnim) this.hero.play(targetAnim);
    }

    if (!this.debugGraphic) {
      this.debugGraphic = this.add.graphics().setDepth(99);
    }
    this.debugGraphic.clear();
    if (this.showGizmos) {
      this.debugGraphic.lineStyle(1.5, 0xf4c430, 0.9);
      this.debugGraphic.strokeRect(this.px - 10, this.py - 26, 20, 26);
      if (this.knightHp > 0) {
        this.debugGraphic.lineStyle(1.5, 0x4ecdc4, 0.85);
        this.debugGraphic.strokeRect(this.knightX - 11, this.knightY - 26, 22, 26);
        this.debugGraphic.lineBetween(this.knightBaseX - 64, this.knightY - 2, this.knightBaseX + 64, this.knightY - 2);
      }
    }

    this.updateHudText();
  }
}

const scene = new CinderHopScene();
const game = new Phaser.Game({
  type: Phaser.AUTO,
  width: 768,
  height: 416,
  parent: 'game',
  pixelArt: true,
  backgroundColor: '#121724',
  scene: [scene],
});

const bridge = attachMiseBridge({
  game,
  namePrefix: 'cinder_hop',
  getMeta: () => scene.getSnapshotMeta(),
  getLiveState: () => scene.getLiveState(),
  onToast: showToast,
  onLiveBadge: (connected) => {
    if (!liveBadgeEl) return;
    liveBadgeEl.textContent = connected ? '● Live Sync Connected' : '○ Mise Maker Offline';
    liveBadgeEl.style.color = connected ? '#3fb950' : '#8b949e';
  },
  isPaused: () => scene.isPaused(),
  onPauseToggle: (paused) => scene.setPaused(paused),
  onLiveTransform: (ev) => scene.applyLiveTransform(ev),
  onDataSaved: () => void scene.reloadData(),
  onLiveCommand: ({ method, params }) => scene.applyLiveCommand(method, params),
});

scene.onFrameSample = (ms) => bridge.recordFrameMs(ms);
scene.onAssetError = (msg) => bridge.reportError(msg, 'asset');

document.getElementById('btn-reload')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement | null)?.blur();
  void scene.reloadData();
});
document.getElementById('btn-capture')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement | null)?.blur();
  bridge.capture(false);
});
document.getElementById('btn-reset')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement | null)?.blur();
  scene.resetRun();
});
