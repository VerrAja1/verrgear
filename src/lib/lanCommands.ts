import { useEffect, useRef } from "react";
import { supabase } from "./supabase";
import {
  invokeTauri,
  isTauriRuntime,
  listenTauri,
  type LanCommandEvent,
  type MicMuteStatus,
  type QuickCleanResult,
} from "./tauri";

/**
 * Every command the Rust LAN server forwards (`ws_server.rs` → `lan-command`).
 * Keep this in sync with the `supported` match in `ws_server.rs`.
 */
export const LAN_COMMAND_NAMES = [
  "TOGGLE_MUTE_MIC",
  "PLAY_SOUNDBOARD",
  "QUEUE_NEXT",
  "QUEUE_KICK",
  "TRIGGER_HOTKEY",
  "QUICK_OPTIMIZE",
] as const;

export type LanCommandName = (typeof LAN_COMMAND_NAMES)[number];

export interface LanCommandEventPayload {
  command: string;
  payload?: unknown;
  peer: string;
}

type Notify = (kind: "success" | "error" | "info", title: string, body?: string) => void;

interface LanCommandOptions {
  /** Profile id used to scope queue mutations. `null` while logged out. */
  userId: string | null;
  notify: Notify;
}

type HotkeyAction =
  | "toggle_overlay"
  | "toggle_clickthrough"
  | "quick_clean"
  | "open_studio_overlay"
  | "close_studio_overlay";

const HOTKEY_ACTIONS: Record<string, HotkeyAction> = {
  toggle_overlay: "toggle_overlay",
  "toggle-overlay": "toggle_overlay",
  toggle_input_overlay: "toggle_overlay",
  toggle_clickthrough: "toggle_clickthrough",
  "toggle-clickthrough": "toggle_clickthrough",
  toggle_overlay_clickthrough: "toggle_clickthrough",
  quick_clean: "quick_clean",
  "quick-clean": "quick_clean",
  quickclean: "quick_clean",
  open_studio_overlay: "open_studio_overlay",
  "open-studio-overlay": "open_studio_overlay",
  close_studio_overlay: "close_studio_overlay",
  "close-studio-overlay": "close_studio_overlay",
};

/** Pull a string field out of an unknown payload without trusting its shape. */
function readString(payload: unknown, ...keys: string[]): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const obj = payload as Record<string, unknown>;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function readNumber(payload: unknown, ...keys: string[]): number | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const obj = payload as Record<string, unknown>;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return null;
}

/**
 * Only `http(s)` URLs and same-origin absolute paths are playable. A `file:` or
 * `javascript:` URL from the LAN peer must never reach an <audio> element.
 */
