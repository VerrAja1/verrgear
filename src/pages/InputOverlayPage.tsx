import { useCallback, useEffect, useState } from "react";
import { Icon } from "../components/Icon";
import { InputOverlayCanvas, useLiveInputState } from "../components/InputOverlayCanvas";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { humanizeError } from "../lib/errors";
import { BONGO_MODELS, DEFAULT_MODE, FULL_MODELS } from "../lib/overlayAssets";
import {
  invokeTauri,
  isTauriRuntime,
  listenTauri,
  type InputEventPayload,
  type InputHookStatus,
  type InputOverlayMode,
  type OverlayConfig,
  type OverlayStateEvent,
  type OverlayStatus,
  type OverlayStreamStatus,
  type OverlayWindowTitles,
} from "../lib/tauri";

const OVERLAY_CFG_KEY = "verrgear.inputOverlay.config";
const DEFAULT_STREAM_PORT = 9471;
/** Fallback title until Rust reports the real one over `get_overlay_window_titles`. */
const WINDOW_TITLE = "VERR GEAR - Input Overlay";

const MODE_TABS: Array<{
  id: InputOverlayMode;
  label: string;
  desc: string;
}> = [
  // The Mver character tabs only exist in the full build — the open build does
  // not bundle their artwork, so offering the tab would show broken art.
  ...(FULL_MODELS
    ? ([
        {
          id: "bongo_mver",
          label: "Bongo Cat",
          desc: "Bongo Cat di meja garis putihnya sendiri: paw kiri mengetik, paw kanan di mouse",
        },
        {
          id: "umeru",
          label: "Umeru",
          desc: "Umeru di meja fotonya sendiri: mousepad hitam, tangan manusia, mouse tetap terlihat",
        },
      ] as Array<{ id: InputOverlayMode; label: string; desc: string }>)
    : []),
  {
    id: "bongo",
    label: "BongoCat Klasik",
    desc: "Cat klasik: paw di mousepad & keyboard",
  },
  {
    id: "bongo_desk",
    label: "BongoCat Desk",
    desc: "Dua paw di meja, tombol panah ikut bereaksi",
  },
  {
    id: "standar",
    label: "Standar",
    desc: "Tombol gaming kiri + mouse kanan toska",
  },
  {
    id: "leobog",
    label: "Leobog",
    desc: "Keyboard mekanikal 65% two-tone",
  },
  {
    id: "custom",
    label: "Custom",
    desc: "Pakai sprite sendiri per state",
  },
];

const KNOWN_MODES: InputOverlayMode[] = [
  "bongo_mver",
  "umeru",
  "bongo",
  "bongo_desk",
  "standar",
  "leobog",
  "custom",
];

function normalizeMode(raw?: OverlayConfig["mode"]): InputOverlayMode {
  if (raw === "uremu" || raw === "bongo_umeru") return "umeru";
  if (raw && (KNOWN_MODES as string[]).includes(raw)) return raw as InputOverlayMode;
  // `umaru` and `chibi` were retired character packs; a saved config that still
  // names one gets the cat rather than an empty panel.
  if (raw === "umaru" || raw === "chibi") return "bongo";
  return DEFAULT_MODE;
}

const ADJUST_DEFAULTS = {
  offsetX: 0,
  offsetY: 0,
  scale: 1,
  l2dOffsetX: 0,
  l2dOffsetY: 0,
  l2dScale: 1,
  handOffsetX: 0,
  handOffsetY: 0,
} as const;

type AdjustKey = keyof typeof ADJUST_DEFAULTS;

