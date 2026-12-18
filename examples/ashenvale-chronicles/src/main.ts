import Phaser from 'phaser';
import { attachMiseBridge } from './miseBridge';

interface SceneObjectData {
  id: string;
  label: string;
  kind: string;
  position: [number, number];
  size?: [number, number];
  color?: string;
  dialogue?: string;
  startNode?: string;
  targetScene?: string;
  spawn?: [number, number];
  itemId?: string;
  enemyId?: string;
}

interface SceneData {
  id: string;
  name: string;
  dimension: '2d';
  bounds: { width: number; height: number };
  biome: string;
  camera?: { position: [number, number]; width: number; height: number; zoom: number };
  objects: SceneObjectData[];
}

interface DialogueChoice {
  text: string;
  next: string;
  requiresFlags?: string[];
  setFlags?: string[];
}

interface DialogueNode {
  id: string;
  speaker: string;
  portrait?: string;
  text: string;
  choices?: DialogueChoice[];
  end?: boolean;
}

interface DialogueDoc {
  id: string;
  title: string;
  start: string;
  nodes: DialogueNode[];
}

interface QuestDef {
  id: string;
  title: string;
  giver: string;
  category: string;
  required_flag: string;
  completion_flag: string;
  reward_item_id: string;
  reward_gold: number;
  reward_xp: number;
  summary: string;
}

interface HeroDef {
  id: string;
  name: string;
  role: string;
  level: number;
  max_hp: number;
  max_mp: number;
  hp?: number;
  mp?: number;
  atk: number;
  def: number;
  spd: number;
  portrait: string;
  starting_skill_id: string;
  secondary_skill_id: string;
  defending?: boolean;
}

interface EnemyDef {
  id: string;
  name: string;
  tier: string;
  element: string;
  hp: number;
  atk: number;
  def: number;
  spd: number;
  xp_reward: number;
  gold_reward: number;
  drop_item_id: string;
  sprite_frame: number;
}

interface SkillDef {
  id: string;
  name: string;
  element: string;
  mp_cost: number;
  power: number;
  accuracy: number;
  cooldown: number;
  target: 'enemy' | 'ally' | 'self';
  icon: string;
  sfx: string;
}

interface ItemDef {
  id: string;
  name: string;
  category: string;
  rarity: string;
  price: number;
  value: number;
  icon: string;
  description: string;
}

interface BalanceDef {
  movement: { walk_speed_px: number; sprint_multiplier: number; camera_lerp: number };
  combat: { crit_multiplier: number; defend_damage_scale: number; flee_base_chance: number; battle_turn_delay_ms: number };
  economy: { starting_gold: number; inn_rest_cost: number };
}

interface GameDataBundle {
  scenes: Record<string, SceneData>;
  dialogues: Record<string, DialogueDoc>;
  quests: QuestDef[];
  party: HeroDef[];
  enemies: EnemyDef[];
  skills: SkillDef[];
  items: ItemDef[];
  balance: BalanceDef;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(`${url}?t=${Date.now()}`);
  if (!res.ok) throw new Error(`Failed loading ${url}: ${res.status}`);
  return (await res.json()) as T;
}

async function loadAllData(): Promise<GameDataBundle> {
  const [town, meadow, crypt, dTown, dInn, dWarden, quests, party, enemies, skills, items, balance] = await Promise.all([
    fetchJson<SceneData>('/data/scenes/ashenvale_town.json'),
    fetchJson<SceneData>('/data/scenes/sunlit_meadow.json'),
    fetchJson<SceneData>('/data/scenes/sunken_crypt.json'),
    fetchJson<DialogueDoc>('/data/dialogue/town_square.json'),
    fetchJson<DialogueDoc>('/data/dialogue/innkeeper_rumors.json'),
    fetchJson<DialogueDoc>('/data/dialogue/crypt_warden.json'),
    fetchJson<{ quests: QuestDef[] }>('/data/quests/quests.json'),
    fetchJson<{ party: HeroDef[] }>('/data/combat/party.json'),
    fetchJson<{ enemies: EnemyDef[] }>('/data/combat/enemies.json'),
    fetchJson<{ skills: SkillDef[] }>('/data/combat/skills.json'),
    fetchJson<{ items: ItemDef[] }>('/data/items/items.json'),
    fetchJson<BalanceDef>('/data/tuning/jrpg_balance.json'),
  ]);
  return {
    scenes: { ashenvale_town: town, sunlit_meadow: meadow, sunken_crypt: crypt },
    dialogues: { town_square: dTown, innkeeper_rumors: dInn, crypt_warden: dWarden },
    quests: quests.quests,
    party: party.party.map((h) => ({ ...h, hp: h.max_hp, mp: h.max_mp })),
    enemies: enemies.enemies,
    skills: skills.skills,
    items: items.items,
    balance,
  };
}

function playSfx(rel: string) {
  try {
    const a = new Audio(`/assets/${rel}`);
    a.volume = 0.45;
    void a.play().catch(() => {});
  } catch {}
}

class AshenvaleState {
  bundle!: GameDataBundle;
  currentSceneId = 'ashenvale_town';
  flags = new Set<string>();
  collectedIds = new Set<string>();
  defeatedEntities = new Set<string>();
  gold = 120;
  xp = 0;
  inventory: Record<string, number> = { healing_potion: 3, mana_ether: 2 };
  activeDialogue: { docId: string; nodeId: string; onClose?: () => void } | null = null;
  activeBattle: {
    entityId: string;
    enemy: EnemyDef;
    enemyHp: number;
    enemyMaxHp: number;
    turnIdx: number;
    log: string[];
    busy: boolean;
    menu: 'root' | 'skills' | 'items';
  } | null = null;
  questLogOpen = false;
  musicEnabled = false;
  enemyHitFlashUntil = 0;
  toastText = '';
  toastUntil = 0;

  notify(msg: string) {
    this.toastText = msg;
    this.toastUntil = Date.now() + 3200;
  }
}

const state = new AshenvaleState();

