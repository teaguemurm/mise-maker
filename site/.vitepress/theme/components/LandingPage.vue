<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { withBase } from 'vitepress';
import { buildSiteFeedbackUrl } from '../../feedback';
import MiseMascot, { type MiseMood } from './MiseMascot.vue';
import MiseWordmark from './MiseWordmark.vue';

const LANDING_FEEDBACK_URL = buildSiteFeedbackUrl('/');

const CLONE_URL = 'https://github.com/teaguemurm/mise-maker.git';
const SETUP_CMD = 'cd mise-maker && npm run setup && npm start';
const CLONE_CMD = `git clone ${CLONE_URL} && ${SETUP_CMD}`;

const copied = ref(false);
function copyQuickstart() {
  navigator.clipboard?.writeText(CLONE_CMD).catch(() => {});
  copied.value = true;
  setTimeout(() => {
    copied.value = false;
  }, 1600);
}

// Hero Before / After interactive wipe over authentic Sunstone Keep Before & After captures
const wipePercent = ref(52);
const heroMascotMood = computed<MiseMood>(() => (wipePercent.value < 35 ? 'approve' : 'inspect'));

// Interactive Review & Sign-Off Queue
interface GateItem {
  id: string;
  bucket: 'verify' | 'agent';
  title: string;
  yourNote: string;
  agentFix?: string;
  meta: string;
}

function initialGateItems(): GateItem[] {
  return [
    {
      id: 'crop-1',
      bucket: 'verify',
      title: 'Crop #1 · South stair collider bevel',
      yourNote: 'Hero boots sink slightly into mid-stair bevel when sprinting.',
      agentFix: 'Clamped sampleGroundY() slope offset by +0.02m in src/collision.ts and snapped verification frame.',
      meta: 'review_mark_addressed · verification_capture attached',
    },
    {
      id: 'asset-1',
      bucket: 'verify',
      title: 'models/chest.glb',
      yourNote: 'Relic chest blends into back masonry under ambient torchlight.',
      agentFix: 'Enabled warm gold emissive accent (#e3b341) in courtyard.json and re-verified parity.',
      meta: 'SHA-256 updated · parity audit passed',
    },
    {
      id: 'audio-1',
      bucket: 'agent',
      title: 'audio/sword_slash.ogg',
      yourNote: 'Trim tail by 40ms so rapid combo swings do not stack.',
      meta: 'Needs edit · Audio group',
    },
    {
      id: 'crop-2',
      bucket: 'agent',
      title: 'Crop #2 · Interact glyph range',
      yourNote: 'Add a subtle floating interact glyph above Sunstone Relic Chest within 2.5m.',
      meta: 'Open · world (-4.5, 0.8) · seed courtyard-3d-01',
    },
  ];
}

const approvedCount = ref(7);
const gateItems = ref<GateItem[]>(initialGateItems());
const lastMood = ref<MiseMood>('inspect');

const verifyItems = computed(() => gateItems.value.filter((i) => i.bucket === 'verify'));
const agentItems = computed(() => gateItems.value.filter((i) => i.bucket === 'agent'));
const totalItems = computed(() => approvedCount.value + verifyItems.value.length + agentItems.value.length);

const gateMascotMood = computed<MiseMood>(() => (verifyItems.value.length === 0 ? 'wrap' : lastMood.value));
const gateCaption = computed(() => {
  const n = verifyItems.value.length;
  if (n === 0) return 'All caught up — your review queue is clear';
  return `${n} ${n === 1 ? 'fix' : 'fixes'} waiting for your sign-off`;
});

function approveItem(id: string) {
  gateItems.value = gateItems.value.filter((i) => i.id !== id);
  approvedCount.value += 1;
  lastMood.value = 'approve';
}

function sendBackItem(id: string) {
  const target = gateItems.value.find((i) => i.id === id);
  if (target) {
    target.bucket = 'agent';
    target.meta = 'Re-opened by human';
    lastMood.value = 'redo';
  }
}

function resetGate() {
  approvedCount.value = 7;
  gateItems.value = initialGateItems();
  lastMood.value = 'inspect';
}

// Workspaces Filmstrip showcasing real Studio screenshots from docs/images/
type WorkspaceKey = 'world' | 'captures' | 'assets' | 'home';
interface WorkspaceItem {
  tab: string;
  title: string;
  body: string;
  bullets: string[];
  image: string;
  alt: string;
  caption: string;
  docHref: string;
}
const activeWs = ref<WorkspaceKey>('world');

const workspaces: Record<WorkspaceKey, WorkspaceItem> = {
  world: {
    tab: 'World & Scene',
    title: 'Direct 2D & 3D World Editing',
    body: 'Move, rotate, scale, and tweak entity properties directly in the browser with W/E/R gizmos, non-destructive JSON/RON saves, and live SSE sync straight into your running game window.',
    bullets: [
      'Single source of truth enforced by stack-aware sceneParity audits',
      'Drop spatial pins whenever an issue needs code changes instead of placement tweaks',
      'Undo/Redo stack, camera presets, and live game viewport framing',
    ],
    image: '/images/world-3d-scene.png',
    alt: 'Mise Maker 3D World and Scene editor inspecting Sunstone Keep courtyard with transform gizmos',
    caption: 'Sunstone Keep (3D) · World & Scene live SSE transform editor',
    docHref: '/handbook/workspaces/core-workspaces',
  },
  captures: {
    tab: 'Captures',
    title: 'Playtest Captures with World-Space Crops',
    body: 'Press \\ while playing to snap a screenshot plus its .meta.json (camera, player position, and repro seed). Drag marquee crops over issues so agents inspect exact PNG regions over MCP.',
    bullets: [
      'Silent capture (\\) and pause + snap (F10) with auto-archiving once issues resolve',
      'Inline PNG crops, world coordinates & voice dictation (Alt+M) delivered via MCP',
      'Built-in Before / After swipe and side-by-side verification comparison',
    ],
    image: '/images/captures-triage.png',
    alt: 'Mise Maker Captures workspace showing cropped regions, repro state, and agent fix verification',
    caption: 'Sunstone Keep (3D) · Captures marquee crop triage & verification',
    docHref: '/handbook/architecture/review-and-capture-engine',
  },
  assets: {
    tab: 'Assets & Audio',
    title: '2D, 3D & Audio Triage with Provenance',
    body: 'Audition sprites, interactive .glb turntables, and Web Audio SFX with a pitch-shift stress-tester. Compare staged candidate options and auto-trigger re-review on any SHA-256 change.',
    bullets: [
      'Pitch-shift dry-foley check (0.75x – 1.50x) and seamless loop auditioning',
      'Multi-option staging promotion & per-modality sourcing rules (visual vs. audio)',
      'Pure-Node CREDITS.md builder backed by assets/provenance.json',
    ],
    image: '/images/assets-audio-triage.png',
    alt: 'Mise Maker Assets workspace showing Web Audio waveform and pitch-shift stress-tester',
    caption: 'Sunstone Keep (3D) · Audio waveform & pitch-shift stress-tester',
    docHref: '/handbook/workspaces/core-workspaces',
  },
  home: {
    tab: 'Home & Queue',
    title: 'Project Dailies & Review Queue',
    body: 'Start every session in Project Home: see the Review status progress bar, items waiting for sign-off, live MCP agent connection status, latest playtest frame, and smoke check health.',
    bullets: [
      'Live SSE updates, inline review replies, and optional Decision Model Change Triage',
      'Git changed files mapped straight back to their owning workspace',
      'Zero-setup Copy for Agent fallback whenever MCP is offline',
    ],
    image: '/images/home-quality-gate.png',
    alt: 'Mise Maker Project Home showing Review status progress bar, ready-to-verify items, and latest frame',
    caption: 'Sunstone Keep (3D) · Project Home & Review Queue',
    docHref: '/handbook/workspaces/review-queue',
  },
};

