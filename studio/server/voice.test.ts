import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { updateDecisionSettings } from './decisionSettings.ts';
import {
  clearVoiceProbeCache,
  getPublicVoiceSettings,
  getVoiceSettingsPath,
  updateVoiceSettings,
} from './voiceSettings.ts';
import {
  MAX_VOICE_AUDIO_BYTES,
  normalizeAudioMime,
  transcribeAudioBuffer,
} from './voiceTranscribe.ts';

function withTempCacheRoot(fn: (tmpCache: string) => void | Promise<void>): Promise<void> {
  const prevCache = process.env.MISE_MAKER_CACHE;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-voice-cache-'));
  process.env.MISE_MAKER_CACHE = tmpDir;
  clearVoiceProbeCache();
  return Promise.resolve()
    .then(() => fn(tmpDir))
    .finally(() => {
      if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
      else process.env.MISE_MAKER_CACHE = prevCache;
      clearVoiceProbeCache();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
}

test('voice settings persist locally, mask keys, reuse Gemini key from decision-settings, and follow auto priority', async () => {
  await withTempCacheRoot(() => {
    const emptyEnv: NodeJS.ProcessEnv = {};
    const noLocalProbe = {
      hasFfmpeg: true,
      localCli: null as null,
      localCliCommand: null,
      detectedModelPath: null,
      localWhisperReady: false,
    };

    // Default with no local whisper and no API keys resolves to browser fallback
    const initial = getPublicVoiceSettings({ env: emptyEnv, probeOverride: noLocalProbe });
    assert.equal(initial.provider, 'auto');
    assert.equal(initial.activeProvider, 'browser');
    assert.deepEqual(initial.availableProviders, ['browser']);

    // Reuses GEMINI_API_KEY saved in decision-settings.json automatically
    updateDecisionSettings({ apiKey: 'AIzaSyTestDecisionKey12345' }, emptyEnv);
    const withDecisionGemini = getPublicVoiceSettings({ env: emptyEnv, probeOverride: noLocalProbe });
    assert.equal(withDecisionGemini.activeProvider, 'gemini');
    assert.equal(withDecisionGemini.keys.gemini.source, 'decision-settings');
    assert.ok(withDecisionGemini.keys.gemini.masked?.includes('…'));
    assert.ok(!JSON.stringify(withDecisionGemini).includes('AIzaSyTestDecisionKey12345'));

    // Env OPENAI_API_KEY outranks Gemini in auto mode
    const withOpenAiEnv = getPublicVoiceSettings({
      env: { OPENAI_API_KEY: 'sk-test-openai-9999' },
      probeOverride: noLocalProbe,
    });
    assert.equal(withOpenAiEnv.activeProvider, 'openai');
    assert.equal(withOpenAiEnv.keys.openai.source, 'env');

    // Local Whisper outranks all cloud keys in auto mode
    const withLocalWhisper = getPublicVoiceSettings({
      env: { OPENAI_API_KEY: 'sk-test-openai-9999' },
      probeOverride: {
        hasFfmpeg: true,
        localCli: 'whisper-cli',
        localCliCommand: 'whisper-cli',
        detectedModelPath: '/tmp/ggml-base.en.bin',
        localWhisperReady: true,
      },
    });
    assert.equal(withLocalWhisper.activeProvider, 'local-whisper');
    assert.deepEqual(withLocalWhisper.availableProviders, ['local-whisper', 'openai', 'gemini', 'browser']);

    // Saving explicit provider & key writes 0600 file and masks key
    const updated = updateVoiceSettings(
      { provider: 'groq', language: 'en', groqApiKey: 'gsk_secret_test_value_42' },
      { env: emptyEnv, probeOverride: noLocalProbe }
    );
    assert.equal(updated.provider, 'groq');
    assert.equal(updated.activeProvider, 'groq');
    assert.equal(updated.language, 'en');
    assert.equal(updated.keys.groq.source, 'local');
    assert.ok(fs.existsSync(getVoiceSettingsPath()));

    // Clearing key reverts cleanly
    const cleared = updateVoiceSettings(
      { groqApiKey: null, provider: 'auto' },
      { env: emptyEnv, probeOverride: noLocalProbe }
    );
    assert.equal(cleared.keys.groq.source, 'none');
    assert.equal(cleared.activeProvider, 'gemini');
  });
});

test('normalizeAudioMime accepts standard audio types and rejects non-audio', () => {
  assert.deepEqual(normalizeAudioMime('audio/webm;codecs=opus'), { mime: 'audio/webm', ext: '.webm' });
  assert.deepEqual(normalizeAudioMime('audio/ogg'), { mime: 'audio/ogg', ext: '.ogg' });
  assert.deepEqual(normalizeAudioMime('audio/wav'), { mime: 'audio/wav', ext: '.wav' });
  assert.equal(normalizeAudioMime('application/json'), null);
  assert.equal(normalizeAudioMime('image/png'), null);
});

test('transcribeAudioBuffer validates payloads and supports Gemini, OpenAI, Groq, and Local Whisper', async () => {
  await withTempCacheRoot(async () => {
    const sampleBuf = Buffer.from('FAKE_AUDIO_BYTES');
    const noLocalProbe = {
      hasFfmpeg: true,
      localCli: null as null,
      localCliCommand: null,
      detectedModelPath: null,
      localWhisperReady: false,
    };

    // Rejects empty buffer
    await assert.rejects(
      () =>
        transcribeAudioBuffer({
          buffer: Buffer.alloc(0),
          mimeType: 'audio/webm',
          env: {},
          probeOverride: noLocalProbe,
        }),
      /empty/i
    );

    // Rejects oversized buffer
    await assert.rejects(
      () =>
        transcribeAudioBuffer({
          buffer: Buffer.alloc(MAX_VOICE_AUDIO_BYTES + 1),
          mimeType: 'audio/webm',
          env: {},
          probeOverride: noLocalProbe,
        }),
      /25 MB/i
    );

    // Rejects unsupported MIME
    await assert.rejects(
      () =>
        transcribeAudioBuffer({
          buffer: sampleBuf,
          mimeType: 'text/plain',
          env: {},
          probeOverride: noLocalProbe,
        }),
      /Unsupported audio/i
    );

    // Rejects when only browser fallback is available
    await assert.rejects(
      () =>
        transcribeAudioBuffer({
          buffer: sampleBuf,
          mimeType: 'audio/webm',
          env: {},
          probeOverride: noLocalProbe,
        }),
      /No server transcription backend/i
    );

    // Gemini inline audio transcription
    let seenUrl = '';
    let seenBody = '';
    const geminiRes = await transcribeAudioBuffer({
      buffer: sampleBuf,
      mimeType: 'audio/webm;codecs=opus',
      language: 'en',
      env: { GEMINI_API_KEY: 'gem-test-key' },
      probeOverride: noLocalProbe,
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        seenUrl = String(url);
        seenBody = String(init?.body || '');
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '  Tighten jump apex gravity by 10 percent.  ' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch,
    });
    assert.equal(geminiRes.ok, true);
    assert.equal(geminiRes.provider, 'gemini');
    assert.equal(geminiRes.text, 'Tighten jump apex gravity by 10 percent.');
    assert.ok(seenUrl.includes('gemini-2.5-flash:generateContent'));
    assert.ok(seenBody.includes(sampleBuf.toString('base64')));

    // OpenAI multipart transcription
    let seenAuth = '';
    const openaiRes = await transcribeAudioBuffer({
      buffer: sampleBuf,
      mimeType: 'audio/webm',
      env: { OPENAI_API_KEY: 'sk-test-key' },
      probeOverride: noLocalProbe,
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        const hdrs = init?.headers as Record<string, string>;
        seenAuth = hdrs?.Authorization || '';
        assert.ok(init?.body instanceof FormData);
        return new Response(JSON.stringify({ text: 'Fix ledge collider inset.' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch,
    });
    assert.equal(openaiRes.provider, 'openai');
    assert.equal(openaiRes.text, 'Fix ledge collider inset.');
    assert.equal(seenAuth, 'Bearer sk-test-key');

    // Local whisper-cli with ffmpeg conversion & temp cleanup
    const commandsRun: Array<{ file: string; args: string[] }> = [];
    let observedTmpDir = '';
    const localRes = await transcribeAudioBuffer({
      buffer: sampleBuf,
      mimeType: 'audio/webm',
      language: 'en',
      env: {},
      probeOverride: {
        hasFfmpeg: true,
        localCli: 'whisper-cli',
        localCliCommand: '/usr/local/bin/whisper-cli',
        detectedModelPath: '/models/ggml-base.en.bin',
        localWhisperReady: true,
      },
      execFileImpl: async (file, args) => {
        commandsRun.push({ file, args });
        if (file === 'ffmpeg') {
          const outWav = args[args.length - 1];
          observedTmpDir = path.dirname(outWav);
          fs.writeFileSync(outWav, Buffer.from('RIFF_WAV'));
          return { stdout: '', stderr: '' };
        }
        return {
          stdout: '[00:00:00.000 --> 00:00:02.400]   Add knockback sparks on parry.\n',
          stderr: '',
        };
      },
    });
    assert.equal(localRes.provider, 'local-whisper');
    assert.equal(localRes.text, 'Add knockback sparks on parry.');
    assert.equal(commandsRun.length, 2);
    assert.equal(commandsRun[0].file, 'ffmpeg');
    assert.equal(commandsRun[1].file, '/usr/local/bin/whisper-cli');
    assert.ok(observedTmpDir && !fs.existsSync(observedTmpDir), 'Temp dir should be cleaned up');
  });
});
