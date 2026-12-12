const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const handEl = document.getElementById('hand');
const statusEl = document.getElementById('status');
const DIRECTOR_API = 'http://127.0.0.1:4174';

const HEX_R = 31;
const ORIGIN_X = 115;
const ORIGIN_Y = 58;

const state = {
  board: null,
  unitDefs: [],
  cardDefs: [],
  units: [],
  selectedUnitId: null,
  selectedCardId: null,
  turn: 1,
  energy: 4,
  winner: null,
  toast: '',
  toastUntil: 0,
};

const imgs = {};
const sfx = {};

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
  state.toastUntil = performance.now() + 2400;
  draw();
}

function hexCenter(col, row) {
  const w = Math.sqrt(3) * HEX_R;
  const h = 1.5 * HEX_R;
  const x = ORIGIN_X + col * w + (row % 2 ? w / 2 : 0);
  const y = ORIGIN_Y + row * h;
  return { x, y };
}

function hexDist(c1, r1, c2, r2) {
  const x1 = c1 - Math.floor(r1 / 2);
  const z1 = r1;
  const y1 = -x1 - z1;
  const x2 = c2 - Math.floor(r2 / 2);
  const z2 = r2;
  const y2 = -x2 - z2;
  return Math.max(Math.abs(x1 - x2), Math.abs(y1 - y2), Math.abs(z1 - z2));
}

function terrainAt(col, row) {
  return state.board?.tiles?.find((t) => t.col === col && t.row === row) || null;
}

function unitAt(col, row) {
  return state.units.find((u) => u.hp > 0 && u.col === col && u.row === row) || null;
}

async function loadData(reset = true) {
  const [board, unitsJson, cardsJson] = await Promise.all([
    fetch('/data/boards/bridge_ambush.json', { cache: 'no-store' }).then((r) => r.json()),
    fetch('/data/units.json', { cache: 'no-store' }).then((r) => r.json()),
    fetch('/data/cards.json', { cache: 'no-store' }).then((r) => r.json()),
  ]);
  state.board = board;
  state.unitDefs = unitsJson.units;
  state.cardDefs = cardsJson.cards;
  if (reset || state.units.length === 0) resetMatch();
  renderHand();
  draw();
}

function resetMatch() {
  state.turn = 1;
  state.energy = 4;
  state.winner = null;
  state.selectedCardId = null;
  const mapIds = {
    p_vanguard: 'vanguard',
    p_arcanist: 'arcanist',
    p_skirmisher: 'skirmisher',
    e_halberd: 'iron_halberd',
    e_crossbow: 'ash_crossbow',
    e_raider: 'dusk_raider',
  };
  state.units = state.board.entities.map((ent) => {
    const def = state.unitDefs.find((u) => u.id === mapIds[ent.id]) || state.unitDefs[0];
    return {
      id: ent.id,
      defId: def.id,
      name: def.name,
      team: ent.kind === 'ally' ? 'ally' : 'enemy',
      col: ent.col,
      row: ent.row,
      hp: def.hp,
      maxHp: def.hp,
      attack: def.attack,
      armor: def.armor,
      move: def.move,
      range: def.range,
      icon: def.icon,
      acted: false,
      moved: false,
    };
  });
  state.selectedUnitId = state.units.find((u) => u.team === 'ally')?.id || null;
  updateStatus();
  renderHand();
  draw();
}

function updateStatus() {
  const allies = state.units.filter((u) => u.team === 'ally' && u.hp > 0);
  const enemies = state.units.filter((u) => u.team === 'enemy' && u.hp > 0);
  if (enemies.length === 0) state.winner = 'Sunward Victory!';
  else if (allies.length === 0) state.winner = 'Ironveil Victory';
  statusEl.textContent = state.winner
    ? state.winner
    : `Turn ${state.turn} · Energy ${state.energy}`;
}