// Screenshot zoom lightbox
const lightboxWs = ref<WorkspaceItem | null>(null);
const lightboxCloseRef = ref<HTMLButtonElement | null>(null);
let lastLightboxTrigger: HTMLElement | null = null;

function openLightbox(ws: WorkspaceItem, event: MouseEvent) {
  lastLightboxTrigger = event.currentTarget as HTMLElement | null;
  lightboxWs.value = ws;
  nextTick(() => {
    lightboxCloseRef.value?.focus();
  });
}

function closeLightbox() {
  lightboxWs.value = null;
  nextTick(() => {
    lastLightboxTrigger?.focus();
    lastLightboxTrigger = null;
  });
}

function onWindowKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && lightboxWs.value) {
    closeLightbox();
  }
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', onWindowKeydown);
});

const demos = [
  {
    name: 'Cinder Hop',
    stack: 'TypeScript + Phaser 3',
    desc: '2D action-platformer, Sprite & Action Feel labs, Jump Ruler, live SSE tilemap sync.',
  },
  {
    name: 'Sunstone Keep',
    stack: 'TypeScript + Three.js',
    desc: '3D courtyard diorama, W/E/R gizmos, .glb turntable & live playtest captures.',
  },
  {
    name: 'Ashenvale',
    stack: 'TypeScript + Phaser 3',
    desc: 'Multi-map 2D JRPG, Narrative Graph dialogue trees, Balance & Curves tables.',
  },
  {
    name: 'Hexbound',
    stack: 'C# + MonoGame',
    desc: 'Native hex tactics, TOML tuning, Monte Carlo simulations & custom MCP tab.',
  },
  {
    name: 'Lantern Ward',
    stack: 'Rust + Bevy',
    desc: 'JSON levels & dialogue, native GPU captures, and live bevy_remote RPC.',
  },
  {
    name: 'Driftline',
    stack: 'Unity 6 + C#',
    desc: 'Read-only 3D World Mirror, Track Designer custom tab & MiseBridge.cs captures.',
  },
  {
    name: 'Ember Vale',
    stack: 'Godot 4 + GDScript',
    desc: '2.5D HD-2D courtyard, direct .tscn reader, Sprite3D billboards & mise_bridge.gd.',
  },
];
</script>

