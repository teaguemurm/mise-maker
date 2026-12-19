import React from 'react';
import type { BevyRemoteApi } from '../design/useBevyRemote.ts';
import type { CustomTabsApi } from '../design/useCustomTabs.ts';
import type { GameProcessApi } from '../design/useGameProcess.ts';
import type { McpStatusApi } from '../design/useMcpStatus.ts';
import type { PipelineConfigApi } from '../design/usePipelineConfig.ts';
import type { ReviewLedgerApi } from '../design/useReviewLedger.ts';
import type {
  CaptureHotkeyConfig,
  CommandResult,
  StudioConfig,
  TabNavigationFilter,
  TabNavigationTarget,
} from '../shared/types.ts';

// Code-split every built-in tab so unused labs (and heavy views) never bloat initial studio boot
const ProjectHomeTab = React.lazy(() =>
  import('./ProjectHomeTab.tsx').then((m) => ({ default: m.ProjectHomeTab }))
);
const ReviewNotesTab = React.lazy(() =>
  import('./ReviewNotesTab.tsx').then((m) => ({ default: m.ReviewNotesTab }))
);
const AssetReviewTab = React.lazy(() =>
  import('./AssetReviewTab.tsx').then((m) => ({ default: m.AssetReviewTab }))
);
const BalanceWorkbenchTab = React.lazy(() =>
  import('./BalanceWorkbenchTab.tsx').then((m) => ({ default: m.BalanceWorkbenchTab }))
);
const CapturesTab = React.lazy(() =>
  import('./CapturesTab.tsx').then((m) => ({ default: m.CapturesTab }))
);
const CombatTimingLabTab = React.lazy(() =>
  import('./CombatTimingLabTab.tsx').then((m) => ({ default: m.CombatTimingLabTab }))
);
const DesignAuditTab = React.lazy(() =>
  import('./DesignAuditTab.tsx').then((m) => ({ default: m.DesignAuditTab }))
);
const LevelBlueprintTab = React.lazy(() =>
  import('./LevelBlueprintTab.tsx').then((m) => ({ default: m.LevelBlueprintTab }))
);
const NarrativeGraphTab = React.lazy(() =>
  import('./NarrativeGraphTab.tsx').then((m) => ({ default: m.NarrativeGraphTab }))
);
const PerformanceTab = React.lazy(() =>
  import('./PerformanceTab.tsx').then((m) => ({ default: m.PerformanceTab }))
);
const PipelineTab = React.lazy(() =>
  import('./PipelineTab.tsx').then((m) => ({ default: m.PipelineTab }))
);
const SimulationsTab = React.lazy(() =>
  import('./SimulationsTab.tsx').then((m) => ({ default: m.SimulationsTab }))
);
const SpriteAnimLabTab = React.lazy(() =>
  import('./SpriteAnimLabTab.tsx').then((m) => ({ default: m.SpriteAnimLabTab }))
);
const TuningTab = React.lazy(() =>
  import('./TuningTab.tsx').then((m) => ({ default: m.TuningTab }))
);

export interface StudioTabContext {
  config: StudioConfig;
  ledgerApi: ReviewLedgerApi;
  bevyApi: BevyRemoteApi;
  gameProcApi?: GameProcessApi;
  pipelineApi: PipelineConfigApi;
  customTabsApi?: CustomTabsApi;
  mcpStatusApi?: McpStatusApi;
  toolRoot?: string;
  runAction: (action: string, params?: Record<string, unknown>) => Promise<CommandResult>;
  updateCaptureConfig: (patch: Partial<CaptureHotkeyConfig>) => Promise<void>;
  updateTabsConfig: (tabs: string[]) => Promise<void>;
  updateAssetsIgnoreConfig?: (patterns: string[]) => Promise<{ assetsTotal?: number; ignoredAssets?: number }>;
  onSelectTab: (tabId: string) => void;
  onNavigate?: (
    tabId: string,
    targetKey?: string,
    opts?: { filter?: TabNavigationFilter; paths?: string[] }
  ) => void;
  navigationTarget?: TabNavigationTarget | null;
}

export interface StudioTabDefinition {
  id: string;
  label: string;
  description: string;
  tier: 'core' | 'lab' | 'custom';
  schemaHint?: string;
  shortcut: string;
  genres: string[] | '*';
  isSettings?: boolean;
  hasError?: boolean;
  errorMessage?: string;
  badgeCount: (ledgerApi: ReviewLedgerApi) => number;
  Component: React.ComponentType<StudioTabContext>;
}

