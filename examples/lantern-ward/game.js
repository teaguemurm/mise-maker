const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;

const dlgEl = document.getElementById('dialogue');
const dlgSpeaker = document.getElementById('dlg-speaker');
const dlgText = document.getElementById('dlg-text');
const dlgChoices = document.getElementById('dlg-choices');
const flagsBar = document.getElementById('flags-bar');

const DIRECTOR_API = 'http://127.0.0.1:4174';

const state = {
  level: null,
  dialogue: null,
  activeNodeId: null,
  flags: {},
  gateOpen: false,
  secretBroken: false,
  collected: new Set(),
  player: { x: 112, y: 240, r: 11 },
  mara: { x: 152, y: 204 },
  guard: { x: 384, y: 240, dir: 1 },
  keys: new Set(),
  toast: '',
  toastUntil: 0,
  ambienceOn: false,
};

const imgs = {};
const sfx = {};

function loadImg(name, src) {
  return new Promise((res) => {
    const im = new Image();
    im.onload = () => { imgs[name] = im; res(); };
    im.onerror = () => res();
    im.src = src;
  });
}

function playSfx(name) {
  const a = sfx[name];
  if (!a) return;
  try {
    const c = a.cloneNode();
    c.volume = 0.45;
    c.play().catch(() => {});
  } catch {}
}

function showToast(msg) {
  state.toast = msg;
  state.toastUntil = performance.now() + 2600;
}

function updateFlagsBar() {
  const active = Object.entries(state.flags).filter(([, v]) => Boolean(v)).map(([k]) => k);
  flagsBar.textContent = `Flags: ${active.length ? active.join(', ') : 'none'}`;
}

function evalCond(cond) {
  if (!cond) return true;
  const neg = cond.startsWith('!');
  const key = neg ? cond.slice(1) : cond;
  const val = Boolean(state.flags[key]);
  return neg ? !val : val;
}

function openDialogue(nodeId) {
  if (!state.dialogue) return;
  const node = state.dialogue.nodes.find((n) => n.id === nodeId);
  if (!node) { closeDialogue(); return; }
  state.activeNodeId = node.id;
  if (node.effects) Object.assign(state.flags, node.effects);
  updateFlagsBar();

  dlgSpeaker.textContent = node.speaker || 'Mara';
  dlgText.textContent = node.text || '';
  dlgChoices.innerHTML = '';

  const choices = (node.choices || []).filter((c) => evalCond(c.condition));
  if (choices.length > 0) {
    for (const ch of choices) {
      const b = document.createElement('button');
      b.textContent = `→ ${ch.text}`;
      b.onclick = () => {
        if (ch.effects) Object.assign(state.flags, ch.effects);
        updateFlagsBar();
        openDialogue(ch.next);
      };
      dlgChoices.appendChild(b);
    }
  } else if (node.next) {
    const b = document.createElement('button');
    b.textContent = 'Continue →';
    b.onclick = () => openDialogue(node.next);
    dlgChoices.appendChild(b);
  } else {
    const b = document.createElement('button');
    b.textContent = 'Close';
    b.onclick = closeDialogue;
    dlgChoices.appendChild(b);
  }
  dlgEl.classList.add('open');
}

function closeDialogue() {
  state.activeNodeId = null;
  dlgEl.classList.remove('open');
}

async function loadData(reset = true) {
  const [level, dialogue] = await Promise.all([
    fetch('/data/levels/sanctuary.json', { cache: 'no-store' }).then((r) => r.json()),
    fetch('/data/dialogue/innkeeper.json', { cache: 'no-store' }).then((r) => r.json()),
  ]);
  state.level = level;
  state.dialogue = dialogue;
  if (reset) resetWorld();
  showToast('Loaded live sanctuary & dialogue JSON');
}

function resetWorld() {
  closeDialogue();
  state.flags = {};
  state.gateOpen = false;
  state.secretBroken = false;
  state.collected = new Set();
  state.player = {
    x: state.level.player_spawn.x,
    y: state.level.player_spawn.y,
    r: state.level.player_radius || 11,
  };
  state.guard = { x: 384, y: 240, dir: 1 };
  updateFlagsBar();
}

