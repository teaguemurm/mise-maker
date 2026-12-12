const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;

function resolveDirectorApiUrl() {
  try {
    const param = new URLSearchParams(window.location.search).get('directorApi');
    if (param && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(param.trim())) {
      return param.trim().replace(/\/+$/, '');
    }
  } catch {
    // ignore
  }
  return 'http://127.0.0.1:4174';
}

const DIRECTOR_API = resolveDirectorApiUrl();
const TILE = 32;

const state = {
  move: null,
  weapons: null,
  enemies: null,
  level: null,
  paused: false,
  won: false,
  toast: '',
  toastTimer: 0,
  keys: new Set(),
  justPressed: new Set(),
  player: null,
  knight: null,
  bolts: [],
  slashFx: 0,
};

const imgs = {};
const sfx = {};

function loadImg(name, src) {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => { imgs[name] = im; resolve(); };
    im.onerror = () => resolve();
    im.src = src;
  });
}

function playSfx(name) {
  const a = sfx[name];
  if (!a) return;
  try {
    const c = a.cloneNode();
    c.volume = 0.4;
    c.play().catch(() => {});
  } catch {}
}

function showToast(msg) {
  state.toast = msg;
  state.toastTimer = 2.4;
}

async function loadData(resetWorld = true) {
  const [move, weapons, enemies, level] = await Promise.all([
    fetch('/data/movement.json', { cache: 'no-store' }).then((r) => r.json()),
    fetch('/data/combat/weapons.json', { cache: 'no-store' }).then((r) => r.json()),
    fetch('/data/combat/enemies.json', { cache: 'no-store' }).then((r) => r.json()),
    fetch('/data/levels/stage_01.json', { cache: 'no-store' }).then((r) => r.json()),
  ]);
  state.move = move;
  state.weapons = weapons;
  state.enemies = enemies;
  state.level = level;
  if (resetWorld || !state.player) resetEntities();
  showToast('Loaded live data/*.json');
}

function resetEntities() {
  const params = new URLSearchParams(window.location.search);
  const spawn = state.level.entities.find((e) => e.kind === 'spawn') || { col: 2, row: 10 };
  const enemyEnt = state.level.entities.find((e) => e.kind === 'enemy') || { col: 15, row: 10 };
  const eDef = state.enemies.enemies[0];
  state.seed = Number(params.get('seed')) || 42;
  state.won = false;
  state.bolts = [];
  const startX = Number.isFinite(Number(params.get('x'))) && params.has('x') ? Number(params.get('x')) : spawn.col * TILE + 6;
  const startY = Number.isFinite(Number(params.get('y'))) && params.has('y') ? Number(params.get('y')) : spawn.row * TILE;
  const startHp = Number.isFinite(Number(params.get('hp'))) && params.has('hp') ? Number(params.get('hp')) : 100;
  state.player = {
    x: startX,
    y: startY,
    w: 20,
    h: 28,
    vx: 0,
    vy: 0,
    facing: 1,
    grounded: false,
    coyote: 0,
    jumpBuf: 0,
    dashTime: 0,
    dashCd: 0,
    slashCd: 0,
    boltCd: 0,
    hp: startHp,
    maxHp: 100,
    animT: 0,
    invuln: 0,
  };
  state.knight = {
    id: eDef.id,
    x: enemyEnt.col * TILE + 4,
    y: enemyEnt.row * TILE,
    w: 24,
    h: 28,
    dir: -1,
    hp: eDef.max_hp,
    maxHp: eDef.max_hp,
    windup: 0,
    active: 0,
    recovery: 0,
    alive: true,
  };
}

function tileAt(col, row) {
  const grid = state.level?.layers?.[0]?.grid;
  if (!grid || row < 0 || row >= grid.length) return 0;
  if (col < 0 || col >= grid[0].length) return 1;
  return grid[row][col];
}

function isSolid(t) { return t === 1 || t === 2 || t === 3; }

