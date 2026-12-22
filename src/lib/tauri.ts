import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function invokeTauri<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (!isTauriRuntime()) {
    throw new Error("Fitur ini membutuhkan aplikasi desktop VERR GEAR (Tauri).");
  }
  return invoke<T>(command, args);
}

export async function listenTauri<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<T>(event, (ev) => handler(ev.payload));
}

export async function startWindowDragging(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().startDragging();
}

// ---------------------------------------------------------------------------
// Optimizer types & commands
// ---------------------------------------------------------------------------

export interface CleanResult {
  deleted_files: number;
  freed_bytes: number;
  freed_mb: number;
  skipped_locked: number;
  locations: string[];
}

export interface RamClearResult {
  ok: boolean;
  method: string;
  freed_mb: number;
  before_avail_mb: number;
  after_avail_mb: number;
  requires_admin: boolean;
  message: string;
}

export interface BasicResult {
  ok: boolean;
  message: string;
  output: string | null;
}

export interface GameModeStatus {
  enabled: boolean;
  auto_game_mode_enabled: boolean;
  allow_auto_game_mode: boolean;
}

export interface StartupApp {
  name: string;
  command: string;
  scope: string;
}

export type EmulatorId = "bluestacks" | "msi_app_player" | "vphantom";

export interface EmulatorInfo {
  id: EmulatorId | string;
  label: string;
  detected: boolean;
  running: boolean;
  install_dir: string | null;
  exe_path: string | null;
  data_dir: string | null;
  conf_path: string | null;
  conf_exists: boolean;
  conf_backup_exists: boolean;
  source: string;
  custom: boolean;
  /** Which config format this emulator uses (`bluestacks.conf`, VPhantom config, …). */
  conf_kind: string;
  /** Exact path that was looked for, so a missing config can be reported actionably. */
  conf_expected: string;
}

export interface DetectionResult {
  bluestacks: EmulatorInfo;
  msi_app_player: EmulatorInfo;
  vphantom: EmulatorInfo;
  running_processes: string[];
}

export interface UnlockResult {
  ok: boolean;
  message: string;
  emulator: string;
  target_fps: number;
  conf_path: string;
  backup_path: string;
  backup_created: boolean;
  updated_keys: string[];
  added_keys: string[];
}

export interface RestoreResult {
  ok: boolean;
  message: string;
  conf_path: string;
  restored_from: string;
}

export interface PresetResult {
  ok: boolean;
  emulator: string;
  label: string;
  files_cleaned: number;
  bytes_cleaned: number;
  cleaned_mb: number;
  tips: string[];
  message: string;
}

export interface EndpointProbe {
  name: string;
  host: string;
  port: number;
  reachable: boolean;
  avg_ms: number | null;
  min_ms: number | null;
  jitter_ms: number | null;
}

export interface BitrateRecommendation {
  label: string;
  resolution: string;
  fps: number;
  bitrate_kbps: number;
  min_upload_mbps: number;
  fits_upload: boolean | null;
}

export interface StreamHealthReport {
  status: string;
  summary: string;
  avg_ping_ms: number | null;
  jitter_ms: number | null;
  upload_mbps: number | null;
  suggested_kbps: number;
  suggested_label: string;
  endpoints: EndpointProbe[];
  recommendations: BitrateRecommendation[];
  checked_at_ms: number;
}

export interface GamingTweaksStatus {
  power_plan: boolean;
  mouse_accel: boolean;
  game_dvr: boolean;
  visual_fx: boolean;
  active_power_scheme: string;
}

export interface QuickCleanResult {
  ok: boolean;
  deleted_files: number;
  freed_mb: number;
  ram_freed_mb: number;
  requires_admin: boolean;
  message: string;
  completed_at_ms: number;
}

// ---------------------------------------------------------------------------
// Input hook & overlay types
// ---------------------------------------------------------------------------

export interface InputEventPayload {
  kind: "key_down" | "key_up" | "mouse_down" | "mouse_up" | "mouse_wheel" | "mouse_move";
  event_type?: string;
  code: string;
  key?: string;
  label: string;
  vk?: number;
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  delta?: number;
  ts: number;
}

export interface InputHookStatus {
  running: boolean;
  emit_mouse_move: boolean;
}

export interface CustomSprites {
  idle?: string;
  key?: string;
  mouse?: string;
  both?: string;
}

export type InputOverlayMode =
  | "bongo_mver"
  | "umeru"
  | "standar"
  | "bongo"
  | "bongo_desk"
  | "leobog"
  | "custom";