class WorldScene extends Phaser.Scene {
  player!: Phaser.GameObjects.Sprite;
  playerPos = { x: 640, y: 520 };
  keys!: Record<string, Phaser.Input.Keyboard.Key>;
  cursors!: Phaser.Types.Input.Keyboard.CursorKeys;
  rendered = new Map<string, Phaser.GameObjects.Container>();
  promptText!: Phaser.GameObjects.Text;
  nearestObj: SceneObjectData | null = null;
  lastFps = 60;
  lastDelta = 16.6;
  worldLayer!: Phaser.GameObjects.Container;
  floorTile!: Phaser.GameObjects.TileSprite;

  constructor() {
    super('WorldScene');
  }

  preload() {
    this.load.spritesheet('hero_sheet', '/assets/sprites/hero_sheet.png', { frameWidth: 24, frameHeight: 24 });
    this.load.spritesheet('enemies_sheet', '/assets/sprites/enemies_sheet.png', { frameWidth: 24, frameHeight: 24 });
    this.load.image('town_cobble', '/assets/tiles/town_cobble.png');
    this.load.image('meadow_grass', '/assets/tiles/meadow_grass.png');
    this.load.image('crypt_stone', '/assets/tiles/crypt_stone.png');
    this.load.image('fountain_water', '/assets/tiles/fountain_water.png');
  }

  create() {
    this.anims.create({
      key: 'hero_idle',
      frames: this.anims.generateFrameNumbers('hero_sheet', { frames: [0, 1] }),
      frameRate: 3,
      repeat: -1,
    });
    this.anims.create({
      key: 'hero_walk',
      frames: this.anims.generateFrameNumbers('hero_sheet', { frames: [0, 1] }),
      frameRate: 8,
      repeat: -1,
    });

    this.cursors = this.input.keyboard!.createCursorKeys();
    this.keys = this.input.keyboard!.addKeys('W,A,S,D,E,SPACE,Q,SHIFT') as Record<string, Phaser.Input.Keyboard.Key>;

    this.keys.E.on('down', () => this.tryInteract());
    this.keys.SPACE.on('down', () => this.tryInteract());
    this.keys.Q.on('down', () => {
      if (!state.activeBattle && !state.activeDialogue) {
        state.questLogOpen = !state.questLogOpen;
        renderHud();
      }
    });

    this.buildCurrentScene();
  }

  buildCurrentScene(customSpawn?: [number, number]) {
    const sceneData = state.bundle.scenes[state.currentSceneId];
    this.children.removeAll(true);
    this.rendered.clear();

    const w = sceneData.bounds.width;
    const h = sceneData.bounds.height;
    this.floorTile = this.add.tileSprite(w / 2, h / 2, w, h, sceneData.biome || 'town_cobble').setDepth(0);

    // Subtle border wall frame
    const g = this.add.graphics().setDepth(1);
    g.lineStyle(6, 0x0f172a, 0.9);
    g.strokeRect(4, 4, w - 8, h - 8);

    this.worldLayer = this.add.container(0, 0).setDepth(2);

    let spawn: [number, number] = customSpawn || [w / 2, h / 2];
    for (const obj of sceneData.objects) {
      if (obj.kind === 'player') {
        if (!customSpawn) spawn = [obj.position[0], obj.position[1]];
        continue;
      }
      if (state.collectedIds.has(`${sceneData.id}:${obj.id}`)) continue;
      if (state.defeatedEntities.has(`${sceneData.id}:${obj.id}`)) continue;
      this.spawnSceneObject(obj);
    }

    this.playerPos = { x: spawn[0], y: spawn[1] };
    this.player = this.add.sprite(spawn[0], spawn[1], 'hero_sheet', 0).setScale(2).setDepth(10);
    this.player.play('hero_idle');

    this.promptText = this.add
      .text(spawn[0], spawn[1] - 36, '', {
        fontFamily: 'system-ui, sans-serif',
        fontSize: '12px',
        color: '#fef08a',
        backgroundColor: '#0f172ad8',
        padding: { x: 8, y: 4 },
      })
      .setOrigin(0.5)
      .setDepth(20)
      .setVisible(false);

    this.cameras.main.setBounds(0, 0, w, h);
    this.cameras.main.startFollow(this.player, true, state.bundle.balance.movement.camera_lerp, state.bundle.balance.movement.camera_lerp);
    renderHud();
    miseBridgeRef?.pushState();
  }

  spawnSceneObject(obj: SceneObjectData) {
    const [x, y] = obj.position;
    const [sw, sh] = obj.size || [32, 32];
    const colorNum = parseInt((obj.color || '#94a3b8').replace('#', ''), 16);
    const cont = this.add.container(x, y);

    if (obj.kind === 'enemy' || obj.kind === 'boss') {
      const def = state.bundle.enemies.find((e) => e.id === obj.enemyId);
      const scale = obj.kind === 'boss' ? 2.6 : 1.85;
      const spr = this.add.sprite(0, 0, 'enemies_sheet', def?.sprite_frame ?? 0).setScale(scale);
      cont.add(spr);
    } else if (obj.id === 'town_fountain') {
      const basin = this.add.rectangle(0, 0, sw, sh, 0x64748b).setStrokeStyle(3, 0xcbd5e1);
      const water = this.add.tileSprite(0, 0, sw - 14, sh - 14, 'fountain_water');
      cont.add([basin, water]);
    } else if (obj.kind === 'npc') {
      const halo = this.add.circle(0, 10, 14, colorNum, 0.32);
      const body = this.add.circle(0, 0, 12, colorNum).setStrokeStyle(2, 0xf8fafc);
      cont.add([halo, body]);
    } else if (obj.kind === 'light') {
      const glow = this.add.circle(0, 0, 26, colorNum, 0.22);
      const core = this.add.circle(0, 0, 7, colorNum);
      cont.add([glow, core]);
    } else if (obj.kind === 'portal') {
      const gate = this.add.rectangle(0, 0, sw, sh, colorNum, 0.28).setStrokeStyle(2, colorNum);
      cont.add(gate);
    } else {
      const box = this.add.rectangle(0, 0, sw, sh, colorNum, obj.kind === 'building' ? 0.92 : 0.88).setStrokeStyle(2, 0x0f172a);
      cont.add(box);
      if (obj.kind === 'building') {
        const roof = this.add.rectangle(0, -sh * 0.35, sw + 8, sh * 0.34, 0x1e293b, 0.85);
        cont.add(roof);
      }
    }

    // @mise-decor: show floating nameplates on interactive entities; buildings use centered roof plaques
    if (obj.kind === 'building') {
      const plaque = this.add
        .text(0, 4, obj.label, {
          fontFamily: 'system-ui, sans-serif',
          fontSize: '12px',
          fontStyle: 'bold',
          color: '#fef3c7',
          backgroundColor: '#0f172ad9',
          padding: { x: 7, y: 3 },
        })
        .setOrigin(0.5);
      cont.add(plaque);
    } else if (obj.kind !== 'light' && obj.kind !== 'prop') {
      const label = this.add
        .text(0, -sh / 2 - 12, obj.label, {
          fontFamily: 'system-ui, sans-serif',
          fontSize: '11px',
          color: '#f8fafc',
          backgroundColor: '#0f172ad9',
          padding: { x: 5, y: 2 },
        })
        .setOrigin(0.5);
      cont.add(label);
    }

    this.worldLayer.add(cont);
    this.rendered.set(obj.id, cont);
  }

