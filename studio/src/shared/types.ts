import type { DataFieldRule } from './dataFields.ts';
export type {
  DataFieldAssetEntry,
  DataFieldContextPayload,
  DataFieldOptionInput,
  DataFieldPath,
  DataFieldRule,
  DataFieldsConfig,
  DataFieldWidget,
  ResolvedFieldDescriptor,
  ResolvedFieldOption,
} from './dataFields.ts';

export type ReviewStatus =
  | 'unreviewed'
  | 'approved'
  | 'edit'
  | 'redo'
  | 're-review'
  | 'deferred';

export type AssetModality = 'visual' | 'audio' | 'model';

export type AssetGitStatus = 'untracked' | 'added' | 'modified' | 'renamed';

export interface PreviousNote {
  status: string;
  tags: string[];
  note: string;
  target_tier: string;
  updated_at: string;
}

export interface AssetProposalOption {
  candidateRel: string;
  label: string;
  note?: string;
  source?: string;
  provenance?: ProvenanceEntry;
}

export interface AssetProposal {
  summary: string;
  proposed_at: string;
  options: AssetProposalOption[];
}

export interface StagingCandidate {
  key: string;
  slot: string;
  rel: string;
  label: string;
  note?: string;
  source?: string;
  provenance?: ProvenanceEntry;
  meta: Record<string, unknown>;
}

export interface AssetItem {
  key: string;
  rel: string;
  slot: string;
  modality: AssetModality;
  category: string;
  status: ReviewStatus;
  tags: string[];
  note: string;
  target_tier: string;
  winner_candidate: string | null;
  previous_notes: PreviousNote[];
  updated_at: string;
  mtimeMs: number;
  group?: string | null;
  sha256: string;
  git_changed: boolean;
  git_status?: AssetGitStatus | null;
  ref_count: number;
  refs: string[];
  warnings: string[];
  raw_rel: string | null;
  meta: Record<string, unknown>;
  candidates?: StagingCandidate[];
  proposal?: AssetProposal | null;
  /** True when an agent proposed options for a canonical path that does not yet exist in assets/. */
  is_new_proposal?: boolean;
  previous_agent_fixes?: AgentFixMetadata[];
  replies?: ReviewReply[];
}

export interface ReviewReply {
  id: string;
  author: 'human' | 'agent';
  text: string;
  at: string;
  commit?: FeedbackCommitRef;
}

export interface FeedbackCommitRef {
  sha: string;
  shortSha: string;
  subject: string;
  author?: string;
  at?: string;
}

export interface VerifyTarget {
  /** Scene/level/map/.tscn path or basename (e.g. "res://scenes/boss.tscn", "main", "stage_01") */
  scene?: string;
  /** Named dev checkpoint or scenario ID registered by the game */
  checkpoint?: string;
  /** Short human-readable label for UI pills (e.g. "Boss Phase 2") */
  label?: string;
  /** Target player/world position: [x, y] (2D) or [x, y, z] (3D) */
  position?: [number, number] | [number, number, number];
  /** Optional camera pose override */
  camera?: CaptureCameraMeta;
  /** Optional game-specific state patch (e.g. { quest_step: "act2", shrines_lit: 1 }) */
  state?: Record<string, unknown>;
  /** Optional URL query params for web stacks */
  url_params?: Record<string, string>;
  /** Optional escape-hatch live RPC (method must start with "mise/") */
  rpc?: { method: string; params?: Record<string, unknown> };
}

export interface LiveCheckpointDescriptor {
  id: string;
  label: string;
  scene?: string;
  description?: string;
}

export interface AgentFixMetadata {
  summary: string;
  verify_hint?: string;
  verify_target?: VerifyTarget;
  verification_capture?: string;
  addressed_at: string;
  commit?: FeedbackCommitRef;
}

export interface SimpleReviewEntry {
  status: ReviewStatus;
  source?: GeneralNoteSource;
  tags: string[];
  note: string;
  updated_at: string;
  agent_fix?: AgentFixMetadata;
  previous_agent_fixes?: AgentFixMetadata[];
  replies?: ReviewReply[];
}

export interface LevelPin {
  id: string;
  level: string;
  room_id: string;
  x: number;
  y: number;
  z?: number;
  elevation: number;
  status: 'open' | 'resolved';
  category: string;
  note: string;
  updated_at: string;
  agent_fix?: AgentFixMetadata;
  previous_agent_fixes?: AgentFixMetadata[];
  replies?: ReviewReply[];
}

export interface LiveSceneTransformPayload {
  file: string;
  entityId: string;
  kind?: string;
  position?: number[];
  rotation?: number[];
  scale?: number[];
  col?: number;
  row?: number;
  props?: Record<string, unknown>;
  forwardToBevy?: boolean;
  ts?: number;
}

export interface CaptureCropRect {
  x: number; // normalized 0..1 from image left
  y: number; // normalized 0..1 from image top
  w: number; // normalized 0..1 width
  h: number; // normalized 0..1 height
}

/**
 * Unified annotation shape stored in normalized 0..1 frame coordinates.
 * Defaults to `{ kind: 'rect' }` when omitted for full backward compatibility.
 */
export type CaptureAnnotationShape =
  | { kind: 'rect' }
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { kind: 'arrow'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'pin'; x: number; y: number }
  | { kind: 'freehand'; points: Array<[number, number]> };

export interface CaptureUiElementHit {
  selector: string; // e.g. "#hud-stamina" or ".hp-badge"
  tag: string;
  rect: CaptureCropRect; // normalized 0..1 viewport box
  text?: string;
  zIndex?: string;
  fontSize?: string;
}

export interface CaptureGitMeta {
  head: string;
  dirty?: boolean;
  branch?: string;
}

export interface CaptureLogTailEntry {
  ts?: string;
  level: 'error' | 'warn' | 'info';
  stream?: string;
  text: string;
}

export interface CaptureViewpoint {
  id: string;
  name: string;
  captureRel?: string;
  level_id?: string;
  scene?: string;
  camera?: CaptureCameraMeta;
  repro?: CaptureReproMeta;
  includeUi?: boolean;
  created_at: string;
}

export interface CaptureReproMeta {
  seed?: string | number;
  url_params?: Record<string, string>;
  replay_cmd?: string;
  state_file?: string;
  state?: Record<string, unknown>;
}

export interface CaptureCameraMeta {
  x?: number;
  y?: number;
  z?: number;
  zoom?: number;
  width?: number;
  height?: number;
  position?: [number, number, number];
  target?: [number, number, number];
  rotation?: [number, number, number];
  fov?: number;
  aspect?: number;
  near?: number;
  far?: number;
  [key: string]: unknown;
}

export interface CapturePlayerMeta {
  x?: number;
  y?: number;
  z?: number;
  elevation?: number;
  hp?: number;
  max_hp?: number;
  stamina?: number;
  max_stamina?: number;
  state?: string;
  weapon?: string;
  world_pos?: [number, number, number];
  [key: string]: unknown;
}

export interface CaptureVideoMarker {
  t_sec: number;
  label: string;
  kind?: string;
}

export interface CaptureMeta {
  captured_at: string;
  source: 'hotkey' | 'studio' | 'batch' | 'import' | 'watch_folder' | 'unknown';
  engine?: string;
  paused_on_capture?: boolean;
  level_id?: string;
  room_id?: string;
  scene?: string;
  duration_sec?: number;
  fps?: number;
  camera?: CaptureCameraMeta;
  viewport?: { width: number; height: number };
  player?: CapturePlayerMeta;
  entities?: BevySnapshot['entities'];
  markers?: CaptureVideoMarker[];
  git?: CaptureGitMeta;
  logs_tail?: CaptureLogTailEntry[];
  ui_elements?: CaptureUiElementHit[];
  extra?: Record<string, unknown>;
  repro?: CaptureReproMeta;
}