function resolveAxis(ent, dx, dy) {
  ent.x += dx;
  const x0 = Math.floor(ent.x / TILE);
  const x1 = Math.floor((ent.x + ent.w - 0.1) / TILE);
  const y0 = Math.floor(ent.y / TILE);
  const y1 = Math.floor((ent.y + ent.h - 0.1) / TILE);
  for (let r = y0; r <= y1; r++) {
    for (let c = x0; c <= x1; c++) {
      if (isSolid(tileAt(c, r))) {
        if (dx > 0) ent.x = c * TILE - ent.w;
        else if (dx < 0) ent.x = (c + 1) * TILE;
        ent.vx = 0;
      }
    }
  }
  ent.y += dy;
  ent.grounded = false;
  const nx0 = Math.floor(ent.x / TILE);
  const nx1 = Math.floor((ent.x + ent.w - 0.1) / TILE);
  const ny0 = Math.floor(ent.y / TILE);
  const ny1 = Math.floor((ent.y + ent.h - 0.1) / TILE);
  for (let r = ny0; r <= ny1; r++) {
    for (let c = nx0; c <= nx1; c++) {
      if (isSolid(tileAt(c, r))) {
        if (dy > 0) { ent.y = r * TILE - ent.h; ent.grounded = true; }
        else if (dy < 0) { ent.y = (r + 1) * TILE; }
        ent.vy = 0;
      }
    }
  }
}