<template>
  <div class="mise-landing">
    <!-- =================================================================== -->
    <!-- HERO: Editorial Pitch + Authentic Sunstone Keep Before/After Stage  -->
    <!-- =================================================================== -->
    <section class="lp-section lp-hero">
      <div class="lp-container lp-hero-grid">
        <!-- Left Pitch -->
        <div class="lp-hero-copy">
          <div class="lp-meta-strip">
            <span class="lp-badge-neutral">Apache-2.0</span>
            <span>Local-first</span>
            <span class="lp-slash">/</span>
            <span>Node 22+</span>
            <span class="lp-slash">/</span>
            <span>Zero runtime lock-in</span>
          </div>

          <h1 class="lp-h1">Keep creative control at AI speed.</h1>

          <p class="lp-lead">
            A local game studio companion where coding agents propose assets, fix playtest captures, and build per-game
            tools over MCP — while only you approve what ships.
          </p>

          <div class="lp-cta-row">
            <a :href="withBase('/handbook/')" class="lp-btn lp-btn-primary">Read the Handbook</a>
            <a href="#quality-gate" class="lp-btn lp-btn-secondary">Try the Review Queue</a>
          </div>

          <div id="quickstart-cmd" class="lp-quickstart">
            <div class="lp-terminal-pill">
              <code class="lp-terminal-code lp-terminal-line1"><span class="lp-prompt">$</span>git clone {{ CLONE_URL }}</code>
              <code class="lp-terminal-code lp-terminal-line2"><span class="lp-prompt" aria-hidden="true"></span>{{ SETUP_CMD }}</code>
              <button type="button" class="lp-copy-btn lp-terminal-copy" :data-copied="copied" @click="copyQuickstart">
                {{ copied ? 'Copied' : 'Copy' }}
              </button>
            </div>
            <p class="lp-sub-note">
              Works with Claude Code, Cursor, Codex, and Antigravity via local Streamable HTTP MCP (16 tools) or
              zero-setup clipboard prompts.
            </p>
          </div>
        </div>

        <!-- Right Focal Stage: Authentic Sunstone Keep Courtyard Before/After Wipe -->
        <div class="lp-hero-stage">
          <div class="lp-stage-frame">
            <div class="clapper-whisper" />

            <div class="lp-stage-bar">
              <div class="lp-stage-title-group">
                <MiseMascot :mood="heroMascotMood" :size="30" title="Mise director mascot" />
                <div class="lp-stage-titles">
                  <div class="lp-stage-name">Sunstone Keep (3D) / Captures</div>
                  <div class="lp-stage-meta">courtyard · player (-4.5, 0.8) · seed courtyard-3d-01</div>
                </div>
              </div>
              <span class="lp-pill-cyan">
                <span class="lp-dot-cyan" />
                MCP Connected
              </span>
            </div>

            <!-- Authentic Playtest Capture Comparison Canvas -->
            <div class="lp-wipe-viewport">
              <!-- AFTER Layer: Verified clean courtyard capture from examples/sunstone-keep -->
              <div class="lp-wipe-layer lp-wipe-after">
                <img
                  :src="withBase('/images/sunstone-after.png')"
                  alt="Sunstone Keep 3D courtyard after fix: aligned pillars, open lit keep arch, centered chest, and clear hero path"
                  class="lp-wipe-img"
                />
              </div>

              <!-- BEFORE Layer: Clipped by slider, showing real clipping/lighting bugs & marquee crops -->
              <div class="lp-wipe-layer lp-wipe-before" :style="{ clipPath: `inset(0 ${100 - wipePercent}% 0 0)` }">
                <img
                  :src="withBase('/images/sunstone-before.png')"
                  alt="Sunstone Keep 3D courtyard before fix: boulder clipping into hero, tilted west pillar, fallen arch lintel, sunken chest, and unlit torches"
                  class="lp-wipe-img"
                />
                <!-- Real marquee crop boxes over the actual bugs in sunstone-before.png -->
                <div class="lp-crop-box lp-crop-gate">
                  <span class="lp-crop-tag">#2 gate lintel</span>
                </div>
                <div class="lp-crop-box lp-crop-collision">
                  <span class="lp-crop-tag">#1 clipping</span>
                </div>
              </div>

              <!-- Vertical Wipe Handle -->
              <div class="lp-wipe-divider" :style="{ left: `${wipePercent}%` }">
                <div class="lp-wipe-knob" aria-hidden="true">↔</div>
              </div>

              <div class="lp-corner-badge lp-corner-left">
                Before<span class="lp-badge-detail"> · Capture #14</span>
              </div>
              <div class="lp-corner-badge lp-corner-right">
                After<span class="lp-badge-detail"> · Verification shot</span>
              </div>

              <!-- Unclipped above the wipe layer; dims when slider is mostly showing Before -->
              <div class="lp-verified-callout" :class="{ 'is-dimmed': wipePercent > 68 }">
                <span class="lp-verified-dot" />
                <span>courtyard.json · verified</span>
              </div>

              <input
                v-model.number="wipePercent"
                type="range"
                min="12"
                max="88"
                aria-label="Drag to compare playtest capture before and after verified fix"
                class="lp-wipe-input"
              />
            </div>

            <div class="lp-stage-footer">
              <div class="lp-lifecycle">
                <span class="lp-pill-canary">Open</span>
                <span class="lp-sep">›</span>
                <span class="lp-pill-cyan">Ready to verify</span>
                <span class="lp-sep">›</span>
                <span class="lp-pill-emerald">Approved</span>
              </div>
              <div class="lp-wipe-controls">
                <span class="lp-wipe-hint">Drag frame to compare</span>
                <button type="button" class="lp-mini-btn" @click="wipePercent = 82">Before</button>
                <button type="button" class="lp-mini-btn" @click="wipePercent = 18">After</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- =================================================================== -->
    <!-- SECTION 1.5: WHY MISE — DIRECTOR'S NOTE STRIP                       -->
    <!-- =================================================================== -->
    <section class="lp-section lp-bordered lp-mise-strip">
      <div class="lp-container lp-mise-grid">
        <div class="lp-mise-copy">
          <div class="lp-mise-lockup">
            <MiseWordmark size="editorial" :show-maker="false" />
            <span class="lp-mise-phonetic lp-mono">/miːz/ · from <em>mise-en-scène</em></span>
          </div>
          <h2 class="lp-h2 lp-h2-sm">"Placing on stage" — everything inside the frame.</h2>
          <p class="lp-body">
            In theatre and cinema, <em>mise-en-scène</em> is the director's craft: composition, props, lighting, sound,
            and pacing. Coding agents can set the stage fast, but they can't see whether a frame actually works.
          </p>
        </div>

        <div class="lp-mise-pillars">
          <div class="lp-mise-row">
            <div class="lp-mise-label">Stage the Frame</div>
            <div class="lp-mise-desc">
              Inspect 3D geometry, drag gizmos, and crop playtest screenshots in <strong>World &amp; Scene</strong> and
              <strong>Captures</strong> instead of describing coordinates in a chat prompt.
            </div>
          </div>
          <div class="lp-mise-row">
            <div class="lp-mise-label">Audition the Craft</div>
            <div class="lp-mise-desc">
              Check sprites, <code class="lp-inline-code">.glb</code> turntables, pitch-shifted foley, and declarative
              tuning in <strong>Assets</strong> and <strong>Tuning</strong> so feel and polish stay tactile.
            </div>
          </div>
          <div class="lp-mise-row">
            <div class="lp-mise-label">Call the Final Cut</div>
            <div class="lp-mise-desc">
              Agents act as the crew — fixing code and submitting takes to
              <span class="lp-c-verify lp-mise-review-ref">Your Review</span> — while only the human director approves
              what ships.
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- =================================================================== -->
    <!-- SECTION 2: AGENTS FIX, YOU SIGN OFF. (Open Canvas Layout)           -->
    <!-- =================================================================== -->
    <section id="quality-gate" class="lp-section lp-bordered">
      <div class="lp-container lp-stack-lg">
        <div class="lp-section-header">
          <div class="lp-section-intro">
            <h2 class="lp-h2">Agents Fix, You Sign Off.</h2>
            <p class="lp-body">
              Your coding agent reads open feedback over MCP, edits code or assets, attaches verification proof, and
              moves items into <strong>Your Review</strong>. Agents can never self-approve human verdicts.
            </p>
          </div>

          <div class="lp-mascot-status">
            <MiseMascot :mood="gateMascotMood" :size="40" title="Mise quality gate status" />
            <div>
              <div class="lp-mascot-line">{{ gateCaption }}</div>
              <button type="button" class="lp-link-btn" @click="resetGate">Reset interactive demo</button>
            </div>
          </div>
        </div>

        <!-- Authentic 3-Segment Human Quality Gate Progress Bar -->
        <div class="lp-gate-bar-wrap">
          <div class="lp-gate-bar-labels num">
            <span class="lp-gate-bar-title">Review status</span>
            <div class="lp-gate-counts">
              <span class="lp-c-approved">{{ approvedCount }} approved</span>
              <span class="lp-c-verify">{{ verifyItems.length }} ready to verify</span>
              <span class="lp-c-agent">{{ agentItems.length }} open for agent</span>
            </div>
          </div>
          <div class="lp-gate-track">
            <div class="lp-gate-seg lp-seg-approved" :style="{ width: `${(approvedCount / totalItems) * 100}%` }" />
            <div class="lp-gate-seg lp-seg-verify" :style="{ width: `${(verifyItems.length / totalItems) * 100}%` }" />
            <div class="lp-gate-seg lp-seg-agent" :style="{ width: `${(agentItems.length / totalItems) * 100}%` }" />
          </div>
        </div>

        <!-- Dual-Column Workbench (Matches Real Studio: Your Review LEFT, Agent Queue RIGHT) -->
        <div class="lp-stage-frame lp-gate-columns">
          <!-- Left: Your Review (Blueprint Teal) -->
          <div class="lp-gate-col">
            <div class="lp-gate-col-head">
              <div class="lp-gate-col-title">
                <span class="lp-dot-cyan" />
                <span>Your Review</span>
                <span class="lp-pill-cyan num">{{ verifyItems.length }}</span>
              </div>
              <span class="lp-gate-col-meta">Human-only sign-off</span>
            </div>

            <div v-if="verifyItems.length === 0" class="lp-empty-bucket">
              <div class="lp-empty-title">All verification items signed off</div>
              <div class="lp-empty-sub">New agent fixes stream here live over SSE.</div>
            </div>

            <div v-else class="lp-gate-list">
              <article v-for="item in verifyItems" :key="item.id" class="lp-review-card lp-card-verify">
                <div class="lp-card-top">
                  <div class="lp-card-title">{{ item.title }}</div>
                  <span class="lp-pill-cyan">Ready to verify</span>
                </div>
                <div class="lp-agent-fix">
                  <strong>Agent fix:</strong> {{ item.agentFix }}
                </div>
                <div class="lp-card-foot">
                  <span class="lp-card-meta">{{ item.meta }}</span>
                  <div class="lp-card-actions">
                    <button type="button" class="lp-mini-btn" @click="sendBackItem(item.id)">Send back</button>
                    <button type="button" class="lp-approve-btn" @click="approveItem(item.id)">Approve</button>
                  </div>
                </div>
              </article>
            </div>
          </div>

          <!-- Right: Agent Queue (Clapperboard Canary) -->
          <div class="lp-gate-col lp-gate-col-right">
            <div class="lp-gate-col-head">
              <div class="lp-gate-col-title">
                <span class="lp-dot-canary" />
                <span>Agent Queue</span>
                <span class="lp-pill-canary num">{{ agentItems.length }}</span>
              </div>
              <span class="lp-gate-col-meta lp-mono">review_get_queue()</span>
            </div>

            <div class="lp-gate-list">
              <article v-for="item in agentItems" :key="item.id" class="lp-review-card lp-card-agent">
                <div class="lp-card-top">
                  <div class="lp-card-title">{{ item.title }}</div>
                  <span class="lp-pill-canary">Needs edit</span>
                </div>
                <div class="lp-card-note">{{ item.yourNote }}</div>
                <div class="lp-card-foot">
                  <span class="lp-card-meta">{{ item.meta }}</span>
                  <span class="lp-card-meta">Queued in ledger</span>
                </div>
              </article>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- =================================================================== -->
    <!-- SECTION 3: REAL WORKSPACES FILMSTRIP (Authentic Studio Captures)    -->
    <!-- =================================================================== -->
    <section class="lp-section lp-bordered">
      <div class="lp-container lp-stack-lg">
        <div class="lp-ws-header">
          <div class="lp-section-intro">
            <h2 class="lp-h2">Eight core workspaces, built for real game assets</h2>
            <p class="lp-body">
              Inspect 3D scenes, marquee-crop playtest frames, stress-test audio pitch shifts, and tune declarative data
              directly — without burning an LLM turn on simple placement tweaks.
            </p>
          </div>

          <div class="lp-seg-track" role="tablist" aria-label="Workspace previews">
            <button
              v-for="(ws, key) in workspaces"
              :key="key"
              type="button"
              role="tab"
              :aria-selected="activeWs === key"
              class="lp-seg-btn"
              :data-active="activeWs === key"
              @click="activeWs = key as WorkspaceKey"
            >
              {{ ws.tab }}
            </button>
          </div>
        </div>

        <div class="lp-ws-grid">
          <div class="lp-ws-copy">
            <h3 class="lp-h3">{{ workspaces[activeWs].title }}</h3>
            <p class="lp-body">{{ workspaces[activeWs].body }}</p>
            <ul class="lp-bullet-list">
              <li v-for="b in workspaces[activeWs].bullets" :key="b">{{ b }}</li>
            </ul>
            <a :href="withBase(workspaces[activeWs].docHref)" class="lp-inline-link">Read workspace documentation</a>
          </div>

          <figure class="lp-ws-figure">
            <button
              type="button"
              class="lp-screenshot-frame lp-screenshot-trigger"
              :aria-label="`Expand screenshot: ${workspaces[activeWs].caption}`"
              @click="openLightbox(workspaces[activeWs], $event)"
            >
              <img :src="withBase(workspaces[activeWs].image)" :alt="workspaces[activeWs].alt" class="lp-screenshot-img" />
              <span class="lp-zoom-pill" aria-hidden="true">Click to expand ⤢</span>
            </button>
            <figcaption class="lp-figcaption">{{ workspaces[activeWs].caption }}</figcaption>
          </figure>
        </div>
      </div>
    </section>

    <!-- =================================================================== -->
    <!-- SECTION 4: THREE-LAYER MUTABLE STUDIO                               -->
    <!-- =================================================================== -->
    <section class="lp-section lp-bordered">
      <div class="lp-container lp-mutate-grid">
        <div class="lp-mutate-copy">
          <h2 class="lp-h2">A studio that mutates for your game — and resets cleanly</h2>
          <p class="lp-body">
            Every game needs custom tools. Ask your coding agent to write a React tab right inside your game repo; Mise
            Maker bundles it on demand with esbuild and exposes its summary back over MCP.
          </p>

          <div class="lp-layer-list">
            <div class="lp-layer-row">
              <div>
                <div class="lp-layer-name">Core Workspaces</div>
                <div class="lp-layer-desc">Home, Review &amp; Notes, Assets, Tuning, World &amp; Scene, Captures, Performance, Settings.</div>
              </div>
              <span class="lp-layer-tag">8 built-in</span>
            </div>
            <div class="lp-layer-row">
              <div>
                <div class="lp-layer-name">Optional Starter Labs</div>
                <div class="lp-layer-desc">Sprite Lab, Action &amp; Feel, Narrative Graph, Balance &amp; Curves, Simulations, Design Audit.</div>
              </div>
              <span class="lp-layer-tag">Toggleable</span>
            </div>
            <div class="lp-layer-row">
              <div>
                <div class="lp-layer-name">Per-Game Custom Tabs</div>
                <div class="lp-layer-desc">Live in <code class="lp-inline-code">.mise-maker/tabs/*.tsx</code> inside your game repo — zero fork drift.</div>
              </div>
              <span class="lp-layer-tag lp-c-verify">MCP-ready</span>
            </div>
          </div>
        </div>

        <div class="lp-stage-frame lp-code-stage">
          <div class="lp-code-head">
            <div class="lp-code-file">
              <span class="lp-mono">.mise-maker/tabs/deck-curve.tsx</span>
              <span class="lp-pill-emerald">esbuild hot-reload</span>
            </div>
            <span class="lp-mono lp-c-verify lp-code-uri">mise-maker://custom-tabs/deck-curve</span>
          </div>
          <pre class="lp-code-pre"><code><span class="tok-cm">// Lives in your game repo — zero dependency on mise-maker source</span>
<span class="tok-kw">import</span> { SplitInspector, HistogramChart, useGameData } <span class="tok-kw">from</span> <span class="tok-str">'@mise-maker/sdk'</span>;

<span class="tok-kw">export const</span> tabMeta = {
  id: <span class="tok-str">'deck-curve'</span>,
  label: <span class="tok-str">'Deck Mana Curve'</span>,
  mcp: {
    summary: <span class="tok-str">'Inspect card cost distribution and flag balance outliers'</span>,
    dataFiles: [<span class="tok-str">'data/cards.toml'</span>],
  },
};

<span class="tok-kw">export default function</span> <span class="tok-fn">DeckCurveTab</span>() {
  <span class="tok-kw">const</span> { data } = useGameData(<span class="tok-str">'data/cards.toml'</span>);
  <span class="tok-kw">return</span> &lt;HistogramChart values={data.cards.map(c =&gt; c.cost)} /&gt;;
}</code></pre>
        </div>
      </div>
    </section>

    <!-- =================================================================== -->
    <!-- SECTION 5: SEVEN BUNDLED DEMOS & ENGINE MATRIX                      -->
    <!-- =================================================================== -->
    <section class="lp-section lp-bordered">
      <div class="lp-container lp-stack-md">
        <div class="lp-demos-head">
          <h2 class="lp-h2 lp-h2-sm">Seven bundled demos. Any engine. Any coding agent.</h2>
          <a :href="withBase('/handbook/integrations/engines')" class="lp-inline-link">Compare engine integrations</a>
        </div>

        <div class="lp-demos-grid">
          <div v-for="d in demos" :key="d.name" class="lp-demo-card">
            <div class="lp-demo-name">{{ d.name }}</div>
            <div class="lp-demo-stack">{{ d.stack }}</div>
            <div class="lp-demo-desc">{{ d.desc }}</div>
          </div>
        </div>

        <div class="lp-unity-strip">
          <div class="lp-unity-copy">
            <strong>Already in Unity or Godot 4?</strong> Keep your editor and drop in the non-destructive
            <code class="lp-inline-code">MiseBridge.cs</code> or <code class="lp-inline-code">mise_bridge.gd</code>
            companion (with direct <code class="lp-inline-code">.tscn</code> reading) — or explore the
            <code class="lp-inline-code">driftline</code> and <code class="lp-inline-code">ember-vale</code> demos.
          </div>
          <a :href="withBase('/handbook/integrations/engines')" class="lp-inline-link lp-unity-link">
            Engine integration guides →
          </a>
        </div>
      </div>
    </section>

    <!-- =================================================================== -->
    <!-- SECTION 6: QUIET CLOSING CTA                                        -->
    <!-- =================================================================== -->
    <section class="lp-section lp-bordered lp-closing">
      <div class="lp-container lp-closing-row">
        <div class="lp-closing-copy">
          <h2 class="lp-h2 lp-h2-sm">Local-first. Open-source. Zero runtime lock-in.</h2>
          <p class="lp-body">
            Clone the repo, connect your coding agent over MCP, and keep final sign-off in your hands.
          </p>
        </div>
        <div class="lp-closing-actions">
          <a :href="withBase('/handbook/')" class="lp-btn lp-btn-primary">Read the Handbook</a>
          <a
            href="https://github.com/teaguemurm/mise-maker"
            target="_blank"
            rel="noopener noreferrer"
            class="lp-btn lp-btn-secondary"
          >
            Star on GitHub
          </a>
          <a
            :href="LANDING_FEEDBACK_URL"
            target="_blank"
            rel="noopener noreferrer"
            class="lp-inline-link"
          >
            Send Feedback ↗
          </a>
          <a href="#quickstart-cmd" class="lp-inline-link">Get Quickstart ↑</a>
        </div>
      </div>
    </section>

    <!-- Screenshot Zoom Lightbox -->
    <Teleport to="body">
      <div
        v-if="lightboxWs"
        class="lp-lightbox-backdrop"
        role="dialog"
        aria-modal="true"
        :aria-label="lightboxWs.caption"
        @click.self="closeLightbox"
      >
        <div class="lp-lightbox-dialog">
          <div class="lp-lightbox-bar">
            <span class="lp-lightbox-caption">{{ lightboxWs.caption }}</span>
            <button
              ref="lightboxCloseRef"
              type="button"
              class="lp-mini-btn lp-lightbox-close"
              @click="closeLightbox"
            >
              Close (Esc)
            </button>
          </div>
          <img :src="withBase(lightboxWs.image)" :alt="lightboxWs.alt" class="lp-lightbox-img" />
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.mise-landing {
  background: var(--booth-canvas);
  color: var(--text-primary);
}

.lp-container {
  max-width: 1440px;
  margin: 0 auto;
  padding: 0 32px;
}

.lp-section {
  padding: 64px 0;
}

.lp-hero {
  padding: 48px 0 72px;
}

.lp-bordered {
  border-top: 1px solid var(--border-subtle);
}

.lp-stack-lg {
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.lp-stack-md {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

/* Typography */
.lp-h1 {
  margin: 0;
  font-size: clamp(32px, 4.2vw, 44px);
  font-weight: 700;
  line-height: 1.08;
  letter-spacing: -0.03em;
  color: var(--text-primary);
}