  update(_time: number, delta: number) {
    this.lastDelta = delta;
    this.lastFps = Math.min(120, Math.round(1000 / Math.max(1, delta)));

    if (state.activeDialogue || state.activeBattle || state.questLogOpen) {
      this.promptText.setVisible(false);
      return;
    }

    const sceneData = state.bundle.scenes[state.currentSceneId];
    const dt = delta / 1000;
    const baseSpeed = state.bundle.balance.movement.walk_speed_px || 190;
    const speed = this.keys.SHIFT.isDown ? baseSpeed * state.bundle.balance.movement.sprint_multiplier : baseSpeed;

    let vx = 0;
    let vy = 0;
    if (this.cursors.left.isDown || this.keys.A.isDown) vx -= 1;
    if (this.cursors.right.isDown || this.keys.D.isDown) vx += 1;
    if (this.cursors.up.isDown || this.keys.W.isDown) vy -= 1;
    if (this.cursors.down.isDown || this.keys.S.isDown) vy += 1;

    if (vx !== 0 || vy !== 0) {
      const len = Math.hypot(vx, vy);
      this.playerPos.x = Phaser.Math.Clamp(this.playerPos.x + (vx / len) * speed * dt, 24, sceneData.bounds.width - 24);
      this.playerPos.y = Phaser.Math.Clamp(this.playerPos.y + (vy / len) * speed * dt, 24, sceneData.bounds.height - 24);
      this.player.setPosition(this.playerPos.x, this.playerPos.y);
      if (this.player.anims.currentAnim?.key !== 'hero_walk') this.player.play('hero_walk');
    } else if (this.player.anims.currentAnim?.key !== 'hero_idle') {
      this.player.play('hero_idle');
    }

    // Find closest interactive object
    let best: SceneObjectData | null = null;
    let bestDist = 72;
    for (const obj of sceneData.objects) {
      if (obj.kind === 'player' || obj.kind === 'prop' || obj.kind === 'building' || obj.kind === 'light') continue;
      if (state.collectedIds.has(`${sceneData.id}:${obj.id}`)) continue;
      if (state.defeatedEntities.has(`${sceneData.id}:${obj.id}`)) continue;
      const d = Phaser.Math.Distance.Between(this.playerPos.x, this.playerPos.y, obj.position[0], obj.position[1]);
      if (d < bestDist) {
        bestDist = d;
        best = obj;
      }
      // Auto-trigger portal if stepping right on it
      if (obj.kind === 'portal' && d < 42 && obj.targetScene) {
        state.currentSceneId = obj.targetScene;
        this.buildCurrentScene(obj.spawn);
        return;
      }
      // Auto-trigger enemy battle on close contact
      if (obj.kind === 'enemy' && d < 32 && obj.enemyId) {
        this.startBattle(obj);
        return;
      }
    }

    this.nearestObj = best;
    if (best) {
      const verb = best.kind === 'npc' ? 'Talk to' : best.kind === 'enemy' || best.kind === 'boss' ? 'Engage' : best.kind === 'portal' ? 'Enter' : 'Inspect';
      this.promptText.setText(`[E] ${verb} ${best.label}`).setPosition(this.playerPos.x, this.playerPos.y - 38).setVisible(true);
    } else {
      this.promptText.setVisible(false);
    }
  }

  tryInteract() {
    if (state.activeDialogue || state.activeBattle || state.questLogOpen) return;
    const obj = this.nearestObj;
    if (!obj) return;

    if (obj.kind === 'portal' && obj.targetScene) {
      state.currentSceneId = obj.targetScene;
      this.buildCurrentScene(obj.spawn);
      return;
    }

    if (obj.kind === 'npc' && obj.dialogue) {
      openDialogue(obj.dialogue, obj.startNode);
      return;
    }

    if (obj.kind === 'boss' && obj.dialogue && obj.enemyId) {
      openDialogue(obj.dialogue, obj.startNode, () => {
        if (state.flags.has('warden_battle_started')) this.startBattle(obj);
      });
      return;
    }

    if (obj.kind === 'enemy' && obj.enemyId) {
      this.startBattle(obj);
      return;
    }

    if (obj.kind === 'interactable' && obj.id === 'quest_board') {
      state.questLogOpen = true;
      renderHud();
      return;
    }

    if ((obj.kind === 'pickup' || obj.kind === 'chest') && obj.itemId) {
      state.collectedIds.add(`${state.currentSceneId}:${obj.id}`);
      state.inventory[obj.itemId] = (state.inventory[obj.itemId] || 0) + 1;
      if (obj.itemId === 'moonleaf_herb') state.flags.add('has_moonleaf');
      if (obj.itemId === 'raw_iron_ore') state.flags.add('has_iron_ore');
      playSfx('audio/quest_complete.wav');
      const item = state.bundle.items.find((i) => i.id === obj.itemId);
      state.notify(`Collected ${item?.name || obj.itemId}!`);
      this.rendered.get(obj.id)?.destroy();
      this.rendered.delete(obj.id);
      renderHud();
    }
  }