async function sendCapture(pausedOnCapture = false) {
  if (pausedOnCapture) state.paused = true;
  draw();
  const pngBase64 = canvas.toDataURL('image/png');
  const p = state.player;
  const k = state.knight;
  const meta = {
    captured_at: new Date().toISOString(),
    source: 'hotkey',
    paused_on_capture: pausedOnCapture,
    level_id: state.level?.id || 'stage_01',
    room_id: 'main_courtyard',
    camera: { x: canvas.width / 2, y: canvas.height / 2, zoom: 1.0 },
    viewport: { width: canvas.width, height: canvas.height },
    player: p ? {
      x: Math.round(p.x + p.w / 2),
      y: Math.round(p.y + p.h / 2),
      elevation: 0,
      hp: p.hp,
      max_hp: p.maxHp,
      stamina: 100,
      weapon: 'ember_blade',
      state: p.dashTime > 0 ? 'dash' : !p.grounded ? 'jump' : state.slashFx > 0 ? 'slash' : 'run',
    } : undefined,
    entities: k && k.alive ? [{ id: k.id, kind: 'enemy', x: Math.round(k.x + k.w / 2), y: Math.round(k.y + k.h / 2), hp: k.hp }] : [],
    repro: {
      seed: state.seed || 42,
      url_params: p
        ? {
            seed: String(state.seed || 42),
            x: String(Math.round(p.x)),
            y: String(Math.round(p.y)),
            hp: String(Math.round(p.hp)),
          }
        : undefined,
      state: {
        level_id: state.level?.id || 'stage_01',
        player: p ? { x: Math.round(p.x), y: Math.round(p.y), vx: Math.round(p.vx), vy: Math.round(p.vy), hp: p.hp, grounded: p.grounded } : null,
        knight: k ? { x: Math.round(k.x), y: Math.round(k.y), hp: k.hp, alive: k.alive } : null,
      },
    },
  };
  try {
    const resp = await fetch(`${DIRECTOR_API}/api/captures/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pngBase64, namePrefix: 'cinder_hop', meta }),
    });
    if (resp.ok) {
      const json = await resp.json();
      showToast(`Captured ${json.rel} → Director Console`);
    } else {
      showToast(`Capture failed (${resp.status})`);
    }
  } catch {
    showToast('Director Console offline on :4174');
  }
}

function update(dt) {
  if (state.toastTimer > 0) state.toastTimer = Math.max(0, state.toastTimer - dt);
  if (state.paused || state.won || !state.player || !state.move) return;

  const m = state.move;
  const p = state.player;
  const k = state.knight;
  const weapon = state.weapons.weapons[0];
  const slashDef = weapon.attacks[0];
  const boltDef = weapon.attacks[2];

  p.animT += dt;
  p.invuln = Math.max(0, p.invuln - dt);
  p.dashCd = Math.max(0, p.dashCd - dt);
  p.slashCd = Math.max(0, p.slashCd - dt);
  p.boltCd = Math.max(0, p.boltCd - dt);
  state.slashFx = Math.max(0, state.slashFx - dt);

  const left = state.keys.has('ArrowLeft') || state.keys.has('KeyA');
  const right = state.keys.has('ArrowRight') || state.keys.has('KeyD');
  const inputX = (right ? 1 : 0) - (left ? 1 : 0);
  if (inputX !== 0) p.facing = inputX;

  if (state.justPressed.has('Space') || state.justPressed.has('ArrowUp') || state.justPressed.has('KeyW')) {
    p.jumpBuf = (m.jump_buffer_ms || 120) / 1000;
  } else {
    p.jumpBuf = Math.max(0, p.jumpBuf - dt);
  }

  if ((state.justPressed.has('ShiftLeft') || state.justPressed.has('ShiftRight') || state.justPressed.has('KeyK')) && p.dashCd <= 0) {
    p.dashTime = (m.dash_duration_ms || 140) / 1000;
    p.dashCd = (m.dash_cooldown_ms || 520) / 1000;
    p.vx = p.facing * (m.dash_speed || 580);
    p.vy = 0;
    playSfx('jump');
  }

  if (p.dashTime > 0) {
    p.dashTime -= dt;
  } else {
    const accel = (p.grounded ? m.accel : m.accel * (m.air_control || 0.78));
    if (inputX !== 0) {
      p.vx += inputX * accel * dt;
      p.vx = Math.max(-m.move_speed, Math.min(m.move_speed, p.vx));
    } else {
      const dec = (p.grounded ? m.decel : m.decel * 0.4) * dt;
      if (Math.abs(p.vx) <= dec) p.vx = 0;
      else p.vx -= Math.sign(p.vx) * dec;
    }
    const grav = p.vy > 0 ? m.gravity * (m.fall_gravity_multiplier || 1.45) : m.gravity;
    p.vy = Math.min(820, p.vy + grav * dt);
  }

  p.coyote = p.grounded ? (m.coyote_ms || 110) / 1000 : Math.max(0, p.coyote - dt);
  if (p.jumpBuf > 0 && p.coyote > 0) {
    p.vy = -(m.jump_velocity || 520);
    p.grounded = false;
    p.coyote = 0;
    p.jumpBuf = 0;
    playSfx('jump');
  }

  resolveAxis(p, p.vx * dt, p.vy * dt);

  // Check spikes
  const footTile = tileAt(Math.floor((p.x + p.w / 2) / TILE), Math.floor((p.y + p.h - 2) / TILE));
  if (footTile === 4 && p.invuln <= 0) {
    p.hp = Math.max(0, p.hp - 20);
    p.invuln = 0.8;
    p.vy = -340;
    playSfx('hit');
    if (p.hp <= 0) resetEntities();
  }

  // Melee slash
  if ((state.justPressed.has('KeyJ') || state.justPressed.has('KeyZ')) && p.slashCd <= 0) {
    p.slashCd = (slashDef.windup_frames + slashDef.active_frames + slashDef.recovery_frames) / 60;
    state.slashFx = 0.16;
    playSfx('slash');
    if (k && k.alive) {
      const reach = slashDef.reach_px || 48;
      const dist = Math.hypot((k.x + k.w / 2) - (p.x + p.w / 2), (k.y + k.h / 2) - (p.y + p.h / 2));
      if (dist <= reach && Math.sign((k.x - p.x) || p.facing) === p.facing) {
        k.hp -= slashDef.damage;
        playSfx('hit');
        if (k.hp <= 0) k.alive = false;
      }
    }
  }

  // Ranged Spark Bolt
  if ((state.justPressed.has('KeyL') || state.justPressed.has('KeyX')) && p.boltCd <= 0) {
    p.boltCd = (boltDef.cooldown_frames || 36) / 60;
    state.bolts.push({
      x: p.x + (p.facing > 0 ? p.w : 0),
      y: p.y + 10,
      vx: p.facing * (boltDef.projectile_speed || 560),
      dmg: boltDef.damage || 14,
      ttl: 1.2,
    });
    playSfx('jump');
  }

  for (const b of state.bolts) {
    b.x += b.vx * dt;
    b.ttl -= dt;
    if (k && k.alive && b.x > k.x && b.x < k.x + k.w && b.y > k.y && b.y < k.y + k.h) {
      k.hp -= b.dmg;
      b.ttl = 0;
      playSfx('hit');
      if (k.hp <= 0) k.alive = false;
    }
  }
  state.bolts = state.bolts.filter((b) => b.ttl > 0 && b.x > 0 && b.x < canvas.width);

  // Knight patrol + telegraph
  if (k && k.alive) {
    const eDef = state.enemies.enemies[0];
    const dist = Math.abs((k.x + k.w / 2) - (p.x + p.w / 2));
    if (k.windup > 0) {
      k.windup -= dt;
      if (k.windup <= 0) k.active = eDef.active_frames / 60;
    } else if (k.active > 0) {
      k.active -= dt;
      if (dist < eDef.attack_range && Math.abs(k.y - p.y) < 36 && p.invuln <= 0) {
        p.hp = Math.max(0, p.hp - eDef.damage);
        p.invuln = 0.8;
        playSfx('hit');
        if (p.hp <= 0) resetEntities();
      }
      if (k.active <= 0) k.recovery = eDef.recovery_frames / 60;
    } else if (k.recovery > 0) {
      k.recovery -= dt;
    } else if (dist < eDef.attack_range) {
      k.windup = eDef.windup_frames / 60;
    } else {
      k.x += k.dir * (eDef.move_speed * 0.65) * dt;
      if (k.x < 12 * TILE + 6) k.dir = 1;
      if (k.x > 19 * TILE) k.dir = -1;
    }
  }

  // Goal shrine check
  const goal = state.level.entities.find((e) => e.kind === 'goal');
  if (goal) {
    const gx = goal.col * TILE + 16;
    const gy = goal.row * TILE + 16;
    if (Math.hypot(p.x + p.w / 2 - gx, p.y + p.h / 2 - gy) < 28) {
      state.won = true;
      showToast('Stage Clear! Press Reset to replay.');
    }
  }

  state.justPressed.clear();
}

function draw() {
  const g = ctx.createLinearGradient(0, 0, 0, canvas.height);
  g.addColorStop(0, '#121726');
  g.addColorStop(1, '#202940');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (!state.level) return;
  const grid = state.level.layers[0].grid;
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < grid[r].length; c++) {
      const t = grid[r][c];
      if (!t) continue;
      const im = t === 1 ? imgs.grass : t === 2 ? imgs.stone : t === 3 ? imgs.platform : imgs.spikes;
      if (im) ctx.drawImage(im, c * TILE, r * TILE, TILE, TILE);
    }
  }

  const goal = state.level.entities.find((e) => e.kind === 'goal');
  if (goal && imgs.shrine) {
    ctx.drawImage(imgs.shrine, goal.col * TILE, goal.row * TILE, TILE, TILE);
  }

  // Knight
  const k = state.knight;
  if (k && k.alive && imgs.knight) {
    const frame = k.active > 0 ? 3 : k.windup > 0 ? 2 : Math.floor(performance.now() / 220) % 2;
    ctx.drawImage(imgs.knight, frame * 24, 0, 24, 24, k.x - 6, k.y - 8, 36, 36);
    if (k.windup > 0) {
      ctx.strokeStyle = '#f0883e';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(k.x + k.w / 2, k.y - 6, 7, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = '#141925';
    ctx.fillRect(k.x - 2, k.y - 12, 28, 4);
    ctx.fillStyle = '#f85149';
    ctx.fillRect(k.x - 2, k.y - 12, Math.max(0, (k.hp / k.maxHp) * 28), 4);
  }

  // Player
  const p = state.player;
  if (p && imgs.hero) {
    const frame = state.slashFx > 0 ? 3 : !p.grounded ? 2 : Math.abs(p.vx) > 20 ? Math.floor(p.animT * 10) % 2 : 0;
    ctx.save();
    ctx.translate(p.x + p.w / 2, p.y - 8);
    ctx.scale(p.facing, 1);
    ctx.globalAlpha = p.invuln > 0 ? 0.55 : 1;
    ctx.drawImage(imgs.hero, frame * 24, 0, 24, 24, -18, 0, 36, 36);
    ctx.restore();
  }

  // Bolts
  ctx.fillStyle = '#58d1eb';
  for (const b of state.bolts) {
    ctx.beginPath();
    ctx.arc(b.x, b.y, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  // HUD
  ctx.fillStyle = 'rgba(12, 16, 26, 0.82)';
  ctx.fillRect(12, 12, 230, 32);
  ctx.strokeStyle = '#33415c';
  ctx.strokeRect(12, 12, 230, 32);
  ctx.fillStyle = '#e6edf3';
  ctx.font = '12px ui-monospace, monospace';
  ctx.fillText(`HP ${p ? p.hp : 0}/${p ? p.maxHp : 100} · STAGE 01`, 22, 32);

  if (state.paused) {
    ctx.fillStyle = 'rgba(10, 14, 22, 0.55)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#f0883e';
    ctx.font = 'bold 20px ui-sans-serif, sans-serif';
    ctx.fillText('PAUSED (Press F10 or Space to resume)', 185, 210);
  }
  if (state.won) {
    ctx.fillStyle = 'rgba(10, 14, 22, 0.65)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#3fb950';
    ctx.font = 'bold 24px ui-sans-serif, sans-serif';
    ctx.fillText('CINDER SHRINE REACHED!', 230, 210);
  }
  if (state.toastTimer > 0) {
    ctx.fillStyle = 'rgba(14, 20, 32, 0.92)';
    ctx.fillRect(canvas.width - 300, 12, 288, 28);
    ctx.strokeStyle = '#58d1eb';
    ctx.strokeRect(canvas.width - 300, 12, 288, 28);
    ctx.fillStyle = '#58d1eb';
    ctx.font = '11.5px ui-monospace, monospace';
    ctx.fillText(state.toast, canvas.width - 290, 30);
  }
}

window.addEventListener('keydown', (e) => {
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.code === 'Backslash') { void sendCapture(false); return; }
  if (e.code === 'F10') { e.preventDefault(); if (state.paused) state.paused = false; else void sendCapture(true); return; }
  if (e.code === 'KeyR') { void loadData(false); return; }
  if (state.paused && e.code === 'Space') { state.paused = false; return; }
  if (!state.keys.has(e.code)) state.justPressed.add(e.code);
  state.keys.add(e.code);
});
window.addEventListener('keyup', (e) => state.keys.delete(e.code));
document.getElementById('btn-reload').onclick = () => void loadData(false);
document.getElementById('btn-capture').onclick = () => void sendCapture(false);
document.getElementById('btn-reset').onclick = () => resetEntities();

async function boot() {
  await Promise.all([
    loadImg('hero', '/assets/sprites/hero_sheet.png'),
    loadImg('knight', '/assets/sprites/knight_sheet.png'),
    loadImg('grass', '/assets/textures/grass_tile.png'),
    loadImg('stone', '/assets/textures/stone_tile.png'),
    loadImg('platform', '/assets/textures/platform_tile.png'),
    loadImg('spikes', '/assets/textures/spikes.png'),
    loadImg('shrine', '/assets/textures/cinder_shrine.png'),
  ]);
  sfx.jump = new Audio('/assets/audio/jump.ogg');
  sfx.slash = new Audio('/assets/audio/slash.ogg');
  sfx.hit = new Audio('/assets/audio/hit.ogg');
  await loadData(true);
  const perfStart = performance.now();
  let perfBatch = [];
  let lastPerfFlush = perfStart;
  let last = performance.now();
  const loop = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const t0 = performance.now();
    update(dt);
    const t1 = performance.now();
    draw();
    const t2 = performance.now();
    if (!state.paused) {
      const mem = performance.memory ? Math.round((performance.memory.usedJSHeapSize / (1024 * 1024)) * 10) / 10 : undefined;
      const zone = state.player && state.player.x > 420 ? 'shrine_bridge' : 'courtyard';
      perfBatch.push({
        t_ms: Math.round((t2 - perfStart) * 10) / 10,
        frame_ms: Math.round((t2 - t0) * 1000) / 1000,
        phases: {
          update_physics: Math.round((t1 - t0) * 1000) / 1000,
          render_canvas: Math.round((t2 - t1) * 1000) / 1000,
        },
        entities: (state.player ? 1 : 0) + (state.knight ? 1 : 0) + state.bolts.length,
        draw_calls: 18 + state.bolts.length * 2 + (state.slashFx > 0 ? 3 : 0),
        room_id: zone,
        scene: 'stage_01',
        ...(mem !== undefined ? { mem_mb: mem } : {}),
      });
      if (t2 - lastPerfFlush >= 450 && perfBatch.length > 0) {
        const frames = perfBatch;
        perfBatch = [];
        lastPerfFlush = t2;
        void fetch(`${DIRECTOR_API}/api/perf/ingest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ engine: 'canvas2d', scene: 'stage_01', target_fps: 60, frames }),
        }).catch(() => {});
      }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