export interface CaptureAnnotation {
  id: string;
  label: string;
  crop: CaptureCropRect;
  /** Optional unified visual shape (defaults to rect/box when omitted). */
  shape?: CaptureAnnotationShape;
  crop_image?: string;
  /** Optional reference images attached under docs/captures/_refs/ (max 4). */
  reference_images?: string[];
  /** Video timestamp in seconds when annotating a video capture */
  timestamp_sec?: number;
  category: string;
  tags: string[];
  note: string;
  intent?: FeedbackIntent;
  status: 'open' | 'resolved';
  world_pos?: { x: number; y: number } | null;
  world_pos_3d?: [number, number, number] | null;
  ui_hits?: string[];
  nearby_entities?: string[];
  linked_pin_id?: string | null;
  updated_at: string;
  agent_fix?: AgentFixMetadata;
  previous_agent_fixes?: AgentFixMetadata[];
  replies?: ReviewReply[];
}

export interface CaptureReviewEntry {
  status: ReviewStatus;
  tags: string[];
  note: string;
  intent?: FeedbackIntent;
  annotations: CaptureAnnotation[];
  /** Optional downscaled 960px overview PNG with numbered shapes & notes baked in. */
  overview_image?: string;
  updated_at: string;
  agent_fix?: AgentFixMetadata;
  previous_agent_fixes?: AgentFixMetadata[];
  replies?: ReviewReply[];
}

export interface CaptureGalleryItem {
  rel: string;
  name: string;
  session: string;
  mediaType?: 'image' | 'video';
  archived?: boolean;
  mtimeMs: number;
  sizeBytes: number;
  meta: CaptureMeta | null;
  review: CaptureReviewEntry;
}

export interface CaptureSessionSummary {
  id: string;
  label: string;
  count: number;
  openCount: number;
  latestMtimeMs: number;
  archived: boolean;
  active: boolean;
}

export interface CaptureHotkeyConfig {
  silentHotkey: string;
  pauseHotkey: string;
  autoFocusNew: boolean;
  /** Include game UI / HUD overlays in screenshots by default (true). */
  includeUi?: boolean;
  /** Optional external recording folder (e.g. OBS / Unity Recorder output) auto-watched for new clips. */
  watchDir?: string;
}

export interface CaptureWatchStatus {
  configured: boolean;
  active: boolean;
  watchDir: string;
  resolvedDir: string;
  exists: boolean;
  ingestedCount: number;
  lastIngestedRel: string | null;
  lastIngestedAt: string | null;
  lastError: string | null;
  existingMediaCount: number;
}

export interface LastVerifyStatus {
  ok: boolean;
  command: string;
  exit_code: number;
  duration_ms: number;
  summary: string;
  ran_at: string;
}

export type GeneralNoteScope = 'game' | 'level' | 'studio';
export type GeneralNoteSource = 'human' | 'agent';
export type FeedbackIntent = 'implement' | 'discuss';

export interface QueuePreferences {
  playtest_after_fixes?: boolean;
}

export type GeneralFeedbackReply = ReviewReply;

export interface GeneralFeedbackNote {
  id: string;
  scope: GeneralNoteScope;
  source?: GeneralNoteSource;
  level_id?: string;
  category: string;
  note: string;
  intent?: FeedbackIntent;
  status: 'open' | 're-review' | 'approved';
  created_at?: string;
  approved_at?: string;
  updated_at: string;
  agent_fix?: AgentFixMetadata;
  previous_agent_fixes?: AgentFixMetadata[];
  replies?: GeneralFeedbackReply[];
  commit?: FeedbackCommitRef;
}

export interface ReviewLedger {
  version: number;
  updated_at: string;
  tool_feedback: string;
  general_feedback: string;
  general_notes: GeneralFeedbackNote[];
  last_verify?: LastVerifyStatus;
  queue_preferences?: QueuePreferences;
  assets: Record<string, Record<string, unknown>>;
  animation_reviews: Record<string, SimpleReviewEntry>;
  level_pins: LevelPin[];
  level_entity_reviews: Record<string, SimpleReviewEntry>;
  level_general_feedback: Record<string, string>;
  combat_reviews: Record<string, SimpleReviewEntry>;
  capture_reviews: Record<string, CaptureReviewEntry>;
  data_reviews: Record<string, SimpleReviewEntry>;
  design_reviews: Record<string, SimpleReviewEntry>;
  simulation_reviews: Record<string, SimpleReviewEntry>;
  narrative_reviews: Record<string, SimpleReviewEntry>;
  perf_reviews: Record<string, SimpleReviewEntry>;
  custom_reviews: Record<string, Record<string, SimpleReviewEntry>>;
}

export interface StudioConfig {
  project: string;
  title: string;
  genre: string;
  engine?: NewGameEngine;
  /** Runtime-injected local sidecar API port (not persisted to studio.config.json). */
  apiPort?: number;
  defaultLevel: string;
  assetsDir: string;
  assetsIgnore?: string[];
  dataDir: string;
  capturesDir: string;
  ledgerPath: string;
  stagingDir?: string;
  bevyRemoteUrl: string;
  tabs: string[];
  capture: CaptureHotkeyConfig;
  dataFormat: 'ron' | 'json';
  codec?: {
    bin: string;
    buildCmd?: string[];
    kinds?: Record<string, string>;
  };
  commands?: {
    play?: string[];
    setup?: string[];
    verify?: string[];
    linter?: string[];
    captureViews?: string[];
    simulate?: string[];
    benchmark?: string[];
  };
  demo?: {
    assetStrategy?: 'open-source' | 'generated' | 'mixed';
    stack?: NewGameEngine;
    tagline?: string;
  };
  dataFields?: Record<string, Record<string, DataFieldRule>>;
  gameDir?: string;
}

// Game Data Schemas (exact mirror of crates/game_data serde structs)
export interface Vec2Def {
  x: number;
  y: number;
}

export interface RoomDef {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  elevation: number;
  floor_texture: string;
  ambient_tint: [number, number, number];
  description: string;
}

export interface WallRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  elevation: number;
  texture: string;
}

export interface ShortcutGateDef {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  lever_x: number;
  lever_y: number;
  lever_room_id: string;
  texture: string;
}

export interface SecretWallDef {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hp: number;
  texture: string;
  reveal_room_id: string;
}

export interface TorchLightDef {
  id: string;
  x: number;
  y: number;
  radius: number;
  intensity: number;
  color: [number, number, number];
  flicker_hz: number;
  texture: string;
}

export interface EnemySpawnDef {
  id: string;
  enemy_id: string;
  room_id: string;
  x: number;
  y: number;
  elevation: number;
  sprite_texture?: string;
}

export interface PickupDef {
  id: string;
  kind: string;
  room_id: string;
  x: number;
  y: number;
  elevation: number;
  icon_texture: string;
  label: string;
}

export interface CameraBookmark {
  name: string;
  x: number;
  y: number;
  zoom: number;
}

export interface LevelNpcDef {
  id: string;
  name: string;
  role?: string;
  room_id: string;
  x: number;
  y: number;
  elevation: number;
  sprite_texture?: string;
  dialogue_id?: string;
}

