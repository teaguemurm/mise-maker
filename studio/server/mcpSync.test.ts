import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  ALLOWLISTED_ACTION_IDS,
  BUILTIN_TABS_META,
  MISE_MAKER_SDK_EXPORTS,
  LEDGER_ALL_SECTIONS,
} from '../src/shared/capabilities.ts';
import { TOOL_ROOT } from './config.ts';
import { defaultLedger } from './ledger.ts';
import { listAgentDocsOnDisk } from './mcpBackend.ts';

/**
 * Anti-Drift Verification Suite
 *
 * Ensures the bundled MCP server stays permanently synchronized whenever
 * Mise Maker adds new ledger sections, allowlisted actions,
 * @mise-maker/sdk exports, built-in tabs, or docs/agent/*.md guides.
 */

test('anti-drift: every ReviewLedger review key is registered in LEDGER_ALL_SECTIONS', () => {
  const ledgerKeys = Object.keys(defaultLedger()).filter(
    (k) => k !== 'version' && k !== 'updated_at'
  );
  const registered = new Set<string>(LEDGER_ALL_SECTIONS);
  for (const key of ledgerKeys) {
    assert.ok(
      registered.has(key),
      `ReviewLedger key '${key}' is missing from studio/src/shared/capabilities.ts -> LEDGER_ALL_SECTIONS`
    );
  }
  for (const key of LEDGER_ALL_SECTIONS) {
    assert.ok(
      ledgerKeys.includes(key),
      `LEDGER_ALL_SECTIONS contains unknown key '${key}' not present in defaultLedger()`
    );
  }
});

test('anti-drift: every allowlisted action in commands.ts is registered in ALLOWLISTED_STUDIO_ACTIONS', () => {
  const src = fs.readFileSync(path.join(TOOL_ROOT, 'studio', 'server', 'commands.ts'), 'utf-8');
  const matches = Array.from(src.matchAll(/if\s*\(\s*action\s*===\s*'([^']+)'\s*\)/g)).map(
    (m) => m[1]
  );
  assert.ok(matches.length > 0, 'Expected allowlisted actions in commands.ts');
  for (const actionId of matches) {
    assert.ok(
      ALLOWLISTED_ACTION_IDS.includes(actionId),
      `Action '${actionId}' in commands.ts is missing from ALLOWLISTED_STUDIO_ACTIONS in capabilities.ts`
    );
  }
  for (const actionId of ALLOWLISTED_ACTION_IDS) {
    assert.ok(
      matches.includes(actionId),
      `ALLOWLISTED_STUDIO_ACTIONS contains '${actionId}' which is not handled in commands.ts`
    );
  }
});

test('anti-drift: every @mise-maker/sdk runtime export matches MISE_MAKER_SDK_EXPORTS', () => {
  const src = fs.readFileSync(path.join(TOOL_ROOT, 'studio', 'src', 'sdk', 'index.ts'), 'utf-8');
  const match = src.match(/window\.__MISE_MAKER_SDK__\s*=\s*\{([\s\S]*?)\};/);
  assert.ok(match, 'Could not locate window.__MISE_MAKER_SDK__ registration in sdk/index.ts');
  const keys = match[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.split(':')[0].trim())
    .filter((k) => k !== 'React' && k !== 'jsxRuntime');

  const registered = new Set<string>(MISE_MAKER_SDK_EXPORTS);
  for (const k of keys) {
    assert.ok(
      registered.has(k),
      `@mise-maker/sdk export '${k}' is missing from MISE_MAKER_SDK_EXPORTS in capabilities.ts`
    );
  }
  for (const k of MISE_MAKER_SDK_EXPORTS) {
    assert.ok(
      keys.includes(k),
      `MISE_MAKER_SDK_EXPORTS contains '${k}' which is not registered in studio/src/sdk/index.ts`
    );
  }
});

test('anti-drift: every built-in tab in registry.ts matches BUILTIN_TABS_META', () => {
  const src = fs.readFileSync(path.join(TOOL_ROOT, 'studio', 'src', 'tabs', 'registry.ts'), 'utf-8');
  const tabBlock = src.slice(src.indexOf('export const TAB_REGISTRY'), src.indexOf('export const CORE_TABS'));
  const ids = Array.from(tabBlock.matchAll(/\bid:\s*'([^']+)'/g)).map((m) => m[1]);
  assert.ok(ids.length > 0, 'Expected built-in tab IDs in registry.ts');

  const metaIds = BUILTIN_TABS_META.map((t) => t.id);
  for (const id of ids) {
    assert.ok(
      metaIds.includes(id),
      `Built-in tab '${id}' in registry.ts is missing from BUILTIN_TABS_META in capabilities.ts`
    );
  }
  for (const id of metaIds) {
    assert.ok(
      ids.includes(id),
      `BUILTIN_TABS_META contains '${id}' which is not registered in registry.ts`
    );
  }
});

test('anti-drift: docs/agent/*.md includes core & flagship stack blueprints for dynamic MCP resources', () => {
  const docs = listAgentDocsOnDisk(TOOL_ROOT);
  assert.ok(docs.includes('MCP.md'), 'Expected docs/agent/MCP.md');
  assert.ok(docs.includes('PERFORMANCE.md'), 'Expected docs/agent/PERFORMANCE.md');
  assert.ok(docs.includes('CUSTOM_TABS.md'), 'Expected docs/agent/CUSTOM_TABS.md');
  assert.ok(docs.includes('WORKFLOW.md'), 'Expected docs/agent/WORKFLOW.md');
  assert.ok(docs.includes('STACK_PHASER.md'), 'Expected docs/agent/STACK_PHASER.md');
  assert.ok(docs.includes('STACK_THREE.md'), 'Expected docs/agent/STACK_THREE.md');
  assert.ok(docs.includes('STACK_MONOGAME.md'), 'Expected docs/agent/STACK_MONOGAME.md');
  assert.ok(docs.includes('STACK_BEVY.md'), 'Expected docs/agent/STACK_BEVY.md');
  assert.ok(docs.includes('STACK_UNITY.md'), 'Expected docs/agent/STACK_UNITY.md');
});