function renderHand() {
  handEl.innerHTML = '';
  const handCards = state.cardDefs.filter((c) => ['ember_lance', 'iron_aegis', 'gale_step', 'cinder_volley'].includes(c.id));
  for (const c of handCards) {
    const btn = document.createElement('button');
    btn.className = `card-btn${state.selectedCardId === c.id ? ' active' : ''}`;
    btn.innerHTML = `<img src="/assets/${c.icon}" alt="${c.name}" /><div><strong>${c.name}</strong><div style="font-size:10.5px;color:#9aa6bc">Cost ${c.cost} · Pwr ${c.power} · Rng ${c.range}</div></div>`;
    btn.onclick = () => {
      state.selectedCardId = state.selectedCardId === c.id ? null : c.id;
      renderHand();
      draw();
    };
    handEl.appendChild(btn);
  }
}

function endTurn() {
  if (state.winner) return;
  const allies = state.units.filter((u) => u.team === 'ally' && u.hp > 0);
  const enemies = state.units.filter((u) => u.team === 'enemy' && u.hp > 0);

  // Simple Ironveil AI step
  for (const e of enemies) {
    if (allies.length === 0) break;
    allies.sort((a, b) => hexDist(e.col, e.row, a.col, a.row) - hexDist(e.col, e.row, b.col, b.row));
    const target = allies[0];
    let dist = hexDist(e.col, e.row, target.col, target.row);
    if (dist > e.range) {
      // Step 1 hex closer
      let best = null;
      let bestD = dist;
      for (let r = 0; r < state.board.rows; r++) {
        for (let c = 0; c < state.board.cols; c++) {
          if (hexDist(e.col, e.row, c, r) !== 1) continue;
          const ter = terrainAt(c, r);
          if (ter?.terrain === 'water' || unitAt(c, r)) continue;
          const d = hexDist(c, r, target.col, target.row);
          if (d < bestD) { bestD = d; best = { c, r }; }
        }
      }
      if (best) { e.col = best.c; e.row = best.r; dist = bestD; }
    }
    if (dist <= e.range) {
      const bonus = terrainAt(target.col, target.row)?.terrain === 'bridge' ? 2 : 0;
      const dmg = Math.max(2, e.attack - target.armor - bonus);
      target.hp = Math.max(0, target.hp - dmg);
      playSfx('hit');
    }
  }

  state.turn++;
  state.energy = 4;
  state.selectedCardId = null;
  for (const u of state.units) { u.acted = false; u.moved = false; }
  updateStatus();
  renderHand();
  draw();
}

function handleCanvasClick(ev) {
  if (state.winner || !state.board) return;
  const rect = canvas.getBoundingClientRect();
  const mx = (ev.clientX - rect.left) * (canvas.width / rect.width);
  const my = (ev.clientY - rect.top) * (canvas.height / rect.height);

  let hit = null;
  let bestD = HEX_R;
  for (let r = 0; r < state.board.rows; r++) {
    for (let c = 0; c < state.board.cols; c++) {
      const p = hexCenter(c, r);
      const d = Math.hypot(mx - p.x, my - p.y);
      if (d < bestD) { bestD = d; hit = { col: c, row: r }; }
    }
  }
  if (!hit) return;

  const clickedUnit = unitAt(hit.col, hit.row);
  const activeUnit = state.units.find((u) => u.id === state.selectedUnitId && u.hp > 0) || null;

  // Cast selected card
  if (state.selectedCardId && activeUnit) {
    const card = state.cardDefs.find((c) => c.id === state.selectedCardId);
    if (card && state.energy >= card.cost) {
      if (card.school === 'Bastion') {
        activeUnit.armor += 2;
        activeUnit.hp = Math.min(activeUnit.maxHp, activeUnit.hp + Math.round(card.power / 3));
        state.energy -= card.cost;
        state.selectedCardId = null;
        playSfx('card');
        showToast(`${card.name}: +2 Armor`);
        updateStatus();
        renderHand();
        draw();
        return;
      }
      if (clickedUnit && clickedUnit.team === 'enemy' && hexDist(activeUnit.col, activeUnit.row, clickedUnit.col, clickedUnit.row) <= card.range) {
        clickedUnit.hp = Math.max(0, clickedUnit.hp - Math.max(2, card.power - clickedUnit.armor));
        state.energy -= card.cost;
        state.selectedCardId = null;
        playSfx('card');
        showToast(`${card.name} hit ${clickedUnit.name}!`);
        updateStatus();
        renderHand();
        draw();
        return;
      }
    }
  }

  if (clickedUnit && clickedUnit.team === 'ally') {
    state.selectedUnitId = clickedUnit.id;
    draw();
    return;
  }

  if (activeUnit && clickedUnit && clickedUnit.team === 'enemy' && !activeUnit.acted) {
    if (hexDist(activeUnit.col, activeUnit.row, clickedUnit.col, clickedUnit.row) <= activeUnit.range) {
      const dmg = Math.max(2, activeUnit.attack - clickedUnit.armor);
      clickedUnit.hp = Math.max(0, clickedUnit.hp - dmg);
      activeUnit.acted = true;
      playSfx('hit');
      showToast(`${activeUnit.name} dealt ${dmg} dmg`);
      updateStatus();
      draw();
      return;
    }
  }

  if (activeUnit && !clickedUnit && !activeUnit.moved) {
    const ter = terrainAt(hit.col, hit.row);
    if (ter?.terrain !== 'water' && hexDist(activeUnit.col, activeUnit.row, hit.col, hit.row) <= activeUnit.move) {
      activeUnit.col = hit.col;
      activeUnit.row = hit.row;
      activeUnit.moved = true;
      playSfx('move');
      draw();
    }
  }
}

