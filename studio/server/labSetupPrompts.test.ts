import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ASSET_PIPELINE_RECIPES,
  buildAssetPipelineSetupPrompt,
  buildLabSetupBundle,
} from '../src/shared/labSetupPrompts.ts';
import { buildKickoffPrompt, createDefaultProjectRequest } from '../src/shared/projectPresets.ts';
import type { StudioConfig } from '../src/shared/types.ts';

const MOCK_CONFIG: StudioConfig = {
  project: 'starlight',
  title: 'Starlight Tactics',
  genre: 'strategy-puzzle',
  defaultLevel: 'stage_01',
  assetsDir: 'assets',
  dataDir: 'data',
  capturesDir: 'docs/captures',
  ledgerPath: 'docs/review_ledger.json',
  bevyRemoteUrl: 'http://127.0.0.1:15702',
  tabs: ['assets', 'tuning', 'balance', 'simulations', 'levels', 'captures', 'pipeline'],
  capture: { silentHotkey: 'Backslash', pauseHotkey: 'F10', autoFocusNew: true },
  dataFormat: 'json',
  gameDir: '/tmp/games/starlight',
};

describe('centralized labSetupPrompts & genre kickoff contracts', () => {
  it('generates project-aware setup prompts and multi-mode actions for every optional lab', () => {
    for (const id of ['simulations', 'balance', 'combat', 'narrative', 'levels', 'sprites', 'design', 'performance']) {
      const bundle = buildLabSetupBundle(id, MOCK_CONFIG, '/tmp/director-console');
      assert.equal(bundle.labId, id);
      assert.ok(bundle.primaryPrompt.includes('Starlight Tactics'));
      assert.ok(bundle.actions.length >= 1);
      if (bundle.contractDocRel) {
        assert.ok(bundle.primaryPrompt.includes(`/tmp/director-console/${bundle.contractDocRel}`));
      }
    }

    const combatBundle = buildLabSetupBundle('combat', MOCK_CONFIG, '/tmp/director-console');
    assert.equal(combatBundle.actions.length, 2);

    const levelsBundle = buildLabSetupBundle('levels', MOCK_CONFIG, '/tmp/director-console');
    assert.equal(levelsBundle.actions.length, 4);

    const perfBundle = buildLabSetupBundle('performance', MOCK_CONFIG, '/tmp/director-console');
    assert.equal(perfBundle.actions.length, 3);
    assert.equal(perfBundle.contractDocRel, 'docs/agent/PERFORMANCE.md');
  });

  it('links enabled lab contract docs in new-project kickoff prompts', () => {
    const req = createDefaultProjectRequest('/tmp/games');
    req.title = 'Starlight Tactics';
    req.slug = 'starlight';
    req.tabs = ['assets', 'balance', 'simulations', 'levels'];
    const prompt = buildKickoffPrompt(req, {
      gameDir: '/tmp/games/starlight',
      toolRoot: '/tmp/director-console',
    });
    assert.match(prompt, /SIMULATIONS\.md/);
    assert.match(prompt, /WORLD_GRID\.md/);
    assert.ok(!prompt.includes('NARRATIVE.md'));
    assert.ok(!prompt.includes('ASSET_PIPELINE.md'));

    req.sourcing.allow_ai_generation = true;
    const aiPrompt = buildKickoffPrompt(req, {
      gameDir: '/tmp/games/starlight',
      toolRoot: '/tmp/director-console',
    });
    assert.match(aiPrompt, /ASSET_PIPELINE\.md/);
  });

  it('builds tailored Bring-Your-Own Asset Pipeline setup prompts for every recipe', () => {
    assert.equal(ASSET_PIPELINE_RECIPES.length, 4);
    for (const recipe of ASSET_PIPELINE_RECIPES) {
      const prompt = buildAssetPipelineSetupPrompt({
        recipeId: recipe.id,
        config: MOCK_CONFIG,
        customTools: 'Gemini API + ElevenLabs',
        toolRoot: '/tmp/director-console',
      });
      assert.ok(prompt.includes('Starlight Tactics'));
      assert.ok(prompt.includes('/tmp/director-console/docs/agent/ASSET_PIPELINE.md'));
      assert.ok(prompt.includes('Gemini API + ElevenLabs'));
      assert.ok(prompt.includes(recipe.label));
    }
  });
});