export interface OverlayConfig {
  layout: "full" | "wasd";
  theme: "dark" | "light";
  showTrail: boolean;
  /** `uremu`/`bongo_umeru` are accepted aliases normalised to `umeru`. */
  mode?: InputOverlayMode | "umaru" | "classic" | "chibi" | "uremu" | "bongo_umeru";
  customSprites?: CustomSprites;
  customUrl?: string;
  keyBg?: string;
  keyActive?: string;
  glowColor?: string;
  opacity?: number;
  showCps?: boolean;
  showNohboard?: boolean;
  /** Whole-canvas shift, in % of the overlay canvas. */
  offsetX?: number;
  offsetY?: number;
  /** Whole-canvas scale around its centre. */
  scale?: number;
  /** Typing-hand layer shift, in % of the canvas (Mver `hand_offset`). */
  handOffsetX?: number;
  handOffsetY?: number;
  /** Character (bust + raised hand) shift, in % of the canvas (`l2d_offset`). */
  l2dOffsetX?: number;
  l2dOffsetY?: number;
  /** Character scale around the canvas centre (`l2d_correct`). */
  l2dScale?: number;
}

/** The position/scale subset every renderer consumes. */
export type OverlayAdjust = Pick<
  OverlayConfig,
  | "offsetX"
  | "offsetY"
  | "scale"
  | "handOffsetX"
  | "handOffsetY"
  | "l2dOffsetX"
  | "l2dOffsetY"
  | "l2dScale"
>;

/** Bounds shared by the Rust config clamp and the UI sliders. */
export const OVERLAY_ADJUST_LIMITS = {
  offset: 60,
  handOffset: 50,
  l2dOffset: 50,
  scaleMin: 0.4,
  scaleMax: 2.5,
} as const;

/** Local Browser Source endpoint (OBS): serve the overlay over loopback HTTP. */
export interface OverlayStreamStatus {
  running: boolean;
  port: number;
  url: string;
  wsUrl: string;
  token: string;
}

export interface OverlayStatus {
  open: boolean;
  click_through: boolean;
  label: string;
}

export interface OverlayStateEvent {
  open: boolean;
  clickThrough: boolean;
  studioOpen: boolean;
}

/** Window titles the OS actually uses, so OBS instructions cannot drift. */
export interface OverlayWindowTitles {
  input: string;
  studio: string;
}

export interface StudioTestAlert {
  donorName: string;
  amount: number;
  currency?: string;
  message?: string;
  durationMs?: number;
}

export interface ObsExportResult {
  filePath: string;
  fileUrl: string;
  bytes: number;
}

export interface HotkeySettings {
  enabled: boolean;
  toggleOverlay: string;
  toggleClickthrough: string;
  quickClean: string;
}