  startBattle(obj: SceneObjectData) {
    const def = state.bundle.enemies.find((e) => e.id === obj.enemyId);
    if (!def) return;
    const weakened = obj.kind === 'boss' && state.flags.has('warden_weakened');
    const hp = weakened ? Math.round(def.hp * 0.75) : def.hp;
    playSfx('audio/battle_pulse_loop.wav');
    state.activeBattle = {
      entityId: `${state.currentSceneId}:${obj.id}`,
      enemy: def,
      enemyHp: hp,
      enemyMaxHp: hp,
      turnIdx: 0,
      log: [`A wild ${def.name} (${def.tier}) blocks your path!`],
      busy: false,
      menu: 'root',
    };
    renderHud();
  }

  applyLiveTransform(entityId: string, pos: [number, number, number]) {
    const sceneData = state.bundle.scenes[state.currentSceneId];
    const obj = sceneData.objects.find((o) => o.id === entityId);
    if (obj) {
      obj.position = [pos[0], pos[1]];
      const cont = this.rendered.get(entityId);
      if (cont) cont.setPosition(pos[0], pos[1]);
    }
  }
}

let worldSceneRef: WorldScene | null = null;
let miseBridgeRef: { pushState: () => void } | null = null;

function openDialogue(docId: string, startNode?: string, onClose?: () => void) {
  const doc = state.bundle.dialogues[docId];
  if (!doc) return;
  state.activeDialogue = { docId, nodeId: startNode || doc.start, onClose };
  renderHud();
}

function chooseDialogueOption(choice: DialogueChoice) {
  if (!state.activeDialogue) return;
  for (const f of choice.setFlags || []) {
    state.flags.add(f);
    if (f === 'party_rested') {
      for (const h of state.bundle.party) {
        h.hp = h.max_hp;
        h.mp = h.max_mp;
      }
      playSfx('audio/heal_chime.wav');
      state.notify('Party HP & MP fully restored!');
    }
    if (f === 'quest_herbs_done') {
      state.gold += 60;
      state.inventory.healing_potion = (state.inventory.healing_potion || 0) + 2;
      playSfx('audio/quest_complete.wav');
      state.notify('Quest Completed: Moonleaf Remedy (+60g, +2 Potions)');
    }
    if (f === 'smith_blade_forged') {
      state.bundle.party[0].atk += 12;
      playSfx('audio/quest_complete.wav');
      state.notify("Forged Iron Blade equipped! Aria ATK +12");
    }
  }
  const doc = state.bundle.dialogues[state.activeDialogue.docId];
  const nextNode = doc?.nodes.find((n) => n.id === choice.next);
  if (!nextNode) {
    state.notify(`Missing dialogue target node: ${choice.next}`);
    const cb = state.activeDialogue.onClose;
    state.activeDialogue = null;
    cb?.();
  } else {
    state.activeDialogue.nodeId = nextNode.id;
  }
  renderHud();
}

function closeDialogue() {
  const cb = state.activeDialogue?.onClose;
  state.activeDialogue = null;
  renderHud();
  cb?.();
}

function runEnemyTurn() {
  const b = state.activeBattle;
  if (!b) return;
  const alive = state.bundle.party.filter((h) => (h.hp ?? 0) > 0);
  if (!alive.length) return;
  const target = alive[Math.floor(Math.random() * alive.length)];
  const raw = Math.max(4, b.enemy.atk - Math.floor(target.def * 0.55) + Math.floor(Math.random() * 5));
  const dmg = target.defending ? Math.max(2, Math.round(raw * state.bundle.balance.combat.defend_damage_scale)) : raw;
  target.hp = Math.max(0, (target.hp ?? 0) - dmg);
  target.defending = false;
  playSfx('audio/sword_slash.wav');
  b.log.unshift(`${b.enemy.name} strikes ${target.name} for ${dmg} DMG!`);
  b.turnIdx = 0;
  b.busy = false;
  b.menu = 'root';
  if (state.bundle.party.every((h) => (h.hp ?? 0) <= 0)) {
    for (const h of state.bundle.party) {
      h.hp = Math.round(h.max_hp * 0.5);
      h.mp = Math.round(h.max_mp * 0.5);
    }
    state.activeBattle = null;
    state.currentSceneId = 'ashenvale_town';
    state.notify('Party retreated to Ashenvale Town!');
    worldSceneRef?.buildCurrentScene();
  }
  renderHud();
}

function advanceBattleTurn() {
  const b = state.activeBattle;
  if (!b) return;
  if (b.enemyHp <= 0) {
    playSfx('audio/quest_complete.wav');
    state.gold += b.enemy.gold_reward;
    state.xp += b.enemy.xp_reward;
    state.defeatedEntities.add(b.entityId);
    const shortId = b.entityId.split(':')[1];
    worldSceneRef?.rendered.get(shortId)?.destroy();
    worldSceneRef?.rendered.delete(shortId);
    const wasBoss = b.enemy.id === 'crypt_warden';
    state.notify(`Victory! +${b.enemy.xp_reward} XP, +${b.enemy.gold_reward}g`);
    state.activeBattle = null;
    renderHud();
    if (wasBoss) openDialogue('crypt_warden', 'warden_victory');
    return;
  }

  let next = b.turnIdx + 1;
  while (next < state.bundle.party.length && (state.bundle.party[next].hp ?? 0) <= 0) next++;
  if (next < state.bundle.party.length) {
    b.turnIdx = next;
    b.menu = 'root';
    renderHud();
  } else {
    b.busy = true;
    renderHud();
    window.setTimeout(runEnemyTurn, state.bundle.balance.combat.battle_turn_delay_ms || 380);
  }
}

function heroAttack() {
  const b = state.activeBattle;
  if (!b || b.busy) return;
  const hero = state.bundle.party[b.turnIdx];
  hero.defending = false;
  const crit = Math.random() < 0.18;
  const base = Math.max(6, hero.atk - Math.floor(b.enemy.def * 0.4) + Math.floor(Math.random() * 5));
  const dmg = crit ? Math.round(base * state.bundle.balance.combat.crit_multiplier) : base;
  b.enemyHp = Math.max(0, b.enemyHp - dmg);
  state.enemyHitFlashUntil = Date.now() + 260;
  playSfx('audio/sword_slash.wav');
  b.log.unshift(`${hero.name} attacks for ${dmg} DMG${crit ? ' (CRIT!)' : ''}!`);
  advanceBattleTurn();
}