/**
 * Pluggable workspace registry.
 * Core modules (Assets, Tuning, Captures, Settings) are always on for every game.
 * Specialized Labs (2D Sprite Lab, 2D World Blueprint, Melee Timing Lab) are toggleable per project.
 */
export const TAB_REGISTRY: StudioTabDefinition[] = [
  {
    id: 'home',
    label: 'Home',
    description: 'Project dailies feed, review status overview, recent agent activity, and changed files mapped to workspaces.',
    tier: 'core',
    shortcut: '0',
    genres: '*',
    badgeCount: () => 0,
    Component: ProjectHomeTab,
  },
  {
    id: 'review',
    label: 'Review & Notes',
    description: 'Unified director triage desk (Ready to verify & Open for agent), persistent human notes, agent delivery log, inline verification capture previews, and opt-in playtest toggle.',
    tier: 'core',
    shortcut: 'q',
    genres: '*',
    badgeCount: (api) => api.badges.review,
    Component: ReviewNotesTab,
  },
  {
    id: 'assets',
    label: 'Assets',
    description: 'Visual 2D, 3D glTF/GLB, and audio review queue with staging & finishing tools.',
    tier: 'core',
    shortcut: '',
    genres: '*',
    badgeCount: (api) => api.badges.assets,
    Component: AssetReviewTab,
  },
  {
    id: 'tuning',
    label: 'Tuning',
    description: 'Schema-agnostic inspector & editor for all JSON, RON, TOML, and YAML files under data/.',
    tier: 'core',
    schemaHint: 'data/**/*.{json,ron,toml,yaml}',
    shortcut: '',
    genres: '*',
    badgeCount: (api) => api.badges.tuning,
    Component: TuningTab,
  },
  {
    id: 'design',
    label: 'Design Audit',
    description: 'Optional living GAME_DESIGN.md anchor, editable universal design rubric & agent self-analysis triage.',
    tier: 'lab',
    schemaHint: 'docs/GAME_DESIGN.md · docs/design_audit.json',
    shortcut: '',
    genres: '*',
    badgeCount: (api) => api.badges.design,
    Component: DesignAuditTab,
  },
  {
    id: 'balance',
    label: 'Balance & Curves',
    description: 'Schema-agnostic cross-record scatter/curve plots, outlier highlights, and quick stat nudges across data/.',
    tier: 'lab',
    schemaHint: 'data/**/*.{json,ron} (any array of records)',
    shortcut: '',
    genres: '*',
    badgeCount: () => 0,
    Component: BalanceWorkbenchTab,
  },
  {
    id: 'simulations',
    label: 'Simulations',
    description: 'Monte Carlo run snapshots, matchup heatmaps, before/after tuning diffs, and smell-test repro seeds.',
    tier: 'lab',
    schemaHint: 'docs/simulations/*.json',
    shortcut: '',
    genres: ['strategy-puzzle', 'sim-sandbox', '2d-action-roguelike', '2.5d-rpg', '3d-action-rpg'],
    badgeCount: (api) => api.badges.simulations,
    Component: SimulationsTab,
  },
  {
    id: 'narrative',
    label: 'Narrative Graph',
    description: 'Auto-laid-out dialogue/quest flow graph, flag-driven playthrough preview, static dead-end linter, and per-node feedback.',
    tier: 'lab',
    schemaHint: 'data/{dialogue,narrative,quests}/*.json',
    shortcut: '',
    genres: ['2.5d-rpg', '3d-action-rpg', 'sim-sandbox', '2d-platformer'],
    badgeCount: (api) => api.badges.narrative,
    Component: NarrativeGraphTab,
  },
  {
    id: 'sprites',
    label: '2D Sprite Lab',
    description: '2D sprite-sheet frame slicer, foot anchor crosshair, and frame-by-frame hitbox overlays.',
    tier: 'lab',
    schemaHint: 'data/sprites/*.{json,ron}',
    shortcut: '',
    genres: ['2d-action-roguelike', '2d-platformer', '2.5d-rpg', 'top-down-action'],
    badgeCount: (api) => api.badges.sprites,
    Component: SpriteAnimLabTab,
  },
  {
    id: 'levels',
    label: 'World & Scene',
    description: 'Direct 2D & 3D scene editor for object placement, rotation, scale, basic properties, live game sync, and spatial review pins.',
    tier: 'core',
    schemaHint: 'data/{scenes,levels,maps,boards}/*.{json,ron,tmj,ldtk}',
    shortcut: '',
    genres: '*',
    badgeCount: (api) => api.badges.levels,
    Component: LevelBlueprintTab,
  },
  {
    id: 'combat',
    label: 'Action & Feel Lab',
    description: '60fps melee/ranged/enemy timing scrubber with parry overlay plus jump-arc, acceleration & dash feel curves.',
    tier: 'lab',
    schemaHint: 'data/combat/{weapons,enemies}.* · data/movement.*',
    shortcut: '',
    genres: ['2d-action-roguelike', '2d-platformer', '3d-action-rpg', 'fighting', 'top-down-action'],
    badgeCount: (api) => api.badges.combat,
    Component: CombatTimingLabTab,
  },
  {
    id: 'captures',
    label: 'Captures',
    description: 'Live playtest screenshot inbox with drag-to-crop annotations and world-coordinate projection.',
    tier: 'core',
    shortcut: '',
    genres: '*',
    badgeCount: (api) => api.badges.captures,
    Component: CapturesTab,
  },
  {
    id: 'performance',
    label: 'Performance',
    description: 'Frame-time timeline, hitch & phase attribution, live telemetry monitor, asset VRAM/size budgets, and baseline diffs.',
    tier: 'core',
    schemaHint: 'docs/perf/*.json · /api/perf/ingest · assets/ budgets',
    shortcut: '',
    genres: '*',
    badgeCount: (api) => api.badges.performance,
    Component: PerformanceTab,
  },
  {
    id: 'pipeline',
    label: 'Settings',
    description: 'Workspace modules, asset sourcing channels, visual/audio finishing presets & pack ingest.',
    tier: 'core',
    shortcut: ',',
    genres: '*',
    isSettings: true,
    badgeCount: () => 0,
    Component: PipelineTab,
  },
];