export interface LevelDef {
  id: string;
  name: string;
  tile_size: number;
  player_spawn: Vec2Def;
  player_radius: number;
  player_texture?: string;
  rooms: RoomDef[];
  walls: WallRect[];
  gates: ShortcutGateDef[];
  secret_walls: SecretWallDef[];
  torches: TorchLightDef[];
  spawns: EnemySpawnDef[];
  npcs?: LevelNpcDef[];
  pickups: PickupDef[];
  camera_bookmarks: CameraBookmark[];
}

export interface RectI {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FrameBoxOverlay {
  frame_index: number;
  hurtbox: RectI | null;
  hitbox: RectI | null;
  anchor_offset: [number, number];
}

export interface AnimationClipDef {
  name: string;
  fps: number;
  loop_mode: 'Loop' | 'PingPong' | 'Once';
  frames: number[];
  frame_boxes: FrameBoxOverlay[];
}

export interface SpriteSheetDef {
  id: string;
  name: string;
  texture: string;
  cell_width: number;
  cell_height: number;
  columns: number;
  rows: number;
  foot_anchor: [number, number];
  clips: AnimationClipDef[];
}

export interface AttackStepDef {
  id: string;
  name: string;
  kind?: 'melee' | 'ranged' | 'ability';
  damage: number;
  stagger: number;
  stamina_cost: number;
  reach_px: number;
  arc_degrees: number;
  shape: 'Arc' | 'Thrust' | 'Cleave';
  windup_frames: number;
  active_frames: number;
  recovery_frames: number;
  cancel_from_frame: number;
  dash_lunge_px: number;
  projectile_speed?: number;
  spread_deg?: number;
  pellet_count?: number;
  burst_count?: number;
  cooldown_frames?: number;
  reload_frames?: number;
  aoe_radius?: number;
  sfx_swing: string;
  sfx_hit: string;
}

export interface WeaponDef {
  id: string;
  name: string;
  description: string;
  icon: string;
  parry_window_frames: number;
  parry_recovery_frames: number;
  stamina_regen_per_sec: number;
  attacks: AttackStepDef[];
}

export interface WeaponsFile {
  weapons: WeaponDef[];
}

export interface EnemyDef {
  id: string;
  name: string;
  sprite_sheet: string;
  max_hp: number;
  move_speed: number;
  aggro_radius: number;
  attack_range: number;
  is_ranged: boolean;
  windup_frames: number;
  active_frames: number;
  recovery_frames: number;
  damage: number;
  sfx_telegraph: string;
  sfx_hit: string;
}

export interface EnemiesFile {
  enemies: EnemyDef[];
}

export type LiveControlCapability =
  | 'pause'
  | 'step_frame'
  | 'debug_overlays'
  | 'god_mode'
  | 'refill_vitals'
  | 'respawn_enemies'
  | 'reload_data'
  | 'follow_player'
  | 'jump_to'
  | 'teleport_player'
  | 'teleport_camera';

export interface MiseDebugState {
  god_mode: boolean;
  show_gizmos: boolean;
  paused: boolean;
}

export interface BevySnapshot {
  level_id: string;
  engine?: string;
  transport?: 'brp' | 'sse';
  capabilities?: LiveControlCapability[];
  checkpoints?: LiveCheckpointDescriptor[];
  camera: {
    x: number;
    y: number;
    zoom: number;
    width?: number;
    height?: number;
    position?: [number, number, number];
    target?: [number, number, number];
    rotation?: [number, number, number];
    fov?: number;
    aspect?: number;
    near?: number;
    far?: number;
  };
  debug?: MiseDebugState;
  player?: {
    x: number;
    y: number;
    elevation: number;
    hp: number;
    max_hp: number;
    stamina: number;
    weapon: string;
    state: string;
  };
  entities: Array<{
    id: string;
    kind: string;
    x: number;
    y: number;
    hp?: number;
  }>;
}

export interface TelemetryBreadcrumb {
  x: number;
  y: number;
  elevation: number;
  t: number;
}

export interface TelemetryEvent {
  kind: string;
  x: number;
  y: number;
  elevation: number;
  t: number;
  detail: string;
}

export interface PlaytestTelemetryData {
  breadcrumbs: TelemetryBreadcrumb[];
  events: TelemetryEvent[];
  room_dwell_secs: Record<string, number>;
}

export interface GameLogLine {
  id: number;
  ts: string;
  stream: 'stdout' | 'stderr' | 'system' | 'browser' | 'unity' | 'godot';
  level: 'info' | 'warn' | 'error';
  text: string;
}

export interface ToolchainCheck {
  installed: boolean;
  version: string | null;
  majorVersion: number | null;
}

export interface ToolchainReport {
  platform: string;
  node: ToolchainCheck;
  dotnet: ToolchainCheck;
  cargo: ToolchainCheck;
  godot: ToolchainCheck;
  hasWinget: boolean;
  hasBrew: boolean;
}

export interface ProjectPreflightResult {
  status: 'ready' | 'missing-deps' | 'missing-runtime' | 'editor-managed';
  runtimeLabel: string;
  requiredVersion?: string;
  installedVersion?: string | null;
  title: string;
  detail: string;
  docsUrl?: string;
  /** Copyable OS-aware install command shown to the user */
  installHintCmd?: string;
  /** Safe allowlisted setup command that Studio can execute on explicit user opt-in */
  setupCmd?: string[];
  setupMode?: 'deps' | 'runtime-install' | 'custom-setup';
  setupLabel?: string;
}

export interface GameProcessStatus {
  state: 'stopped' | 'starting' | 'running' | 'exited';
  pid: number | null;
  command: string;
  url?: string | null;
  startedAt: string | null;
  exitCode: number | null;
  errorCount: number;
  warnCount?: number;
  needsInstall?: boolean;
  preflight?: ProjectPreflightResult;
  logs: GameLogLine[];
}

export interface ChangesSummary {
  isGitRepo: boolean;
  branch: string;
  files: Array<{ status: string; path: string; bucket: string; tabId?: string; targetKey?: string }>;
  diffStat: string;
  ledgerCounts: {
    reReview: number;
    queuedAssets: number;
    openPins: number;
    entityReviews: number;
    animReviews: number;
    combatReviews: number;
    openCaptureIssues: number;
    dataReviews: number;
    designReviews: number;
    simulationReviews: number;
    narrativeReviews: number;
    perfReviews: number;
    customReviews: number;
    hasGeneralFeedback: boolean;
  };
  updatedAt: string;
}

export interface CommandResult {
  action: string;
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  extra?: Record<string, unknown>;
}

export interface LoraConfigEntry {
  name: string;
  scale: number;
  trigger: string;
  enabled: boolean;
}

export interface AudioPresetConfig {
  mode: 'sfx' | 'music';
  max_duration: number | null;
  target_lufs: number;
  highpass_hz: number;
  lowpass_hz: number | null;
  fade_in_sec?: number;
  fade_out_sec: number;
  trim_silence?: boolean;
  loop_crossfade?: number | null;
  crossfade_sec?: number;
}

export interface TierOptionConfig {
  value: string;
  label: string;
  enabled: boolean;
  kind: 'source_local' | 'source_open' | 'source_paid' | 'ai_gen' | 'finish' | 'procedural' | 'manual';
}

export type SourcingChannelKey =
  | 'allow_open_source'
  | 'allow_paid_packs'
  | 'allow_ai_generation';

export interface ModalitySourcingPolicy {
  allow_open_source: boolean;
  allow_paid_packs: boolean;
  allow_ai_generation: boolean;
}

export interface AssetSourcingByModality {
  visual?: ModalitySourcingPolicy;
  audio?: ModalitySourcingPolicy;
}

export interface PipelineConfig {
  version: number;
  sourcing: {
    allow_local_library?: boolean;
    local_library_path?: string;
    allow_open_source: boolean;
    allow_paid_packs: boolean;
    allow_ai_generation: boolean;
    by_modality?: AssetSourcingByModality;
    auto_generate_credits: boolean;
    preferred_licenses: string[];
  };
  visual: {
    default_tier: string;
    local_model: string;
    gen_size: number;
    steps: number;
    quantize: number;
    style_prefix: string;
    style_suffix: string;
    palette: string;
    loras: LoraConfigEntry[];
    pixelize: {
      size: number;
      colors: number;
      dither: 'none' | 'floyd' | 'bayer';
      alpha_threshold: number;
      auto_cutout_bg: boolean;
    };
    sprite_packer: {
      cell_w: number;
      cell_h: number;
      cols: number;
      foot_margin: number;
      target_height: number;
      alpha_threshold: number;
      auto_cutout_bg: boolean;
      align: 'foot' | 'center';
    };
  };
  audio: {
    default_tier: string;
    candidates: number;
    foley_suffix: string;
    presets: Record<string, AudioPresetConfig>;
  };
  target_tiers: {
    visual: TierOptionConfig[];
    audio: TierOptionConfig[];
    model: TierOptionConfig[];
  };
}

export interface PipelineApiPayload {
  config: PipelineConfig;
  existsOnDisk: boolean;
  availableLoras: string[];
  availablePalettes: string[];
}

export interface ProvenanceEntry {
  source_type: string;
  license: string;
  author: string;
  pack_name: string;
  source_url: string;
  attribution_required: boolean;
  finish_mode?: string;
  ingested_at?: string;
}

export interface ProvenancePayload {
  assets: Record<string, ProvenanceEntry>;
  creditsMarkdown: string;
}

export interface ProjectQueueSummary {
  reVerify: number;
  forAgent: number;
  total: number;
}

export interface ProjectSummary {
  project: string;
  title: string;
  genre: string;
  gameDir: string;
  tabs: string[];
  dataFormat: 'ron' | 'json';
  active: boolean;
  lastOpenedAt?: string;
  isExample?: boolean;
  demoDirty?: boolean;
  demo?: StudioConfig['demo'];
  queue?: ProjectQueueSummary;
}

export interface UnattachedSiblingFolder {
  name: string;
  gameDir: string;
  detectedEngine: NewGameEngine;
}

export interface ProjectsListPayload {
  activeGameDir: string;
  defaultParentDir: string;
  defaultLocalLibraryPath?: string;
  toolRoot: string;
  hideDemos?: boolean;
  projects: ProjectSummary[];
  unattachedSiblings?: UnattachedSiblingFolder[];
}

export interface InspectProjectResponse {
  ok: true;
  gameDir: string;
  exists: boolean;
  isToolRoot: boolean;
  hasStudioConfig: boolean;
  hasPipelineConfig: boolean;
  detectedTitle: string;
  detectedSlug: string;
  detectedEngine: NewGameEngine;
  detectedEngineVersion?: string;
  detectedGenre: string;
  detectedDataFormat: 'ron' | 'json';
  detectedAssetsDir: string;
  detectedDataDir: string;
  detectedPlayCmd: string[];
  detectedTabs: string[];
  hasDataCodec: boolean;
  counts: {
    assetFiles: number;
    dataFiles: number;
  };
}

export interface AttachProjectRequest {
  gameDir: string;
  title: string;
  genre: string;
  engine: NewGameEngine;
  dataFormat: 'ron' | 'json';
  assetsDir: string;
  dataDir: string;
  tabs: string[];
  playCmd?: string[];
  createPipelineConfig?: boolean;
  localLibraryPath?: string;
  writeAgentDocs?: boolean;
  appendHarnessPointers?: boolean;
}

export interface RemoveProjectRequest {
  gameDir: string;
  deleteStudioConfig?: boolean;
}

export interface RemoveProjectResponse {
  ok: true;
  removedGameDir: string;
  wasActive: boolean;
  deletedFiles: string[];
  config: StudioConfig | null;
  projects: ProjectsListPayload;
}

export interface ResetDemoRequest {
  gameDir: string;
}

export interface ResetDemoResponse {
  ok: true;
  gameDir: string;
  slug: string;
  wasActive: boolean;
  config: StudioConfig | null;
  projects: ProjectsListPayload;
}

export interface CustomTabMcpMeta {
  whenToUse?: string;
  dataFiles?: string[];
  reviewKeys?: string;
  suggestedActions?: string[];
  llmGuidance?: string;
}

export interface CustomTabMcpReadiness {
  ready: boolean;
  score: number;
  checks: {
    zeroCompileErrors: boolean;
    zeroRuntimeErrors: boolean;
    hasDescription: boolean;
    hasWhenToUse: boolean;
    hasDataFiles: boolean;
    usesCustomReview: boolean;
  };
  suggestions: string[];
}

export interface CustomTabRuntimeError {
  message: string;
  reportedAt: string;
}

export interface CustomTabManifest {
  id: string;
  label: string;
  description: string;
  file: string;
  mtimeMs: number;
  compileError?: string;
  mcp?: CustomTabMcpMeta;
  inferredDataFiles?: string[];
  usesCustomReview?: boolean;
  hasMcpCompanion?: boolean;
  mcpCompanionFile?: string;
  runtimeError?: CustomTabRuntimeError | null;
  mcpReadiness?: CustomTabMcpReadiness;
}

export interface SystemCapabilities {
  nodeVersion: string;
  hasFfmpeg: boolean;
  hasGit: boolean;
  scannerMode: 'node-builtin';
}

export interface LocalLibraryAssetEntry {
  rel: string;
  modality: AssetModality;
  category: string;
  ext: string;
  sizeBytes: number;
  width?: number;
  height?: number;
}

export interface LocalLibraryInventory {
  version: number;
  scannedAt: string;
  libraryPath: string;
  totalFiles: number;
  counts: { visual: number; audio: number; model: number };
  licenseFiles: string[];
  items: LocalLibraryAssetEntry[];
}

export interface TuningFileSummary {
  rel: string;
  name: string;
  folder: string;
  ext: string;
  sizeBytes: number;
  mtimeMs: number;
  git_changed?: boolean;
  git_status?: AssetGitStatus | null;
}

export interface TuningFileDocument {
  rel: string;
  format: 'json' | 'ron' | 'toml' | 'yaml' | 'text';
  mode: 'structured' | 'raw';
  codecKind?: string;
  data?: unknown;
  rawText: string;
  warning?: string;
}

export type NewGameEngine = 'phaser' | 'three' | 'monogame' | 'bevy' | 'unity' | 'web' | 'godot' | 'custom';
export type NewGameVisualStyle = 'pixel-art' | 'stylized-2d' | 'lowpoly-3d' | 'minimal-procedural' | 'other';
export type NewGameAudioScope = 'full' | 'sfx-only' | 'minimal' | 'other';
export type NewGameMilestone = 'greybox-first' | 'vertical-slice' | 'other';

export interface ReferenceLinkItem {
  id: string;
  urlOrTitle: string;
  note: string;
}

export interface ReferenceFileAttachment {
  name: string;
  mimeType: string;
  dataBase64: string;
  note?: string;
}

export interface AssetZipUpload {
  name: string;
  dataBase64: string;
}

export interface GddFileUpload {
  name: string;
  mimeType?: string;
  dataBase64: string;
}

export interface ImportedGddSummary {
  rel: string;
  originalName: string;
  kind: 'markdown' | 'document';
  sizeBytes: number;
}

export interface ImportedStarterAssetsSummary {
  sourceKind: 'folder' | 'zip' | 'mixed';
  sourceLabel: string;
  sources?: Array<{ kind: 'folder' | 'zip'; label: string; copiedCount: number }>;
  copiedCount: number;
  skippedCount: number;
  totalBytes: number;
  byModality: {
    visual: number;
    audio: number;
    model: number;
    other: number;
  };
  files: string[];
}

export interface CreateProjectRequest {
  title: string;
  slug: string;
  parentDir: string;
  genre: string;
  customGenre?: string;
  tabs: string[];
  engine: NewGameEngine;
  customEngine?: string;
  dataFormat: 'ron' | 'json';
  /** Optional local folder OR .zip archive path whose assets are copied directly into the new game's assetsDir (not a live link). */
  assetSourcePath?: string;
  /** Optional list of local folders and/or .zip archive paths whose assets are copied directly into the new game's assetsDir. */
  assetSourcePaths?: string[];
  /** Optional browser-picked or dragged .zip archive whose assets are extracted directly into the new game's assetsDir. */
  assetZipUpload?: AssetZipUpload;
  /** Optional list of browser-picked or dragged .zip archives whose assets are extracted directly into the new game's assetsDir. */
  assetZipUploads?: AssetZipUpload[];
  /** True when the user explicitly chose a visual style preset (otherwise starter assets define the art direction). */
  styleExplicitlyChosen?: boolean;
  /** When true (and starter assets are provided), forbid external sourcing/generation and require the agent to report any missing-asset gaps in the plan. */
  strictProvidedAssetsOnly?: boolean;
  sourcing: {
    allow_local_library?: boolean;
    local_library_path?: string;
    allow_open_source: boolean;
    allow_paid_packs: boolean;
    allow_ai_generation: boolean;
    by_modality?: AssetSourcingByModality;
  };
  defaultVisualTier?: string;
  defaultAudioTier?: string;
  visualStyle: NewGameVisualStyle;
  customVisualStyle?: string;
  audioScope: NewGameAudioScope;
  customAudioScope?: string;
  milestone: NewGameMilestone;
  customMilestone?: string;
  enableCaptureHotkey: boolean;
  enableCaptureViews: boolean;
  enableBevyRemote: boolean;
  scaffoldStarter?: boolean;
  initGit: boolean;
  pitch: string;
  /** Optional local file path to an existing GDD (.md, .txt, .pdf, .docx) copied into the new project. */
  gddSourcePath?: string;
  /** Optional browser-uploaded or dragged GDD file copied into the new project. */
  gddUpload?: GddFileUpload;
  referenceLinks?: ReferenceLinkItem[];
  referenceFiles?: ReferenceFileAttachment[];
}

export interface CreateProjectResponse {
  ok: true;
  project: ProjectSummary;
  config: StudioConfig;
  createdFiles: string[];
  gitInitialized: boolean;
  kickoffPrompt: string;
  importedAssets?: ImportedStarterAssetsSummary | null;
  importedGdd?: ImportedGddSummary | null;
}

// Optional Game Design Self-Analysis Suite (docs/GAME_DESIGN.md, design_rubric.json, design_audit.json)
export interface DesignRubricCategory {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  criteria: string[];
  builtIn?: boolean;
}

export interface DesignRubric {
  version: number;
  updated_at: string;
  attribution: string;
  categories: DesignRubricCategory[];
}

export type DesignAuditCategoryStatus =
  | 'strong'
  | 'attention'
  | 'opportunity'
  | 'not_applicable';

export type DesignAuditDecision = 'pending' | 'accepted' | 'parked' | 'dismissed';

export type DesignAuditPriority = 'high' | 'medium' | 'low';

export interface DesignAuditCategoryReport {
  category_id: string;
  category_name: string;
  status: DesignAuditCategoryStatus;
  summary: string;
  strengths: string[];
  observations: string[];
}

export interface DesignAuditSuggestion {
  id: string;
  category_id: string;
  title: string;
  target_feeling: string;
  root_problem: string;
  proposed_change: string;
  affected_files: string[];
  gdd_update?: string;
  priority: DesignAuditPriority;
  decision: DesignAuditDecision;
  edited_change?: string;
  developer_note?: string;
  updated_at?: string;
}

export interface DesignAuditReport {
  version: number;
  generated_at: string;
  summary: string;
  gdd_checked: boolean;
  categories: DesignAuditCategoryReport[];
  suggestions: DesignAuditSuggestion[];
}

export interface DesignGddPayload {
  exists: boolean;
  path: string;
  content: string;
  mtimeMs: number | null;
  headings: string[];
  driftCommits: number | null;
  isGitRepo: boolean;
}

export interface DesignWorkspacePayload {
  gdd: DesignGddPayload;
  rubric: DesignRubric;
  rubricExistsOnDisk: boolean;
  audit: DesignAuditReport | null;
  auditExistsOnDisk: boolean;
  stats: {
    assetCount: number;
    captureCount: number;
    dataFileCount: number;
  };
}

// Monte Carlo & Simulation Lab (docs/simulations/*.json)
export interface SimKpi {
  id: string;
  label: string;
  value: number;
  unit?: string;
  higher_is_better?: boolean;
  sublabel?: string;
}

export interface SimAlert {
  id: string;
  severity: 'high' | 'med' | 'info';
  area: string;
  message: string;
  target_key?: string;
}

export interface SimEntitySummary {
  id: string;
  name: string;
  group?: string;
  win_rate?: number;
  pick_rate?: number;
  cost?: number;
  efficiency?: number;
  survival?: number;
  samples?: number;
  metrics?: Record<string, number>;
}

export interface SimMatrixCell {
  value: number;
  samples?: number;
  detail?: string;
}

export interface SimMatrix {
  id: string;
  title: string;
  description?: string;
  rows: string[];
  cols: string[];
  labels?: Record<string, string>;
  cells: Record<string, Record<string, SimMatrixCell>>;
}

export interface SimScenarioSummary {
  id: string;
  label: string;
  suite?: string;
  difficulty?: string;
  strategy?: string;
  samples?: number;
  win_rate?: number;
  timeout_rate?: number;
  avg_duration?: number;
  outcome_sd?: number;
  metrics?: Record<string, number>;
}

export interface SimDistribution {
  id: string;
  title: string;
  unit?: string;
  values: number[];
}

export interface SimDriverGroup {
  id: string;
  title: string;
  items: Array<{ label: string; value: number; color?: string }>;
}

export interface SimSmellRow {
  id?: string;
  kind: string;
  scenario_id: string;
  label?: string;
  suite?: string;
  seed: number | string;
  duration?: number;
  detail: string;
}

export interface SimRunSnapshot {
  version: number;
  label: string;
  created_at: string;
  git?: {
    sha?: string;
    branch?: string;
    dirty?: boolean;
    subject?: string;
  };
  seed_count?: number;
  trial_count?: number;
  suites?: string[];
  elapsed_s?: number;
  tuning_snapshot?: Record<string, number | string | boolean>;
  entities_snapshot?: Record<string, Record<string, number | string | boolean>>;
  kpis?: SimKpi[];
  alerts?: SimAlert[];
  entities?: SimEntitySummary[];
  matrices?: SimMatrix[];
  scenarios?: SimScenarioSummary[];
  distributions?: SimDistribution[];
  drivers?: SimDriverGroup[];
  smells?: SimSmellRow[];
}

export interface SimRunSummary {
  file: string;
  label: string;
  created_at: string;
  mtimeMs: number;
  sizeBytes: number;
  git?: SimRunSnapshot['git'];
  seed_count: number;
  trial_count: number;
  suites: string[];
  elapsed_s: number;
  alert_count: number;
  smell_count: number;
}

// Performance Profiler, Live Telemetry & Static Asset Budgets (docs/perf/*.json)
export interface PerfFrameSample {
  /** Elapsed milliseconds from session start (or frame index * 16.67) */
  t_ms: number;
  /** Total wall-clock frame time in milliseconds */
  frame_ms: number;
  /** Named per-system / per-phase durations in milliseconds */
  phases?: Record<string, number>;
  /** Optional runtime counters on this frame */
  entities?: number;
  draw_calls?: number;
  particles?: number;
  triangles?: number;
  mem_mb?: number;
  /** Optional spatial / scene attribution */
  scene?: string;
  room_id?: string;
  /** Optional notable markers on this frame (e.g. spawn_wave, gc_pause, asset_load) */
  events?: string[];
}

export interface PerfPhaseSummary {
  name: string;
  avg_ms: number;
  p95_ms: number;
  max_ms: number;
  spike_avg_ms: number;
  pct_of_frame: number;
  samples: number;
}

export interface PerfZoneSummary {
  id: string;
  frames: number;
  avg_ms: number;
  p95_ms: number;
  max_ms: number;
  hitches: number;
  top_phase?: string;
}

export interface PerfHitchSample {
  index: number;
  t_ms: number;
  frame_ms: number;
  over_budget_ms: number;
  top_phase?: string;
  top_phase_ms?: number;
  phases?: Record<string, number>;
  entities?: number;
  draw_calls?: number;
  particles?: number;
  triangles?: number;
  mem_mb?: number;
  scene?: string;
  room_id?: string;
  events?: string[];
}

export interface PerfComputedSummary {
  frame_count: number;
  duration_s: number;
  target_fps: number;
  budget_ms: number;
  hitch_threshold_ms: number;
  avg_ms: number;
  avg_fps: number;
  p50_ms: number;
  p95_ms: number;
  p99_ms: number;
  max_ms: number;
  one_pct_low_fps: number;
  hitch_count: number;
  hitch_rate: number;
  over_budget_rate: number;
  peak_entities?: number;
  peak_draw_calls?: number;
  peak_particles?: number;
  peak_triangles?: number;
  peak_mem_mb?: number;
  mem_slope_mb_per_min?: number;
}

export type PerfAlertSeverity = 'critical' | 'warn' | 'info';
export type PerfAlertKind = 'budget' | 'hitch' | 'phase' | 'memory' | 'correlation' | 'zone';

export interface PerfAlert {
  id: string;
  severity: PerfAlertSeverity;
  kind: PerfAlertKind;
  title: string;
  detail: string;
  targetKey: string;
}

export interface PerfKpi {
  id: string;
  label: string;
  value: number;
  unit?: string;
  higher_is_better?: boolean;
}

export interface PerfRunSnapshot {
  version: number;
  label: string;
  created_at: string;
  source?: 'benchmark' | 'live' | 'manual';
  target_fps?: number;
  hitch_threshold_ms?: number;
  engine?: string;
  scene?: string;
  git?: {
    sha?: string;
    branch?: string;
    dirty?: boolean;
  };
  hardware?: {
    os?: string;
    cpu?: string;
    gpu?: string;
    browser?: string;
  };
  duration_s?: number;
  summary?: Partial<PerfComputedSummary>;
  frames?: PerfFrameSample[];
  phases?: Array<{
    name: string;
    avg_ms: number;
    p95_ms?: number;
    max_ms?: number;
    spike_avg_ms?: number;
    pct_of_frame?: number;
  }>;
  zones?: PerfZoneSummary[];
  kpis?: PerfKpi[];
  notes?: string;
}

export interface PerfRunSummary {
  file: string;
  label: string;
  created_at: string;
  mtimeMs: number;
  sizeBytes: number;
  source: 'benchmark' | 'live' | 'manual';
  engine?: string;
  scene?: string;
  git?: PerfRunSnapshot['git'];
  target_fps: number;
  frame_count: number;
  duration_s: number;
  avg_ms: number;
  p95_ms: number;
  p99_ms: number;
  one_pct_low_fps: number;
  hitch_count: number;
  alert_count: number;
  top_phase?: string;
}

export type PerfCounterMetric = 'entities' | 'draw_calls' | 'particles' | 'mem_mb' | 'triangles';

export interface PerfCorrelation {
  metric: PerfCounterMetric;
  label: string;
  r: number;
  samples: number;
  slope: number;
  minX: number;
  maxX: number;
}

export interface PerfPhaseDelta {
  name: string;
  current_avg_ms: number;
  baseline_avg_ms: number;
  delta_avg_ms: number;
  current_p95_ms: number;
  baseline_p95_ms: number;
  delta_p95_ms: number;
}

export interface PerfZoneDelta {
  id: string;
  current_p95_ms: number;
  baseline_p95_ms: number;
  delta_p95_ms: number;
  current_hitches: number;
  baseline_hitches: number;
  delta_hitches: number;
}

export interface PerfDiffResult {
  currentSummary: PerfComputedSummary;
  baselineSummary: PerfComputedSummary;
  deltas: {
    avg_ms: number;
    p95_ms: number;
    p99_ms: number;
    one_pct_low_fps: number;
    hitch_count: number;
    hitch_rate: number;
    peak_mem_mb: number | null;
    peak_draw_calls: number | null;
  };
  phaseDeltas: PerfPhaseDelta[];
  zoneDeltas: PerfZoneDelta[];
}

export type AssetBudgetSeverity = 'ok' | 'warn' | 'critical';

export interface AssetBudgetItem {
  key: string;
  rel: string;
  modality: AssetModality;
  category: string;
  ext: string;
  disk_bytes: number;
  width?: number;
  height?: number;
  is_pot?: boolean;
  vram_bytes?: number;
  mesh_count?: number;
  triangle_count?: number;
  embedded_images?: number;
  severity: AssetBudgetSeverity;
  warnings: string[];
}

export interface AssetBudgetReport {
  generated_at: string;
  totals: {
    count: number;
    visual_count: number;
    audio_count: number;
    model_count: number;
    disk_bytes: number;
    vram_bytes: number;
    audio_bytes: number;
    model_bytes: number;
    warn_count: number;
    critical_count: number;
  };
  build_outputs: Array<{
    label: string;
    path: string;
    bytes: number;
    detail?: string;
  }>;
  items: AssetBudgetItem[];
}

export interface ProcessPerfSample {
  available: boolean;
  running: boolean;
  pid: number | null;
  url: string | null;
  isWebProcess: boolean;
  rss_mb: number | null;
  cpu_pct: number | null;
  process_count: number;
  ts: number;
}

export interface LivePerfBrief {
  frame_count: number;
  last_ingest_at: string | null;
  engine?: string;
  scene?: string;
  target_fps: number;
  avg_ms: number;
  p95_ms: number;
  hitch_count: number;
}

export interface LivePerfStatus {
  frame_count: number;
  last_ingest_at: string | null;
  engine?: string;
  scene?: string;
  target_fps: number;
  summary: PerfComputedSummary | null;
  recent_frames: PerfFrameSample[];
  phases: PerfPhaseSummary[];
}

export interface McpClientSummary {
  name: string;
  version?: string;
  transport: 'http' | 'stdio';
}

export interface McpToolUsageSummary {
  name: string;
  calls: number;
  approxTokens: number;
}

export interface McpSessionTelemetry {
  approxResponseTokens: number;
  responseBytes: number;
  toolCalls: number;
  toolErrors: number;
  topTools: McpToolUsageSummary[];
}

export interface McpConnectionStatus {
  ready: boolean;
  endpoint: string;
  connected: boolean;
  everConnected: boolean;
  activeSessions: number;
  sseClients: number;
  totalRequests: number;
  lastClient: McpClientSummary | null;
  lastToolCall: { name: string; at: string } | null;
  lastActivityAt: string | null;
  telemetry?: McpSessionTelemetry;
}

export type ActivityActorKind = 'agent' | 'human' | 'system';

export type ProjectActivityKind =
  | 'agent_fix'
  | 'mcp_tool'
  | 'file_changed'
  | 'verify_run'
  | 'capture_added';

export interface ProjectActivityEvent {
  id: string;
  at: string;
  kind: ProjectActivityKind;
  actor: {
    kind: ActivityActorKind;
    name: string;
    transport?: 'http' | 'stdio';
  };
  title: string;
  detail?: string;
  tabId?: string;
  targetKey?: string;
  status?: 'ok' | 'warn' | 'error' | 're-review';
  meta?: Record<string, string>;
}

export interface OverviewChangedFile {
  status: string;
  path: string;
  bucket: string;
  tabId?: string;
  targetKey?: string;
  source?: 'working_tree' | 'commit' | 'both';
  commitCount?: number;
}

export interface OverviewCommitSummary {
  sha: string;
  shortSha: string;
  author: string;
  at: string;
  subject: string;
  isNew: boolean;
  files?: OverviewChangedFile[];
  filesTotal?: number;
  workspaces?: string[];
}

export interface SinceCheckInNewAsset {
  key: string;
  rel: string;
  modality: AssetModality;
  ext: string;
  status: ReviewStatus;
  sizeBytes: number;
  source: 'working_tree' | 'commit' | 'both';
}

export interface SinceCheckInSummary {
  sinceAt: string | null;
  usedFallbackWindow: boolean;
  commitCount: number;
  uncommittedCount: number;
  files: OverviewChangedFile[];
  newAssets: SinceCheckInNewAsset[];
  unloggedCommitShas: string[];
}

export type StudioDriftKind =
  | 'noisy-asset-folder'
  | 'data-field-range-clip'
  | 'data-field-enum-missing'
  | 'uncovered-data-file'
  | 'unlogged-feature-commits';

export type StudioDriftAction =
  | { kind: 'assets_ignore'; label: string; pattern: string; fileCount: number }
  | {
      kind: 'navigate';
      label: string;
      tabId: string;
      targetKey?: string;
      filter?: TabNavigationFilter;
    }
  | { kind: 'view_commits'; label: string };

export interface StudioDriftItem {
  id: string;
  kind: StudioDriftKind;
  severity: 'warn' | 'info';
  title: string;
  detail: string;
  targetKey?: string;
  action?: StudioDriftAction;
  meta?: Record<string, string | number>;
}

export interface StudioDriftReport {
  items: StudioDriftItem[];
  updatedAt: string;
}

export interface OverviewCapturePreview {
  rel: string;
  url: string;
  capturedAt: string;
  levelId?: string;
  label?: string;
}

export interface SuggestedLabHint {
  tabId: string;
  label: string;
  reason: string;
}

export type DecisionProviderId = 'none' | 'gemini';
export type DecisionTriageMode = 'off' | 'manual' | 'auto';
export type DecisionModelId = 'gemini-decision-2' | 'gemini-decision-1';

export interface DecisionTriageThresholds {
  spotlight: number;
  fold: number;
  scopeWarn: number;
  matchNote: number;
}

export interface DecisionSettingsPublic {
  provider: DecisionProviderId;
  model: DecisionModelId;
  mode: DecisionTriageMode;
  thresholds: DecisionTriageThresholds;
  apiKeySource: 'env' | 'local' | 'none';
  apiKeyMasked?: string;
  settingsPath: string;
}

export type DecisionBaselineReason =
  | 'queue_cleared'
  | 'manual_checkin'
  | 'initial'
  | 'fallback_window';

export interface DecisionBaselineDeltaFile {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  bucket: string;
  tabId?: string;
  targetKey?: string;
  sizeBytes?: number;
  mtimeMs?: number;
}

export interface DecisionBaselineDeltaGroup {
  id: string;
  key: string;
  label: string;
  tabId?: string;
  files: DecisionBaselineDeltaFile[];
  added: number;
  modified: number;
  deleted: number;
}

export interface DecisionBaselineSummary {
  hasBaseline: boolean;
  capturedAt: string | null;
  reason: DecisionBaselineReason;
  headSha?: string | null;
  totalChangedFiles: number;
  groups: DecisionBaselineDeltaGroup[];
  gitAvailable: boolean;
}

export interface DecisionNoulAnswer {
  type: 'noul';
  noul: number;
  confidence: number;
}

export interface DecisionChoiceAnswer {
  type: 'choice';
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
}

export interface DecisionScoreAnswer {
  type: 'score';
  score: number;
  legend: Record<string, string>;
  probabilities: Record<string, number>;
  confidence: number;
}

export type DecisionAnswer =
  | DecisionNoulAnswer
  | DecisionChoiceAnswer
  | DecisionScoreAnswer;

export interface DecisionGroupVerdict {
  groupId: string;
  key: string;
  label: string;
  tabId?: string;
  display: 'spotlight' | 'standard' | 'fold_plumbing';
  confidence: number;
  probabilities: Record<string, number>;
  fileCount: number;
}

export interface DecisionCommitVerdict {
  sha: string;
  shortSha: string;
  subject: string;
  display: 'spotlight' | 'standard' | 'fold_plumbing';
  confidence: number;
  probabilities: Record<string, number>;
  matchesOpenProb?: number;
}

export interface DecisionNoteMatch {
  sourceKind: 'group' | 'commit' | 'batch';
  sourceId: string;
  sourceLabel: string;
  itemUid: string;
  section: string;
  key: string;
  title: string;
  tabId: string;
  annotationId?: string;
  customTabId?: string;
  matchProb: number;
  confidence: number;
}

export interface DecisionChecklistStep {
  id: string;
  kind: 'reconcile' | 'workspace' | 'playtest' | 'sync';
  label: string;
  detail?: string;
  tabId?: string;
  paths?: string[];
  count?: number;
  prob?: number;
}

export interface DecisionTriageResult {
  fingerprint: string;
  evaluatedAt: string;
  model: string;
  rubricVersion: string;
  baselineCapturedAt: string | null;
  baselineReason: DecisionBaselineReason;
  scope: {
    score: number;
    level: 0 | 1 | 2 | 3;
    label: 'Tiny' | 'Focused slice' | 'Multi-system batch' | 'Sweeping overhaul';
    confidence: number;
    probabilities: Record<string, number>;
  };
  signals: {
    playerVisible: { prob: number; triggered: boolean };
    needsPlaytestCapture: { prob: number; triggered: boolean };
    needsStudioSync: { prob: number; triggered: boolean };
  };
  primaryFocus: {
    key: string;
    label: string;
    tabId?: string;
    confidence: number;
    probabilities: Record<string, number>;
  };
  groupVerdicts: DecisionGroupVerdict[];
  commitVerdicts: DecisionCommitVerdict[];
  noteMatches: DecisionNoteMatch[];
  checklist?: DecisionChecklistStep[];
  rawAnswers: Record<string, DecisionAnswer>;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    estimatedUsd: number;
  };
  latencyMs: number;
  fromCache?: boolean;
}