function heroUseSkill(skill: SkillDef) {
  const b = state.activeBattle;
  if (!b || b.busy) return;
  const hero = state.bundle.party[b.turnIdx];
  if ((hero.mp ?? 0) < skill.mp_cost) {
    b.log.unshift(`Not enough MP for ${skill.name}!`);
    renderHud();
    return;
  }
  hero.mp = (hero.mp ?? 0) - skill.mp_cost;
  hero.defending = false;
  playSfx(skill.sfx || 'audio/fire_bolt.wav');
  if (skill.target === 'ally') {
    const hurt = [...state.bundle.party].sort((a, c) => (a.hp ?? 0) / a.max_hp - (c.hp ?? 0) / c.max_hp)[0];
    hurt.hp = Math.min(hurt.max_hp, (hurt.hp ?? 0) + skill.power);
    b.log.unshift(`${hero.name} casts ${skill.name} — ${hurt.name} heals +${skill.power} HP!`);
  } else if (skill.target === 'self') {
    hero.defending = true;
    b.log.unshift(`${hero.name} enters ${skill.name}!`);
  } else {
    const dmg = Math.max(10, Math.round(skill.power + hero.atk * 0.45 - b.enemy.def * 0.35));
    b.enemyHp = Math.max(0, b.enemyHp - dmg);
    state.enemyHitFlashUntil = Date.now() + 260;
    b.log.unshift(`${hero.name} casts ${skill.name} (${skill.element}) for ${dmg} DMG!`);
  }
  advanceBattleTurn();
}

function heroUseItem(itemId: string) {
  const b = state.activeBattle;
  if (!b || b.busy) return;
  if ((state.inventory[itemId] || 0) <= 0) return;
  const item = state.bundle.items.find((i) => i.id === itemId);
  if (!item) return;
  const hero = state.bundle.party[b.turnIdx];
  state.inventory[itemId] -= 1;
  playSfx('audio/heal_chime.wav');
  if (itemId === 'mana_ether') {
    hero.mp = Math.min(hero.max_mp, (hero.mp ?? 0) + item.value);
    b.log.unshift(`${hero.name} drinks ${item.name} (+${item.value} MP)!`);
  } else {
    hero.hp = Math.min(hero.max_hp, (hero.hp ?? 0) + item.value);
    b.log.unshift(`${hero.name} uses ${item.name} (+${item.value} HP)!`);
  }
  advanceBattleTurn();
}

function heroDefend() {
  const b = state.activeBattle;
  if (!b || b.busy) return;
  const hero = state.bundle.party[b.turnIdx];
  hero.defending = true;
  b.log.unshift(`${hero.name} braces in Guard Stance.`);
  advanceBattleTurn();
}

function heroFlee() {
  const b = state.activeBattle;
  if (!b || b.busy) return;
  state.activeBattle = null;
  state.notify('Fled safely from battle.');
  renderHud();
}

let bgmAudio: HTMLAudioElement | null = null;
let bgmTrack = '';

function syncBgm() {
  const desired = state.activeBattle ? '/assets/audio/battle_pulse_loop.wav' : '/assets/audio/town_theme_loop.wav';
  if (!state.musicEnabled) {
    if (bgmAudio) {
      bgmAudio.pause();
    }
    return;
  }
  if (!bgmAudio || bgmTrack !== desired) {
    if (bgmAudio) bgmAudio.pause();
    bgmAudio = new Audio(desired);
    bgmAudio.loop = true;
    bgmAudio.volume = 0.22;
    bgmTrack = desired;
  }
  void bgmAudio.play().catch(() => {});
}

// ── DOM HUD & Modals (Dialogue, Quest Log, Turn-Based Battle) ────────────────
const hudRoot = document.createElement('div');
hudRoot.id = 'jrpg-hud';
hudRoot.style.cssText = 'position:fixed;inset:0;pointer-events:none;font-family:system-ui,-apple-system,sans-serif;z-index:20;';
document.body.appendChild(hudRoot);