export interface HotkeyStatus {
  settings: HotkeySettings;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// HWID / device identity
// ---------------------------------------------------------------------------

export interface HwidInfo {
  /** `VG-XXXX-XXXX-XXXX-XXXX-XXXX` — a salted digest, never raw hardware data. */
  hwid: string;
  /** Which machine signals contributed (names only). */
  sources: string[];
  platform: string;
}

// ---------------------------------------------------------------------------
// Microphone mute (Windows Core Audio)
// ---------------------------------------------------------------------------

export interface MicMuteStatus {
  muted: boolean;
  device: string;
}

// ---------------------------------------------------------------------------
// LAN WebSocket server (PC <-> Mobile stream deck)
// ---------------------------------------------------------------------------

export interface LanServerStatus {
  running: boolean;
  ip: string;
  port: number;
  token: string;
  qrPayload: string;
  peers: number;
}

export interface LanLogEvent {
  message: string;
  level: string;
}

export interface LanCommandEvent {
  command: string;
  payload?: unknown;
  peer: string;
}

// ---------------------------------------------------------------------------
// Out-of-process frame cap (ClientAppSettings.json)
// ---------------------------------------------------------------------------

export interface ClientAppSettingsResult {
  ok: boolean;
  message: string;
  filePath: string;
  backupPath: string;
  backupCreated: boolean;
  changedKeys: string[];
}

// ---------------------------------------------------------------------------
// 2x FPS injector (bundled UncapEngine.dll, MIT)
// ---------------------------------------------------------------------------

/** Which emulator the detector locked onto, and how. */
export interface InjectionTarget {
  emulator: EmulatorId | string;
  label: string;
  pid: number;
  exe: string;
  path: string | null;
  /** True when the PID came from VPhantom's child-process fallback scan. */
  viaChild: boolean;
  /** True when the target owns a visible top-level window (hook loader works). */
  hasWindow: boolean;
}

/** Live frame-timing counters published by the payload through shared memory. */
export interface InjectionTelemetry {
  valid: boolean;
  fps: number;
  avgMs: number;
  p95Ms: number;
  minMs: number;
  maxMs: number;
  frames: number;
  dropped: number;
  flags: number;
  refreshHz: number;
  width: number;
  height: number;
  timerMs: number;
  syncInterval: number;
  forcedSync: number;
  timerGranted: boolean;
  timerRefused: boolean;
  armed: boolean;
  uncapped: boolean;
  tearing: boolean;
  glHooked: boolean;
  vkHooked: boolean;
  presentHooked: boolean;
  fakeFps: boolean;
  priorityAbove: boolean;
}

export interface InjectionStatus {
  payloadPath: string;
  payloadReady: boolean;
  payloadSha256: string | null;
  payloadError: string | null;
  elevated: boolean;
  multiplier: number;
  target: InjectionTarget | null;
  injected: boolean;
  telemetry: InjectionTelemetry;
}

export interface InjectionResult {
  ok: boolean;
  message: string;
  target: InjectionTarget | null;
  telemetry: InjectionTelemetry;
}

// ---------------------------------------------------------------------------
// One-click tweak catalog
// ---------------------------------------------------------------------------

export type TweakGroup = "emulator" | "cpu" | "network" | "windows";
export type TweakKind = "toggle" | "select" | "action";

export interface TweakOption {
  id: string;
  label: string;
}

export interface TweakItem {
  id: string;
  group: TweakGroup | string;
  label: string;
  hint: string;
  kind: TweakKind | string;
  options: TweakOption[];
  /** Selected option id for `select`, empty otherwise. */
  value: string;
  enabled: boolean;
  needsReboot: boolean;
  requiresAdmin: boolean;
  /** Live machine detail, e.g. `3 adapter` or `0.500 ms aktif`. */
  note: string;
}

export interface TweaksStatus {
  elevated: boolean;
  timerMs: number;
  timerHeld: boolean;
  activePowerPlan: string;
  powerPlanName: string;
  target: string | null;
  targetPid: number | null;
  bluestacksConf: string | null;
  items: TweakItem[];
}

export interface TweaksApplyResult {
  ok: boolean;
  applied: number;
  failed: number;
  messages: string[];
  status: TweaksStatus;
}

// ---------------------------------------------------------------------------
// One-Click Optimize
// ---------------------------------------------------------------------------

export type OptimizeStepStatus = "applied" | "skipped" | "denied" | "failed";
export type OptimizeStepGroup = "cpu" | "memory" | "gpu" | "background";

export interface OptimizeStep {
  id: string;
  group: OptimizeStepGroup | string;
  label: string;
  status: OptimizeStepStatus | string;
  detail: string;
}

export interface OneClickReport {
  ok: boolean;
  elevated: boolean;
  steps: OptimizeStep[];
  applied: number;
  skipped: number;
  denied: number;
  failed: number;
  ramBeforeMb: number;
  ramAfterMb: number;
  ramFreedMb: number;
  powerPlan: string;
  gpuPreference: string;
  emulatorPriority: string;
  emulatorAffinity: string;
  emulator: string | null;
  cpuTopology: string;
  durationMs: number;
  message: string;
}

/** Runs every safe optimization step in order and reports each one. */
export function oneClickOptimize(): Promise<OneClickReport> {
  return invokeTauri<OneClickReport>("one_click_optimize");
}

// ---------------------------------------------------------------------------
// Studio Overlay stream config
// ---------------------------------------------------------------------------

export interface StreamConfigFetch {
  /** The `stream_configs` row, already shaped like the Supabase Row type. */
  config: Record<string, unknown>;
  /** `network` | `cache` | `stale-cache` */
  source: string;
  httpStatus: number;
  fetchedAt: number;
  ageSecs: number;
  warning: string | null;
}

/**
 * Token bootstrap through Rust: bounded by a 7 s timeout and backed by an
 * on-disk cache, so the Studio Overlay page can never sit on
 * "Menunggu token…" waiting for a promise that never settles.
 */
export function fetchStreamConfig(
  accessToken: string,
  forceRefresh = false,
): Promise<StreamConfigFetch> {
  return invokeTauri<StreamConfigFetch>("fetch_stream_config", {
    accessToken,
    forceRefresh,
  });
}