export interface DecisionTriageOverviewState {
  mode: DecisionTriageMode;
  provider: DecisionProviderId;
  model: DecisionModelId;
  apiKeyConfigured: boolean;
  apiKeySource: 'env' | 'local' | 'none';
  running: boolean;
  autoTriggerPending?: boolean;
  stale: boolean;
  currentFingerprint: string;
  baseline: DecisionBaselineSummary;
  result: DecisionTriageResult | null;
  error: string | null;
}

export interface ProjectOverviewPayload {
  changes: ChangesSummary;
  recentCommits: OverviewCommitSummary[];
  activity: ProjectActivityEvent[];
  latestCaptures: OverviewCapturePreview[];
  counts: {
    assetsTotal: number;
    assetsApproved: number;
    assetsUnreviewed: number;
    ignoredAssets?: number;
    dataFiles: number;
    scenes: number;
    captures: number;
  };
  suggestedLabs: SuggestedLabHint[];
  sinceCheckIn: SinceCheckInSummary;
  studioDrift: StudioDriftReport;
  decisionTriage?: DecisionTriageOverviewState;
  lastSeenAt: string | null;
  updatedAt: string;
}

export interface ProjectLanguageStat {
  language: string;
  files: number;
  lines: number;
  bytes: number;
}

export interface ProjectInfoPayload {
  stack: {
    title: string;
    project: string;
    engine: string;
    engineLabel: string;
    engineVersion?: string;
    genre: string;
    genreLabel: string;
    dataFormat: string;
    frameworks: string[];
    commands: Array<{ id: string; command: string }>;
  };
  footprint: {
    sourceFiles: number;
    sourceLines: number;
    sourceBytes: number;
    sourceTruncated: boolean;
    languages: ProjectLanguageStat[];
    assets: {
      total: number;
      approved: number;
      totalBytes: number;
      byModality: Record<'visual' | 'audio' | 'model', { count: number; bytes: number }>;
    };
    dataFiles: number;
    scenes: number;
    capturesCount: number;
    capturesBytes: number;
    customTabsCount: number;
    customTabLabels: string[];
  };
  git: {
    isGitRepo: boolean;
    branch: string;
    remoteUrl: string | null;
    commitCount: number | null;
    dirtyCount: number;
    diffStat: string;
    ahead: number | null;
    behind: number | null;
    recentCommits: OverviewCommitSummary[];
  };
  paths: {
    gameDir: string;
    assetsDir: string;
    dataDir: string;
    capturesDir: string;
    ledgerPath: string;
    localLibraryPath?: string;
  };
  updatedAt: string;
}