export const CORE_TABS = TAB_REGISTRY.filter((t) => t.tier === 'core' && t.id !== 'levels');
export const OPTIONAL_LAB_TABS = TAB_REGISTRY.filter((t) => t.tier === 'lab');
export const TOGGLEABLE_WORKSPACE_TABS = TAB_REGISTRY.filter((t) => t.id === 'levels' || t.tier === 'lab');

export function resolveActiveTabs(
  config: StudioConfig,
  customTabs: StudioTabDefinition[] = []
): StudioTabDefinition[] {
  const requested = new Set(config.tabs || ['home', 'review', 'assets', 'tuning', 'levels', 'captures', 'performance', 'pipeline']);
  requested.add('home');
  requested.add('review');
  requested.add('assets');
  requested.add('tuning');
  requested.add('captures');
  requested.add('performance');
  requested.add('pipeline');

  const homeTab = TAB_REGISTRY.find((t) => t.id === 'home');
  const reviewTab = TAB_REGISTRY.find((t) => t.id === 'review');
  const coreOrder = ['assets', 'tuning', 'levels'].filter((id) => requested.has(id));
  const coreFront = coreOrder
    .map((id) => TAB_REGISTRY.find((t) => t.id === id))
    .filter((t): t is StudioTabDefinition => Boolean(t));
  const coreFrontIds = new Set(['home', 'review', 'assets', 'tuning', 'levels']);

  const builtInLabs = TAB_REGISTRY.filter((tab) => {
    if (tab.isSettings || tab.id === 'captures' || tab.id === 'performance' || coreFrontIds.has(tab.id)) {
      return false;
    }
    return requested.has(tab.id);
  });

  // Per-game custom tabs from .mise-maker/tabs/*.tsx are shown automatically unless hidden
  const builtInIds = new Set(TAB_REGISTRY.map((t) => t.id));
  const activeCustom = customTabs.filter((tab) => !builtInIds.has(tab.id));

  const trailingCore = TAB_REGISTRY.filter((t) => t.id === 'captures' || t.id === 'performance');
  const workbenches = [...coreFront, ...builtInLabs, ...activeCustom, ...trailingCore].map((tab, idx) => ({
    ...tab,
    shortcut: idx < 9 ? String(idx + 1) : '',
  }));
  const topAnchor: StudioTabDefinition[] = [
    ...(homeTab ? [{ ...homeTab, shortcut: '0' }] : []),
    ...(reviewTab ? [{ ...reviewTab, shortcut: 'q' }] : []),
  ];
  const primary = [...topAnchor, ...workbenches];

  const settings = TAB_REGISTRY.filter((t) => t.isSettings);
  return [...primary, ...settings];
}
