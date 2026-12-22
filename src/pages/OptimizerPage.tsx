import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon, type IconName } from "../components/Icon";
import { humanizeError } from "../lib/errors";
import {
  invokeTauri,
  type ClientAppSettingsResult,
  type DetectionResult,
  type EmulatorId,
  type EmulatorInfo,
  type HotkeySettings,
  type HotkeyStatus,
  type InjectionStatus,
  type InjectionResult,
  type InjectionTelemetry,
  type OneClickReport,
  type OptimizeStep,
  type PresetResult,
  type RestoreResult,
  type StartupApp,
  type StreamHealthReport,
  type TweakGroup,
  type TweakItem,
  type TweaksApplyResult,
  type TweaksStatus,
  type UnlockResult,
} from "../lib/tauri";

// ---------------------------------------------------------------------------
// Local constants
// ---------------------------------------------------------------------------

const POLL_MS = 1500;
const UNREAL_DIR_STORAGE_KEY = "verrgear.unrealConfigDir";
const UPLOAD_STORAGE_KEY = "verrgear.uploadMbps";
const MULTIPLIERS = [2, 3, 4, 5, 10] as const;
const TARGET_FPS = [90, 120, 144, 240] as const;

type TabId = "emulator" | "cpu" | "network" | "windows";

const TABS: Array<{ id: TabId; group: TweakGroup; label: string; hint: string; icon: IconName }> = [
  {
    id: "emulator",
    group: "emulator",
    label: "Emulator",
    hint: "BlueStacks, MSI, VPhantom, Roblox",
    icon: "desktop",
  },
  {
    id: "cpu",
    group: "cpu",
    label: "CPU & RAM",
    hint: "Timer, priority, power",
    icon: "gauge",
  },
  {
    id: "network",
    group: "network",
    label: "Network",
    hint: "Latency & throttling",
    icon: "globe",
  },
  {
    id: "windows",
    group: "windows",
    label: "Windows / GPU",
    hint: "Capture, GPU, pointer",
    icon: "spark",
  },
];

type LogTone = "ok" | "err" | "info";

interface LogLine {
  tone: LogTone;
  text: string;
}

