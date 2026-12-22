import { useEffect, useMemo, useRef, useState } from "react";
import type { InputEventPayload, InputOverlayMode, OverlayConfig } from "../lib/tauri";
import { DEFAULT_MODE } from "../lib/overlayAssets";
import { BongoCat } from "./BongoCat";

interface KeyDef {
  code: string;
  label: string;
  span?: number;
  accent?: boolean;
}

// Standar (Free): Left Gaming Keys + Minimalist Gaming Mouse
const STANDAR_GAMING_ROWS: KeyDef[][] = [
  [
    { code: "Escape", label: "ESC" },
    { code: "Digit1", label: "1" },
    { code: "Digit2", label: "2" },
    { code: "Digit3", label: "3" },
    { code: "Digit4", label: "4" },
    { code: "Digit5", label: "5" },
  ],
  [
    { code: "Tab", label: "TAB", span: 1.4 },
    { code: "KeyQ", label: "Q" },
    { code: "KeyW", label: "W" },
    { code: "KeyE", label: "E" },
    { code: "KeyR", label: "R" },
    { code: "KeyT", label: "T" },
  ],
  [
    { code: "CapsLock", label: "CAPS", span: 1.6 },
    { code: "KeyA", label: "A" },
    { code: "KeyS", label: "S" },
    { code: "KeyD", label: "D" },
    { code: "KeyF", label: "F" },
    { code: "KeyG", label: "G" },
  ],
  [
    { code: "ShiftLeft", label: "SHIFT", span: 2 },
    { code: "KeyZ", label: "Z" },
    { code: "KeyX", label: "X" },
    { code: "KeyC", label: "C" },
    { code: "KeyV", label: "V" },
    { code: "KeyB", label: "B" },
  ],
  [
    { code: "ControlLeft", label: "CTRL", span: 1.4 },
    { code: "AltLeft", label: "ALT", span: 1.2 },
    { code: "Space", label: "SPACE", span: 3.8 },
  ],
];

// Leobog 65%/75% Two-Tone Mechanical Keyboard (Premium)
const LEOBOG_ROWS: KeyDef[][] = [
  [
    { code: "Escape", label: "ESC", accent: true },
    { code: "Digit1", label: "1" },
    { code: "Digit2", label: "2" },
    { code: "Digit3", label: "3" },
    { code: "Digit4", label: "4" },
    { code: "Digit5", label: "5" },
    { code: "Digit6", label: "6" },
    { code: "Digit7", label: "7" },
    { code: "Digit8", label: "8" },
    { code: "Digit9", label: "9" },
    { code: "Digit0", label: "0" },
    { code: "Backspace", label: "BKSP", span: 1.8, accent: true },
  ],
  [
    { code: "Tab", label: "TAB", span: 1.5, accent: true },
    { code: "KeyQ", label: "Q" },
    { code: "KeyW", label: "W" },
    { code: "KeyE", label: "E" },
    { code: "KeyR", label: "R" },
    { code: "KeyT", label: "T" },
    { code: "KeyY", label: "Y" },
    { code: "KeyU", label: "U" },
    { code: "KeyI", label: "I" },
    { code: "KeyO", label: "O" },
    { code: "KeyP", label: "P" },
    { code: "Enter", label: "ENT", span: 1.5, accent: true },
  ],
  [
    { code: "CapsLock", label: "CAPS", span: 1.7, accent: true },
    { code: "KeyA", label: "A" },
    { code: "KeyS", label: "S" },
    { code: "KeyD", label: "D" },
    { code: "KeyF", label: "F" },
    { code: "KeyG", label: "G" },
    { code: "KeyH", label: "H" },
    { code: "KeyJ", label: "J" },
    { code: "KeyK", label: "K" },
    { code: "KeyL", label: "L" },
    { code: "ShiftRight", label: "SHIFT", span: 2.1, accent: true },
  ],
  [
    { code: "ShiftLeft", label: "SHIFT", span: 2, accent: true },
    { code: "KeyZ", label: "Z" },
    { code: "KeyX", label: "X" },
    { code: "KeyC", label: "C" },
    { code: "KeyV", label: "V" },
    { code: "KeyB", label: "B" },
    { code: "KeyN", label: "N" },
    { code: "KeyM", label: "M" },
    { code: "ArrowUp", label: "↑", accent: true },
    { code: "ControlRight", label: "FN", span: 1.5, accent: true },
  ],
  [
    { code: "ControlLeft", label: "CTRL", span: 1.4, accent: true },
    { code: "MetaLeft", label: "WIN", span: 1.2, accent: true },
    { code: "AltLeft", label: "ALT", span: 1.2, accent: true },
    { code: "Space", label: "LEOBOG", span: 4.4, accent: true },
    { code: "ArrowLeft", label: "←", accent: true },
    { code: "ArrowDown", label: "↓", accent: true },
    { code: "ArrowRight", label: "→", accent: true },
  ],
];