.lp-h2 {
  margin: 0;
  font-size: clamp(22px, 2.6vw, 28px);
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.025em;
  color: var(--text-primary);
}

.lp-h2-sm {
  font-size: clamp(19px, 2.2vw, 22px);
}

.lp-h3 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.lp-lead {
  margin: 0;
  font-size: 15.5px;
  line-height: 1.62;
  color: var(--text-secondary);
  max-width: 48ch;
}

.lp-body {
  margin: 0;
  font-size: 14.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.lp-body strong {
  color: var(--text-primary);
}

.lp-mono {
  font-family: var(--vp-font-family-mono);
  font-variant-numeric: tabular-nums;
}

/* Hero Layout */
.lp-hero-grid {
  display: grid;
  grid-template-columns: clamp(360px, 34vw, 440px) minmax(0, 1fr);
  gap: 44px;
  align-items: center;
}

.lp-hero-copy {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.lp-hero-stage {
  min-width: 0;
}

.lp-meta-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-tertiary);
}

.lp-slash {
  opacity: 0.4;
}

.lp-badge-neutral {
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--surface-tint);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}

.lp-cta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding-top: 4px;
}

.lp-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 40px;
  padding: 0 18px;
  border-radius: 6px;
  font-size: 13.5px;
  font-weight: 600;
  text-decoration: none;
  transition: background-color 120ms var(--ease-out), border-color 120ms var(--ease-out), transform 110ms var(--ease-out);
}

