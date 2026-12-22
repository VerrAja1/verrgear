import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "../lib/supabase";
import { listenTauri, type StudioTestAlert } from "../lib/tauri";

interface SnapshotConfig {
  overlay_theme: "dark" | "light";
  alert_duration: number;
  tts_enabled: boolean;
  tts_lang: string;
  tts_rate: number;
  sound_enabled: boolean;
  highlight_donors: boolean;
  spam_filter_enabled: boolean;
  show_queue: boolean;
  show_chat: boolean;
  show_donations: boolean;
}

interface SnapshotQueueItem {
  id: string;
  viewer_name: string;
  game_id_ign: string;
  tier: string;
  status: string;
}

interface SnapshotDonation {
  id: string;
  donor_name: string;
  amount: number;
  currency: string;
  message: string | null;
  is_played: boolean;
}

interface SnapshotMessage {
  id: string;
  username: string;
  content: string;
  is_donor: boolean;
}

interface SnapshotPayload {
  config: SnapshotConfig;
  queue: SnapshotQueueItem[];
  donations: SnapshotDonation[];
  messages: SnapshotMessage[];
}

const SPAM_REGEX = /(https?:\/\/|bit\.ly|discord\.gg|judi|slot|gacor|maxwin)/i;

function playChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.14, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {
    // ignore audio autoplay restrictions
  }
}