const ADJUST_GROUPS: ReadonlyArray<{
  title: string;
  hint: string;
  items: ReadonlyArray<{
    key: AdjustKey;
    label: string;
    min: number;
    max: number;
    step: number;
    suffix: string;
  }>;
}> = [
  {
    title: "Overlay Keseluruhan",
    hint: "Geser dan skala seluruh artwork di dalam kanvas 612×354.",
    items: [
      { key: "offsetX", label: "Geser X", min: -60, max: 60, step: 1, suffix: "%" },
      { key: "offsetY", label: "Geser Y", min: -60, max: 60, step: 1, suffix: "%" },
      { key: "scale", label: "Skala", min: 0.4, max: 2.5, step: 0.05, suffix: "×" },
    ],
  },
  {
    title: "Karakter (Umeru / Bongo)",
    hint: "Geser dan skala badan + tangan naik terhadap meja.",
    items: [
      { key: "l2dOffsetX", label: "Geser X", min: -50, max: 50, step: 1, suffix: "%" },
      { key: "l2dOffsetY", label: "Geser Y", min: -50, max: 50, step: 1, suffix: "%" },
      { key: "l2dScale", label: "Skala", min: 0.4, max: 2.5, step: 0.05, suffix: "×" },
    ],
  },
  {
    title: "Tangan Mengetik",
    hint: "Offset frame tangan di atas keyboard.",
    items: [
      { key: "handOffsetX", label: "Geser X", min: -50, max: 50, step: 1, suffix: "%" },
      { key: "handOffsetY", label: "Geser Y", min: -50, max: 50, step: 1, suffix: "%" },
    ],
  },
];

function clampAdjust(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.max(min, Math.min(max, num));
}

function parseAdjust(raw: Partial<OverlayConfig>): Record<AdjustKey, number> {
  return {
    offsetX: clampAdjust(raw.offsetX, ADJUST_DEFAULTS.offsetX, -60, 60),
    offsetY: clampAdjust(raw.offsetY, ADJUST_DEFAULTS.offsetY, -60, 60),
    scale: clampAdjust(raw.scale, ADJUST_DEFAULTS.scale, 0.4, 2.5),
    l2dOffsetX: clampAdjust(raw.l2dOffsetX, ADJUST_DEFAULTS.l2dOffsetX, -50, 50),
    l2dOffsetY: clampAdjust(raw.l2dOffsetY, ADJUST_DEFAULTS.l2dOffsetY, -50, 50),
    l2dScale: clampAdjust(raw.l2dScale, ADJUST_DEFAULTS.l2dScale, 0.4, 2.5),
    handOffsetX: clampAdjust(raw.handOffsetX, ADJUST_DEFAULTS.handOffsetX, -50, 50),
    handOffsetY: clampAdjust(raw.handOffsetY, ADJUST_DEFAULTS.handOffsetY, -50, 50),
  };
}

function loadSavedConfig(): OverlayConfig {
  try {
    const raw = localStorage.getItem(OVERLAY_CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OverlayConfig>;
      return {
        layout: parsed.layout === "wasd" ? "wasd" : "full",
        theme: parsed.theme === "light" ? "light" : "dark",
        showTrail: typeof parsed.showTrail === "boolean" ? parsed.showTrail : true,
        mode: normalizeMode(parsed.mode),
        customSprites: parsed.customSprites,
        customUrl: parsed.customUrl ?? "",
        keyBg: parsed.keyBg ?? "",
        keyActive: parsed.keyActive ?? "#2dd4bf",
        glowColor: parsed.glowColor ?? "#2dd4bf",
        opacity: typeof parsed.opacity === "number" ? parsed.opacity : 1,
        showCps: typeof parsed.showCps === "boolean" ? parsed.showCps : false,
        showNohboard: typeof parsed.showNohboard === "boolean" ? parsed.showNohboard : false,
        ...parseAdjust(parsed),
      };
    }
  } catch {
    // A corrupt entry is not worth surfacing; the defaults are the same thing.
  }
  return {
    layout: "full",
    theme: "dark",
    showTrail: true,
    mode: DEFAULT_MODE,
    keyBg: "",
    keyActive: "#2dd4bf",
    glowColor: "#2dd4bf",
    opacity: 1,
    showCps: false,
    showNohboard: false,
    ...ADJUST_DEFAULTS,
  };
}

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