export interface ProjectSetupPromptPayload {
  ok: true;
  prompt: string;
  source: 'saved' | 'reconstructed';
  kind: 'kickoff' | 'integration';
  savedPath: string;
  savedAt?: string | null;
}

export type TabNavigationFilter = 'git_changed' | 're_review' | 'since_checkin';

export interface TabNavigationTarget {
  tabId: string;
  key: string;
  nonce: number;
  filter?: TabNavigationFilter;
  paths?: string[];
}

export type AssetReplaceRiskCode =
  | 'dimension-change'
  | 'missing-animations'
  | 'lost-rig'
  | 'missing-materials'
  | 'model-swap'
  | 'uncommitted-git-changes'
  | 'active-proposal';

export interface AssetReplaceRiskWarning {
  code: AssetReplaceRiskCode;
  severity: 'high' | 'warn';
  title: string;
  detail: string;
}

export interface AssetReplaceDelta {
  modality: AssetModality;
  prevWidth?: number;
  prevHeight?: number;
  nextWidth?: number;
  nextHeight?: number;
  dimensionsChanged?: boolean;
  prevTriangles?: number;
  nextTriangles?: number;
  prevNodes?: number;
  nextNodes?: number;
  prevSkins?: number;
  nextSkins?: number;
  removedAnimations?: string[];
  addedAnimations?: string[];
  removedMaterials?: string[];
  addedMaterials?: string[];
}