export function StudioOverlayWindow({ token: initialToken }: { token: string }) {
  const [token, setToken] = useState(
    () => initialToken || localStorage.getItem("verrgear_stream_token") || "",
  );
  const [snapshot, setSnapshot] = useState<SnapshotPayload | null>(null);
  const [activeAlert, setActiveAlert] = useState<StudioTestAlert | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seenDonations = useRef<Set<string>>(new Set());
  const alertTimer = useRef<number | null>(null);
  const configRef = useRef<SnapshotConfig | undefined>(undefined);
  configRef.current = snapshot?.config;

  useEffect(() => {
    if (initialToken) {
      setToken(initialToken);
      localStorage.setItem("verrgear_stream_token", initialToken);
      return;
    }
    const stored = localStorage.getItem("verrgear_stream_token");
    if (stored) {
      setToken(stored);
      return;
    }
    void supabase.rpc("get_or_create_stream_config").then(({ data }) => {
      const tok = (data as { stream_key_token?: string } | null)?.stream_key_token;
      if (tok) {
        setToken(tok);
        localStorage.setItem("verrgear_stream_token", tok);
      }
    });
  }, [initialToken]);

  useEffect(() => {
    return () => {
      if (alertTimer.current !== null) window.clearTimeout(alertTimer.current);
    };
  }, []);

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

  const triggerAlert = useCallback(
    (alert: StudioTestAlert, cfg?: SnapshotConfig) => {
      setActiveAlert(alert);
      if (cfg?.sound_enabled ?? true) playChime();
      if ((cfg?.tts_enabled ?? true) && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(
          `${alert.donorName} berdonasi ${alert.amount} ${alert.currency ?? "IDR"}. ${alert.message ?? ""}`,
        );
        utter.lang = cfg?.tts_lang ?? "id-ID";
        utter.rate = Number(cfg?.tts_rate ?? 1);
        window.speechSynthesis.speak(utter);
      }
      if (alertTimer.current !== null) window.clearTimeout(alertTimer.current);
      alertTimer.current = window.setTimeout(
        () => setActiveAlert(null),
        alert.durationMs ?? (cfg?.alert_duration ?? 6) * 1000,
      );
    },
    [],
  );

  const pollSnapshot = useCallback(async () => {
    if (!token) {
      setError("Token Studio Overlay tidak ditemukan.");
      return;
    }
    const { data, error: rpcErr } = await supabase.rpc("get_overlay_snapshot", {
      p_token: token,
    });
    if (rpcErr) {
      setError(rpcErr.message);
      return;
    }
    setError(null);
    const snap = data as unknown as SnapshotPayload;
    setSnapshot(snap);

    const pending = snap.donations.find(
      (d) => !d.is_played && !seenDonations.current.has(d.id),
    );
    if (pending) {
      seenDonations.current.add(pending.id);
      triggerAlert(
        {
          donorName: pending.donor_name,
          amount: pending.amount,
          currency: pending.currency,
          message: pending.message ?? undefined,
          durationMs: snap.config.alert_duration * 1000,
        },
        snap.config,
      );
      void supabase.rpc("mark_donation_played", {
        p_token: token,
        p_donation_id: pending.id,
      });
    }
  }, [token, triggerAlert]);

  // Serialize polls: a Realtime burst plus the fallback timer must never run two
  // snapshots at once, otherwise the same donation can alert twice.
  const pollBusy = useRef(false);
  const pollQueued = useRef(false);
  const runPoll = useCallback(async () => {
    if (pollBusy.current) {
      pollQueued.current = true;
      return;
    }
    pollBusy.current = true;
    try {
      await pollSnapshot();
    } finally {
      pollBusy.current = false;
      if (pollQueued.current) {
        pollQueued.current = false;
        void runPoll();
      }
    }
  }, [pollSnapshot]);

  const runPollRef = useRef(runPoll);
  runPollRef.current = runPoll;

  // Initial load + 15 s safety net. Realtime drives the normal path; the poll only
  // covers a dropped socket or a paused publication.
  useEffect(() => {
    void runPollRef.current();
    const id = window.setInterval(() => void runPollRef.current(), 15_000);
    return () => window.clearInterval(id);
  }, [token]);

  // Realtime: donations, queue and chat all publish for this user. Any change just
  // asks for a fresh snapshot, so the RPC stays the single source of truth.
  useEffect(() => {
    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let debounce: number | null = null;

    const schedule = () => {
      if (debounce !== null) window.clearTimeout(debounce);
      debounce = window.setTimeout(() => {
        debounce = null;
        void runPollRef.current();
      }, 250);
    };

    void supabase.auth.getUser().then(({ data }) => {
      if (cancelled) return;
      const uid = data.user?.id;
      // Without a session the RLS-scoped change feed is empty; the 15 s poll covers it.
      if (!uid) return;

      let builder = supabase.channel(`studio-overlay:${uid}`);
      for (const table of ["donations", "play_queue", "stream_chat"] as const) {
        builder = builder.on(
          "postgres_changes",
          { event: "*", schema: "public", table, filter: `user_id=eq.${uid}` },
          schedule,
        );
      }

      const subscribed = builder.subscribe();
      if (cancelled) {
        void supabase.removeChannel(subscribed);
        return;
      }
      channel = subscribed;
    });

    return () => {
      cancelled = true;
      if (debounce !== null) window.clearTimeout(debounce);
      if (channel) void supabase.removeChannel(channel);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    const register = (promise: Promise<() => void>) => {
      void promise.then((fn) => {
        if (cancelled) fn();
        else unlisteners.push(fn);
      });
    };

    register(
      listenTauri<StudioTestAlert>("studio-test-alert", (alert) => {
        triggerAlert(alert, configRef.current);
      }),
    );
    register(
      listenTauri<string>("studio-token-updated", (nextToken) => {
        if (nextToken) setToken(nextToken);
      }),
    );

    return () => {
      cancelled = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [triggerAlert]);

  const cfg = snapshot?.config;
  const isLight = cfg?.overlay_theme === "light";
  const cardCls = isLight
    ? "border-[#cfd6e0] bg-white/90 text-[#111419]"
    : "border-[#2a303a] bg-[#08090b]/88 text-[#f2f4f7]";

  const visibleMessages = (snapshot?.messages ?? [])
    .filter((m) => !(cfg?.spam_filter_enabled && SPAM_REGEX.test(m.content)))
    .slice(-10);

  return (
    <div className="flex h-full w-full flex-col gap-3 bg-transparent p-3 select-none">
      {error && (
        <div className="border border-danger/60 bg-ink/90 p-3 text-xs text-danger">
          {error}
        </div>
      )}

      {activeAlert && (cfg?.show_donations ?? true) && (
        <div className="animate-rise border border-accent bg-ink/95 p-4 text-text shadow-2xl">
          <p className="mono text-[10px] font-bold uppercase tracking-widest text-accent">
            Donasi Masuk
          </p>
          <p className="mt-1 text-lg font-extrabold tracking-tight">
            {activeAlert.donorName}{" "}
            <span className="text-premium">
              · {activeAlert.currency ?? "IDR"}{" "}
              {Number(activeAlert.amount).toLocaleString("id-ID")}
            </span>
          </p>
          {activeAlert.message && (
            <p className="mt-1 text-xs text-muted">{activeAlert.message}</p>
          )}
        </div>
      )}

      {(cfg?.show_queue ?? true) && snapshot && snapshot.queue.length > 0 && (
        <div className={`border p-3 backdrop-blur ${cardCls}`}>
          <p className="mono mb-2 text-[10px] font-bold uppercase tracking-widest text-accent">
            Antrean Mabar ({snapshot.queue.length})
          </p>
          <div className="space-y-1">
            {snapshot.queue.slice(0, 6).map((q, i) => (
              <div key={q.id} className="flex items-center justify-between text-xs">
                <span className="truncate font-semibold">
                  {i + 1}. {q.viewer_name}
                  {q.game_id_ign ? ` (${q.game_id_ign})` : ""}
                </span>
                <span className="mono text-[10px] uppercase text-premium">
                  {q.status === "playing" ? "MAIN" : q.tier === "priority" ? "VIP" : "WAIT"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {(cfg?.show_chat ?? true) && visibleMessages.length > 0 && (
        <div className={`mt-auto border p-3 backdrop-blur ${cardCls}`}>
          <p className="mono mb-2 text-[10px] font-bold uppercase tracking-widest text-muted">
            Live Chat
          </p>
          <div className="space-y-1 text-xs">
            {visibleMessages.map((m) => (
              <div key={m.id} className="leading-snug">
                <span
                  className={`font-bold ${
                    cfg?.highlight_donors && m.is_donor ? "text-premium" : "text-accent"
                  }`}
                >
                  {m.username}
                  {cfg?.highlight_donors && m.is_donor ? " ★" : ""}:
                </span>{" "}
                <span>{m.content}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