export function InputOverlayPage() {
  const { profile } = useAuth();
  // Overlay features are not paywalled: every tab, the custom sprite uploader and
  // the colour controls stay available on a free account.
  void profile;
  const toast = useToast();
  const desktop = isTauriRuntime();

  const [hookStatus, setHookStatus] = useState<InputHookStatus>({
    running: false,
    emit_mouse_move: true,
  });
  const [overlayOpen, setOverlayOpen] = useState(false);
  // Click-through is off until the window is actually up: the Rust side creates
  // it with `hover` (no cursor ignore) so it can be dragged right after opening.
  const [clickThrough, setClickThrough] = useState(false);
  const [config, setConfig] = useState<OverlayConfig>(loadSavedConfig);
  const [busy, setBusy] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [stream, setStream] = useState<OverlayStreamStatus | null>(null);
  const [streamPort, setStreamPort] = useState(DEFAULT_STREAM_PORT);
  /** Last real failure from the window commands, shown inline (never silent). */
  const [overlayError, setOverlayError] = useState<string | null>(null);
  /** Titles the OS actually created the windows with (filled from Rust). */
  const [windowTitle, setWindowTitle] = useState(WINDOW_TITLE);

  const { pressed, wheelPulse, pointer, cps, apm, handleEvent } = useLiveInputState(hookStatus.running);

  const currentMode = normalizeMode(config.mode);
  const isCharacterTab =
    currentMode === "bongo_mver" ||
    currentMode === "umeru" ||
    currentMode === "bongo" ||
    currentMode === "bongo_desk" ||
    currentMode === "custom";

  const syncFromBackend = useCallback(async () => {
    if (!desktop) return;
    try {
      const [hk, st] = await Promise.all([
        invokeTauri<InputHookStatus>("get_input_hook_status"),
        invokeTauri<OverlayStatus>("get_overlay_status"),
      ]);
      setHookStatus(hk);
      setOverlayOpen(st.open);
      setClickThrough(st.click_through);
      const saved = loadSavedConfig();
      const applied = await invokeTauri<OverlayConfig>("update_overlay_config", { config: saved });
      setConfig(applied);
    } catch (err) {
      toast.error("Gagal memuat status Input Overlay", humanizeError(err));
    }
  }, [desktop, toast]);

  useEffect(() => {
    void syncFromBackend();
  }, [syncFromBackend]);

  useEffect(() => {
    if (!desktop) return;
    void invokeTauri<OverlayStreamStatus>("get_overlay_stream_status")
      .then((status) => {
        setStream(status);
        if (status.running && status.port > 0) setStreamPort(status.port);
      })
      .catch(() => undefined);
  }, [desktop]);

  // The OBS instructions print a window title, so read the title Rust actually
  // created rather than keeping a second copy that can drift.
  useEffect(() => {
    if (!desktop) return;
    void invokeTauri<OverlayWindowTitles>("get_overlay_window_titles")
      .then((titles) => {
        if (titles.input) setWindowTitle(titles.input);
      })
      .catch(() => undefined);
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    const register = (promise: Promise<() => void>) => {
      void promise.then((fn) => {
        if (cancelled) fn();
        else unlisteners.push(fn);
      });
    };

    register(listenTauri<InputEventPayload>("input-event", handleEvent));
    register(listenTauri<InputHookStatus>("input-hook-state", (st) => setHookStatus(st)));
    register(
      listenTauri<OverlayStateEvent>("overlay-state", (st) => {
        setOverlayOpen(st.open);
        setClickThrough(st.clickThrough);
      }),
    );
    register(listenTauri<OverlayConfig>("overlay-config", (cfg) => setConfig(cfg)));

    return () => {
      cancelled = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [desktop, handleEvent]);

  async function toggleHook() {
    if (busy) return;
    setBusy(true);
    try {
      const next = hookStatus.running
        ? await invokeTauri<InputHookStatus>("stop_input_hook")
        : await invokeTauri<InputHookStatus>("start_input_hook", {
            emitMouseMove: hookStatus.emit_mouse_move,
          });
      setHookStatus(next);
      toast.success(next.running ? "Global Input Hook aktif" : "Global Input Hook dihentikan");
    } catch (err) {
      toast.error("Gagal mengubah status hook", humanizeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggleOverlayWindow() {
    if (busy) return;
    setBusy(true);
    setOverlayError(null);
    try {
      const st = overlayOpen
        ? await invokeTauri<OverlayStatus>("close_overlay_window")
        : await invokeTauri<OverlayStatus>("open_overlay_window");
      setOverlayOpen(st.open);
      setClickThrough(st.click_through);
      toast.success(st.open ? "Jendela Input Overlay dibuka" : "Jendela Input Overlay ditutup");
    } catch (err) {
      // The window failed on the Rust side. Re-read the real status so the button
      // can never claim "open" for a window that does not exist, and show one
      // honest line instead of a silent dead button.
      const message = humanizeError(err);
      setOverlayError(message);
      toast.error("Gagal mengatur jendela overlay", message);
      try {
        const actual = await invokeTauri<OverlayStatus>("get_overlay_status");
        setOverlayOpen(actual.open);
        setClickThrough(actual.click_through);
      } catch {
        setOverlayOpen(false);
      }
      return;
    } finally {
      setBusy(false);
    }

    // The hook auto-start is a separate concern: a window that opened is still a
    // success even if the hook refuses, so it never escapes into the catch above.
    if (!overlayOpen && !hookStatus.running) {
      try {
        const hk = await invokeTauri<InputHookStatus>("start_input_hook", {
          emitMouseMove: hookStatus.emit_mouse_move,
        });
        setHookStatus(hk);
      } catch (err) {
        toast.error(
          "Overlay terbuka, tapi hook input gagal aktif",
          `${humanizeError(err)} — tekan Start Input Hook untuk mencoba lagi.`,
        );
      }
    }
  }

  async function toggleClickThrough() {
    if (busy) return;
    setBusy(true);
    try {
      const st = await invokeTauri<OverlayStatus>("set_overlay_clickthrough", {
        ignore: !clickThrough,
      });
      setClickThrough(st.click_through);
      toast.info(
        st.click_through
          ? "Click-through aktif (klik menembus ke game)"
          : "Click-through nonaktif (seret overlay untuk pindah posisi)",
      );
    } catch (err) {
      toast.error("Gagal mengubah click-through", humanizeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function applyConfig(next: OverlayConfig) {
    setConfig(next);
    try {
      localStorage.setItem(OVERLAY_CFG_KEY, JSON.stringify(next));
    } catch {
      // Private-mode storage refusal must not stop the overlay from updating.
    }
    if (!desktop) return;
    try {
      const applied = await invokeTauri<OverlayConfig>("update_overlay_config", { config: next });
      setConfig(applied);
    } catch (err) {
      toast.error("Gagal memperbarui konfigurasi overlay", humanizeError(err));
    }
  }

  async function toggleStream() {
    if (busy) return;
    setBusy(true);
    try {
      if (stream?.running) {
        const stopped = await invokeTauri<OverlayStreamStatus>("stop_overlay_stream");
        setStream(stopped);
        toast.info("Browser source dihentikan");
      } else {
        const started = await invokeTauri<OverlayStreamStatus>("start_overlay_stream", {
          port: streamPort,
        });
        setStream(started);
        setStreamPort(started.port);
        toast.success(
          "Browser source aktif",
          `Tempel ${started.url} ke OBS → Sources → Browser`,
        );
      }
    } catch (err) {
      toast.error("Gagal mengatur browser source", humanizeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function copyStreamUrl() {
    if (!stream?.url) return;
    if (await copyText(stream.url)) {
      toast.success("URL browser source disalin");
    } else {
      toast.info("Salin manual", stream.url);
    }
  }

  function applyOnlineUrl(url: string) {
    const clean = url.trim();
    if (clean && !/^https?:\/\/|^data:image\//i.test(clean)) {
      toast.error("URL tidak valid", "Gunakan link https:// langsung ke file .png, .webp, atau .gif.");
      return;
    }
    void applyConfig({ ...config, customUrl: clean });
    toast.success(clean ? "Aset online diterapkan" : "Aset custom dikosongkan");
  }

  function handleLocalFileUpload(file: File | null, slot: "main" | "idle" | "key" | "mouse" | "both") {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") return;
      const dataUrl = reader.result;
      if (slot === "main") {
        void applyConfig({ ...config, mode: "custom", customUrl: dataUrl });
      } else {
        void applyConfig({
          ...config,
          mode: "custom",
          customSprites: { ...(config.customSprites ?? {}), [slot]: dataUrl },
        });
      }
      toast.success("Gambar lokal diterapkan");
    };
    reader.readAsDataURL(file);
  }

  const modelLabel = BONGO_MODELS.find(
    (m) =>
      m.id ===
      (currentMode === "bongo_mver"
        ? "mver"
        : currentMode === "umeru"
          ? "umeru"
          : currentMode === "bongo_desk"
            ? "desk"
            : "classic"),
  )?.label;

  return (
    <div className="space-y-6">
      <section className="panel p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
          <div>
            <h2 className="text-base font-bold tracking-[-0.02em]">Input Overlay</h2>
            <p className="mt-1 max-w-xl text-xs text-muted">
              Global keyboard &amp; mouse hook di Rust, digambar oleh model BongoCat asli. Bisa dipakai
              sebagai jendela transparan atau Browser Source OBS. Tanpa watermark.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!desktop || busy}
              onClick={() => void toggleHook()}
              className={`btn ${hookStatus.running ? "btn-secondary" : "btn-primary"}`}
            >
              <Icon name={hookStatus.running ? "stop" : "play"} size={14} />
              {hookStatus.running ? "Stop Input Hook" : "Start Input Hook"}
            </button>
            <button
              type="button"
              disabled={!desktop || busy}
              onClick={() => void toggleOverlayWindow()}
              className={`btn ${overlayOpen ? "btn-primary" : "btn-secondary"}`}
            >
              <Icon name="eye" size={14} />
              {overlayOpen ? "Tutup Window Overlay" : "Buka Window Overlay"}
            </button>
            <button
              type="button"
              disabled={!desktop || busy}
              onClick={() => void toggleClickThrough()}
              className="btn btn-secondary"
            >
              {clickThrough ? "Click-Through: ON" : "Click-Through: OFF (Drag)"}
            </button>
          </div>
        </div>

        {overlayError && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2">
            <Icon name="alert" size={14} className="mt-0.5 shrink-0 text-rose-400" />
            <p className="text-[11px] leading-relaxed text-rose-200">
              Window Overlay gagal dibuat: <span className="mono">{overlayError}</span>
            </p>
            <button
              type="button"
              onClick={() => setOverlayError(null)}
              className="ml-auto shrink-0 text-[11px] font-bold text-rose-300 hover:text-rose-100"
            >
              Tutup
            </button>
          </div>
        )}

        <div className="mt-5">
          <p className="label mb-2">Mode Input Overlay</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {MODE_TABS.map((tab) => {
              const active = currentMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => void applyConfig({ ...config, mode: tab.id })}
                  className={`flex flex-col items-start rounded-lg border px-3.5 py-2.5 text-left transition-all ${
                    active
                      ? "border-[#2dd4bf] bg-[#2dd4bf]/10 text-text"
                      : "border-line bg-ink text-muted hover:text-text"
                  } cursor-pointer`}
                >
                  <div className="flex w-full items-center justify-between gap-1">
                    <span className="text-xs font-bold">{tab.label}</span>
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-bold uppercase text-emerald-400">
                      FREE
                    </span>
                  </div>
                  <span className="mt-1 text-[10px] leading-tight text-muted">{tab.desc}</span>
                </button>
              );
            })}
          </div>
          {isCharacterTab && modelLabel && (
            <p className="mt-2 text-[11px] text-dim">
              Aset: {modelLabel} · sprite asli dari BONGOUMERUSOURCE, tanpa runtime Live2D.
            </p>
          )}
        </div>

        <div className="mt-5 grid gap-4 md:grid-cols-3">
          <div>
            <p className="label">Layout Tombol</p>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: "full", label: "Gaming Cluster" },
                  { id: "wasd", label: "WASD Ringkas" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => void applyConfig({ ...config, layout: opt.id })}
                  className={`btn h-9 text-xs ${
                    config.layout === opt.id ? "btn-primary" : "btn-secondary"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="label">Tema Warna</p>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: "dark", label: "Dark Minimalis" },
                  { id: "light", label: "Light Minimalis" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => void applyConfig({ ...config, theme: opt.id })}
                  className={`btn h-9 text-xs ${
                    config.theme === opt.id ? "btn-primary" : "btn-secondary"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <p className="label">Opsi Tampilan</p>
            <label className="flex h-9 cursor-pointer items-center gap-2 border border-line bg-ink px-3 text-xs">
              <input
                type="checkbox"
                checked={Boolean(config.showCps)}
                onChange={(e) => void applyConfig({ ...config, showCps: e.target.checked })}
                className="accent-accent"
              />
              Tampilkan CPS/APM
            </label>
            <label className="flex h-9 cursor-pointer items-center gap-2 border border-line bg-ink px-3 text-xs">
              <input
                type="checkbox"
                checked={config.showTrail}
                onChange={(e) => void applyConfig({ ...config, showTrail: e.target.checked })}
                className="accent-accent"
              />
              Cat mengikuti gerakan mouse
            </label>
            {isCharacterTab && (
              <label className="flex h-9 cursor-pointer items-center gap-2 border border-line bg-ink px-3 text-xs">
                <input
                  type="checkbox"
                  checked={Boolean(config.showNohboard)}
                  onChange={(e) => void applyConfig({ ...config, showNohboard: e.target.checked })}
                  className="accent-accent"
                />
                Tampilkan NohBoard di Bawah
              </label>
            )}
          </div>
        </div>

        {/* Position & scale controls: free, persisted with the rest of the
            config and mirrored into the OBS Browser Source page. */}
        <div className="mt-5 border-t border-line pt-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-text">
                Posisi &amp; Skala Overlay
              </p>
              <p className="mt-1 text-[11px] text-muted">
                Geser dan skala artwork di dalam kanvas. Nilai tersimpan otomatis dan dipakai juga
                oleh Browser Source OBS setelah halaman dimuat ulang.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void applyConfig({ ...config, ...ADJUST_DEFAULTS })}
              className="btn btn-secondary h-8 px-3 text-xs"
            >
              Reset Posisi
            </button>
          </div>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            {ADJUST_GROUPS.map((group) => (
              <div key={group.title} className="space-y-3 rounded-lg border border-line bg-ink p-3">
                <div>
                  <p className="text-[11px] font-bold text-text">{group.title}</p>
                  <p className="text-[10px] leading-relaxed text-dim">{group.hint}</p>
                </div>
                {group.items.map((item) => {
                  const raw = config[item.key];
                  const value = typeof raw === "number" ? raw : ADJUST_DEFAULTS[item.key];
                  return (
                    <label key={item.key} className="block">
                      <span className="flex items-center justify-between text-[11px] text-muted">
                        <span>{item.label}</span>
                        <span className="mono text-text">
                          {value.toFixed(item.step < 1 ? 2 : 0)}
                          {item.suffix}
                        </span>
                      </span>
                      <input
                        type="range"
                        min={item.min}
                        max={item.max}
                        step={item.step}
                        value={value}
                        onChange={(e) =>
                          void applyConfig({ ...config, [item.key]: Number(e.target.value) })
                        }
                        className="mt-1 w-full accent-accent"
                      />
                    </label>
                  );
                })}
              </div>
            ))}
          </div>
        </div>

        {currentMode === "custom" && (
          <div className="mt-5 space-y-4 border-t border-line pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-text">Sprite Custom</p>
                <p className="text-[11px] text-muted">
                  Tempel URL `.png` / `.webp` / `.gif`, atau unggah file per state. State paling
                  spesifik yang dipakai lebih dulu.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  void applyConfig({ ...config, customUrl: "", customSprites: {} });
                  setUrlInput("");
                  toast.info("Sprite custom dikosongkan");
                }}
                className="btn btn-secondary h-8 px-3 text-xs"
              >
                Reset
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://cdn.example.com/character.png"
                className="input h-9 flex-1 text-xs"
              />
              <button
                type="button"
                onClick={() => applyOnlineUrl(urlInput)}
                className="btn btn-primary h-9 px-3.5 text-xs"
              >
                Terapkan URL
              </button>
              <label className="btn btn-secondary h-9 cursor-pointer px-3.5 text-xs">
                Upload Utama
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/gif,image/webp"
                  className="hidden"
                  onChange={(e) => handleLocalFileUpload(e.target.files?.[0] ?? null, "main")}
                />
              </label>
            </div>

            <div className="grid gap-3 md:grid-cols-4">
              {(
                [
                  { key: "idle", label: "State Idle" },
                  { key: "key", label: "State Keyboard" },
                  { key: "mouse", label: "State Mouse" },
                  { key: "both", label: "State Both Active" },
                ] as const
              ).map((sp) => (
                <label
                  key={sp.key}
                  className="flex cursor-pointer flex-col gap-1 rounded border border-line bg-ink p-2.5 text-[11px]"
                >
                  <span className="font-semibold text-muted">{sp.label}</span>
                  <input
                    type="file"
                    accept="image/*,.gif"
                    className="text-[10px]"
                    onChange={(e) => handleLocalFileUpload(e.target.files?.[0] ?? null, sp.key)}
                  />
                </label>
              ))}
            </div>
          </div>
        )}

        {/* Colour controls are free: no plan gate, no watermark. */}
        <div className="mt-5 grid gap-4 border-t border-line pt-5 md:grid-cols-4">
            <div>
              <p className="label">Warna Tombol</p>
              <input
                type="color"
                value={config.keyBg || "#12161f"}
                onChange={(e) => void applyConfig({ ...config, keyBg: e.target.value })}
                className="h-9 w-full cursor-pointer border border-line bg-ink p-1"
              />
            </div>
            <div>
              <p className="label">Warna Aktif</p>
              <input
                type="color"
                value={config.keyActive || "#2dd4bf"}
                onChange={(e) => void applyConfig({ ...config, keyActive: e.target.value })}
                className="h-9 w-full cursor-pointer border border-line bg-ink p-1"
              />
            </div>
            <div>
              <p className="label">Efek Glow</p>
              <input
                type="color"
                value={config.glowColor || "#2dd4bf"}
                onChange={(e) => void applyConfig({ ...config, glowColor: e.target.value })}
                className="h-9 w-full cursor-pointer border border-line bg-ink p-1"
              />
            </div>
            <div>
              <p className="label">Transparansi ({Math.round((config.opacity ?? 1) * 100)}%)</p>
              <input
                type="range"
                min={0.3}
                max={1}
                step={0.05}
                value={config.opacity ?? 1}
                onChange={(e) => void applyConfig({ ...config, opacity: Number(e.target.value) })}
                className="mt-2 w-full accent-accent"
              />
            </div>
          </div>
      </section>

      <section className="panel p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold">Capture ke OBS</h3>
            <p className="text-xs text-muted">
              Dua cara memasukkan overlay ke OBS. Keduanya transparan dan tanpa watermark.
            </p>
          </div>
          <span className="mono text-[11px] text-ok">0% Watermark</span>
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-line bg-ink p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-wider text-text">Browser Source</p>
              <span
                className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                  stream?.running
                    ? "bg-emerald-500/15 text-emerald-400"
                    : "bg-white/5 text-muted"
                }`}
              >
                {stream?.running ? `Port ${stream.port}` : "Mati"}
              </span>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              Server lokal (loopback saja) yang menyajikan cat dan menyalurkan event lewat
              WebSocket. Paling rapi untuk OBS: transparansi dan resolusi diatur OBS sendiri.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <input
                type="number"
                min={1024}
                max={65535}
                value={streamPort}
                disabled={Boolean(stream?.running)}
                onChange={(e) => setStreamPort(Number(e.target.value) || DEFAULT_STREAM_PORT)}
                className="input h-9 w-24 text-xs"
              />
              <button
                type="button"
                disabled={!desktop || busy}
                onClick={() => void toggleStream()}
                className={`btn h-9 px-3.5 text-xs ${stream?.running ? "btn-secondary" : "btn-primary"}`}
              >
                {stream?.running ? "Stop Server" : "Start Server"}
              </button>
              <button
                type="button"
                disabled={!stream?.running}
                onClick={() => void copyStreamUrl()}
                className="btn btn-secondary h-9 px-3.5 text-xs"
              >
                Copy URL
              </button>
            </div>
            {stream?.running && (
              <input
                readOnly
                value={stream.url}
                onFocus={(e) => e.currentTarget.select()}
                className="input mono mt-2 h-9 w-full text-[11px]"
              />
            )}
            <p className="mt-2 text-[10px] leading-relaxed text-dim">
              Mode atau warna yang diubah di atas dipakai saat halaman dimuat ulang: klik kanan
              source di OBS →{" "}
              <span className="mono text-muted">Refresh cache of current page</span>.
            </p>
          </div>

          <div className="rounded-lg border border-line bg-ink p-4">
            <p className="text-xs font-bold uppercase tracking-wider text-text">Window Capture</p>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              Jendela transparan, selalu di atas, dan click-through. Di OBS tambahkan{" "}
              <span className="text-text">Window Capture</span> lalu pilih{" "}
              <span className="mono text-text">{windowTitle}</span>.
            </p>
            <ol className="mt-3 space-y-1.5 text-[11px] leading-relaxed text-muted">
              <li>
                <span className="text-text">1.</span> Buka Window Overlay di atas, lalu ubah lebar
                jendela sesuai kebutuhan.
              </li>
              <li>
                <span className="text-text">2.</span> Di properti Window Capture, metode{" "}
                <span className="mono">Windows 10 (1903 and up)</span> dan aktifkan{" "}
                <span className="mono">Allow Transparency</span>.
              </li>
              <li>
                <span className="text-text">3.</span> Click-Through ON supaya klik tetap masuk ke
                game; matikan sementara kalau perlu menggeser posisi.
              </li>
            </ol>
          </div>
        </div>
      </section>

      <section className="panel p-6">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold">Live Preview</h3>
            <p className="text-xs text-muted">
              {hookStatus.running
                ? "Hook aktif — tekan tombol keyboard atau klik mouse untuk melihat respons real-time."
                : "Klik Start Input Hook di atas untuk menguji penekanan tombol secara langsung."}
            </p>
          </div>
        </div>

        <InputOverlayCanvas
          config={config}
          pressed={pressed}
          wheelPulse={wheelPulse}
          pointer={pointer}
          cps={cps}
          apm={apm}
        />
      </section>
    </div>
  );
}