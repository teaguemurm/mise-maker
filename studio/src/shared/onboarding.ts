export const ONBOARDING_STORAGE_KEY = 'mise-maker:onboarding:v1';

export type OnboardingStepId =
  | 'open-project'
  | 'connect-mcp'
  | 'play-game'
  | 'capture-and-annotate'
  | 'review-handoff'
  | 'own-project';

export interface OnboardingStepDef {
  id: OnboardingStepId;
  title: string;
  summary: string;
  autoHint: string;
}

export const ONBOARDING_STEPS: readonly OnboardingStepDef[] = [
  {
    id: 'open-project',
    title: 'Open a demo or project workspace',
    summary: 'Open any bundled demo or your own game repo to inspect assets, scenes, tuning, and captures.',
    autoHint: 'Auto-checked when a workspace is open',
  },
  {
    id: 'connect-mcp',
    title: 'Connect your coding agent via local MCP',
    summary: 'Add the local Streamable HTTP endpoint (or use Copy for Agent as a zero-setup fallback).',
    autoHint: 'Auto-checked on first MCP handshake or tool call',
  },
  {
    id: 'play-game',
    title: 'Launch the game (▶ Play)',
    summary: 'Runs commands.play with live browser/stdout logs streamed to the bottom drawer.',
    autoHint: 'Auto-checked when the game runs or Unity Play Mode connects',
  },
  {
    id: 'capture-and-annotate',
    title: 'Snap a capture (\\ or F10) or flag a review item',
    summary: 'Press \\ (silent) or F10 (pause + snap) in-game for a UI-included screenshot + world coords, then drag-crop or set a verdict.',
    autoHint: 'Auto-checked when you save an annotation or review verdict',
  },
  {
    id: 'review-handoff',
    title: 'Inspect Review & Notes (Q) & Re-Verify loop',
    summary: 'Review agent fixes in Review & Notes (Q) or the top-bar Review Queue — only the human can Approve.',
    autoHint: 'Auto-checked when you open Review & Notes or Review Queue',
  },
  {
    id: 'own-project',
    title: 'Create a new game or attach your repo',
    summary: 'Scaffolds studio.config.json & AGENTS.md non-destructively for your own stack.',
    autoHint: 'Auto-checked once a non-demo project is registered',
  },
] as const;

export function getOnboardingStepCopy(
  step: OnboardingStepDef,
  config?: { title?: string; project?: string; engine?: string; commands?: { play?: string[] } } | null
): { title: string; summary: string } {
  const isUnityNoPlay = config?.engine === 'unity' && !config.commands?.play?.length;
  if (step.id === 'open-project' && config?.project) {
    const label = config.title || config.project;
    return {
      title: step.title,
      summary: `${label} is open and synced for asset review, tuning, scenes, captures, and agent handoff.`,
    };
  }
  if (step.id === 'play-game' && isUnityNoPlay) {
    return {
      title: 'Launch Unity Editor & Press Play',
      summary: 'Open the project in Unity to edit scenes, press Play, and stream logs & captures via MiseBridge.',
    };
  }
  if (
    step.id === 'play-game' &&
    (config?.engine === 'godot' || config?.engine === 'monogame' || config?.engine === 'bevy')
  ) {
    return {
      title: step.title,
      summary: 'Runs commands.play with live engine & stdout logs streamed to the bottom drawer.',
    };
  }
  if (step.id === 'capture-and-annotate' && isUnityNoPlay) {
    return {
      title: 'Snap a capture (\\ or F10) or flag a review item',
      summary: 'Capture from Unity Play Mode to ingest a UI-included screenshot + world coords, then drag-crop or leave a verdict.',
    };
  }
  return { title: step.title, summary: step.summary };
}

const VALID_STEP_IDS = new Set<OnboardingStepId>(ONBOARDING_STEPS.map((s) => s.id));