.lp-btn:active {
  transform: scale(0.97);
}

.lp-btn-primary {
  background: var(--accent);
  color: var(--accent-ink);
  border: 1px solid var(--accent);
}

.lp-btn-primary:hover {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

.lp-btn-secondary {
  background: var(--booth-elevated);
  color: var(--text-primary);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-card);
}

.lp-btn-secondary:hover {
  background: var(--booth-hover);
  border-color: var(--border-strong);
}

.lp-quickstart {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 4px;
  min-width: 0;
  max-width: 100%;
}

.lp-terminal-pill {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 4px 10px;
  padding: 10px 10px 10px 12px;
  border-radius: 6px;
  background: var(--booth-inset);
  border: 1px solid var(--border-subtle);
  min-width: 0;
  max-width: 100%;
}

.lp-terminal-code {
  display: block;
  min-width: 0;
  font-family: var(--vp-font-family-mono);
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.lp-terminal-line1 {
  grid-column: 1 / -1;
}

.lp-terminal-line2 {
  grid-column: 1;
}

.lp-terminal-copy {
  grid-column: 2;
  justify-self: end;
}

.lp-prompt {
  display: inline-block;
  width: 14px;
  color: var(--text-muted);
  user-select: none;
}

.lp-copy-btn {
  flex-shrink: 0;
  padding: 4px 10px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 500;
  background: var(--booth-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--text-primary);
  cursor: pointer;
  transition: background-color 120ms var(--ease-out), color 120ms var(--ease-out);
}

.lp-copy-btn:hover {
  background: var(--booth-hover);
}

.lp-copy-btn[data-copied='true'] {
  color: var(--status-approved);
  border-color: var(--status-approved-border);
}

.lp-sub-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-tertiary);
}

