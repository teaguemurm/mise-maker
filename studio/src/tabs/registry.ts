import type React from 'react';
import type { BevyRemoteApi } from '../design/useBevyRemote.ts';
import type { PipelineConfigApi } from '../design/usePipelineConfig.ts';
import type { ReviewLedgerApi } from '../design/useReviewLedger.ts';
import type { CaptureHotkeyConfig, CommandResult, StudioConfig } from '../shared/types.ts';
import { AssetReviewTab } from './AssetReviewTab.tsx';
import { CapturesTab } from './CapturesTab.tsx';
import { CombatTimingLabTab } from './CombatTimingLabTab.tsx';
import { LevelBlueprintTab } from './LevelBlueprintTab.tsx';
import { PipelineTab } from './PipelineTab.tsx';
import { SpriteAnimLabTab } from './SpriteAnimLabTab.tsx';

export interface StudioTabContext {
  config: StudioConfig;
  ledgerApi: ReviewLedgerApi;
  bevyApi: BevyRemoteApi;
  pipelineApi: PipelineConfigApi;
  runAction: (action: string, params?: Record<string, unknown>) => Promise<CommandResult>;
  updateCaptureConfig: (patch: Partial<CaptureHotkeyConfig>) => Promise<void>;
}

export interface StudioTabDefinition {
  id: string;
  label: string;
  shortcut: string;
  genres: string[] | '*';
  isSettings?: boolean;
  badgeCount: (ledgerApi: ReviewLedgerApi) => number;
  Component: React.FC<StudioTabContext>;
}

/**
 * Pluggable workspace registry. Engine-agnostic creative labels upfront;
 * Settings (Asset Pipeline & Sourcing) pins cleanly to the bottom of the left rail.
 */
export const TAB_REGISTRY: StudioTabDefinition[] = [
  {
    id: 'assets',
    label: 'Assets',
    shortcut: '1',
    genres: '*',
    badgeCount: (api) => api.badges.assets,
    Component: AssetReviewTab,
  },
  {
    id: 'sprites',
    label: 'Animation',
    shortcut: '2',
    genres: ['2d-action-roguelike', '2d-platformer', '2.5d-rpg', 'top-down-action'],
    badgeCount: (api) => api.badges.sprites,
    Component: SpriteAnimLabTab,
  },
  {
    id: 'levels',
    label: 'World',
    shortcut: '3',
    genres: '*',
    badgeCount: (api) => api.badges.levels,
    Component: LevelBlueprintTab,
  },
  {
    id: 'combat',
    label: 'Combat',
    shortcut: '4',
    genres: ['2d-action-roguelike', '3d-action-rpg', 'fighting', 'top-down-action'],
    badgeCount: (api) => api.badges.combat,
    Component: CombatTimingLabTab,
  },
  {
    id: 'captures',
    label: 'Captures',
    shortcut: '5',
    genres: '*',
    badgeCount: (api) => api.badges.captures,
    Component: CapturesTab,
  },
  {
    id: 'pipeline',
    label: 'Settings',
    shortcut: ',',
    genres: '*',
    isSettings: true,
    badgeCount: () => 0,
    Component: PipelineTab,
  },
];

export function resolveActiveTabs(config: StudioConfig): StudioTabDefinition[] {
  const requested = new Set(config.tabs || ['assets', 'captures', 'pipeline']);
  requested.add('assets');
  requested.add('captures');
  requested.add('pipeline');
  const primary = TAB_REGISTRY.filter((tab) => {
    if (tab.isSettings) return false;
    if (!requested.has(tab.id)) return false;
    if (tab.genres === '*') return true;
    return tab.genres.includes(config.genre) || requested.has(tab.id);
  }).map((tab, idx) => ({ ...tab, shortcut: String(idx + 1) }));

  const settings = TAB_REGISTRY.filter((t) => t.isSettings);
  return [...primary, ...settings];
}