function drawHex(cx, cy, r, fill, stroke, lineWidth = 1.5) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 6 + (i * Math.PI) / 3;
    const x = cx + r * Math.cos(a);
    const y = cy + r * Math.sin(a);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineWidth; ctx.stroke(); }
}

function draw() {
  ctx.fillStyle = '#0f1420';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!state.board) return;

  const activeUnit = state.units.find((u) => u.id === state.selectedUnitId && u.hp > 0) || null;
  const activeCard = state.cardDefs.find((c) => c.id === state.selectedCardId) || null;

  for (let r = 0; r < state.board.rows; r++) {
    for (let c = 0; c < state.board.cols; c++) {
      const { x, y } = hexCenter(c, r);
      const ter = terrainAt(c, r);
      let fill = '#1e2739';
      if (ter?.color) fill = ter.color;
      let stroke = '#33415c';
      let lw = 1.4;
      if (activeUnit && !activeUnit.moved && ter?.terrain !== 'water' && !unitAt(c, r) && hexDist(activeUnit.col, activeUnit.row, c, r) <= activeUnit.move) {
        stroke = '#58d1eb';
        lw = 2;
      }
      if (activeCard && activeUnit && hexDist(activeUnit.col, activeUnit.row, c, r) <= activeCard.range) {
        stroke = '#f0883e';
        lw = 2;
      }
      drawHex(x, y, HEX_R - 1.5, fill, stroke, lw);
      if (ter?.terrain === 'bridge') {
        ctx.fillStyle = 'rgba(255,255,255,0.65)';
        ctx.font = '9px ui-monospace, monospace';
        ctx.fillText('BRIDGE', x - 18, y + 22);
      }
    }
  }

  for (const u of state.units) {
    if (u.hp <= 0) continue;
    const { x, y } = hexCenter(u.col, u.row);
    const im = imgs[u.icon];
    if (u.id === state.selectedUnitId) {
      drawHex(x, y, HEX_R - 2, null, '#f0b429', 3);
    }
    if (im) {
      ctx.save();
      if (u.team === 'enemy') ctx.filter = 'hue-rotate(155deg) saturate(1.2)';
      ctx.drawImage(im, x - 21, y - 22, 42, 42);
      ctx.restore();
    }
    // HP bar
    ctx.fillStyle = '#0c1018';
    ctx.fillRect(x - 16, y + 16, 32, 5);
    ctx.fillStyle = u.team === 'ally' ? '#3fb950' : '#f85149';
    ctx.fillRect(x - 16, y + 16, Math.max(0, (u.hp / u.maxHp) * 32), 5);
  }

  if (state.toast && performance.now() < state.toastUntil) {
    ctx.fillStyle = 'rgba(14, 20, 32, 0.92)';
    ctx.fillRect(canvas.width - 280, 12, 268, 28);
    ctx.strokeStyle = '#58d1eb';
    ctx.strokeRect(canvas.width - 280, 12, 268, 28);
    ctx.fillStyle = '#58d1eb';
    ctx.font = '11.5px ui-monospace, monospace';
    ctx.fillText(state.toast, canvas.width - 270, 30);
  }
}