function rectBlocks(rect, x, y, r) {
  return x + r > rect.x && x - r < rect.x + rect.width && y + r > rect.y && y - r < rect.y + rect.height;
}

function isBlocked(x, y) {
  const r = state.player.r;
  for (const w of state.level.walls) {
    if (rectBlocks(w, x, y, r)) return true;
  }
  if (!state.gateOpen) {
    for (const g of state.level.gates) {
      if (rectBlocks(g, x, y, r)) return true;
    }
  }
  if (!state.secretBroken) {
    for (const sw of state.level.secret_walls) {
      if (rectBlocks(sw, x, y, r)) return true;
    }
  }
  // Keep inside rooms
  const inRoom = state.level.rooms.some(
    (rm) => x >= rm.x + r && x <= rm.x + rm.width - r && y >= rm.y + r && y <= rm.y + rm.height - r
  );
  return !inRoom;
}

function interact() {
  if (state.activeNodeId) return;
  const p = state.player;
  // Talk to Mara
  if (Math.hypot(p.x - state.mara.x, p.y - state.mara.y) < 46) {
    openDialogue(state.dialogue.start);
    return;
  }
  // Pickups
  for (const pk of state.level.pickups) {
    if (state.collected.has(pk.id)) continue;
    if (Math.hypot(p.x - pk.x, p.y - pk.y) < 38) {
      state.collected.add(pk.id);
      playSfx('pickup');
      if (pk.id === 'warden_signet') {
        state.flags.has_signet = true;
        showToast("Collected Warden's Signet! Show it to Mara.");
      } else {
        state.flags.claimed_relic = true;
        showToast('Spirit Lantern Relic claimed! Sanctuary mystery solved.');
      }
      updateFlagsBar();
      return;
    }
  }
  // Gate lever
  for (const g of state.level.gates) {
    if (!state.gateOpen && Math.hypot(p.x - g.lever_x, p.y - g.lever_y) < 40) {
      if (state.flags.has_cellar_key) {
        state.gateOpen = true;
        playSfx('door');
        showToast('Iron Vault Gate unlocked!');
      } else {
        showToast('Lever locked — show the Signet to Mara for the key.');
      }
      return;
    }
  }
  // Secret wall
  for (const sw of state.level.secret_walls) {
    if (!state.secretBroken && Math.hypot(p.x - (sw.x + sw.width / 2), p.y - (sw.y + sw.height / 2)) < 44) {
      state.secretBroken = true;
      playSfx('door');
      showToast('Loose stone gives way — secret passage opened!');
      return;
    }
  }
}

function update(dt) {
  if (!state.level || state.activeNodeId) return;
  const speed = 155;
  let dx = (state.keys.has('KeyD') || state.keys.has('ArrowRight') ? 1 : 0) - (state.keys.has('KeyA') || state.keys.has('ArrowLeft') ? 1 : 0);
  let dy = (state.keys.has('KeyS') || state.keys.has('ArrowDown') ? 1 : 0) - (state.keys.has('KeyW') || state.keys.has('ArrowUp') ? 1 : 0);
  if (dx && dy) { dx *= 0.707; dy *= 0.707; }

  const nx = state.player.x + dx * speed * dt;
  const ny = state.player.y + dy * speed * dt;
  if (!isBlocked(nx, state.player.y)) state.player.x = nx;
  if (!isBlocked(state.player.x, ny)) state.player.y = ny;

  // Patrol guard
  state.guard.y += state.guard.dir * 52 * dt;
  if (state.guard.y < 145) state.guard.dir = 1;
  if (state.guard.y > 330) state.guard.dir = -1;
  if (!state.flags.alerted_guards && Math.hypot(state.player.x - state.guard.x, state.player.y - state.guard.y) < 34) {
    state.flags.alerted_guards = true;
    updateFlagsBar();
    showToast('Guard spotted you! (alerted_guards = true)');
  }
}