const WASD_COMPACT_ROWS: KeyDef[][] = [
  [
    { code: "Digit1", label: "1" },
    { code: "Digit2", label: "2" },
    { code: "Digit3", label: "3" },
    { code: "KeyR", label: "R" },
  ],
  [
    { code: "Tab", label: "TAB" },
    { code: "KeyQ", label: "Q" },
    { code: "KeyW", label: "W" },
    { code: "KeyE", label: "E" },
  ],
  [
    { code: "ShiftLeft", label: "SHIFT" },
    { code: "KeyA", label: "A" },
    { code: "KeyS", label: "S" },
    { code: "KeyD", label: "D" },
  ],
  [
    { code: "ControlLeft", label: "CTRL" },
    { code: "Space", label: "SPACE", span: 3 },
  ],
];

function normalizeMode(raw?: OverlayConfig["mode"]): InputOverlayMode {
  if (raw === "uremu" || raw === "bongo_umeru") return "umeru";
  if (
    raw === "bongo_mver" ||
    raw === "umeru" ||
    raw === "bongo" ||
    raw === "bongo_desk" ||
    raw === "standar" ||
    raw === "leobog" ||
    raw === "custom"
  ) {
    return raw;
  }
  // `umaru` and `chibi` were retired character packs; a saved config that still
  // names one gets the cat rather than an empty panel.
  if (raw === "umaru" || raw === "chibi") return "bongo";
  // `DEFAULT_MODE` is the model this build can always draw: the open build has
  // only the Apache-2.0 artwork, so it falls back to the classic cat instead
  // of a private Mver bundle whose sprites are not bundled.
  return DEFAULT_MODE;
}

function isKeyPressed(pressed: Set<string>, code: string, isLeobog: boolean): boolean {
  if (pressed.has(code)) return true;
  if (!isLeobog) {
    if (code === "ShiftLeft" && pressed.has("ShiftRight")) return true;
    if (code === "ControlLeft" && pressed.has("ControlRight")) return true;
    if (code === "AltLeft" && pressed.has("AltRight")) return true;
  }
  return false;
}

