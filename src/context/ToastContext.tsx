import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Icon } from "../components/Icon";
import { listenTauri, type QuickCleanResult } from "../lib/tauri";

export type ToastKind = "success" | "error" | "info";

export interface ToastItem {
  id: string;
  kind: ToastKind;
  title: string;
  message?: string;
}

interface ToastContextValue {
  push: (kind: ToastKind, title: string, message?: string) => void;
  success: (title: string, message?: string) => void;
  error: (title: string, message?: string) => void;
  info: (title: string, message?: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timers = useRef<Map<string, number>>(new Map());

  const dismiss = useCallback((id: string) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const push = useCallback(
    (kind: ToastKind, title: string, message?: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setItems((prev) => [...prev.slice(-4), { id, kind, title, message }]);
      const timer = window.setTimeout(() => {
        dismiss(id);
      }, 4500);
      timers.current.set(id, timer);
    },
    [dismiss],
  );

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listenTauri<QuickCleanResult>("quick-clean-result", (res) => {
      if (!active) return;
      push(
        res.ok ? "success" : "error",
        res.ok ? "Quick Clean selesai" : "Quick Clean gagal",
        res.message,
      );
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });

    return () => {
      active = false;
      unlisten?.();
      for (const timer of timers.current.values()) {
        window.clearTimeout(timer);
      }
      timers.current.clear();
    };
  }, [push]);

  const value = useMemo<ToastContextValue>(
    () => ({
      push,
      success: (title, message) => push("success", title, message),
      error: (title, message) => push("error", title, message),
      info: (title, message) => push("info", title, message),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed right-5 bottom-5 z-50 flex w-full max-w-sm flex-col gap-2"
      >
        {items.map((item) => {
          const border =
            item.kind === "success"
              ? "border-ok/50"
              : item.kind === "error"
                ? "border-danger/60"
                : "border-line-strong";
          const iconColor =
            item.kind === "success"
              ? "text-ok"
              : item.kind === "error"
                ? "text-danger"
                : "text-accent";
          const iconName =
            item.kind === "success" ? "check" : item.kind === "error" ? "alert" : "spark";

          return (
            <div
              key={item.id}
              className={`pointer-events-auto flex items-start gap-3 border bg-surface/95 p-3.5 shadow-xl backdrop-blur ${border}`}
            >
              <Icon name={iconName} size={16} className={`mt-0.5 shrink-0 ${iconColor}`} />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold text-text">{item.title}</p>
                {item.message && (
                  <p className="mt-0.5 text-xs leading-relaxed text-muted">{item.message}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                aria-label="Tutup notifikasi"
                className="btn-quiet -mr-1 -mt-1 flex h-6 w-6 items-center justify-center"
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast harus dipakai di dalam ToastProvider.");
  return ctx;
}