function renderHud() {
  if (!state.bundle) return;
  syncBgm();
  const scene = state.bundle.scenes[state.currentSceneId];
  const activeQuests = state.bundle.quests.filter((q) => state.flags.has(q.required_flag) || state.flags.has(q.completion_flag));

  const partyStrip = state.bundle.party
    .map(
      (h) => `
      <div style="display:flex;align-items:center;gap:6px;background:rgba(15,23,42,0.88);border:1px solid #334155;border-radius:8px;padding:4px 8px;">
        <img src="/assets/${h.portrait}" style="width:26px;height:26px;border-radius:4px;image-rendering:pixelated;" />
        <div style="font-size:11px;line-height:1.25;">
          <div style="font-weight:700;color:#f8fafc;">${h.name}</div>
          <div style="color:#4ade80;">HP ${h.hp}/${h.max_hp} · <span style="color:#60a5fa;">MP ${h.mp}/${h.max_mp}</span></div>
        </div>
      </div>`
    )
    .join('');

  let overlayHtml = '';

  // Dialogue modal
  if (state.activeDialogue) {
    const doc = state.bundle.dialogues[state.activeDialogue.docId];
    const node = doc?.nodes.find((n) => n.id === state.activeDialogue!.nodeId);
    if (node) {
      const validChoices = (node.choices || []).filter((c) => !c.requiresFlags || c.requiresFlags.every((f) => state.flags.has(f)));
      overlayHtml = `
      <div style="pointer-events:auto;position:fixed;left:50%;bottom:78px;transform:translateX(-50%);width:min(720px,92vw);background:rgba(15,23,42,0.96);border:2px solid #eab308;border-radius:12px;padding:16px;box-shadow:0 20px 50px rgba(0,0,0,0.65);">
        <div style="display:flex;gap:14px;align-items:flex-start;">
          ${node.portrait ? `<img src="/assets/${node.portrait}" style="width:64px;height:64px;border-radius:8px;border:1px solid #475569;image-rendering:pixelated;flex-shrink:0;" />` : ''}
          <div style="flex:1;">
            <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#fbbf24;font-weight:700;">${node.speaker}</div>
            <p style="margin:6px 0 12px;font-size:14px;line-height:1.5;color:#f8fafc;">${node.text}</p>
            <div style="display:flex;flex-direction:column;gap:6px;">
              ${
                validChoices.length > 0
                  ? validChoices
                      .map(
                        (c, i) =>
                          `<button data-choice="${i}" style="text-align:left;padding:8px 12px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#f8fafc;cursor:pointer;font-size:13px;">▸ ${c.text}</button>`
                      )
                      .join('')
                  : `<button data-close-dialogue="1" style="align-self:flex-end;padding:8px 16px;border-radius:6px;border:1px solid #eab308;background:#ca8a04;color:#0f172a;font-weight:700;cursor:pointer;">Continue</button>`
              }
            </div>
          </div>
        </div>
      </div>`;
    }
  }

  // Quest Log modal
  if (state.questLogOpen) {
    overlayHtml = `
    <div style="pointer-events:auto;position:fixed;inset:0;background:rgba(2,6,23,0.72);display:flex;align-items:center;justify-content:center;">
      <div style="width:min(640px,90vw);max-height:78vh;overflow:auto;background:#0f172a;border:2px solid #38bdf8;border-radius:12px;padding:18px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <h2 style="margin:0;font-size:18px;color:#38bdf8;">Ashenvale Quest Log</h2>
          <button data-close-quests="1" style="padding:5px 12px;border-radius:6px;background:#1e293b;border:1px solid #475569;color:#f8fafc;cursor:pointer;">Close (Q)</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${state.bundle.quests
            .map((q) => {
              const done = state.flags.has(q.completion_flag);
              const active = state.flags.has(q.required_flag);
              const badge = done ? '✓ Completed' : active ? '● Active' : '○ Available';
              const color = done ? '#4ade80' : active ? '#fbbf24' : '#94a3b8';
              return `
              <div style="padding:12px;border-radius:8px;background:#1e293b;border:1px solid #334155;">
                <div style="display:flex;justify-content:space-between;">
                  <strong style="font-size:14px;color:#f8fafc;">${q.title}</strong>
                  <span style="font-size:12px;font-weight:700;color:${color};">${badge}</span>
                </div>
                <div style="font-size:12px;color:#cbd5e1;margin:4px 0;">${q.summary}</div>
                <div style="font-size:11px;color:#94a3b8;">Giver: ${q.giver} · Reward: ${q.reward_gold}g, ${q.reward_xp} XP, ${q.reward_item_id}</div>
              </div>`;
            })
            .join('')}
        </div>
      </div>
    </div>`;
  }

  // Turn-based JRPG Battle overlay
  if (state.activeBattle) {
    const b = state.activeBattle;
    const hero = state.bundle.party[b.turnIdx];
    const hpPct = Math.max(0, Math.round((b.enemyHp / b.enemyMaxHp) * 100));
    const heroSkills = state.bundle.skills.filter(
      (s) => s.id === hero.starting_skill_id || s.id === hero.secondary_skill_id
    );
    const consumables = state.bundle.items.filter((i) => i.category === 'consumable' && (state.inventory[i.id] || 0) > 0);

    overlayHtml = `
    <div style="pointer-events:auto;position:fixed;inset:0;background:radial-gradient(circle at 50% 30%, rgba(30,41,59,0.92), rgba(2,6,23,0.96));display:flex;flex-direction:column;justify-content:space-between;padding:24px;">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div style="font-size:13px;font-weight:700;color:#f59e0b;letter-spacing:0.08em;text-transform:uppercase;">Turn-Based Battle · ${b.enemy.tier}</div>
        <div style="font-size:12px;color:#94a3b8;">Press \\ to capture battle frame</div>
      </div>

      <div style="display:flex;flex-direction:column;align-items:center;gap:12px;">
        <div style="width:156px;padding:14px 12px;border-radius:16px;background:rgba(15,23,42,0.86);border:2px solid ${Date.now() < state.enemyHitFlashUntil ? '#fef08a' : '#ef4444'};box-shadow:${Date.now() < state.enemyHitFlashUntil ? '0 0 28px rgba(254,240,138,0.45)' : '0 12px 30px rgba(0,0,0,0.45)'};display:flex;flex-direction:column;align-items:center;gap:8px;transition:border-color 0.15s;">
          <div style="width:96px;height:96px;background-image:url('/assets/sprites/enemies_sheet.png');background-repeat:no-repeat;background-size:384px 96px;background-position:-${(b.enemy.sprite_frame || 0) * 96}px 0;image-rendering:pixelated;"></div>
          <div style="text-align:center;">
            <div style="font-size:14px;font-weight:800;color:#fca5a5;">${b.enemy.name}</div>
            <div style="font-size:11px;color:#94a3b8;margin-top:2px;">${b.enemy.element.toUpperCase()} · ATK ${b.enemy.atk} · DEF ${b.enemy.def}</div>
          </div>
        </div>
        <div style="width:280px;background:#1e293b;border-radius:999px;height:14px;overflow:hidden;border:1px solid #475569;">
          <div style="width:${hpPct}%;height:100%;background:linear-gradient(90deg,#ef4444,#f97316);transition:width 0.2s;"></div>
        </div>
        <div style="font-size:13px;font-weight:700;color:#f8fafc;">HP ${b.enemyHp} / ${b.enemyMaxHp}</div>
        <div style="width:min(560px,90vw);background:rgba(15,23,42,0.85);border:1px solid #334155;border-radius:8px;padding:10px 14px;font-size:12px;color:#e2e8f0;min-height:46px;">
          ${b.log.slice(0, 3).map((l) => `<div>• ${l}</div>`).join('')}
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1.2fr 1fr;gap:16px;max-width:860px;width:100%;margin:0 auto;">
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${state.bundle.party
            .map(
              (h, idx) => `
              <div style="display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:8px;background:${idx === b.turnIdx ? '#1e3a5f' : '#0f172a'};border:2px solid ${idx === b.turnIdx ? '#38bdf8' : '#334155'};">
                <img src="/assets/${h.portrait}" style="width:36px;height:36px;border-radius:6px;image-rendering:pixelated;" />
                <div style="flex:1;">
                  <div style="font-size:13px;font-weight:700;color:#f8fafc;">${h.name} <span style="font-size:11px;color:#94a3b8;">(${h.role})</span></div>
                  <div style="font-size:12px;color:#4ade80;">HP ${h.hp}/${h.max_hp} · <span style="color:#60a5fa;">MP ${h.mp}/${h.max_mp}</span></div>
                </div>
              </div>`
            )
            .join('')}
        </div>

        <div style="background:#0f172a;border:2px solid #475569;border-radius:10px;padding:14px;display:flex;flex-direction:column;gap:8px;">
          <div style="font-size:12px;font-weight:700;color:#38bdf8;">${b.busy ? 'Enemy Turn…' : `${hero.name}'s Command`}</div>
          ${
            b.menu === 'root'
              ? `
                <button data-battle="attack" style="padding:9px;border-radius:6px;background:#dc2626;color:#fff;font-weight:700;border:none;cursor:pointer;">⚔ Attack</button>
                <button data-battle="skills" style="padding:9px;border-radius:6px;background:#2563eb;color:#fff;font-weight:700;border:none;cursor:pointer;">✦ Skills</button>
                <button data-battle="items" style="padding:9px;border-radius:6px;background:#059669;color:#fff;font-weight:700;border:none;cursor:pointer;">⚗ Items</button>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                  <button data-battle="defend" style="padding:8px;border-radius:6px;background:#334155;color:#f8fafc;border:1px solid #475569;cursor:pointer;">🛡 Defend</button>
                  <button data-battle="flee" style="padding:8px;border-radius:6px;background:#1e293b;color:#cbd5e1;border:1px solid #475569;cursor:pointer;">↩ Flee</button>
                </div>`
              : b.menu === 'skills'
                ? `
                  ${heroSkills
                    .map(
                      (s) =>
                        `<button data-skill="${s.id}" style="padding:8px 10px;border-radius:6px;background:#1e293b;color:#f8fafc;border:1px solid #38bdf8;text-align:left;cursor:pointer;">${s.name} (${s.mp_cost} MP · PWR ${s.power})</button>`
                    )
                    .join('')}
                  <button data-battle="back" style="padding:7px;border-radius:6px;background:#334155;color:#f8fafc;border:none;cursor:pointer;">← Back</button>`
                : `
                  ${
                    consumables.length
                      ? consumables
                          .map(
                            (it) =>
                              `<button data-item="${it.id}" style="padding:8px 10px;border-radius:6px;background:#1e293b;color:#f8fafc;border:1px solid #34d399;text-align:left;cursor:pointer;">${it.name} ×${state.inventory[it.id]}</button>`
                          )
                          .join('')
                      : '<div style="font-size:12px;color:#94a3b8;">No battle consumables left.</div>'
                  }
                  <button data-battle="back" style="padding:7px;border-radius:6px;background:#334155;color:#f8fafc;border:none;cursor:pointer;">← Back</button>`
          }
        </div>
      </div>
    </div>`;
  }

  const toastHtml =
    state.toastText && Date.now() < state.toastUntil
      ? `<div style="position:fixed;top:64px;left:50%;transform:translateX(-50%);background:rgba(15,23,42,0.95);border:1px solid #fbbf24;color:#fef08a;padding:6px 14px;border-radius:999px;font-size:12px;font-weight:600;">${state.toastText}</div>`
      : '';

  hudRoot.innerHTML = `
    <div style="pointer-events:auto;position:fixed;top:10px;left:12px;right:12px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
      <div style="display:flex;align-items:center;gap:8px;background:rgba(15,23,42,0.9);border:1px solid #334155;border-radius:10px;padding:6px 12px;">
        <strong style="font-size:13px;color:#fbbf24;">${scene.name}</strong>
        <span style="font-size:11px;color:#94a3b8;">· ${state.gold}g · ${state.xp} XP · ${activeQuests.length}/${state.bundle.quests.length} Quests</span>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <button data-warp="ashenvale_town" style="padding:5px 9px;font-size:11px;border-radius:6px;background:${state.currentSceneId === 'ashenvale_town' ? '#0284c7' : '#1e293b'};color:#f8fafc;border:1px solid #475569;cursor:pointer;">Town</button>
        <button data-warp="sunlit_meadow" style="padding:5px 9px;font-size:11px;border-radius:6px;background:${state.currentSceneId === 'sunlit_meadow' ? '#15803d' : '#1e293b'};color:#f8fafc;border:1px solid #475569;cursor:pointer;">Meadow</button>
        <button data-warp="sunken_crypt" style="padding:5px 9px;font-size:11px;border-radius:6px;background:${state.currentSceneId === 'sunken_crypt' ? '#6d28d9' : '#1e293b'};color:#f8fafc;border:1px solid #475569;cursor:pointer;">Crypt</button>
        <button data-open-quests="1" style="padding:5px 10px;font-size:11px;border-radius:6px;background:#1e293b;color:#38bdf8;border:1px solid #38bdf8;cursor:pointer;">Quests (Q)</button>
        <button data-toggle-music="1" style="padding:5px 9px;font-size:11px;border-radius:6px;background:${state.musicEnabled ? '#0f766e' : '#1e293b'};color:#f8fafc;border:1px solid #475569;cursor:pointer;">${state.musicEnabled ? '🔊 Music' : '🔇 Music'}</button>
      </div>
    </div>
    <div style="position:fixed;bottom:10px;left:12px;display:flex;gap:8px;flex-wrap:wrap;">${partyStrip}</div>
    <div style="position:fixed;bottom:12px;right:12px;background:rgba(15,23,42,0.85);border:1px solid #334155;border-radius:8px;padding:5px 10px;font-size:11px;color:#cbd5e1;">
      WASD Move · E Talk/Interact · Q Quests · \\ Capture
    </div>
    ${toastHtml}
    ${overlayHtml}
  `;

  hudRoot.querySelectorAll('[data-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.activeDialogue) return;
      const doc = state.bundle.dialogues[state.activeDialogue.docId];
      const node = doc?.nodes.find((n) => n.id === state.activeDialogue!.nodeId);
      const valid = (node?.choices || []).filter((c) => !c.requiresFlags || c.requiresFlags.every((f) => state.flags.has(f)));
      const c = valid[Number((btn as HTMLElement).dataset.choice)];
      if (c) chooseDialogueOption(c);
    });
  });
  hudRoot.querySelector('[data-close-dialogue]')?.addEventListener('click', closeDialogue);
  hudRoot.querySelector('[data-close-quests]')?.addEventListener('click', () => {
    state.questLogOpen = false;
    renderHud();
  });
  hudRoot.querySelector('[data-open-quests]')?.addEventListener('click', () => {
    state.questLogOpen = !state.questLogOpen;
    renderHud();
  });
  hudRoot.querySelector('[data-toggle-music]')?.addEventListener('click', () => {
    state.musicEnabled = !state.musicEnabled;
    renderHud();
  });
  hudRoot.querySelectorAll('[data-warp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = (btn as HTMLElement).dataset.warp;
      if (target && state.bundle.scenes[target] && !state.activeBattle) {
        state.activeDialogue = null;
        state.questLogOpen = false;
        state.currentSceneId = target;
        worldSceneRef?.buildCurrentScene();
      }
    });
  });
  hudRoot.querySelectorAll('[data-battle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = (btn as HTMLElement).dataset.battle;
      if (!state.activeBattle) return;
      if (act === 'attack') heroAttack();
      else if (act === 'skills') {
        state.activeBattle.menu = 'skills';
        renderHud();
      } else if (act === 'items') {
        state.activeBattle.menu = 'items';
        renderHud();
      } else if (act === 'back') {
        state.activeBattle.menu = 'root';
        renderHud();
      } else if (act === 'defend') heroDefend();
      else if (act === 'flee') heroFlee();
    });
  });
  hudRoot.querySelectorAll('[data-skill]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = (btn as HTMLElement).dataset.skill;
      const skill = state.bundle.skills.find((s) => s.id === sid);
      if (skill) heroUseSkill(skill);
    });
  });
  hudRoot.querySelectorAll('[data-item]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const iid = (btn as HTMLElement).dataset.item;
      if (iid) heroUseItem(iid);
    });
  });
}

async function boot() {
  state.bundle = await loadAllData();
  state.gold = state.bundle.balance.economy.starting_gold;

  const game = new Phaser.Game({
    type: Phaser.CANVAS,
    parent: 'app',
    width: window.innerWidth,
    height: window.innerHeight,
    backgroundColor: '#0f172a',
    pixelArt: true,
    scale: { mode: Phaser.Scale.RESIZE, autoCenter: Phaser.Scale.CENTER_BOTH },
    scene: [WorldScene],
  });

  window.setTimeout(() => {
    worldSceneRef = game.scene.getScene('WorldScene') as WorldScene;
  }, 100);

  miseBridgeRef = attachMiseBridge({
    project: 'ashenvale-chronicles',
    engine: 'phaser',
    canvas: game.canvas,
    capturePng: () =>
      new Promise<string>((resolve) => {
        if (game.renderer && typeof game.renderer.snapshot === 'function') {
          game.renderer.snapshot((img) => resolve(img instanceof HTMLImageElement ? img.src : ''));
        } else {
          const canvas = game.canvas;
          resolve(canvas ? canvas.toDataURL('image/png') : '');
        }
      }),
    getMeta: () => {
      const sc = worldSceneRef;
      const cam = sc?.cameras?.main;
      const cx = cam ? Math.round(cam.scrollX + cam.width / 2) : state.bundle.scenes[state.currentSceneId].camera?.position[0] ?? 640;
      const cy = cam ? Math.round(cam.scrollY + cam.height / 2) : state.bundle.scenes[state.currentSceneId].camera?.position[1] ?? 432;
      return {
        level_id: state.currentSceneId,
        scene: state.currentSceneId,
        mode: state.activeBattle ? 'battle' : state.activeDialogue ? 'dialogue' : 'explore',
        player: sc ? { x: Math.round(sc.playerPos.x), y: Math.round(sc.playerPos.y) } : { x: 640, y: 520 },
        camera: {
          x: cx,
          y: cy,
          width: cam?.width ?? 960,
          height: cam?.height ?? 540,
          zoom: cam?.zoom ?? 1,
        },
        viewport: { width: game.canvas?.width ?? 960, height: game.canvas?.height ?? 540 },
      };
    },
    getLiveState: () => {
      const sc = worldSceneRef;
      const cam = sc?.cameras?.main;
      const cx = cam ? Math.round(cam.scrollX + cam.width / 2) : 640;
      const cy = cam ? Math.round(cam.scrollY + cam.height / 2) : 432;
      return {
        level_id: state.currentSceneId,
        scene: state.currentSceneId,
        capabilities: [],
        player: sc ? { x: Math.round(sc.playerPos.x), y: Math.round(sc.playerPos.y) } : undefined,
        camera: {
          x: cx,
          y: cy,
          width: cam?.width ?? 960,
          height: cam?.height ?? 540,
          zoom: cam?.zoom ?? 1,
        },
      };
    },
    getPerfSample: () => {
      const sc = worldSceneRef;
      const sceneData = state.bundle.scenes[state.currentSceneId];
      const entities = (sceneData?.objects?.length || 0) + 1;
      return {
        fps: sc?.lastFps ?? 60,
        frame_ms: Math.round((sc?.lastDelta ?? 16.6) * 10) / 10,
        draw_calls: entities + 4,
        triangles: entities * 2,
        entities,
        scene: state.currentSceneId,
      };
    },
    onSceneEvent: async (ev) => {
      if (ev.type === 'transform' && ev.entityId && ev.position && worldSceneRef) {
        worldSceneRef.applyLiveTransform(ev.entityId, ev.position);
      } else if (ev.type === 'data_saved') {
        try {
          const fresh = await loadAllData();
          state.bundle.scenes = fresh.scenes;
          state.bundle.dialogues = fresh.dialogues;
          state.bundle.quests = fresh.quests;
          state.bundle.balance = fresh.balance;
          worldSceneRef?.buildCurrentScene([worldSceneRef.playerPos.x, worldSceneRef.playerPos.y]);
        } catch {}
      }
    },
  });
}

void boot();