/* Hero Screening Room Stage */
.lp-stage-frame {
  background: var(--booth-panel);
  border-radius: 14px;
  box-shadow: var(--shadow-card);
  overflow: hidden;
}

.lp-stage-bar {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-subtle);
}

.lp-stage-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.lp-stage-titles {
  min-width: 0;
}

.lp-stage-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.lp-stage-meta {
  font-family: var(--vp-font-family-mono);
  font-size: 11.5px;
  color: var(--text-tertiary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Authentic Sunstone Keep Before / After Viewport */
.lp-wipe-viewport {
  position: relative;
  aspect-ratio: 16 / 9.5;
  background: #101014;
  overflow: hidden;
  user-select: none;
}

.lp-wipe-layer {
  position: absolute;
  inset: 0;
}

.lp-wipe-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

/* Marquee Crop Boxes positioned directly over the real bugs in sunstone-before.png */
.lp-crop-box {
  position: absolute;
  border: 2px solid #f4c430;
  background: rgba(244, 196, 48, 0.06);
  border-radius: 2px;
  pointer-events: none;
}

.lp-crop-gate {
  left: 38.5%;
  top: 10%;
  width: 22%;
  height: 22%;
}

.lp-crop-collision {
  left: 29.5%;
  top: 34%;
  width: 24.5%;
  height: 38%;
}

.lp-crop-tag {
  position: absolute;
  top: -22px;
  left: -2px;
  padding: 2px 7px;
  border-radius: 3px;
  background: #f4c430;
  color: #141312;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.3;
  white-space: nowrap;
}

.lp-verified-callout {
  position: absolute;
  right: 14px;
  bottom: 14px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 6px;
  background: rgba(20, 19, 18, 0.88);
  border: 1px solid rgba(82, 196, 125, 0.48);
  color: #52c47d;
  font-family: var(--vp-font-family-mono);
  font-size: 11.5px;
  font-weight: 500;
  pointer-events: none;
  transition: opacity 160ms var(--ease-out);
}

.lp-verified-callout.is-dimmed {
  opacity: 0.28;
}

.lp-verified-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #52c47d;
}

.lp-wipe-divider {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--accent);
  box-shadow: 0 0 14px rgba(0, 0, 0, 0.65);
  pointer-events: none;
}

.lp-wipe-knob {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 28px;
  height: 28px;
  border-radius: 999px;
  background: var(--accent);
  color: #141312;
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.55);
}

.lp-corner-badge {
  position: absolute;
  top: 12px;
  padding: 4px 10px;
  border-radius: 5px;
  background: rgba(20, 19, 18, 0.84);
  font-size: 11.5px;
  font-weight: 500;
  pointer-events: none;
}

.lp-corner-left {
  left: 12px;
  border: 1px solid rgba(244, 239, 230, 0.16);
  color: #f4efe6;
}

.lp-corner-right {
  right: 12px;
  border: 1px solid rgba(82, 196, 125, 0.45);
  color: #52c47d;
}

.lp-wipe-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: ew-resize;
  margin: 0;
}

.lp-stage-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px;
  border-top: 1px solid var(--border-subtle);
  font-size: 12px;
}

.lp-lifecycle {
  display: flex;
  align-items: center;
  gap: 6px;
}

.lp-sep {
  color: var(--text-muted);
}

.lp-wipe-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-tertiary);
}

.lp-wipe-hint {
  margin-right: 2px;
}

/* Semantic Pills */
.lp-pill-cyan,
.lp-pill-canary,
.lp-pill-emerald {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
}

.lp-pill-cyan {
  background: var(--accent-cyan-soft);
  border: 1px solid var(--accent-cyan-border);
  color: var(--accent-cyan);
}

.lp-pill-canary {
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent-text);
}

.lp-pill-emerald {
  background: var(--status-approved-soft);
  border: 1px solid var(--status-approved-border);
  color: var(--status-approved);
}

.lp-dot-cyan,
.lp-dot-canary {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  display: inline-block;
  flex-shrink: 0;
}

.lp-dot-cyan {
  background: var(--accent-cyan);
}