export interface ReplaceAssetPayload {
  targetRel: string;
  key?: string;
  fileName: string;
  dataBase64: string;
  approve?: boolean;
  confirmDestructive?: boolean;
  convertIfNeeded?: boolean;
  queueIntegrationCheck?: 'auto' | 'always' | 'never';
  provenance?: Partial<ProvenanceEntry>;
}

export interface ReplaceAssetConfirmationResponse {
  ok: false;
  requiresConfirmation: true;
  key: string;
  targetRel: string;
  repoRel: string;
  modality: AssetModality;
  warnings: AssetReplaceRiskWarning[];
  delta: AssetReplaceDelta;
  refs: string[];
  recommendedIntegrationCheck: boolean;
  convertedFrom?: string;
}

export interface ReplaceAssetSuccessResponse {
  ok: true;
  requiresConfirmation?: false;
  key: string;
  targetRel: string;
  repoRel: string;
  backupId: string;
  approved: boolean;
  convertedFrom?: string;
  provenanceUpdated: boolean;
  unityReimportHint?: boolean;
  delta: AssetReplaceDelta;
  integrationNote?: GeneralFeedbackNote | null;
  suggestedIntegrationPrompt?: string | null;
  item: AssetItem | null;
  ledger?: ReviewLedger;
  items?: AssetItem[];
}