function draw() {
  ctx.fillStyle = '#090c14';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!state.level) return;

  // Rooms
  for (const rm of state.level.rooms) {
    if (imgs.floor) {
      for (let y = rm.y; y < rm.y + rm.height; y += 32) {
        for (let x = rm.x; x < rm.x + rm.width; x += 32) {
          ctx.drawImage(imgs.floor, x, y, 32, 32);
        }
      }
    }
    const [tr, tg, tb] = rm.ambient_tint;
    ctx.fillStyle = `rgba(${Math.round(tr * 36)}, ${Math.round(tg * 36)}, ${Math.round(tb * 48)}, 0.45)`;
    ctx.fillRect(rm.x, rm.y, rm.width, rm.height);
    ctx.fillStyle = 'rgba(230,237,243,0.55)';
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillText(rm.name.toUpperCase(), rm.x + 8, rm.y + 14);
  }

  // Walls
  for (const w of state.level.walls) {
    if (imgs.wall) {
      for (let y = w.y; y < w.y + w.height; y += 16) {
        for (let x = w.x; x < w.x + w.width; x += 16) {
          ctx.drawImage(imgs.wall, x, y, 16, 16);
        }
      }
    }
  }

  // Gates & Levers
  for (const g of state.level.gates) {
    if (!state.gateOpen) {
      ctx.fillStyle = '#d9924c';
      ctx.fillRect(g.x, g.y, g.width, g.height);
      ctx.strokeStyle = '#ffe08a';
      ctx.strokeRect(g.x + 1, g.y + 1, g.width - 2, g.height - 2);
    }
    ctx.fillStyle = state.gateOpen ? '#3fb950' : '#e3b341';
    ctx.beginPath();
    ctx.arc(g.lever_x, g.lever_y, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#e6edf3';
    ctx.font = '9px ui-monospace, monospace';
    ctx.fillText('LEVER', g.lever_x - 14, g.lever_y + 18);
  }

  // Secret wall
  for (const sw of state.level.secret_walls) {
    if (!state.secretBroken) {
      ctx.fillStyle = state.flags.knows_secret_wall ? '#4e6e84' : '#4a5568';
      ctx.fillRect(sw.x, sw.y, sw.width, sw.height);
      if (state.flags.knows_secret_wall) {
        ctx.strokeStyle = '#58d1eb';
        ctx.strokeRect(sw.x, sw.y, sw.width, sw.height);
      }
    }
  }

  // Torch glows
  const t = performance.now() / 1000;
  for (const tr of state.level.torches) {
    const pulse = 1 + Math.sin(t * tr.flicker_hz) * 0.08;
    const rad = tr.radius * 0.65 * pulse;
    const [r, g, b] = tr.color.map((v) => Math.round(v * 255));
    const grd = ctx.createRadialGradient(tr.x, tr.y, 4, tr.x, tr.y, rad);
    grd.addColorStop(0, `rgba(${r},${g},${b},0.34)`);
    grd.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.arc(tr.x, tr.y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // Pickups
  for (const pk of state.level.pickups) {
    if (state.collected.has(pk.id)) continue;
    const im = pk.id === 'warden_signet' ? imgs.signet : imgs.lantern;
    if (im) ctx.drawImage(im, pk.x - 14, pk.y - 14, 28, 28);
  }

  // Mara, Guard, Player
  if (imgs.mara) {
    ctx.drawImage(imgs.mara, state.mara.x - 14, state.mara.y - 14, 28, 28);
    ctx.fillStyle = '#f0b429';
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillText('Mara [E]', state.mara.x - 22, state.mara.y - 18);
  }
  if (imgs.guard) ctx.drawImage(imgs.guard, state.guard.x - 14, state.guard.y - 14, 28, 28);
  if (imgs.explorer) ctx.drawImage(imgs.explorer, state.player.x - 14, state.player.y - 14, 28, 28);

  if (state.toast && performance.now() < state.toastUntil) {
    ctx.fillStyle = 'rgba(12, 16, 26, 0.92)';
    ctx.fillRect(16, 12, 420, 26);
    ctx.strokeStyle = '#58d1eb';
    ctx.strokeRect(16, 12, 420, 26);
    ctx.fillStyle = '#58d1eb';
    ctx.font = '11.5px ui-monospace, monospace';
    ctx.fillText(state.toast, 24, 29);
  }
}

async function sendCapture(paused = false) {
  draw();
  const pngBase64 = canvas.toDataURL('image/png');
  const meta = {
    captured_at: new Date().toISOString(),
    source: 'hotkey',
    paused_on_capture: paused,
    level_id: 'sanctuary',
    room_id: state.player.x < 256 ? 'hearth_room' : state.player.x < 512 ? 'outer_nave' : 'relic_vault',
    camera: { x: canvas.width / 2, y: canvas.height / 2, zoom: 1 },
    viewport: { width: canvas.width, height: canvas.height },
    player: { x: Math.round(state.player.x), y: Math.round(state.player.y), elevation: state.player.x >= 512 ? 1 : 0, hp: 100, max_hp: 100, stamina: 100, weapon: 'lantern', state: 'explore' },
    entities: [{ id: 'guard_nave_patrol', kind: 'enemy', x: Math.round(state.guard.x), y: Math.round(state.guard.y) }],
  };
  try {
    const r = await fetch(`${DIRECTOR_API}/api/captures/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pngBase64, namePrefix: 'lantern_ward', meta }),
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
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.code === 'Backslash') { void sendCapture(false); return; }
  if (e.code === 'F10') { e.preventDefault(); void sendCapture(true); return; }
  if (e.code === 'KeyR') { void loadData(false); return; }
  if (e.code === 'KeyE' || e.code === 'Space') { interact(); return; }
  if (e.code === 'Escape') { closeDialogue(); return; }
  state.keys.add(e.code);
});
window.addEventListener('keyup', (e) => state.keys.delete(e.code));
document.getElementById('btn-reload').onclick = () => void loadData(false);
document.getElementById('btn-capture').onclick = () => void sendCapture(false);
document.getElementById('btn-reset').onclick = resetWorld;
document.getElementById('btn-audio').onclick = () => {
  if (!sfx.ambience) return;
  state.ambienceOn = !state.ambienceOn;
  if (state.ambienceOn) sfx.ambience.play().catch(() => {});
  else sfx.ambience.pause();
};

async function boot() {
  await Promise.all([
    loadImg('floor', '/assets/textures/floor_stone.png'),
    loadImg('wall', '/assets/textures/wall_brick.png'),
    loadImg('explorer', '/assets/textures/explorer.png'),
    loadImg('guard', '/assets/textures/guard.png'),
    loadImg('mara', '/assets/textures/mara_sprite.png'),
    loadImg('signet', '/assets/textures/signet_icon.png'),
    loadImg('lantern', '/assets/portraits/relic_lantern.png'),
  ]);
  sfx.door = new Audio('/assets/audio/door_unlock.ogg');
  sfx.pickup = new Audio('/assets/audio/pickup_signet.ogg');
  sfx.ambience = new Audio('/assets/audio/crypt_ambience.wav');
  sfx.ambience.loop = true;
  sfx.ambience.volume = 0.25;
  await loadData(true);
  let last = performance.now();
  const loop = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    update(dt);
    draw();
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
        if (msg.type === 'transform' && state.level && (!msg.file || msg.file.includes('sanctuary'))) {
          const [px, py] = Array.isArray(msg.position) ? msg.position : [undefined, undefined];
          if (msg.entityId === 'player_spawn' && typeof px === 'number' && typeof py === 'number') {
            state.level.player_spawn.x = px;
            state.level.player_spawn.y = py;
            state.player.x = px;
            state.player.y = py;
            showToast(`Live sync: Player Spawn → (${px}, ${py})`);
            return;
          }
          const collections = [
            state.level.torches,
            state.level.pickups,
            state.level.spawns,
            state.level.gates,
            state.level.secret_walls,
            state.level.walls,
            state.level.rooms,
          ];
          for (const arr of collections) {
            const item = (arr || []).find((it) => it.id === msg.entityId);
            if (!item) continue;
            if (msg.kind === 'gate_lever' && typeof px === 'number' && typeof py === 'number') {
              item.lever_x = px;
              item.lever_y = py;
            } else if (typeof px === 'number' && typeof py === 'number') {
              item.x = px;
              item.y = py;
            }
            if (msg.props && typeof msg.props === 'object') Object.assign(item, msg.props);
            if (msg.kind === 'spawn') {
              state.guard.x = item.x;
              state.guard.y = item.y;
            }
            showToast(`Live sync: ${item.label || item.name || item.id}`);
            break;
          }
        }
      } catch {
        // ignore
      }
    };
  } catch {
    // offline
  }
}

connectDirectorLiveSync();
void boot();