.lp-dot-canary {
  background: var(--accent);
}

/* Section Headers */
.lp-section-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
}

.lp-section-intro {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 60ch;
}

.lp-mascot-status {
  display: flex;
  align-items: center;
  gap: 12px;
}

.lp-mascot-line {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.lp-link-btn {
  padding: 0;
  margin-top: 2px;
  background: transparent;
  border: none;
  font-size: 12px;
  color: var(--text-tertiary);
  text-decoration: underline;
  cursor: pointer;
}

.lp-link-btn:hover {
  color: var(--text-primary);
}

/* 3-Segment Quality Gate Bar */
.lp-gate-bar-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.lp-gate-bar-labels {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 12px;
  font-size: 12.5px;
  font-weight: 500;
}

.lp-gate-bar-title {
  color: var(--text-secondary);
}

.lp-gate-counts {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
}

.lp-c-approved {
  color: var(--status-approved);
}

.lp-c-verify {
  color: var(--accent-cyan);
}

.lp-c-agent {
  color: var(--accent-text);
}

.lp-gate-track {
  height: 6px;
  width: 100%;
  border-radius: 999px;
  overflow: hidden;
  display: flex;
  gap: 2px;
  background: var(--surface-tint);
}

.lp-gate-seg {
  height: 100%;
  transition: width 240ms var(--ease-out);
}

.lp-seg-approved {
  background: var(--status-approved);
}

.lp-seg-verify {
  background: var(--accent-cyan);
}

.lp-seg-agent {
  background: var(--accent);
}

/* Two-Bucket Gate Columns */
.lp-gate-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.lp-gate-col {
  padding: 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.lp-gate-col-right {
  border-left: 1px solid var(--border-subtle);
}

.lp-gate-col-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-subtle);
}

.lp-gate-col-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.lp-gate-col-meta {
  font-size: 12px;
  color: var(--text-tertiary);
}

.lp-gate-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.lp-review-card {
  padding: 16px;
  border-radius: 10px;
  background: var(--booth-elevated);
  box-shadow: var(--shadow-card);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.lp-card-verify {
  border-left: 3px solid var(--accent-cyan);
}

.lp-card-agent {
  border-left: 3px solid var(--accent);
}

.lp-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.lp-card-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.lp-agent-fix {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-secondary);
  padding-left: 10px;
  border-left: 2px solid var(--accent-cyan-border);
}

.lp-agent-fix strong {
  color: var(--text-primary);
}

.lp-card-note {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.lp-card-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}

.lp-card-verify .lp-card-foot {
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
}

.lp-card-meta {
  font-family: var(--vp-font-family-mono);
  font-size: 11.5px;
  color: var(--text-tertiary);
}

.lp-card-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.lp-card-verify .lp-card-actions {
  justify-content: flex-end;
  gap: 8px;
}

.lp-mini-btn {
  padding: 4px 10px;
  border-radius: 5px;
  font-size: 12px;
  font-weight: 500;
  background: transparent;
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 110ms var(--ease-out), color 110ms var(--ease-out), transform 110ms var(--ease-out);
}

.lp-mini-btn:hover {
  background: var(--surface-tint);
  color: var(--text-primary);
}

.lp-mini-btn:active,
.lp-approve-btn:active {
  transform: scale(0.97);
}

.lp-approve-btn {
  padding: 5px 12px;
  border-radius: 5px;
  font-size: 12px;
  font-weight: 600;
  background: var(--status-approved);
  border: 1px solid var(--status-approved);
  color: var(--status-approved-ink);
  cursor: pointer;
  transition: filter 110ms var(--ease-out), transform 110ms var(--ease-out);
}

.lp-approve-btn:hover {
  filter: brightness(1.07);
}

.lp-empty-bucket {
  padding: 28px 20px;
  border-radius: 10px;
  background: var(--booth-elevated);
  box-shadow: var(--shadow-card);
  text-align: center;
}

.lp-empty-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--status-approved);
}

.lp-empty-sub {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-tertiary);
}

/* Workspaces Filmstrip */
.lp-ws-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 18px 28px;
}

.lp-seg-track {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 8px;
  background: var(--booth-inset);
  border: 1px solid var(--border-subtle);
  max-width: 100%;
  overflow-x: auto;
}

.lp-seg-btn {
  padding: 6px 12px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--text-tertiary);
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 110ms var(--ease-out), color 110ms var(--ease-out);
}

.lp-seg-btn:hover {
  color: var(--text-primary);
}

.lp-seg-btn[data-active='true'] {
  background: var(--booth-elevated);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: var(--shadow-card);
}

.lp-ws-grid {
  display: grid;
  grid-template-columns: clamp(290px, 28vw, 380px) minmax(0, 1fr);
  gap: 40px;
  align-items: center;
}

.lp-ws-copy {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.lp-ws-figure {
  min-width: 0;
}

.lp-bullet-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
  color: var(--text-secondary);
}

.lp-bullet-list li {
  position: relative;
  padding-left: 16px;
}

.lp-bullet-list li::before {
  content: '▪';
  position: absolute;
  left: 0;
  color: var(--accent-text);
}

.lp-inline-link {
  width: fit-content;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--accent-text);
  text-decoration: underline;
  text-decoration-color: var(--accent-border);
  text-underline-offset: 3px;
}

.lp-inline-link:hover {
  text-decoration-color: var(--accent-text);
}

.lp-ws-figure {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.lp-screenshot-frame {
  position: relative;
  border-radius: 12px;
  overflow: hidden;
  background: #101014;
  box-shadow: var(--shadow-card);
}

.lp-screenshot-trigger {
  display: block;
  width: 100%;
  padding: 0;
  border: none;
  cursor: zoom-in;
  text-align: left;
  transition: transform 140ms var(--ease-out), box-shadow 140ms var(--ease-out);
}

.lp-screenshot-trigger:hover {
  transform: translateY(-1px);
  box-shadow: var(--shadow-popover);
}

.lp-screenshot-trigger:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.lp-zoom-pill {
  position: absolute;
  right: 12px;
  bottom: 12px;
  z-index: 2;
  padding: 4px 10px;
  border-radius: 6px;
  background: rgba(20, 19, 18, 0.86);
  border: 1px solid rgba(244, 239, 230, 0.22);
  color: #f4efe6;
  font-size: 11.5px;
  font-weight: 500;
  opacity: 0.88;
  transition: opacity 120ms var(--ease-out), border-color 120ms var(--ease-out);
}

.lp-screenshot-trigger:hover .lp-zoom-pill,
.lp-screenshot-trigger:focus-visible .lp-zoom-pill {
  opacity: 1;
  border-color: var(--accent-border);
}

.lp-screenshot-frame::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: var(--img-outline);
  pointer-events: none;
}