export function isPlayableSoundUrl(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;
  if (value.startsWith("/")) {
    // Protocol-relative ("//evil.test") is not a same-origin path.
    return !value.startsWith("//") && !value.includes("\\");
  }
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Register the six LAN stream-deck commands.
 *
 * Queue mutations write straight to Supabase; `StudioOverlayPage` already has a
 * `play_queue` Realtime subscription, so the UI updates itself without this hook
 * needing to know anything about component state.
 */
export function useLanCommands({ userId, notify }: LanCommandOptions) {
  const notifyRef = useRef(notify);
  const userIdRef = useRef(userId);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    notifyRef.current = notify;
  }, [notify]);

  useEffect(() => {
    userIdRef.current = userId;
  }, [userId]);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let cancelled = false;
    let unlisten: (() => void) | undefined;

    const queueNext = async (): Promise<void> => {
      const uid = userIdRef.current;
      if (!uid) {
        notifyRef.current("error", "Queue Next gagal", "Belum ada akun yang login di PC.");
        return;
      }
      const { data, error } = await supabase
        .from("play_queue")
        .select("id, viewer_name")
        .eq("user_id", uid)
        .neq("status", "done")
        .order("priority_order", { ascending: false })
        .order("created_at", { ascending: true })
        .limit(1);

      if (error) {
        notifyRef.current("error", "Queue Next gagal", error.message);
        return;
      }
      const next = data?.[0];
      if (!next) {
        notifyRef.current("info", "Antrian kosong", "Tidak ada viewer yang menunggu.");
        return;
      }
      const { error: updateError } = await supabase
        .from("play_queue")
        .update({ status: "done" })
        .eq("id", next.id)
        .eq("user_id", uid);
      if (updateError) {
        notifyRef.current("error", "Queue Next gagal", updateError.message);
        return;
      }
      notifyRef.current("success", "Antrian maju", `${next.viewer_name} ditandai selesai.`);
    };

    const queueKick = async (payload: unknown): Promise<void> => {
      const uid = userIdRef.current;
      if (!uid) {
        notifyRef.current("error", "Queue Kick gagal", "Belum ada akun yang login di PC.");
        return;
      }

      const id = readString(payload, "id", "queueId", "queue_id");
      if (id) {
        const { error } = await supabase
          .from("play_queue")
          .delete()
          .eq("id", id)
          .eq("user_id", uid);
        if (error) {
          notifyRef.current("error", "Queue Kick gagal", error.message);
          return;
        }
        notifyRef.current("success", "Antrian dihapus", `Entry ${id.slice(0, 8)}… dikeluarkan.`);
        return;
      }

      const viewer = readString(payload, "viewer", "viewerName", "viewer_name", "name");
      const index = readNumber(payload, "index", "position");

      const { data, error } = await supabase
        .from("play_queue")
        .select("id, viewer_name")
        .eq("user_id", uid)
        .neq("status", "done")
        .order("priority_order", { ascending: false })
        .order("created_at", { ascending: true })
        .limit(80);
      if (error) {
        notifyRef.current("error", "Queue Kick gagal", error.message);
        return;
      }
      const rows = data ?? [];

      let target: { id: string; viewer_name: string } | undefined;
      if (viewer) {
        const needle = viewer.toLowerCase();
        target = rows.find((r) => r.viewer_name.toLowerCase() === needle)
          ?? rows.find((r) => r.viewer_name.toLowerCase().includes(needle));
      } else if (index !== null) {
        target = rows[index - 1];
      }

      if (!target) {
        notifyRef.current(
          "error",
          "Queue Kick gagal",
          "Kirim payload { id } atau { viewer } atau { index } dari stream deck.",
        );
        return;
      }

      const { error: deleteError } = await supabase
        .from("play_queue")
        .delete()
        .eq("id", target.id)
        .eq("user_id", uid);
      if (deleteError) {
        notifyRef.current("error", "Queue Kick gagal", deleteError.message);
        return;
      }
      notifyRef.current("success", "Antrian dihapus", `${target.viewer_name} dikeluarkan.`);
    };

    const playSoundboard = (payload: unknown): void => {
      const url = readString(payload, "url", "soundUrl", "sound_url", "src");
      if (!url || !isPlayableSoundUrl(url)) {
        notifyRef.current(
          "error",
          "Soundboard ditolak",
          "Payload butuh field `url` berupa http(s) atau path /… (bukan file: / javascript:).",
        );
        return;
      }
      try {
        audioRef.current?.pause();
        const audio = new Audio(url);
        audio.volume = Math.min(1, Math.max(0, readNumber(payload, "volume") ?? 0.85));
        audioRef.current = audio;
        void audio.play().catch((err: unknown) => {
          notifyRef.current(
            "error",
            "Soundboard gagal diputar",
            err instanceof Error ? err.message : "Browser menolak pemutaran audio.",
          );
        });
        notifyRef.current("info", "Soundboard diputar", url.split("/").pop() ?? url);
      } catch (err) {
        notifyRef.current(
          "error",
          "Soundboard gagal",
          err instanceof Error ? err.message : "URL tidak valid.",
        );
      }
    };

    const triggerHotkey = async (payload: unknown): Promise<void> => {
      const raw = readString(payload, "action", "hotkey", "name");
      if (!raw) {
        notifyRef.current(
          "error",
          "TRIGGER_HOTKEY tanpa aksi",
          "Kirim payload { action: \"toggle_overlay\" | \"toggle_clickthrough\" | \"quick_clean\" | \"open_studio_overlay\" | \"close_studio_overlay\" }.",
        );
        return;
      }
      const action = HOTKEY_ACTIONS[raw.toLowerCase()];
      if (!action) {
        notifyRef.current("error", "Aksi tidak dikenal", `Tidak ada aksi bernama "${raw}".`);
        return;
      }

      try {
        switch (action) {
          case "toggle_overlay":
            await invokeTauri("toggle_input_overlay_window");
            notifyRef.current("success", "Input overlay di-toggle");
            break;
          case "toggle_clickthrough":
            await invokeTauri("toggle_overlay_clickthrough_mode");
            notifyRef.current("success", "Click-through di-toggle");
            break;
          case "quick_clean":
            await invokeTauri("quick_clean");
            notifyRef.current("success", "Quick Clean dijalankan");
            break;
          case "open_studio_overlay":
            await invokeTauri("open_studio_overlay_window");
            notifyRef.current("success", "Studio overlay dibuka");
            break;
          case "close_studio_overlay":
            await invokeTauri("close_studio_overlay_window");
            notifyRef.current("success", "Studio overlay ditutup");
            break;
        }
      } catch (err) {
        notifyRef.current(
          "error",
          "Aksi gagal dijalankan",
          err instanceof Error ? err.message : String(err),
        );
      }
    };

    const quickOptimize = async (): Promise<void> => {
      try {
        const result = await invokeTauri<QuickCleanResult>("quick_clean");
        if (result.ok) {
          notifyRef.current(
            "success",
            "Quick Optimize selesai",
            `${result.deleted_files} file dibersihkan · ${result.freed_mb.toFixed(1)} MB disk · ${result.ram_freed_mb.toFixed(0)} MB RAM`,
          );
        } else {
          notifyRef.current("error", "Quick Optimize gagal", result.message);
        }
      } catch (err) {
        notifyRef.current(
          "error",
          "Quick Optimize gagal",
          err instanceof Error ? err.message : String(err),
        );
      }
    };

    const toggleMic = async (): Promise<void> => {
      try {
        const status = await invokeTauri<MicMuteStatus>("toggle_mic_mute");
        notifyRef.current(
          "success",
          status.muted ? "Mikrofon di-mute" : "Mikrofon aktif",
          status.device,
        );
      } catch (err) {
        notifyRef.current(
          "error",
          "Gagal mengubah mute mikrofon",
          err instanceof Error ? err.message : String(err),
        );
      }
    };

    const handle = (event: LanCommandEvent | LanCommandEventPayload) => {
      const command = String(event.command ?? "").toUpperCase();
      const payload = event.payload;
      const peer = "peer" in event ? String(event.peer ?? "?") : "?";

      switch (command as LanCommandName) {
        case "TOGGLE_MUTE_MIC":
          void toggleMic();
          break;
        case "PLAY_SOUNDBOARD":
          playSoundboard(payload);
          break;
        case "QUEUE_NEXT":
          void queueNext();
          break;
        case "QUEUE_KICK":
          void queueKick(payload);
          break;
        case "TRIGGER_HOTKEY":
          void triggerHotkey(payload);
          break;
        case "QUICK_OPTIMIZE":
          void quickOptimize();
          break;
        default:
          notifyRef.current("error", "Perintah LAN tidak dikenal", `${command} dari ${peer}`);
      }
    };

    void listenTauri<LanCommandEvent | LanCommandEventPayload>("lan-command", handle).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });

    return () => {
      cancelled = true;
      unlisten?.();
      audioRef.current?.pause();
      audioRef.current = null;
    };
  }, []);
}