function errorText(error: unknown): string {
  if (typeof error === "string" && error.trim()) return error;
  return humanizeError(error);
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export function OptimizerPage() {
  const [injection, setInjection] = useState<InjectionStatus | null>(null);
  const [tweaks, setTweaks] = useState<TweaksStatus | null>(null);
  const [detection, setDetection] = useState<DetectionResult | null>(null);
  const [hotkeys, setHotkeys] = useState<HotkeySettings | null>(null);

  const [tab, setTab] = useState<TabId>("emulator");
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<LogLine | null>(null);
  const [booting, setBooting] = useState(true);

  const [multiplier, setMultiplier] = useState(2);
  const [telemetry, setTelemetry] = useState<InjectionTelemetry | null>(null);

  const [targetFps, setTargetFps] = useState<number>(120);
  const [unrealDir, setUnrealDir] = useState("");
  const [unrealFps, setUnrealFps] = useState(240);
  const [unrealResult, setUnrealResult] = useState<ClientAppSettingsResult | null>(null);

  const [uploadMbps, setUploadMbps] = useState("");
  const [health, setHealth] = useState<StreamHealthReport | null>(null);

  const [startupApps, setStartupApps] = useState<StartupApp[] | null>(null);

  // One-Click Optimize: one primary button, one report. No toggles.
  const [optimizing, setOptimizing] = useState(false);
  const [optimizeReport, setOptimizeReport] = useState<OneClickReport | null>(null);
  const [optimizeError, setOptimizeError] = useState<string | null>(null);

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const refreshInjection = useCallback(async () => {
    const status = await invokeTauri<InjectionStatus>("get_injection_status");
    if (!alive.current) return;
    setInjection(status);
    setTelemetry(status.telemetry);
    setMultiplier((prev) => (status.injected || prev === 2 ? status.multiplier : prev));
  }, []);

  const refreshTweaks = useCallback(async () => {
    const status = await invokeTauri<TweaksStatus>("get_tweaks_status");
    if (!alive.current) return;
    setTweaks(status);
  }, []);

  const refreshDetection = useCallback(async () => {
    const res = await invokeTauri<DetectionResult>("detect_emulators");
    if (!alive.current) return;
    setDetection(res);
  }, []);

  // Initial load. Everything that can fail is reported in the log footer, not a
  // toast storm, so one broken subsystem cannot hide the rest of the page.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const results = await Promise.allSettled([
        refreshInjection(),
        refreshTweaks(),
        refreshDetection(),
        invokeTauri<HotkeyStatus>("get_hotkey_settings"),
      ]);
      if (cancelled) return;
      const hotkeyResult = results[3];
      if (hotkeyResult.status === "fulfilled") setHotkeys(hotkeyResult.value.settings);

      const firstError = results.find((r) => r.status === "rejected");
      if (firstError && firstError.status === "rejected") {
        setLog({ tone: "err", text: errorText(firstError.reason) });
      }
      setBooting(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshInjection, refreshTweaks, refreshDetection]);

  // Restore the remembered folder + upload speed.
  useEffect(() => {
    try {
      const storedDir = localStorage.getItem(UNREAL_DIR_STORAGE_KEY);
      if (storedDir) setUnrealDir(storedDir);
      const storedUpload = localStorage.getItem(UPLOAD_STORAGE_KEY);
      if (storedUpload) setUploadMbps(storedUpload);
    } catch {
      // Storage can be unavailable; the page still works unseeded.
    }
  }, []);

  // Live telemetry poll. Paused while an action is in flight so the numbers never
  // flicker mid-inject, and paused when the window is hidden.
  useEffect(() => {
    if (busy) return;
    let timer = 0;
    const tick = () => {
      if (document.visibilityState === "visible") void refreshInjection().catch(() => {});
    };
    timer = window.setInterval(tick, POLL_MS);
    return () => window.clearInterval(timer);
  }, [busy, refreshInjection]);

  const tweakItems = tweaks?.items ?? [];
  const activeTab = TABS.find((t) => t.id === tab) ?? TABS[0];
  const itemsForTab = useMemo(
    () => tweakItems.filter((item) => item.group === activeTab.group),
    [tweakItems, activeTab.group],
  );

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  const run = useCallback(async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (error) {
      if (alive.current) setLog({ tone: "err", text: errorText(error) });
    } finally {
      if (alive.current) setBusy(null);
    }
  }, []);

  async function handleInject() {
    await run("inject", async () => {
      const res = await invokeTauri<InjectionResult>("inject_payload", {
        emulator: null,
        multiplier,
      });
      setTelemetry(res.telemetry);
      setLog({ tone: res.ok ? "ok" : "err", text: res.message });
      await refreshInjection();
    });
  }

  async function handleEject() {
    await run("eject", async () => {
      const res = await invokeTauri<InjectionResult>("eject_payload");
      setTelemetry(res.telemetry);
      setLog({ tone: res.ok ? "ok" : "err", text: res.message });
      await refreshInjection();
    });
  }

  async function handleMultiplier(next: number) {
    setMultiplier(next);
    await run("multiplier", async () => {
      await invokeTauri<number>("set_fps_multiplier", { multiplier: next });
      setLog({ tone: "info", text: `Target FPS di-set ke ${next}x.` });
      await refreshInjection();
    });
  }

  async function handleApplyAll() {
    await run("apply-all", async () => {
      const res = await invokeTauri<TweaksApplyResult>("apply_all_tweaks");
      setTweaks(res.status);
      const summary =
        res.failed === 0
          ? `${res.applied} tweak aktif.`
          : `${res.applied} aktif, ${res.failed} gagal — ${res.messages.find((m) => m.includes("GAGAL")) ?? ""}`;
      setLog({ tone: res.failed === 0 ? "ok" : "err", text: summary });
    });
  }

  async function handleRestoreAll() {
    await run("restore-all", async () => {
      const res = await invokeTauri<TweaksApplyResult>("restore_all_tweaks");
      setTweaks(res.status);
      const summary =
        res.failed === 0
          ? `${res.applied} nilai dikembalikan ke kondisi awal.`
          : `${res.applied} dipulihkan, ${res.failed} gagal.`;
      setLog({ tone: res.failed === 0 ? "ok" : "err", text: summary });
    });
  }

  /**
   * One-Click Optimize.
   *
   * Every step runs inside the Rust command and comes back with its own status,
   * so a permission denial on one line never hides the rest. The report is kept
   * on screen instead of only in the log footer, because the summary (RAM freed,
   * plan, GPU preference, priority, affinity) is the point of the button.
   */
  async function handleOneClickOptimize() {
    if (optimizing) return;
    setOptimizing(true);
    setOptimizeError(null);
    try {
      const report = await invokeTauri<OneClickReport>("one_click_optimize");
      if (!alive.current) return;
      setOptimizeReport(report);
      setTweaks(await invokeTauri<TweaksStatus>("get_tweaks_status"));
      void refreshInjection().catch(() => {});
      setLog({
        tone: report.failed === 0 ? "ok" : report.applied > 0 ? "info" : "err",
        text: report.message,
      });
    } catch (err) {
      if (!alive.current) return;
      const detail = humanizeError(err);
      setOptimizeError(detail);
      setLog({ tone: "err", text: `One-Click Optimize gagal: ${detail}` });
    } finally {
      if (alive.current) setOptimizing(false);
    }
  }

  async function handleTweak(id: string, enabled: boolean, option?: string) {
    await run(id, async () => {
      const res = await invokeTauri<TweaksApplyResult>("apply_tweak", {
        id,
        enabled,
        option: option ?? null,
      });
      setTweaks(res.status);
      const first = res.messages[0] ?? "Selesai.";
      setLog({ tone: res.ok ? "ok" : "err", text: first });
    });
  }

  // -------------------------------------------------------------------------
  // Emulator config
  // -------------------------------------------------------------------------

  async function handleUnlock(emu: EmulatorInfo) {
    await run(`unlock-${emu.id}`, async () => {
      const res = await invokeTauri<UnlockResult>("unlock_emulator_fps", {
        emulator: emu.id,
        targetFps,
        customDataDir: emu.data_dir,
      });
      setLog({ tone: "ok", text: `${emu.label} → ${res.target_fps} FPS. ${res.message}` });
      await refreshDetection();
    });
  }

  async function handleRestoreEmulator(emu: EmulatorInfo) {
    await run(`restore-${emu.id}`, async () => {
      const res = await invokeTauri<RestoreResult>("restore_emulator_backup", {
        emulator: emu.id,
        customDataDir: emu.data_dir,
      });
      setLog({ tone: "ok", text: `${emu.label}: ${res.message}` });
      await refreshDetection();
    });
  }

  async function handlePreset(emu: EmulatorInfo) {
    await run(`preset-${emu.id}`, async () => {
      const res = await invokeTauri<PresetResult>("apply_emulator_preset", { emulator: emu.id });
      setLog({ tone: "ok", text: `${res.label}: ${res.message}` });
    });
  }

  async function handlePickEmulatorPath(emu: EmulatorInfo) {
    await run(`pick-${emu.id}`, async () => {
      const picked = await invokeTauri<string | null>("pick_folder", {
        title: `Pilih folder data ${emu.label}`,
      });
      if (!picked) return;
      const res = await invokeTauri<DetectionResult>("set_custom_emulator_path", {
        emulator: emu.id,
        path: picked,
      });
      setDetection(res);
      setLog({ tone: "ok", text: `Path ${emu.label} disimpan: ${picked}` });
    });
  }

  async function handleClearEmulatorPath(emu: EmulatorInfo) {
    await run(`clear-${emu.id}`, async () => {
      const res = await invokeTauri<DetectionResult>("set_custom_emulator_path", {
        emulator: emu.id,
        path: null,
      });
      setDetection(res);
      setLog({ tone: "info", text: `Path kustom ${emu.label} dihapus.` });
    });
  }

  // -------------------------------------------------------------------------
  // Roblox / Unreal client frame cap
  // -------------------------------------------------------------------------

  async function handlePickUnrealDir() {
    await run("unreal-pick", async () => {
      const picked = await invokeTauri<string | null>("pick_folder", {
        title: "Pilih folder ClientSettings",
      });
      if (!picked) return;
      setUnrealDir(picked);
      try {
        localStorage.setItem(UNREAL_DIR_STORAGE_KEY, picked);
      } catch {
        // Non-fatal: the value still lives in component state.
      }
      setLog({ tone: "info", text: `Folder ClientSettings: ${picked}` });
    });
  }

  async function handleApplyUnreal() {
    if (!unrealDir) {
      setLog({ tone: "err", text: "Pilih folder ClientSettings dulu." });
      return;
    }
    await run("unreal-apply", async () => {
      const res = await invokeTauri<ClientAppSettingsResult>("apply_client_app_settings", {
        path: unrealDir,
        targetFps: unrealFps,
        disableVsync: true,
      });
      setUnrealResult(res);
      setLog({ tone: "ok", text: res.message });
    });
  }

  async function handleRestoreUnreal() {
    if (!unrealDir) {
      setLog({ tone: "err", text: "Pilih folder ClientSettings dulu." });
      return;
    }
    await run("unreal-restore", async () => {
      const res = await invokeTauri<ClientAppSettingsResult>("restore_client_app_settings", {
        path: unrealDir,
      });
      setUnrealResult(res);
      setLog({ tone: "ok", text: res.message });
    });
  }

  // -------------------------------------------------------------------------
  // Maintenance
  // -------------------------------------------------------------------------

  async function handleCleanTemp() {
    await run("clean", async () => {
      const res = await invokeTauri<{ deleted_files: number; freed_mb: number }>(
        "clean_temp_files",
      );
      setLog({
        tone: "ok",
        text: `${res.deleted_files} file dihapus (${res.freed_mb.toFixed(1)} MB).`,
      });
    });
  }

  async function handleClearRam() {
    await run("ram", async () => {
      const res = await invokeTauri<{ message: string }>("clear_ram_standby");
      setLog({ tone: "ok", text: res.message });
    });
  }

  async function handleLoadStartup() {
    await run("startup", async () => {
      const apps = await invokeTauri<StartupApp[]>("list_startup_apps");
      setStartupApps(apps);
      setLog({
        tone: apps.length === 0 ? "info" : "ok",
        text:
          apps.length === 0
            ? "Tidak ada aplikasi startup terdaftar."
            : `${apps.length} aplikasi autostart ditemukan.`,
      });
    });
  }

  async function handleStreamHealth() {
    const parsed = Number.parseFloat(uploadMbps);
    const valid = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    await run("health", async () => {
      const report = await invokeTauri<StreamHealthReport>("check_stream_health", {
        uploadMbps: valid,
      });
      setHealth(report);
      setLog({ tone: "info", text: report.summary });
    });
  }

  async function handleSaveHotkeys() {
    if (!hotkeys) return;
    await run("hotkeys", async () => {
      const status = await invokeTauri<HotkeyStatus>("set_hotkey_settings", { settings: hotkeys });
      setHotkeys(status.settings);
      setLog({
        tone: status.warnings.length > 0 ? "err" : "ok",
        text:
          status.warnings.length > 0
            ? status.warnings[0]
            : "Global shortcut disimpan dan aktif.",
      });
    });
  }

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  const target = injection?.target ?? null;
  const injected = injection?.injected ?? false;
  const armed = telemetry?.armed ?? false;
  const liveFps = telemetry?.valid ? telemetry.fps : 0;
  const emulators = detection
    ? [detection.bluestacks, detection.msi_app_player, detection.vphantom]
    : [];

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 space-y-4 overflow-y-auto pb-2">
        {/* ---------------------------------------------------------------- */}
        {/* Header bar                                                        */}
        {/* ---------------------------------------------------------------- */}
        <header className="panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center border border-line bg-raised">
              <Icon name="gauge" size={17} className="text-accent" />
            </span>
            <div>
              <h1 className="text-[15px] font-bold leading-none tracking-[-0.02em]">
                Optimizer
              </h1>
              <p className="mono mt-1 text-[10.5px] leading-none tracking-[0.06em] text-dim">
                {booting ? "MEMINDAI SISTEM" : "TARGET / HOOK / TWEAK"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Chip
              tone={target ? (target.hasWindow ? "ok" : "warn") : "idle"}
              label={
                target
                  ? `${target.label}${target.viaChild ? " (child)" : ""}`
                  : "Tidak ada target"
              }
              mono={target ? `${target.exe} · PID ${target.pid}` : "buka emulator dulu"}
            />
            <Chip
              tone={armed ? "ok" : injected ? "warn" : "idle"}
              label={armed ? "HOOK ARMED" : injected ? "HOOK IDLE" : "BELUM DIINJEK"}
              mono={
                telemetry?.valid
                  ? `${liveFps.toFixed(0)} FPS · ${telemetry.refreshHz} Hz`
                  : injected
                    ? "menunggu frame"
                    : "—"
              }
            />
            <Chip
              tone={injection?.elevated ? "ok" : "warn"}
              label={injection?.elevated ? "ADMIN" : "BUKAN ADMIN"}
              mono={injection?.elevated ? "injeksi penuh" : "butuh elevasi"}
            />
          </div>
        </header>

        {/* ---------------------------------------------------------------- */}
        {/* Hero row                                                          */}
        {/* ---------------------------------------------------------------- */}
        <section className="panel grid gap-4 px-4 py-4 lg:grid-cols-[minmax(0,1fr)_auto]">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleInject}
              disabled={busy !== null || !target}
              className="btn btn-primary h-14 min-w-[15rem] flex-col gap-0 px-6 disabled:opacity-40"
            >
              <span className="flex items-center gap-2 text-[15px] font-extrabold tracking-[-0.03em]">
                <Icon name="zap" size={17} />
                {multiplier}X FPS / INJECT
              </span>
              <span className="mono text-[10px] font-medium tracking-[0.08em] text-white/70">
                {target ? `PID ${target.pid} · ${target.exe}` : "TARGET BELUM SIAP"}
              </span>
            </button>

            <button
              type="button"
              onClick={handleEject}
              disabled={busy !== null || !injected}
              className="btn btn-secondary h-14 flex-col gap-0 px-4 disabled:opacity-40"
            >
              <span className="flex items-center gap-2 text-[12.5px] font-bold tracking-[-0.01em]">
                <Icon name="stop" size={14} />
                UNLOAD / RESTORE
              </span>
              <span className="mono text-[10px] tracking-[0.06em] text-dim">
                lepas hook
              </span>
            </button>

            <button
              type="button"
              onClick={handleApplyAll}
              disabled={busy !== null}
              className="btn btn-secondary h-14 flex-col gap-0 px-4 disabled:opacity-40"
            >
              <span className="flex items-center gap-2 text-[12.5px] font-bold tracking-[-0.01em]">
                <Icon name="spark" size={14} className="text-premium" />
                APPLY ALL TWEAKS
              </span>
              <span className="mono text-[10px] tracking-[0.06em] text-dim">
                {tweaks ? `${tweaks.items.filter((i) => i.enabled).length} aktif` : "—"}
              </span>
            </button>
          </div>

          <div className="flex flex-col justify-center gap-2 border-t border-line pt-3 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
            <div className="flex items-center gap-2">
              <span className="mono text-[10px] uppercase tracking-[0.1em] text-dim">
                multiplier
              </span>
              <div className="flex overflow-hidden border border-line">
                {MULTIPLIERS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => void handleMultiplier(value)}
                    disabled={busy !== null}
                    aria-pressed={multiplier === value}
                    className={`mono h-7 w-9 text-[11px] font-bold transition-colors ${
                      multiplier === value
                        ? "bg-accent text-white"
                        : "bg-ink text-muted hover:bg-raised hover:text-text"
                    }`}
                  >
                    {value}x
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-4 gap-2">
              <Stat label="FPS" value={telemetry?.valid ? liveFps.toFixed(0) : "—"} accent />
              <Stat
                label="AVG"
                value={telemetry?.valid ? telemetry.avgMs.toFixed(2) : "—"}
                unit="ms"
              />
              <Stat
                label="P95"
                value={telemetry?.valid ? telemetry.p95Ms.toFixed(2) : "—"}
                unit="ms"
              />
              <Stat
                label="TIMER"
                value={telemetry?.valid ? telemetry.timerMs.toFixed(2) : "—"}
                unit="ms"
              />
            </div>
          </div>
        </section>

        {/* ---------------------------------------------------------------- */}
        {/* One-Click Optimize — single primary action, no toggles            */}
        {/* ---------------------------------------------------------------- */}
        <OptimizePanel
          busy={optimizing || busy !== null}
          report={optimizeReport}
          error={optimizeError}
          onRun={() => void handleOneClickOptimize()}
        />

        {/* ---------------------------------------------------------------- */}
        {/* Tweak tabs                                                        */}
        {/* ---------------------------------------------------------------- */}
        <section className="panel">
          <div className="flex items-center justify-between gap-2 border-b border-line px-2">
            <div className="flex overflow-x-auto">
              {TABS.map((entry) => {
                const count = tweakItems.filter((i) => i.group === entry.group && i.enabled).length;
                const selected = tab === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => setTab(entry.id)}
                    aria-selected={selected}
                    role="tab"
                    className={`relative flex items-center gap-2 px-3.5 py-3 text-[12.5px] font-semibold tracking-[-0.01em] transition-colors ${
                      selected ? "text-text" : "text-dim hover:text-muted"
                    }`}
                  >
                    <Icon
                      name={entry.icon}
                      size={14}
                      className={selected ? "text-accent" : "text-dim"}
                    />
                    {entry.label}
                    {count > 0 && (
                      <span className="mono rounded-none bg-accent/15 px-1 text-[10px] font-bold text-accent">
                        {count}
                      </span>
                    )}
                    {selected && (
                      <span className="absolute inset-x-0 -bottom-px h-px bg-accent" />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5 pr-1.5">
              <button
                type="button"
                onClick={() => void refreshTweaks().catch(() => {})}
                disabled={busy !== null}
                title="Muat ulang status tweak"
                className="btn btn-quiet h-7 w-7 px-0"
              >
                <Icon name="refresh" size={13} />
              </button>
              <button
                type="button"
                onClick={handleRestoreAll}
                disabled={busy !== null}
                className="btn btn-quiet h-7 px-2 text-[11.5px]"
              >
                RESTORE ALL
              </button>
            </div>
          </div>

          <p className="border-b border-line px-4 py-2 text-[11px] text-dim">{activeTab.hint}</p>

          <div className="grid gap-px bg-line sm:grid-cols-2 xl:grid-cols-3">
            {tweaks === null
              ? Array.from({ length: 6 }).map((_, index) => (
                  <div key={index} className="h-[86px] animate-pulse bg-surface" />
                ))
              : itemsForTab.map((item) => (
                  <TweakRow
                    key={item.id}
                    item={item}
                    busy={busy === item.id}
                    disabled={busy !== null}
                    onToggle={(enabled) => void handleTweak(item.id, enabled)}
                    onSelect={(option) => void handleTweak(item.id, true, option)}
                    onAction={() => void handleTweak(item.id, true)}
                  />
                ))}
          </div>

          {tweaks !== null && itemsForTab.length === 0 && (
            <p className="px-4 py-8 text-center text-xs text-dim">
              Tidak ada tweak di kategori ini.
            </p>
          )}
        </section>

        {/* ---------------------------------------------------------------- */}
        {/* Tab-specific detail panels                                        */}
        {/* ---------------------------------------------------------------- */}
        {tab === "emulator" && (
          <EmulatorPanel
            emulators={emulators}
            targetFps={targetFps}
            onTargetFps={setTargetFps}
            busy={busy}
            onUnlock={handleUnlock}
            onRestore={handleRestoreEmulator}
            onPreset={handlePreset}
            onPick={handlePickEmulatorPath}
            onClear={handleClearEmulatorPath}
            onDetect={() => void refreshDetection().catch(() => {})}
          />
        )}

        {tab === "emulator" && (
          <section className="panel px-4 py-3.5">
            <SectionTitle
              icon="folder"
              title="ClientAppSettings.json"
              hint="Frame cap di luar emulator. Backup .bak otomatis, restore 1 klik."
            />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handlePickUnrealDir}
                disabled={busy !== null}
                className="btn btn-secondary h-9 px-3 text-[12px]"
              >
                <Icon name="folder" size={13} />
                {unrealDir ? "Ganti folder" : "Pilih folder"}
              </button>
              <div className="flex overflow-hidden border border-line">
                {TARGET_FPS.map((fps) => (
                  <button
                    key={fps}
                    type="button"
                    onClick={() => setUnrealFps(fps)}
                    aria-pressed={unrealFps === fps}
                    className={`mono h-9 w-11 text-[11px] font-bold transition-colors ${
                      unrealFps === fps
                        ? "bg-accent text-white"
                        : "bg-ink text-muted hover:bg-raised hover:text-text"
                    }`}
                  >
                    {fps}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setUnrealFps(1000)}
                  aria-pressed={unrealFps === 1000}
                  className={`mono h-9 px-2.5 text-[11px] font-bold transition-colors ${
                    unrealFps === 1000
                      ? "bg-accent text-white"
                      : "bg-ink text-muted hover:bg-raised hover:text-text"
                  }`}
                >
                  ∞
                </button>
              </div>
              <button
                type="button"
                onClick={handleApplyUnreal}
                disabled={busy !== null || !unrealDir}
                className="btn btn-primary h-9 px-3 text-[12px]"
              >
                Terapkan
              </button>
              <button
                type="button"
                onClick={handleRestoreUnreal}
                disabled={busy !== null || !unrealDir}
                className="btn btn-quiet h-9 px-3 text-[12px]"
              >
                Restore
              </button>
            </div>
            <p className="mono mt-2.5 truncate text-[10.5px] text-dim" title={unrealDir || undefined}>
              {unrealDir || "belum ada folder dipilih"}
            </p>
            {unrealResult && (
              <p className="mono mt-1 truncate text-[10.5px] text-muted">
                {unrealResult.filePath} · {unrealResult.changedKeys.join(", ")}
              </p>
            )}
          </section>
        )}

        {tab === "cpu" && (
          <section className="panel px-4 py-3.5">
            <SectionTitle
              icon="trash"
              title="Perawatan sistem"
              hint="Bersihkan sementara, lepas cache RAM standby, periksa autostart."
            />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCleanTemp}
                disabled={busy !== null}
                className="btn btn-secondary h-9 px-3 text-[12px]"
              >
                <Icon name="trash" size={13} /> Clean temp
              </button>
              <button
                type="button"
                onClick={handleClearRam}
                disabled={busy !== null}
                className="btn btn-secondary h-9 px-3 text-[12px]"
              >
                <Icon name="gauge" size={13} /> Clear standby
              </button>
              <button
                type="button"
                onClick={handleLoadStartup}
                disabled={busy !== null}
                className="btn btn-quiet h-9 px-3 text-[12px]"
              >
                <Icon name="play" size={13} /> Autostart
              </button>
              {tweaks && (
                <span className="mono text-[10.5px] text-dim">
                  timer {tweaks.timerMs.toFixed(3)} ms ·{" "}
                  {tweaks.timerHeld ? "ditahan" : "lepas"} · plan {tweaks.powerPlanName}
                </span>
              )}
            </div>
            {startupApps && startupApps.length > 0 && (
              <ul className="mt-3 divide-y divide-line border border-line">
                {startupApps.slice(0, 8).map((app) => (
                  <li
                    key={`${app.scope}-${app.name}`}
                    className="flex items-center justify-between gap-3 px-2.5 py-1.5"
                  >
                    <span className="truncate text-[11.5px] text-text">{app.name}</span>
                    <span className="mono shrink-0 text-[10px] text-dim">{app.scope}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {tab === "network" && (
          <section className="panel px-4 py-3.5">
            <SectionTitle
              icon="radio"
              title="Stream health"
              hint="Latensi endpoint, jitter, dan bitrate yang aman untuk upload kamu."
            />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <input
                value={uploadMbps}
                onChange={(event) => setUploadMbps(event.target.value)}
                inputMode="decimal"
                placeholder="Upload Mbps (opsional)"
                className="field mono h-9 w-52 text-[12px]"
                aria-label="Upload Mbps"
              />
              <button
                type="button"
                onClick={handleStreamHealth}
                disabled={busy !== null}
                className="btn btn-primary h-9 px-3 text-[12px]"
              >
                Cek sekarang
              </button>
              {health && (
                <span className="mono text-[10.5px] text-dim">
                  {health.status} · {health.avg_ping_ms ?? "—"} ms · jitter{" "}
                  {health.jitter_ms ?? "—"} ms
                </span>
              )}
            </div>
            {health && (
              <>
                <p className="mt-2.5 text-[11.5px] leading-relaxed text-muted">{health.summary}</p>
                <div className="mt-2 grid gap-px bg-line sm:grid-cols-2 xl:grid-cols-3">
                  {health.recommendations.slice(0, 6).map((rec) => (
                    <div key={`${rec.resolution}-${rec.fps}`} className="bg-surface px-2.5 py-2">
                      <p className="mono text-[11px] font-bold text-text">
                        {rec.resolution} @ {rec.fps}
                      </p>
                      <p className="mono mt-0.5 text-[10px] text-dim">
                        {rec.bitrate_kbps} kbps · min {rec.min_upload_mbps} Mbps
                      </p>
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        )}

        {tab === "windows" && hotkeys && (
          <section className="panel px-4 py-3.5">
            <SectionTitle
              icon="keyboard"
              title="Global shortcut"
              hint="Berlaku walau VERR GEAR di belakang game."
            />
            <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              <HotkeyField
                label="Toggle overlay"
                value={hotkeys.toggleOverlay}
                onChange={(value) =>
                  setHotkeys((prev) => (prev ? { ...prev, toggleOverlay: value } : prev))
                }
              />
              <HotkeyField
                label="Click-through"
                value={hotkeys.toggleClickthrough}
                onChange={(value) =>
                  setHotkeys((prev) => (prev ? { ...prev, toggleClickthrough: value } : prev))
                }
              />
              <HotkeyField
                label="Quick clean"
                value={hotkeys.quickClean}
                onChange={(value) =>
                  setHotkeys((prev) => (prev ? { ...prev, quickClean: value } : prev))
                }
              />
              <button
                type="button"
                onClick={handleSaveHotkeys}
                disabled={busy !== null}
                className="btn btn-secondary h-[38px] self-end px-3 text-[12px]"
              >
                <Icon name="check" size={13} /> Simpan
              </button>
            </div>
          </section>
        )}
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* One-line log footer — only rendered when there is something real    */}
      {/* ------------------------------------------------------------------ */}
      {log && (
        <footer
          className={`mt-3 flex items-center gap-2 border-l-2 bg-surface px-3 py-2 ${
            log.tone === "err"
              ? "border-danger"
              : log.tone === "ok"
                ? "border-ok"
                : "border-accent"
          }`}
        >
          <Icon
            name={log.tone === "err" ? "alert" : log.tone === "ok" ? "check" : "spark"}
            size={13}
            className={
              log.tone === "err" ? "text-danger" : log.tone === "ok" ? "text-ok" : "text-accent"
            }
          />
          <p className="min-w-0 flex-1 truncate text-[11.5px] text-muted" title={log.text}>
            {log.text}
          </p>
          <button
            type="button"
            onClick={() => setLog(null)}
            aria-label="Tutup log"
            className="btn-quiet -my-1 flex h-6 w-6 shrink-0 items-center justify-center"
          >
            <Icon name="close" size={12} />
          </button>
        </footer>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function Chip({
  tone,
  label,
  mono,
}: {
  tone: "ok" | "warn" | "idle";
  label: string;
  mono: string;
}) {
  const dot = tone === "ok" ? "bg-ok" : tone === "warn" ? "bg-premium" : "bg-dim";
  return (
    <div className="flex min-w-0 items-center gap-2 border border-line bg-ink px-2.5 py-1.5">
      <span className={`h-1.5 w-1.5 shrink-0 ${dot}`} />
      <div className="min-w-0">
        <p className="truncate text-[11px] font-semibold leading-none text-text">{label}</p>
        <p className="mono mt-1 truncate text-[10px] leading-none text-dim" title={mono}>
          {mono}
        </p>
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  unit,
  accent,
}: {
  label: string;
  value: string;
  unit?: string;
  accent?: boolean;
}) {
  return (
    <div className="border border-line bg-ink px-2 py-1.5">
      <p className="mono text-[9px] uppercase tracking-[0.1em] text-dim">{label}</p>
      <p
        title={`${value}${unit ? ` ${unit}` : ""}`}
        className={`mono mt-1 truncate text-[13px] font-bold leading-none ${
          accent ? "text-accent" : "text-text"
        }`}
      >
        {value}
        {unit && <span className="ml-0.5 text-[9px] font-medium text-dim">{unit}</span>}
      </p>
    </div>
  );
}

function SectionTitle({
  icon,
  title,
  hint,
}: {
  icon: IconName;
  title: string;
  hint: string;
}) {
  return (
    <div className="flex items-start gap-2.5">
      <Icon name={icon} size={14} className="mt-0.5 shrink-0 text-accent" />
      <div className="min-w-0">
        <h2 className="text-[12.5px] font-bold tracking-[-0.01em] text-text">{title}</h2>
        <p className="mt-0.5 text-[11px] leading-relaxed text-dim">{hint}</p>
      </div>
    </div>
  );
}

function Switch({
  on,
  disabled,
  label,
  onClick,
}: {
  on: boolean;
  disabled: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`relative h-[22px] w-[38px] shrink-0 border transition-colors disabled:opacity-40 ${
        on ? "border-accent bg-accent/30" : "border-line-strong bg-ink"
      }`}
    >
      <span
        className={`absolute top-[2px] h-[16px] w-[16px] transition-all ${
          on ? "left-[18px] bg-accent" : "left-[2px] bg-line-strong"
        }`}
      />
    </button>
  );
}

function TweakRow({
  item,
  busy,
  disabled,
  onToggle,
  onSelect,
  onAction,
}: {
  item: TweakItem;
  busy: boolean;
  disabled: boolean;
  onToggle: (enabled: boolean) => void;
  onSelect: (option: string) => void;
  onAction: () => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3 bg-surface px-3.5 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <p className="truncate text-[12.5px] font-semibold leading-tight text-text">
            {item.label}
          </p>
          {item.needsReboot && (
            <span
              title="Butuh reboot"
              className="mono shrink-0 border border-premium/40 px-1 text-[9px] font-bold text-premium"
            >
              RB
            </span>
          )}
          {item.requiresAdmin && (
            <span
              title="Butuh Administrator"
              className="mono shrink-0 border border-line-strong px-1 text-[9px] font-bold text-dim"
            >
              ADM
            </span>
          )}
        </div>
        <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-dim">{item.hint}</p>
        {item.note && (
          <p className="mono mt-1 truncate text-[10px] text-muted" title={item.note}>
            {busy ? "bekerja…" : item.note}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center pt-0.5">
        {item.kind === "toggle" && (
          <Switch
            on={item.enabled}
            disabled={disabled}
            label={item.label}
            onClick={() => onToggle(!item.enabled)}
          />
        )}

        {item.kind === "select" && (
          <select
            value={item.value}
            disabled={disabled}
            aria-label={item.label}
            onChange={(event) => onSelect(event.target.value)}
            className="mono h-7 max-w-[8.5rem] border border-line bg-ink px-1.5 text-[11px] text-text focus:border-accent focus:outline-none disabled:opacity-40"
          >
            {item.options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        )}

        {item.kind === "action" && (
          <button
            type="button"
            onClick={onAction}
            disabled={disabled}
            className="btn btn-secondary h-7 px-2.5 text-[11px] disabled:opacity-40"
          >
            {busy ? "…" : "RUN"}
          </button>
        )}
      </div>
    </div>
  );
}

function HotkeyField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block">
      <span className="mono mb-1 block text-[9.5px] uppercase tracking-[0.1em] text-dim">
        {label}
      </span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        className="field mono h-[38px] text-[11.5px]"
      />
    </label>
  );
}

// ---------------------------------------------------------------------------
// One-Click Optimize panel
// ---------------------------------------------------------------------------

const STEP_TONE: Record<string, { dot: string; label: string; text: string }> = {
  applied: { dot: "bg-ok", label: "diterapkan", text: "text-ok" },
  skipped: { dot: "bg-dim", label: "dilewati", text: "text-dim" },
  denied: { dot: "bg-premium", label: "butuh admin", text: "text-premium" },
  failed: { dot: "bg-danger", label: "gagal", text: "text-danger" },
};

const STEP_GROUPS: Array<{ id: string; title: string }> = [
  { id: "cpu", title: "CPU & Power" },
  { id: "memory", title: "Memory" },
  { id: "gpu", title: "GPU & latency" },
  { id: "background", title: "Background & temp" },
];

function OptimizeStepRow({ step }: { step: OptimizeStep }) {
  const tone = STEP_TONE[step.status] ?? STEP_TONE.failed;
  return (
    <div className="flex gap-2 bg-surface px-3 py-2">
      <span className={`mt-[5px] h-1.5 w-1.5 shrink-0 ${tone.dot}`} aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-[12px] font-semibold text-text">
          {step.label}
          <span className={`mono ml-2 text-[10px] font-bold uppercase tracking-[0.06em] ${tone.text}`}>
            {tone.label}
          </span>
        </p>
        <p className="mt-0.5 break-words text-[11px] leading-relaxed text-dim">{step.detail}</p>
      </div>
    </div>
  );
}

function OptimizePanel({
  busy,
  report,
  error,
  onRun,
}: {
  busy: boolean;
  report: OneClickReport | null;
  error: string | null;
  onRun: () => void;
}) {
  const grouped = useMemo(() => {
    const map = new Map<string, OptimizeStep[]>();
    for (const step of report?.steps ?? []) {
      const list = map.get(step.group) ?? [];
      list.push(step);
      map.set(step.group, list);
    }
    return map;
  }, [report]);

  return (
    <section className="panel px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <SectionTitle
          icon="zap"
          title="One-Click Optimize"
          hint="Satu tombol: power plan, priority & affinity emulator, trim RAM, GPU preference, Game DVR, temp. Tidak ada proses yang dimatikan."
        />

        <button
          type="button"
          onClick={onRun}
          disabled={busy}
          className="btn btn-primary h-12 min-w-[13rem] flex-col gap-0 px-5 disabled:opacity-50"
        >
          <span className="flex items-center gap-2 text-[14px] font-extrabold tracking-[-0.02em]">
            <Icon name={busy ? "refresh" : "zap"} size={16} className={busy ? "animate-spin" : ""} />
            {busy ? "MENGOPTIMALKAN…" : "OPTIMALKAN SEKARANG"}
          </span>
          <span className="mono text-[10px] font-medium tracking-[0.07em] text-white/70">
            {busy ? "langkah dijalankan berurutan" : "aman & bisa di-restore"}
          </span>
        </button>
      </div>

      {error && (
        <p className="mt-3 border border-danger/40 bg-danger/10 px-3 py-2 text-[11.5px] leading-relaxed text-danger">
          <span className="font-bold">Gagal menjalankan optimasi:</span> {error}
        </p>
      )}

      {!report && !error && (
        <p className="mt-3 text-[11px] leading-relaxed text-dim">
          Jalankan emulator terlebih dahulu agar priority, affinity, dan GPU preference bisa
          diterapkan ke proses yang benar. Langkah yang tidak bisa dijalankan akan dilaporkan
          sebagai “dilewati”, bukan dianggap berhasil.
        </p>
      )}

      {report && (
        <>
          {/* Summary strip: the numbers that actually answer "did it help?" */}
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="RAM bebas" value={`${report.ramFreedMb.toFixed(0)}`} unit="MB" accent />
            <Stat label="Sesudah" value={report.ramAfterMb.toFixed(0)} unit="MB" />
            <Stat label="Power plan" value={report.powerPlan} />
            <Stat
              label="Priority"
              value={report.emulatorPriority.includes("HIGH") ? "HIGH" : report.emulatorPriority.includes("ditolak") ? "ditolak" : "—"}
            />
            <Stat
              label="Affinity"
              value={report.emulatorAffinity.includes("core") ? report.emulatorAffinity.split(" ")[0] : "—"}
              unit={report.emulatorAffinity.includes("core") ? "core" : undefined}
            />
            <Stat label="Durasi" value={(report.durationMs / 1000).toFixed(1)} unit="s" />
          </div>

          <div className="mt-2 grid gap-px bg-line sm:grid-cols-2">
            <p className="bg-surface px-3 py-2 text-[11px] text-muted">
              <span className="mono text-[10px] uppercase tracking-[0.08em] text-dim">GPU · </span>
              {report.gpuPreference}
            </p>
            <p className="bg-surface px-3 py-2 text-[11px] text-muted">
              <span className="mono text-[10px] uppercase tracking-[0.08em] text-dim">CPU · </span>
              {report.cpuTopology}
            </p>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="mono text-[10px] uppercase tracking-[0.09em] text-dim">hasil</span>
            <span className="mono border border-ok/40 bg-ok/10 px-1.5 py-0.5 text-[10px] font-bold text-ok">
              {report.applied} diterapkan
            </span>
            <span className="mono border border-line bg-ink px-1.5 py-0.5 text-[10px] font-bold text-dim">
              {report.skipped} dilewati
            </span>
            <span className="mono border border-premium/40 bg-premium/10 px-1.5 py-0.5 text-[10px] font-bold text-premium">
              {report.denied} butuh admin
            </span>
            <span className="mono border border-danger/40 bg-danger/10 px-1.5 py-0.5 text-[10px] font-bold text-danger">
              {report.failed} gagal
            </span>
            <span className="mono ml-auto text-[10px] text-dim">
              {report.elevated ? "berjalan sebagai Administrator" : "bukan Administrator"}
            </span>
          </div>

          <div className="mt-3 grid gap-px bg-line sm:grid-cols-2">
            {STEP_GROUPS.map((group) => {
              const items = grouped.get(group.id) ?? [];
              if (items.length === 0) return null;
              return (
                <div key={group.id} className="bg-surface">
                  <p className="mono border-b border-line bg-ink px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.09em] text-dim">
                    {group.title}
                  </p>
                  <div className="grid gap-px bg-line">
                    {items.map((step) => (
                      <OptimizeStepRow key={step.id} step={step} />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          <p className="mt-2 text-[11px] leading-relaxed text-dim">{report.message}</p>
        </>
      )}
    </section>
  );
}

function EmulatorPanel({
  emulators,
  targetFps,
  onTargetFps,
  busy,
  onUnlock,
  onRestore,
  onPreset,
  onPick,
  onClear,
  onDetect,
}: {
  emulators: EmulatorInfo[];
  targetFps: number;
  onTargetFps: (fps: number) => void;
  busy: string | null;
  onUnlock: (emu: EmulatorInfo) => void;
  onRestore: (emu: EmulatorInfo) => void;
  onPreset: (emu: EmulatorInfo) => void;
  onPick: (emu: EmulatorInfo) => void;
  onClear: (emu: EmulatorInfo) => void;
  onDetect: () => void;
}) {
  return (
    <section className="panel px-4 py-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <SectionTitle
          icon="desktop"
          title="Konfigurasi emulator"
          hint="BlueStacks dibaca dari bluestacks.conf; VPhantom punya config sendiri dan tidak memakai bluestacks.conf."
        />
        <div className="flex items-center gap-2">
          <div className="flex overflow-hidden border border-line">
            {TARGET_FPS.map((fps) => (
              <button
                key={fps}
                type="button"
                onClick={() => onTargetFps(fps)}
                aria-pressed={targetFps === fps}
                className={`mono h-7 w-10 text-[11px] font-bold transition-colors ${
                  targetFps === fps
                    ? "bg-accent text-white"
                    : "bg-ink text-muted hover:bg-raised hover:text-text"
                }`}
              >
                {fps}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onDetect}
            disabled={busy !== null}
            className="btn btn-quiet h-7 w-7 px-0"
            title="Deteksi ulang"
          >
            <Icon name="refresh" size={13} />
          </button>
        </div>
      </div>

      <div className="mt-3 grid gap-px bg-line">
        {emulators.length === 0 ? (
          <p className="bg-surface px-3 py-6 text-center text-[11.5px] text-dim">
            Belum ada data emulator. Jalankan emulator lalu tekan deteksi ulang.
          </p>
        ) : (
          emulators.map((emu) => {
            const key = emu.id as EmulatorId;
            return (
              <div key={emu.id} className="bg-surface px-3 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 ${
                        emu.running ? "bg-ok" : emu.detected ? "bg-premium" : "bg-dim"
                      }`}
                    />
                    <p className="text-[12.5px] font-semibold text-text">{emu.label}</p>
                    <span className="mono text-[10px] text-dim">
                      {emu.running ? "running" : emu.detected ? "installed" : "not found"}
                      {emu.custom ? " · custom" : ""}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onUnlock(emu)}
                      disabled={busy !== null || !emu.detected || key === "vphantom"}
                      className="btn btn-secondary h-7 px-2.5 text-[11px] disabled:opacity-40"
                      title={
                        key === "vphantom"
                          ? "VPhantom tidak memakai bluestacks.conf — atur FPS di Settings emulator"
                          : `Tulis target FPS ${targetFps} ke ${emu.conf_kind}`
                      }
                    >
                      Unlock {targetFps}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRestore(emu)}
                      disabled={busy !== null || !emu.conf_backup_exists}
                      className="btn btn-quiet h-7 px-2 text-[11px] disabled:opacity-40"
                    >
                      Restore
                    </button>
                    <button
                      type="button"
                      onClick={() => onPreset(emu)}
                      disabled={busy !== null || !emu.detected}
                      className="btn btn-quiet h-7 px-2 text-[11px] disabled:opacity-40"
                    >
                      Preset
                    </button>
                    <button
                      type="button"
                      onClick={() => onPick(emu)}
                      disabled={busy !== null}
                      className="btn btn-quiet h-7 w-7 px-0"
                      title="Pilih folder manual"
                    >
                      <Icon name="folder" size={12} />
                    </button>
                    {emu.custom && (
                      <button
                        type="button"
                        onClick={() => onClear(emu)}
                        disabled={busy !== null}
                        className="btn btn-quiet h-7 w-7 px-0"
                        title="Hapus path kustom"
                      >
                        <Icon name="close" size={12} />
                      </button>
                    )}
                  </div>
                </div>
                <p className="mono mt-1 truncate text-[10px] text-dim" title={emu.conf_path ?? emu.conf_expected}>
                  {emu.conf_path ?? `${emu.conf_kind} belum ada · dicari di ${emu.conf_expected}`}
                  {emu.conf_backup_exists ? " · .bak ada" : ""}
                  {key === "vphantom" ? " · FPS diatur dari Settings VPhantom" : ""}
                </p>
                {emu.detected && !emu.conf_exists && key !== "vphantom" && (
                  <p className="mt-1 text-[10.5px] leading-snug text-premium">
                    {emu.conf_kind} belum ditemukan. Jalankan emulator sekali agar file config dibuat, lalu tekan
                    deteksi ulang — atau arahkan folder manual lewat tombol folder.
                  </p>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}