async function sendCapture(paused = false) {
  draw();
  const pngBase64 = canvas.toDataURL('image/png');
  const meta = {
    captured_at: new Date().toISOString(),
    source: 'hotkey',
    paused_on_capture: paused,
    level_id: 'bridge_ambush',
    camera: { x: canvas.width / 2, y: canvas.height / 2, zoom: 1 },
    viewport: { width: canvas.width, height: canvas.height },
    entities: state.units.filter((u) => u.hp > 0).map((u) => {
      const p = hexCenter(u.col, u.row);
      return { id: u.id, kind: u.team, x: Math.round(p.x), y: Math.round(p.y), hp: u.hp };
    }),
  };
  try {
    const r = await fetch(`${DIRECTOR_API}/api/captures/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pngBase64, namePrefix: 'hexbound', meta }),
    });
    if (r.ok) {
      const j = await r.json();
      showToast(`Captured ${j.rel}`);
    } else {
      showToast(`Capture error ${r.status}`);
    }
  } catch {
    showToast('Director Console offline on :4174');
  }
}

canvas.addEventListener('click', handleCanvasClick);
document.getElementById('btn-endturn').onclick = endTurn;
document.getElementById('btn-reload').onclick = () => void loadData(false);
document.getElementById('btn-capture').onclick = () => void sendCapture(false);
document.getElementById('btn-reset').onclick = resetMatch;
window.addEventListener('keydown', (e) => {
  if (e.code === 'Backslash') void sendCapture(false);
  if (e.code === 'F10') { e.preventDefault(); void sendCapture(true); }
  if (e.code === 'KeyR') void loadData(false);
});

async function boot() {
  const paths = ['units/vanguard.png', 'units/arcanist.png', 'units/skirmisher.png'];
  await Promise.all(paths.map((p) => new Promise((res) => {
    const im = new Image();
    im.onload = () => { imgs[p] = im; res(); };
    im.onerror = () => res();
    im.src = `/assets/${p}`;
  })));
  sfx.card = new Audio('/assets/audio/card_play.wav');
  sfx.move = new Audio('/assets/audio/hex_move.wav');
  sfx.hit = new Audio('/assets/audio/attack_hit.wav');
  await loadData(true);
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
        if (msg.type === 'transform' && state.board && (!msg.file || msg.file.includes('bridge_ambush'))) {
          const unit = state.units.find((u) => u.id === msg.entityId);
          if (unit) {
            if (typeof msg.col === 'number') unit.col = msg.col;
            if (typeof msg.row === 'number') unit.row = msg.row;
            if (msg.props && typeof msg.props === 'object') {
              if (typeof msg.props.label === 'string') unit.name = msg.props.label;
            }
            draw();
            showToast(`Live sync: ${unit.name} → (${unit.col}, ${unit.row})`);
          }
          const boardEnt = (state.board.entities || []).find((e) => e.id === msg.entityId);
          if (boardEnt) {
            if (typeof msg.col === 'number') boardEnt.col = msg.col;
            if (typeof msg.row === 'number') boardEnt.row = msg.row;
            if (msg.props && typeof msg.props === 'object') Object.assign(boardEnt, msg.props);
          }
          const obj = (state.board.objectives || []).find((o) => o.id === msg.entityId);
          if (obj) {
            if (typeof msg.col === 'number') obj.col = msg.col;
            if (typeof msg.row === 'number') obj.row = msg.row;
            if (msg.props && typeof msg.props === 'object') Object.assign(obj, msg.props);
            draw();
            showToast(`Live sync: ${obj.label || obj.id} → (${obj.col}, ${obj.row})`);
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