export type ReplaceAssetResponse = ReplaceAssetConfirmationResponse | ReplaceAssetSuccessResponse;

export interface UndoReplaceAssetResponse {
  ok: boolean;
  key: string;
  targetRel: string;
  repoRel: string;
  removedIntegrationNoteId?: string | null;
  ledger?: ReviewLedger;
  items?: AssetItem[];
}

export type VoiceProviderId =
  | 'auto'
  | 'local-whisper'
  | 'gemini'
  | 'openai'
  | 'groq'
  | 'browser';

export type VoiceResolvedProvider =
  | 'local-whisper'
  | 'gemini'
  | 'openai'
  | 'groq'
  | 'browser';

export type VoiceKeySource = 'env' | 'local' | 'decision-settings' | 'none';

export interface VoiceHostProbe {
  hasFfmpeg: boolean;
  localCli: 'whisper-cli' | 'whisper-cpp' | 'whisper' | 'faster-whisper' | null;
  localCliCommand: string | null;
  detectedModelPath: string | null;
  localWhisperReady: boolean;
}

export interface VoiceSettingsPublic {
  provider: VoiceProviderId;
  activeProvider: VoiceResolvedProvider;
  language: string;
  localWhisperCommand: string;
  localWhisperModel: string;
  probe: VoiceHostProbe;
  keys: {
    openai: { source: VoiceKeySource; masked?: string };
    groq: { source: VoiceKeySource; masked?: string };
    gemini: { source: VoiceKeySource; masked?: string };
  };
  availableProviders: VoiceResolvedProvider[];
  settingsPath: string;
}

export interface VoiceTranscribeResult {
  ok: true;
  text: string;
  provider: Exclude<VoiceResolvedProvider, 'browser'>;
  durationMs: number;
}
