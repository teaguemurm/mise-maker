import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMcpSnippets, DEFAULT_MCP_HTTP_ENDPOINT } from '../src/shared/mcpSnippets.ts';
import {
  applyAutoDetectedSteps,
  defaultOnboardingState,
  getOnboardingProgress,
  getOnboardingStepCopy,
  isStepAutoDetected,
  isStepCompleted,
  ONBOARDING_STEPS,
  parseOnboardingState,
  resetOnboardingChecklist,
  toggleOnboardingStep,
} from '../src/shared/onboarding.ts';

test('onboarding state defaults, sanitization, and sticky auto-detection', () => {
  const initial = defaultOnboardingState();
  assert.equal(initial.welcomeSetupCompleted, false);
  assert.equal(initial.workspacePromptDismissed, false);
  assert.equal(initial.drawerOpen, false);
  assert.equal(getOnboardingProgress(initial).completed, 0);
  assert.equal(getOnboardingProgress(initial).total, ONBOARDING_STEPS.length);

  // Corrupted or partial JSON falls back cleanly, migrates legacy welcomeBriefDismissed, and drops invalid step keys
  assert.deepEqual(parseOnboardingState('not-json'), initial);
  const parsed = parseOnboardingState(
    JSON.stringify({
      welcomeBriefDismissed: true,
      autoCompleted: { 'open-project': true, 'unknown-step': true },
      manualOverrides: { 'play-game': true },
    })
  );
  assert.equal(parsed.welcomeSetupCompleted, true);
  assert.equal(isStepCompleted(parsed, 'open-project'), true);
  assert.equal(isStepAutoDetected(parsed, 'open-project'), true);
  assert.equal(isStepCompleted(parsed, 'play-game'), true);
  assert.equal(isStepAutoDetected(parsed, 'play-game'), false);
  assert.equal(getOnboardingProgress(parsed).completed, 2);

  // Sticky auto-detection is idempotent when no new true keys arrive
  const sameRef = applyAutoDetectedSteps(parsed, { 'open-project': true });
  assert.equal(sameRef, parsed);

  const afterMcp = applyAutoDetectedSteps(parsed, { 'connect-mcp': true });
  assert.equal(isStepCompleted(afterMcp, 'connect-mcp'), true);
  assert.equal(isStepAutoDetected(afterMcp, 'connect-mcp'), true);

  // Manual toggle overrides auto-detected step cleanly
  const unchecked = toggleOnboardingStep(afterMcp, 'connect-mcp');
  assert.equal(isStepCompleted(unchecked, 'connect-mcp'), false);
  assert.equal(isStepAutoDetected(unchecked, 'connect-mcp'), false);

  // Reset clears both auto and manual completion while preserving dismissal flags
  const reset = resetOnboardingChecklist(unchecked);
  assert.equal(reset.welcomeSetupCompleted, true);
  assert.equal(getOnboardingProgress(reset).completed, 0);
});

test('buildMcpSnippets generates dynamic endpoint snippets and stdio args', () => {
  const defaults = buildMcpSnippets();
  assert.equal(defaults.endpoint, DEFAULT_MCP_HTTP_ENDPOINT);
  assert.ok(defaults.claudeHttpCmd.includes(DEFAULT_MCP_HTTP_ENDPOINT));
  assert.ok(defaults.codexTomlConfig.includes(DEFAULT_MCP_HTTP_ENDPOINT));
  assert.ok(defaults.httpJsonConfig.includes(DEFAULT_MCP_HTTP_ENDPOINT));
  assert.ok(defaults.askAgentPrompt.includes(DEFAULT_MCP_HTTP_ENDPOINT));
  assert.ok(defaults.smokeTestPrompt.includes('mise_status'));

  const custom = buildMcpSnippets({
    endpoint: 'http://127.0.0.1:4274/mcp',
    toolRoot: '/opt/mise-maker/',
    gameDir: '/tmp/my-game',
  });
  assert.equal(custom.endpoint, 'http://127.0.0.1:4274/mcp');
  assert.equal(custom.claudeHttpCmd, 'claude mcp add --transport http mise-maker http://127.0.0.1:4274/mcp');
  const stdioParsed = JSON.parse(custom.stdioJsonConfig) as {
    mcpServers: { 'mise-maker': { command: string; args: string[] } };
  };
  assert.equal(stdioParsed.mcpServers['mise-maker'].command, 'node');
  assert.deepEqual(stdioParsed.mcpServers['mise-maker'].args, [
    '--experimental-strip-types',
    '/opt/mise-maker/studio/server/mcp.ts',
    '--game-dir',
    '/tmp/my-game',
  ]);
});

test('getOnboardingStepCopy adapts workspace summary and Unity launch step dynamically', () => {
  const openStep = ONBOARDING_STEPS.find((s) => s.id === 'open-project')!;
  const playStep = ONBOARDING_STEPS.find((s) => s.id === 'play-game')!;

  const unityCopy = getOnboardingStepCopy(openStep, { project: 'driftline', title: 'Driftline (Unity)', engine: 'unity' });
  assert.match(unityCopy.summary, /Driftline \(Unity\)/);
  assert.ok(!unityCopy.summary.includes('Cinder Hop'));

  const unityPlay = getOnboardingStepCopy(playStep, { project: 'driftline', engine: 'unity' });
  assert.match(unityPlay.title, /Unity Editor/);

  const webPlay = getOnboardingStepCopy(playStep, { project: 'cinder-hop', engine: 'phaser', commands: { play: ['npm', 'run', 'dev'] } });
  assert.equal(webPlay.title, playStep.title);
});