export function InputOverlayCanvas({
  config,
  pressed,
  wheelPulse,
  pointer,
  transparent = false,
  cps = 0,
  apm = 0,
}: {
  config: OverlayConfig;
  pressed: Set<string>;
  wheelPulse: "up" | "down" | null;
  pointer?: { x: number; y: number; dx?: number; dy?: number } | null;
  transparent?: boolean;
  cps?: number;
  apm?: number;
}) {
  const mode = normalizeMode(config.mode);
  const isLight = config.theme === "light";
  const isCharacterMode =
    mode === "bongo_mver" ||
    mode === "umeru" ||
    mode === "bongo" ||
    mode === "bongo_desk" ||
    mode === "custom";
  const isLeobog = mode === "leobog";
  // On the character tabs the cat is the overlay, so the NohBoard cluster stays
  // hidden unless the user explicitly turns it back on.
  const showNohboardCluster = !isCharacterMode || Boolean(config.showNohboard);

  const mouseDown =
    pressed.has("MouseLeft") || pressed.has("MouseRight") || pressed.has("MouseMiddle");
  const keyDown = Array.from(pressed).some((k) => !k.startsWith("Mouse"));

  // Custom mode replaces the cat with the uploaded states, most specific first.
  const customSprite = (() => {
    if (mode !== "custom") return undefined;
    if (config.customUrl) return config.customUrl;
    const sprites = config.customSprites;
    if (!sprites) return undefined;
    if (mouseDown && keyDown) return sprites.both || sprites.key || sprites.mouse || sprites.idle;
    if (keyDown) return sprites.key || sprites.idle;
    if (mouseDown) return sprites.mouse || sprites.idle;
    return sprites.idle;
  })();

  const rows = isLeobog
    ? LEOBOG_ROWS
    : config.layout === "wasd"
      ? WASD_COMPACT_ROWS
      : STANDAR_GAMING_ROWS;

  const shellClass = transparent
    ? "bg-transparent"
    : isLight
      ? "rounded-xl border border-line bg-[#e9edf2]"
      : "rounded-xl border border-line bg-ink";

  // Toska glow for Standar mode, customizable for Premium modes
  const activeHex = config.keyActive || "#2dd4bf";
  const glowHex = config.glowColor || "#2dd4bf";

  const keyBase = isLight
    ? "border-[#c4ccd6] bg-white/95 text-[#14181f] shadow-sm"
    : "border-[#2a313d] bg-[#12161f]/95 text-[#e6edf5]";

  const toskaActiveClass =
    "border-[#2dd4bf] bg-[#14b8a6] text-[#041414] shadow-[0_0_16px_rgba(45,212,191,0.55)]";

  // Live pointer position inside the wireframe mouse's sensor pad. `pointer.x/y`
  // are the hook's normalized 0..1 screen coordinates, so the glyph is clamped to
  // the pad and always tracks the real cursor. Coordinates are rounded to whole
  // pixels: sub-pixel offsets were what made the glyph shimmer while moving. There
  // is no resting dot and no motion halo circle here.
  const padX = pointer ? Math.round(Math.max(-1, Math.min(1, pointer.x * 2 - 1)) * 22) : 0;
  const padY = pointer ? Math.round(Math.max(-1, Math.min(1, pointer.y * 2 - 1)) * 12) : 0;

  return (
    <div
      className={`select-none p-4 ${shellClass}`}
      style={{ opacity: config.opacity ?? 1 }}
    >
      {/* The character (BongoCat or the custom sprite) + optional CPS/APM */}
      {(isCharacterMode || config.showCps) && (
        <div className={`${showNohboardCluster ? "mb-3" : ""} flex items-center justify-between gap-3`}>
          {isCharacterMode && (
            <BongoCat
              model={
                mode === "bongo_mver"
                  ? "mver"
                  : mode === "umeru"
                    ? "umeru"
                    : mode === "bongo_desk"
                      ? "desk"
                      : "classic"
              }
              pressed={pressed}
              pointer={pointer}
              glowColor={glowHex}
              showTrail={config.showTrail}
              customUrl={customSprite}
              adjust={config}
              className="w-full max-w-[460px]"
            />
          )}
          {config.showCps && (
            <div className="ml-auto flex items-center gap-2 rounded-lg border border-white/15 bg-black/55 px-3 py-1.5 font-mono text-[11px] text-white backdrop-blur-sm">
              <span>
                CPS: <strong className="text-[#2dd4bf]">{cps}</strong>
              </span>
              <span className="opacity-40">|</span>
              <span>
                APM: <strong className="text-[#2dd4bf]">{apm}</strong>
              </span>
            </div>
          )}
        </div>
      )}

      {showNohboardCluster && (
        <div className="flex items-stretch gap-3.5">
          {/* Keyboard Cluster */}
          <div
            className={`flex flex-1 flex-col gap-1.5 ${
              isLeobog ? "rounded-xl border border-[#333c4d] bg-[#161a23] p-3 shadow-xl" : ""
            }`}
          >
            {rows.map((row, idx) => (
              <div key={idx} className="flex gap-1.5">
                {row.map((k) => {
                  const active = isKeyPressed(pressed, k.code, isLeobog);
                  if (isLeobog) {
                    const leobogBase = k.accent
                      ? "border-[#3b475c] border-b-[#1e2533] bg-[#2a3344] text-[#e2e8f0]"
                      : "border-[#2b313e] border-b-[#11151d] bg-[#1d222c] text-[#f8fafc]";
                    return (
                      <div
                        key={k.code}
                        style={{
                          flexGrow: k.span ?? 1,
                          flexBasis: 0,
                          backgroundColor: active ? activeHex : undefined,
                          boxShadow: active ? `0 0 14px ${glowHex}` : undefined,
                        }}
                        className={`flex h-9 min-w-[28px] items-center justify-center rounded-md border border-b-[3px] px-1.5 font-mono text-[11px] font-bold transition-all duration-75 ${
                          active
                            ? "translate-y-[2px] border-b border-transparent text-[#061313]"
                            : leobogBase
                        }`}
                      >
                        {k.label}
                      </div>
                    );
                  }

                  return (
                    <div
                      key={k.code}
                      style={{
                        flexGrow: k.span ?? 1,
                        flexBasis: 0,
                        backgroundColor: active ? activeHex : config.keyBg || undefined,
                        boxShadow: active ? `0 0 14px ${glowHex}` : undefined,
                        borderColor: active ? glowHex : undefined,
                      }}
                      className={`flex h-9 min-w-[30px] items-center justify-center rounded-md border px-1.5 font-mono text-[11px] font-bold tracking-tight transition-all duration-75 ${
                        active ? toskaActiveClass : keyBase
                      }`}
                    >
                      {k.label}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>

          {/* Minimalist gaming mouse. The container itself never glows: only the
              button that is actually held lights up, so a click can never paint a
              big halo around the whole mouse. */}
          <div className="flex w-[112px] shrink-0 flex-col items-center justify-center">
            <div
              className={`relative flex h-full min-h-[168px] w-full flex-col overflow-hidden rounded-[28px] border p-1.5 transition-colors duration-100 ${
                isLight ? "border-[#c4ccd6] bg-white/95" : "border-[#2a313d] bg-[#12161f]/95"
              }`}
            >
              {/* LMB & RMB */}
              <div className="grid h-[64px] grid-cols-2 gap-1.5">
                <div
                  style={{
                    backgroundColor: pressed.has("MouseLeft") ? activeHex : undefined,
                    boxShadow: pressed.has("MouseLeft") ? `0 0 6px ${glowHex}66` : undefined,
                  }}
                  className={`flex items-center justify-center rounded-tl-[22px] rounded-tr-sm rounded-b-sm border font-mono text-[10px] font-bold transition-all duration-75 ${
                    pressed.has("MouseLeft") ? toskaActiveClass : keyBase
                  }`}
                >
                  LMB
                </div>
                <div
                  style={{
                    backgroundColor: pressed.has("MouseRight") ? activeHex : undefined,
                    boxShadow: pressed.has("MouseRight") ? `0 0 6px ${glowHex}66` : undefined,
                  }}
                  className={`flex items-center justify-center rounded-tr-[22px] rounded-tl-sm rounded-b-sm border font-mono text-[10px] font-bold transition-all duration-75 ${
                    pressed.has("MouseRight") ? toskaActiveClass : keyBase
                  }`}
                >
                  RMB
                </div>
              </div>

              {/* Scroll Wheel Pill */}
              <div className="my-1.5 flex items-center justify-center">
                <div
                  style={{
                    backgroundColor: pressed.has("MouseMiddle") || wheelPulse ? activeHex : undefined,
                  }}
                  className={`flex h-6 w-12 items-center justify-center rounded-full border font-mono text-[9px] font-bold transition-all duration-75 ${
                    pressed.has("MouseMiddle") || wheelPulse ? toskaActiveClass : keyBase
                  }`}
                >
                  {wheelPulse === "up" ? "WHL↑" : wheelPulse === "down" ? "WHL↓" : "MID"}
                </div>
              </div>

              {/* Cursor coordinate readout. This is a flat sensor pad, not a dot:
                  the hollow crosshair is the pointer *position* indicator and has
                  no fill, no halo and no motion circle behind it. */}
              <div className="relative mx-auto my-1 h-10 w-16 overflow-hidden rounded-lg border border-white/10 bg-black/30">
                <span className="absolute inset-x-0 top-1/2 h-px bg-white/10" aria-hidden="true" />
                <span className="absolute inset-y-0 left-1/2 w-px bg-white/10" aria-hidden="true" />
                <svg
                  aria-hidden="true"
                  viewBox="0 0 12 16"
                  className="pointer-events-none absolute left-1/2 top-1/2 h-3 w-2.5 transition-transform duration-75"
                  style={{ transform: `translate(calc(-50% + ${padX}px), calc(-50% + ${padY}px))` }}
                >
                  <path
                    d="M1 1 L1 12.4 L3.9 9.8 L5.7 14.6 L8.1 13.6 L6.3 8.9 L10.2 8.6 Z"
                    fill="none"
                    stroke={glowHex}
                    strokeWidth="1.1"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>

              {/* Side Buttons X1 / X2 */}
              <div className="mt-auto grid grid-cols-2 gap-1 px-1 pb-1.5">
                <div
                  style={{ backgroundColor: pressed.has("MouseX1") ? activeHex : undefined }}
                  className={`flex h-5 items-center justify-center rounded border font-mono text-[9px] font-bold ${
                    pressed.has("MouseX1") ? toskaActiveClass : keyBase
                  }`}
                >
                  X1
                </div>
                <div
                  style={{ backgroundColor: pressed.has("MouseX2") ? activeHex : undefined }}
                  className={`flex h-5 items-center justify-center rounded border font-mono text-[9px] font-bold ${
                    pressed.has("MouseX2") ? toskaActiveClass : keyBase
                  }`}
                >
                  X2
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function useLiveInputState(enabled: boolean) {
  const [pressed, setPressed] = useState<Set<string>>(() => new Set());
  const [wheelPulse, setWheelPulse] = useState<"up" | "down" | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number; dx?: number; dy?: number } | null>(null);
  const [cps, setCps] = useState(0);
  const [apm, setApm] = useState(0);
  const wheelTimerRef = useRef<number | null>(null);
  const actionTimesRef = useRef<number[]>([]);

  const handleEvent = useMemo(
    () => (ev: InputEventPayload) => {
      const eventKind = ev.event_type || ev.kind;
      if (eventKind === "key_down" || eventKind === "mouse_down") {
        const now = Date.now();
        actionTimesRef.current.push(now);
        setPressed((prev) => {
          if (prev.has(ev.code)) return prev;
          const next = new Set(prev);
          next.add(ev.code);
          return next;
        });
      } else if (eventKind === "key_up" || eventKind === "mouse_up") {
        setPressed((prev) => {
          if (!prev.has(ev.code)) return prev;
          const next = new Set(prev);
          next.delete(ev.code);
          return next;
        });
      } else if (eventKind === "mouse_wheel") {
        setWheelPulse((ev.delta ?? 0) >= 0 ? "up" : "down");
        if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
        wheelTimerRef.current = window.setTimeout(() => setWheelPulse(null), 180);
      } else if (eventKind === "mouse_move" && ev.x !== undefined && ev.y !== undefined) {
        setPointer({ x: ev.x, y: ev.y, dx: ev.dx, dy: ev.dy });
      }
    },
    [],
  );

  useEffect(() => {
    if (!enabled) {
      setPressed(new Set());
      setWheelPulse(null);
      setPointer(null);
    }
  }, [enabled]);

  /**
   * Anti-stuck: `key_up` never arrives while the OS hook cannot see us (game
   * focus change, UIPI, session lock, hook restart). Clearing on blur/visibility
   * change guarantees one hand state per side and never a paw frozen on a key.
   */
  useEffect(() => {
    if (typeof window === "undefined") return;
    const release = () => {
      setPressed(new Set());
      setWheelPulse(null);
      if (wheelTimerRef.current !== null) {
        window.clearTimeout(wheelTimerRef.current);
        wheelTimerRef.current = null;
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") release();
    };
    window.addEventListener("blur", release);
    window.addEventListener("focusout", release);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", release);
      window.removeEventListener("focusout", release);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useEffect(() => {
    if (!enabled) {
      setCps(0);
      setApm(0);
      actionTimesRef.current = [];
      return;
    }
    const id = window.setInterval(() => {
      const now = Date.now();
      const recentMinute = actionTimesRef.current.filter((t) => now - t <= 60_000);
      actionTimesRef.current = recentMinute;
      const recentSecond = recentMinute.filter((t) => now - t <= 1_000);
      setCps(recentSecond.length);
      setApm(recentMinute.length);
    }, 250);
    return () => window.clearInterval(id);
  }, [enabled]);

  useEffect(() => {
    return () => {
      if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
    };
  }, []);

  return { pressed, wheelPulse, pointer, cps, apm, handleEvent };
}
