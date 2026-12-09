import type React from 'react';
import type { BevyRemoteApi } from '../design/useBevyRemote.ts';
import type { ReviewLedgerApi } from '../design/useReviewLedger.ts';
import type { CommandResult, StudioConfig } from '../shared/types.ts';
import { AssetReviewTab } from './AssetReviewTab.tsx';
import { CombatTimingLabTab } from './CombatTimingLabTab.tsx';
import { LevelBlueprintTab } from './LevelBlueprintTab.tsx';
import { SpriteAnimLabTab } from './SpriteAnimLabTab.tsx';

export interface StudioTabContext {
  config: StudioConfig;
  ledgerApi: ReviewLedgerApi;
  bevyApi: BevyRemoteApi;
  runAction: (action: string, params?: Record<string, unknown>) => Promise<CommandResult>;
}

export interface StudioTabDefinition {
  id: string;
  label: string;
  shortcut: string;
  genres: string[] | '*';
  badgeCount: (ledgerApi: ReviewLedgerApi) => number;
  Component: React.FC<StudioTabContext>;
}

/**
 * Single pluggable tab registry. Genre-adaptive filtering selects only the tabs
 * enabled in `<game-dir>/studio.config.json` (while Asset Review Gate is always available).
 */
export const TAB_REGISTRY: StudioTabDefinition[] = [
  {
    id: 'assets',
    label: 'Asset Review Gate',
    shortcut: '1',
    genres: '*',
    badgeCount: (api) => api.badges.assets,
    Component: AssetReviewTab,
  },
  {
    id: 'sprites',
    label: 'Sprite & Animation Lab',
    shortcut: '2',
    genres: ['2d-action-roguelike', '2d-platformer', '2.5d-rpg', 'top-down-action'],
    badgeCount: (api) => api.badges.sprites,
    Component: SpriteAnimLabTab,
  },
  {
    id: 'levels',
    label: 'Level Blueprint & Bevy',
    shortcut: '3',
    genres: '*',
    badgeCount: (api) => api.badges.levels,
    Component: LevelBlueprintTab,
  },
  {
    id: 'combat',
    label: 'Combat & Timing Lab',
    shortcut: '4',
    genres: ['2d-action-roguelike', '3d-action-rpg', 'fighting', 'top-down-action'],
    badgeCount: (api) => api.badges.combat,
    Component: CombatTimingLabTab,
  },
];

export function resolveActiveTabs(config: StudioConfig): StudioTabDefinition[] {
  const requested = new Set(config.tabs || ['assets']);
  requested.add('assets'); // Core Asset Review Gate is always on
  return TAB_REGISTRY.filter((tab) => {
    if (!requested.has(tab.id)) return false;
    if (tab.genres === '*') return true;
    return tab.genres.includes(config.genre) || requested.has(tab.id);
  }).map((tab, idx) => ({ ...tab, shortcut: String(idx + 1) }));
}