function connectDirectorLiveSync() {
  if (typeof EventSource === 'undefined') return;
  try {
    const es = new EventSource(`${DIRECTOR_API}/api/scene/events`);
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'data_saved') {
          void loadData(false);
          return;
        }
        if (msg.type === 'transform' && state.level && (!msg.file || msg.file.includes('stage_01'))) {
          const ent = (state.level.entities || []).find((e) => e.id === msg.entityId);
          if (ent) {
            if (typeof msg.col === 'number') ent.col = msg.col;
            if (typeof msg.row === 'number') ent.row = msg.row;
            if (msg.props && typeof msg.props === 'object') Object.assign(ent, msg.props);
            if (ent.kind === 'spawn' && state.player) {
              state.player.x = ent.col * TILE + 6;
              state.player.y = ent.row * TILE;
              state.player.vx = 0;
              state.player.vy = 0;
            } else if (ent.kind === 'enemy' && state.knight) {
              state.knight.x = ent.col * TILE + 4;
              state.knight.y = ent.row * TILE;
            }
            showToast(`Live sync: ${ent.label || ent.id} → (${ent.col}, ${ent.row})`);
          }
        }
      } catch {
        // ignore malformed event
      }
    };
  } catch {
    // offline
  }
}

connectDirectorLiveSync();
void boot();
