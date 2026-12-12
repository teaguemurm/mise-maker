import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const unitsData = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'units.json'), 'utf-8'));
const cardsData = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'cards.json'), 'utf-8'));

const label = process.env.MISE_MAKER_SIM_LABEL || 'live_run';
const seedCount = Math.max(5, Math.min(200, Number(process.env.MISE_MAKER_SIM_SEEDS || 25)));
const outPath =
  process.env.MISE_MAKER_SIM_OUT ||
  path.join(ROOT, 'docs', 'simulations', `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}_${label.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const t0 = performance.now();
const units = unitsData.units || [];
const cards = cardsData.cards || [];
const schools = ['Pyre', 'Bastion', 'Gale'];
const scenariosDef = [
  { id: 'bridge_ambush', label: 'Bridge Ambush (Hex)', suite: 'skirmish', difficulty: 'normal', enemyBoost: 1.0 },
  { id: 'vault_puzzle', label: 'Vault Gambit (Square)', suite: 'puzzle', difficulty: 'hard', enemyBoost: 1.12 },
];

const cardsBySchool = Object.fromEntries(schools.map((s) => [s, cards.filter((c) => c.school === s)]));
const cardStats = Object.fromEntries(cards.map((c) => [c.id, { wins: 0, picks: 0, dmg: 0 }]));
const matrixStats = {};
for (const a of schools) {
  matrixStats[a] = {};
  for (const b of schools) matrixStats[a][b] = { wins: 0, games: 0, turns: 0 };
}

const sunwardPower = units.filter((u) => u.faction === 'Sunward').reduce((s, u) => s + u.hp * 0.45 + u.attack * 2.2 + u.armor * 3, 0);
const ironveilPower = units.filter((u) => u.faction === 'Ironveil').reduce((s, u) => s + u.hp * 0.45 + u.attack * 2.2 + u.armor * 3, 0);

const durations = [];
const lossDrivers = { 'Burst Spike': 0, 'Bridge Chokepoint': 0, 'Energy Starvation': 0, Timeout: 0 };
const smells = [];
let totalWins = 0;
let totalGames = 0;
let totalTimeouts = 0;
const scenarioAgg = {};

for (const sc of scenariosDef) {
  scenarioAgg[sc.id] = { wins: 0, timeouts: 0, turns: [], outcomes: [] };
  for (const sA of schools) {
    for (const sB of schools) {
      for (let seed = 1; seed <= seedCount; seed++) {
        const rng = mulberry32(seed * 977 + sA.charCodeAt(0) * 31 + sB.charCodeAt(0) * 17 + sc.id.length * 13);
        const deckA = cardsBySchool[sA];
        const deckB = cardsBySchool[sB];
        const effA = deckA.reduce((s, c) => s + c.power / Math.max(1, c.cost), 0) / Math.max(1, deckA.length);
        const effB = deckB.reduce((s, c) => s + c.power / Math.max(1, c.cost), 0) / Math.max(1, deckB.length);

        let hpA = sunwardPower;
        let hpB = ironveilPower * sc.enemyBoost;
        let turns = 0;
        let burstTriggered = false;

        while (hpA > 0 && hpB > 0 && turns < 12) {
          turns++;
          const cA = deckA[Math.floor(rng() * deckA.length)];
          const cB = deckB[Math.floor(rng() * deckB.length)];
          const dmgA = (cA.power / Math.max(1, cA.cost)) * 2.6 * (0.82 + rng() * 0.36) + effA * 0.6;
          const dmgB = (cB.power / Math.max(1, cB.cost)) * 2.5 * (0.82 + rng() * 0.36) * sc.enemyBoost + effB * 0.5;
          hpB -= dmgA;
          if (hpB > 0) hpA -= dmgB;
          if (dmgB > 22) burstTriggered = true;
          cardStats[cA.id].picks++;
          cardStats[cA.id].dmg += dmgA;
        }

        const timeout = hpA > 0 && hpB > 0;
        const win = !timeout && hpB <= 0;
        totalGames++;
        if (win) totalWins++;
        if (timeout) {
          totalTimeouts++;
          lossDrivers.Timeout++;
          if (smells.length < 6) {
            smells.push({
              kind: 'timeout',
              scenario_id: sc.id,
              label: `${sc.label} (${sA} vs ${sB})`,
              suite: sc.suite,
              seed,
              duration: turns,
              detail: `Stalled at turn 12 with Sunward ${hpA.toFixed(1)} HP vs Ironveil ${hpB.toFixed(1)} HP`,
            });
          }
        } else if (!win) {
          if (burstTriggered) lossDrivers['Burst Spike']++;
          else if (sc.id === 'bridge_ambush') lossDrivers['Bridge Chokepoint']++;
          else lossDrivers['Energy Starvation']++;
        }

        if (win) {
          for (const c of deckA) cardStats[c.id].wins++;
        }

        matrixStats[sA][sB].games++;
        if (win) matrixStats[sA][sB].wins++;
        matrixStats[sA][sB].turns += turns;

        scenarioAgg[sc.id].turns.push(turns);
        scenarioAgg[sc.id].outcomes.push(win ? 1 : 0);
        if (win) scenarioAgg[sc.id].wins++;
        if (timeout) scenarioAgg[sc.id].timeouts++;
        if (durations.length < 180) durations.push(turns);
      }
    }
  }
}

const entities = cards.map((c) => {
  const st = cardStats[c.id];
  const gamesPerCard = seedCount * schools.length * scenariosDef.length;
  const winRate = st.wins / Math.max(1, gamesPerCard);
  const eff = Number((c.power / Math.max(1, c.cost)).toFixed(2));
  return {
    id: c.id,
    name: c.name,
    group: c.school,
    win_rate: Number(winRate.toFixed(3)),
    pick_rate: Number(Math.min(1, st.picks / Math.max(1, totalGames)).toFixed(3)),
    cost: c.cost,
    efficiency: eff,
    survival: Number((0.45 + winRate * 0.4).toFixed(3)),
    samples: gamesPerCard,
    metrics: { avg_damage: Number((st.dmg / Math.max(1, st.picks)).toFixed(1)), power: c.power },
  };
});

const alerts = [];
for (const e of entities) {
  if (e.efficiency >= 9.5) {
    alerts.push({
      id: `outlier_${e.id}`,
      severity: 'high',
      area: 'cards',
      message: `${e.name} efficiency is ${e.efficiency} power/energy (Win rate ${(e.win_rate * 100).toFixed(1)}%) — strongly over-tuned vs peer cards.`,
      target_key: e.id,
    });
  }
}

const cells = {};
for (const a of schools) {
  cells[a] = {};
  for (const b of schools) {
    const m = matrixStats[a][b];
    cells[a][b] = {
      value: Number((m.wins / Math.max(1, m.games)).toFixed(3)),
      samples: m.games,
      detail: `Avg ${(m.turns / Math.max(1, m.games)).toFixed(1)} turns`,
    };
  }
}

const scenarios = scenariosDef.map((sc) => {
  const agg = scenarioAgg[sc.id];
  const n = agg.outcomes.length;
  const wr = agg.wins / Math.max(1, n);
  const sd = Math.sqrt(wr * (1 - wr));
  return {
    id: sc.id,
    label: sc.label,
    suite: sc.suite,
    difficulty: sc.difficulty,
    strategy: 'balanced',
    samples: n,
    win_rate: Number(wr.toFixed(3)),
    timeout_rate: Number((agg.timeouts / Math.max(1, n)).toFixed(3)),
    avg_duration: Number((agg.turns.reduce((a, b) => a + b, 0) / Math.max(1, n)).toFixed(2)),
    outcome_sd: Number(sd.toFixed(3)),
  };
});

const snapshot = {
  version: 1,
  label,
  created_at: new Date().toISOString(),
  seed_count: seedCount,
  trial_count: totalGames,
  suites: ['skirmish', 'puzzle'],
  elapsed_s: Number(((performance.now() - t0) / 1000).toFixed(3)),
  tuning_snapshot: {
    unit_count: units.length,
    card_count: cards.length,
    ember_lance_cost: cards.find((c) => c.id === 'ember_lance')?.cost ?? 1,
    ember_lance_power: cards.find((c) => c.id === 'ember_lance')?.power ?? 15,
  },
  entities_snapshot: Object.fromEntries(cards.map((c) => [c.id, { cost: c.cost, power: c.power, range: c.range }])),
  kpis: [
    { id: 'win_rate', label: 'Overall Win Rate', value: Number((totalWins / Math.max(1, totalGames)).toFixed(3)), unit: '%', higher_is_better: true },
    { id: 'avg_turns', label: 'Avg Match Turns', value: Number((durations.reduce((a, b) => a + b, 0) / Math.max(1, durations.length)).toFixed(2)), unit: 'turns' },
    { id: 'timeout_rate', label: 'Timeout Rate', value: Number((totalTimeouts / Math.max(1, totalGames)).toFixed(3)), unit: '%', higher_is_better: false },
  ],
  alerts,
  entities,
  matrices: [
    {
      id: 'school_vs_school',
      title: 'Card School × Opponent School Win Rate',
      rows: schools,
      cols: schools,
      labels: { Pyre: 'Pyre', Bastion: 'Bastion', Gale: 'Gale' },
      cells,
    },
  ],
  scenarios,
  distributions: [{ id: 'turns', title: 'Match Duration (Turns)', unit: 'turns', values: durations }],
  drivers: [
    {
      id: 'loss_causes',
      title: 'Primary Loss Drivers',
      items: [
        { label: 'Burst Spike', value: lossDrivers['Burst Spike'], color: '#f85149' },
        { label: 'Bridge Chokepoint', value: lossDrivers['Bridge Chokepoint'], color: '#e3b341' },
        { label: 'Energy Starvation', value: lossDrivers['Energy Starvation'], color: '#a371f7' },
        { label: 'Timeout', value: lossDrivers.Timeout, color: '#58d1eb' },
      ],
    },
  ],
  smells,
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2) + '\n', 'utf-8');
console.log(`[Hexbound Sim] Wrote ${totalGames} trials (${seedCount} seeds) -> ${outPath}`);