export interface PersistedOnboardingState {
  version: 1;
  welcomeSetupCompleted: boolean;
  workspacePromptDismissed: boolean;
  drawerOpen: boolean;
  autoCompleted: Partial<Record<OnboardingStepId, boolean>>;
  manualOverrides: Partial<Record<OnboardingStepId, boolean>>;
}

export function defaultOnboardingState(): PersistedOnboardingState {
  return {
    version: 1,
    welcomeSetupCompleted: false,
    workspacePromptDismissed: false,
    drawerOpen: false,
    autoCompleted: {},
    manualOverrides: {},
  };
}

function sanitizeStepRecord(raw: unknown): Partial<Record<OnboardingStepId, boolean>> {
  const out: Partial<Record<OnboardingStepId, boolean>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (VALID_STEP_IDS.has(key as OnboardingStepId) && typeof val === 'boolean') {
      out[key as OnboardingStepId] = val;
    }
  }
  return out;
}

export function parseOnboardingState(raw: string | null | undefined): PersistedOnboardingState {
  const base = defaultOnboardingState();
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedOnboardingState> & {
      welcomeBriefDismissed?: unknown;
    };
    if (!parsed || typeof parsed !== 'object') return base;
    return {
      version: 1,
      welcomeSetupCompleted: Boolean(parsed.welcomeSetupCompleted ?? parsed.welcomeBriefDismissed),
      workspacePromptDismissed: Boolean(parsed.workspacePromptDismissed),
      drawerOpen: Boolean(parsed.drawerOpen),
      autoCompleted: sanitizeStepRecord(parsed.autoCompleted),
      manualOverrides: sanitizeStepRecord(parsed.manualOverrides),
    };
  } catch {
    return base;
  }
}

export function isStepCompleted(state: PersistedOnboardingState, id: OnboardingStepId): boolean {
  if (typeof state.manualOverrides[id] === 'boolean') {
    return Boolean(state.manualOverrides[id]);
  }
  return Boolean(state.autoCompleted[id]);
}

export function isStepAutoDetected(state: PersistedOnboardingState, id: OnboardingStepId): boolean {
  return Boolean(state.autoCompleted[id]) && state.manualOverrides[id] !== false;
}

/**
 * Sticky auto-detection: merges newly detected true signals without unchecking
 * previously completed steps or overriding explicit manual unchecks.
 */
export function applyAutoDetectedSteps(
  state: PersistedOnboardingState,
  detected: Partial<Record<OnboardingStepId, boolean>>
): PersistedOnboardingState {
  let changed = false;
  const nextAuto = { ...state.autoCompleted };
  for (const [k, val] of Object.entries(detected) as Array<[OnboardingStepId, boolean | undefined]>) {
    if (val === true && !nextAuto[k]) {
      nextAuto[k] = true;
      changed = true;
    }
  }
  if (!changed) return state;
  return {
    ...state,
    autoCompleted: nextAuto,
  };
}

export function toggleOnboardingStep(
  state: PersistedOnboardingState,
  id: OnboardingStepId
): PersistedOnboardingState {
  const currentlyDone = isStepCompleted(state, id);
  return {
    ...state,
    manualOverrides: {
      ...state.manualOverrides,
      [id]: !currentlyDone,
    },
  };
}

export function resetOnboardingChecklist(state: PersistedOnboardingState): PersistedOnboardingState {
  return {
    ...state,
    autoCompleted: {},
    manualOverrides: {},
  };
}

export interface OnboardingProgress {
  completed: number;
  total: number;
  percent: number;
  allDone: boolean;
}

export function getOnboardingProgress(state: PersistedOnboardingState): OnboardingProgress {
  const total = ONBOARDING_STEPS.length;
  let completed = 0;
  for (const step of ONBOARDING_STEPS) {
    if (isStepCompleted(state, step.id)) completed += 1;
  }
  return {
    completed,
    total,
    percent: total > 0 ? Math.round((completed / total) * 100) : 0,
    allDone: completed >= total,
  };
}