.lp-screenshot-img {
  width: 100%;
  height: auto;
  display: block;
}

.lp-figcaption {
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  color: var(--text-tertiary);
}

/* Three-Layer Mutable Studio */
.lp-mutate-grid {
  display: grid;
  grid-template-columns: clamp(340px, 32vw, 430px) minmax(0, 1fr);
  gap: 44px;
  align-items: start;
}

.lp-mutate-copy {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.lp-code-stage {
  min-width: 0;
}

.lp-layer-list {
  margin-top: 8px;
  border-top: 1px solid var(--border-subtle);
}

.lp-layer-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 0;
  border-bottom: 1px solid var(--border-subtle);
}

.lp-layer-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.lp-layer-desc {
  margin-top: 3px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.lp-layer-tag {
  flex-shrink: 0;
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  color: var(--text-tertiary);
}

.lp-inline-code {
  font-family: var(--vp-font-family-mono);
  font-size: 0.9em;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--surface-tint);
  border: 1px solid var(--border-subtle);
  color: var(--text-primary);
}

.lp-code-stage {
  border-radius: 12px;
}

.lp-code-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 12px;
}

.lp-code-file {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-primary);
}

.lp-code-uri {
  font-size: 11.5px;
}

.lp-code-pre {
  margin: 0;
  padding: 18px 20px;
  background: var(--booth-terminal);
  color: #d9d3c8;
  font-family: var(--vp-font-family-mono);
  font-size: 12.5px;
  line-height: 1.65;
  overflow-x: auto;
}

.tok-cm { color: #948e84; }
.tok-kw { color: #f4c430; }
.tok-str { color: #52c47d; }
.tok-fn { color: #4ecdc4; }

/* Seven Bundled Demos */
.lp-demos-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.lp-demos-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}

.lp-demo-card {
  padding: 16px;
  border-radius: 10px;
  background: var(--booth-elevated);
  box-shadow: var(--shadow-card);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.lp-demo-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.lp-demo-stack {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-tertiary);
}

.lp-demo-desc {
  margin-top: 6px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-secondary);
}

/* Dedicated Unity Companion Callout Strip */
.lp-unity-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  padding: 14px 18px;
  border-radius: 10px;
  background: var(--booth-elevated);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-card);
}

.lp-unity-copy {
  font-size: 13.5px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.lp-unity-copy strong {
  color: var(--text-primary);
  font-weight: 600;
}

.lp-unity-link {
  flex-shrink: 0;
}

/* Quiet Closing CTA Band */
.lp-closing {
  padding: 52px 0;
}

.lp-closing-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 20px 32px;
}

.lp-closing-copy {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 56ch;
}

.lp-closing-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
}

/* Screenshot Zoom Lightbox */
.lp-lightbox-backdrop {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(12, 11, 10, 0.84);
  backdrop-filter: blur(4px);
}

.lp-lightbox-dialog {
  width: 100%;
  max-width: min(94vw, 1440px);
  max-height: 92vh;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  overflow: hidden;
  background: var(--booth-panel);
  border: 1px solid var(--border-strong);
  box-shadow: var(--shadow-popover);
}

.lp-lightbox-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-subtle);
}

.lp-lightbox-caption {
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  color: var(--text-secondary);
}

.lp-lightbox-close {
  flex-shrink: 0;
}

.lp-lightbox-img {
  width: 100%;
  max-height: calc(92vh - 50px);
  object-fit: contain;
  display: block;
  background: #101014;
}

/* Director's Note Strip (Mise-en-scène) */
.lp-mise-strip {
  padding: 52px 0;
}

.lp-mise-grid {
  display: grid;
  grid-template-columns: clamp(340px, 34vw, 460px) minmax(0, 1fr);
  gap: 44px;
  align-items: start;
}

.lp-mise-copy {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.lp-mise-lockup {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 12px;
}

.lp-mise-phonetic {
  font-size: 12px;
  color: var(--text-tertiary);
}

.lp-mise-pillars {
  border-top: 1px solid var(--border-subtle);
  min-width: 0;
}

.lp-mise-row {
  display: grid;
  grid-template-columns: minmax(140px, 4fr) minmax(0, 8fr);
  gap: 16px;
  align-items: baseline;
  padding: 15px 0;
  border-bottom: 1px solid var(--border-subtle);
}

.lp-mise-label {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.lp-mise-desc {
  font-size: 13.5px;
  line-height: 1.58;
  color: var(--text-secondary);
}

.lp-mise-desc strong {
  color: var(--text-primary);
  font-weight: 600;
}

.lp-mise-review-ref {
  font-weight: 500;
}

/* Responsive */
@media (max-width: 960px) {
  .lp-hero-grid,
  .lp-mise-grid,
  .lp-gate-columns,
  .lp-ws-grid,
  .lp-mutate-grid {
    grid-template-columns: 1fr;
  }

  .lp-ws-header {
    flex-direction: column;
    align-items: flex-start;
  }

  .lp-mise-grid {
    gap: 28px;
  }

  .lp-gate-col-right {
    border-left: none;
    border-top: 1px solid var(--border-subtle);
  }

  .lp-demos-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .lp-container {
    padding: 0 24px;
  }
}

@media (max-width: 560px) {
  .lp-container {
    padding: 0 16px;
  }

  .lp-section {
    padding: 44px 0;
  }

  .lp-hero {
    padding: 28px 0 48px;
  }

  .lp-demos-grid {
    grid-template-columns: 1fr;
  }

  .lp-mise-row {
    grid-template-columns: 1fr;
    gap: 4px;
  }

  .lp-wipe-hint {
    display: none;
  }
}

@media (max-width: 480px) {
  .lp-stage-bar {
    padding: 10px 12px;
    gap: 8px;
  }

  .lp-stage-name {
    font-size: 12.5px;
  }

  .lp-stage-bar .lp-pill-cyan {
    flex-shrink: 0;
    padding: 2px 7px;
    font-size: 11px;
  }

  .lp-badge-detail {
    display: none;
  }

  .lp-corner-badge {
    top: 8px;
    padding: 3px 8px;
    font-size: 11px;
  }

  .lp-corner-left {
    left: 8px;
  }

  .lp-corner-right {
    right: 8px;
  }

  .lp-verified-callout {
    right: 8px;
    bottom: 8px;
    padding: 3px 8px;
    font-size: 10.5px;
  }

  .lp-lightbox-backdrop {
    padding: 12px;
  }
}
</style>
