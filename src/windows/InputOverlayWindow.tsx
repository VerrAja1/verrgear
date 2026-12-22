import { useEffect, useState } from "react";
import { InputOverlayCanvas, useLiveInputState } from "../components/InputOverlayCanvas";
import {
  invokeTauri,
  listenTauri,
  startWindowDragging,
  type InputEventPayload,
  type OverlayConfig,
  type OverlayStateEvent,
  type OverlayStatus,
} from "../lib/tauri";

const DEFAULT_CONFIG: OverlayConfig = {
  layout: "full",
  theme: "dark",
  showTrail: true,
};

export function InputOverlayWindow() {
  const [config, setConfig] = useState<OverlayConfig>(DEFAULT_CONFIG);
  // Matches `OverlayState::default()`: click-through is off until the window has
  // mounted and the user turns it on, so the drag handle is reachable on open.
  const [clickThrough, setClickThrough] = useState(false);
  const { pressed, wheelPulse, pointer, cps, apm, handleEvent } = useLiveInputState(true);

  useEffect(() => {
    const prevHtmlBg = document.documentElement.style.background;
    const prevBodyBg = document.body.style.background;
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    return () => {
      document.documentElement.style.background = prevHtmlBg;
      document.body.style.background = prevBodyBg;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void invokeTauri<OverlayConfig>("get_overlay_config")
      .then((cfg) => {
        if (!cancelled) setConfig(cfg);
      })
      .catch(() => undefined);
    void invokeTauri<OverlayStatus>("get_overlay_status")
      .then((st) => {
        if (!cancelled) setClickThrough(st.click_through);
      })
      .catch(() => undefined);

    const unlisteners: Array<() => void> = [];
    const register = (promise: Promise<() => void>) => {
      void promise.then((fn) => {
        if (cancelled) fn();
        else unlisteners.push(fn);
      });
    };

    register(listenTauri<InputEventPayload>("input-event", handleEvent));
    register(listenTauri<OverlayConfig>("overlay-config", (cfg) => setConfig(cfg)));
    register(
      listenTauri<OverlayStateEvent>("overlay-state", (st) =>
        setClickThrough(st.clickThrough),
      ),
    );

    return () => {
      cancelled = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [handleEvent]);

  return (
    <div className="flex h-full w-full flex-col justify-center bg-transparent p-2">
      {!clickThrough && (
        <div
          onMouseDown={() => void startWindowDragging()}
          className="mb-1 flex cursor-move items-center justify-between border border-accent/60 bg-ink/85 px-3 py-1 text-[11px] font-medium text-text backdrop-blur"
        >
          <span>Seret untuk memindahkan posisi Input Overlay</span>
          <span className="mono text-[10px] text-accent">UNLOCKED</span>
        </div>
      )}
      <InputOverlayCanvas
        config={config}
        pressed={pressed}
        wheelPulse={wheelPulse}
        pointer={pointer}
        cps={cps}
        apm={apm}
        transparent
      />
    </div>
  );
}
