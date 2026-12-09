import type { SimAlert, SimRunSnapshot } from './types.ts';

export interface ParamDiffRow {
  key: string;
  before: number | string | boolean | undefined;
  after: number | string | boolean | undefined;
}

export interface EntityStatDiffRow {
  entity: string;
  field: string;
  before: number | string | boolean | undefined;
  after: number | string | boolean | undefined;
}

export interface EntityMoverRow {
  id: string;
  name: string;
  group: string;
  wrBefore: number;
  wrAfter: number;
  wrDelta: number;
  effBefore: number;
  effAfter: number;
  effDelta: number;
}

export interface ScenarioMoverRow {
  key: string;
  id: string;
  label: string;
  suite: string;
  difficulty: string;
  strategy: string;
  wrBefore: number;
  wrAfter: number;
  wrDelta: number;
  timeoutDelta: number;
}

export interface SimRunDiff {
  tuningDiff: ParamDiffRow[];
  entityStatDiff: EntityStatDiffRow[];
  entityMovers: EntityMoverRow[];
  scenarioMovers: ScenarioMoverRow[];
}

export function deriveSimAlerts(run: SimRunSnapshot): SimAlert[] {
  if (Array.isArray(run.alerts) && run.alerts.length > 0) {
    return run.alerts;
  }
  const alerts: SimAlert[] = [];
  for (const e of run.entities || []) {
    if (typeof e.win_rate === 'number' && (e.samples === undefined || e.samples >= 5)) {
      if (e.win_rate >= 0.72 || e.win_rate <= 0.28) {
        alerts.push({
          id: `auto_entity_${e.id}`,
          severity: 'high',
          area: e.group || 'Entity Balance',
          message: `${e.name} has ${(e.win_rate * 100).toFixed(1)}% win rate${
            typeof e.efficiency === 'number' ? ` (${e.efficiency.toFixed(2)} eff)` : ''
          }`,
          target_key: `entity::${e.id}`,
        });
      }
    }
  }
  for (const s of run.scenarios || []) {
    if (typeof s.timeout_rate === 'number' && s.timeout_rate >= 0.2) {
      alerts.push({
        id: `auto_timeout_${s.id}_${s.strategy || ''}`,
        severity: 'med',
        area: 'Timeouts',
        message: `${s.label} timed out in ${(s.timeout_rate * 100).toFixed(1)}% of seeds`,
        target_key: `scenario::${s.id}`,
      });
    }
    if (typeof s.outcome_sd === 'number' && s.outcome_sd >= 0.45) {
      alerts.push({
        id: `auto_variance_${s.id}_${s.strategy || ''}`,
        severity: 'info',
        area: 'Seed Variance',
        message: `${s.label} has high outcome volatility (σ=${s.outcome_sd.toFixed(2)})`,
        target_key: `scenario::${s.id}`,
      });
    }
  }
  const smells = run.smells || [];
  if (smells.length > 0) {
    const byKind = new Map<string, number>();
    for (const sm of smells) {
      byKind.set(sm.kind, (byKind.get(sm.kind) || 0) + 1);
    }
    for (const [kind, count] of byKind.entries()) {
      alerts.push({
        id: `auto_smell_${kind}`,
        severity: kind === 'softlock' || kind === 'crash' ? 'high' : 'med',
        area: 'Sim Smells',
        message: `${count} trial${count === 1 ? '' : 's'} flagged for "${kind}" (see Diagnostics & Smells)`,
        target_key: `smell::${kind}`,
      });
    }
  }
  return alerts;
}

export function diffSimulationRuns(curr: SimRunSnapshot, base: SimRunSnapshot): SimRunDiff {
  const tuningDiff: ParamDiffRow[] = [];
  const tA = curr.tuning_snapshot || {};
  const tB = base.tuning_snapshot || {};
  for (const key of Array.from(new Set([...Object.keys(tA), ...Object.keys(tB)])).sort()) {
    if (tA[key] !== tB[key]) {
      tuningDiff.push({ key, before: tB[key], after: tA[key] });
    }
  }

  const entityStatDiff: EntityStatDiffRow[] = [];
  const eA = curr.entities_snapshot || {};
  const eB = base.entities_snapshot || {};
  for (const entity of Array.from(new Set([...Object.keys(eA), ...Object.keys(eB)])).sort()) {
    const aObj = eA[entity] || {};
    const bObj = eB[entity] || {};
    for (const field of Array.from(new Set([...Object.keys(aObj), ...Object.keys(bObj)])).sort()) {
      if (aObj[field] !== bObj[field]) {
        entityStatDiff.push({ entity, field, before: bObj[field], after: aObj[field] });
      }
    }
  }

  const baseEntities = new Map((base.entities || []).map((e) => [e.id, e]));
  const entityMovers: EntityMoverRow[] = [];
  for (const e of curr.entities || []) {
    const prev = baseEntities.get(e.id);
    if (!prev) continue;
    const wrBefore = prev.win_rate ?? NaN;
    const wrAfter = e.win_rate ?? NaN;
    const effBefore = prev.efficiency ?? NaN;
    const effAfter = e.efficiency ?? NaN;
    entityMovers.push({
      id: e.id,
      name: e.name,
      group: e.group || '',
      wrBefore,
      wrAfter,
      wrDelta: Number.isFinite(wrBefore) && Number.isFinite(wrAfter) ? wrAfter - wrBefore : NaN,
      effBefore,
      effAfter,
      effDelta: Number.isFinite(effBefore) && Number.isFinite(effAfter) ? effAfter - effBefore : NaN,
    });
  }
  entityMovers.sort((a, b) => Math.abs(b.wrDelta || 0) - Math.abs(a.wrDelta || 0));

  const scKey = (s: { id: string; difficulty?: string; strategy?: string }) =>
    `${s.id}::${s.difficulty || ''}::${s.strategy || ''}`;
  const baseScenarios = new Map((base.scenarios || []).map((s) => [scKey(s), s]));
  const scenarioMovers: ScenarioMoverRow[] = [];
  for (const s of curr.scenarios || []) {
    const k = scKey(s);
    const prev = baseScenarios.get(k);
    if (!prev) continue;
    const wrBefore = prev.win_rate ?? NaN;
    const wrAfter = s.win_rate ?? NaN;
    const toBefore = prev.timeout_rate ?? 0;
    const toAfter = s.timeout_rate ?? 0;
    scenarioMovers.push({
      key: k,
      id: s.id,
      label: s.label,
      suite: s.suite || '',
      difficulty: s.difficulty || '',
      strategy: s.strategy || '',
      wrBefore,
      wrAfter,
      wrDelta: Number.isFinite(wrBefore) && Number.isFinite(wrAfter) ? wrAfter - wrBefore : NaN,
      timeoutDelta: toAfter - toBefore,
    });
  }
  scenarioMovers.sort((a, b) => Math.abs(b.wrDelta || 0) - Math.abs(a.wrDelta || 0));

  return { tuningDiff, entityStatDiff, entityMovers, scenarioMovers };
}
