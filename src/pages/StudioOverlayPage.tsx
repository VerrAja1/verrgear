import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "../components/Icon";
import { useToast } from "../context/ToastContext";
import {
  DEFAULT_ALERT_CONFIG,
  DEFAULT_QUEUE_TIERS,
  generateDonationAlertHtml,
  type AlertAnimation,
  type AlertCardConfig,
  type AlertPlatform,
  type CustomQueueTier,
} from "../lib/alertHtmlGenerator";
import type { Database, Json } from "../lib/database.types";
import { humanizeError } from "../lib/errors";
import { type Profile } from "../lib/format";
import { supabase } from "../lib/supabase";
import { fetchStreamConfig, isTauriRuntime } from "../lib/tauri";

type StreamConfig = Database["public"]["Tables"]["stream_configs"]["Row"];
type QueueRow = Database["public"]["Tables"]["play_queue"]["Row"];

const ALERT_STORAGE_KEY = "verrgear.studio.alertConfig";
const TIERS_STORAGE_KEY = "verrgear.studio.queueTiers";

function parseAlertConfig(raw: Json | undefined): AlertCardConfig {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    return {
      backgroundUrl: typeof obj.backgroundUrl === "string" ? obj.backgroundUrl : "",
      badgeBgColor: typeof obj.badgeBgColor === "string" ? obj.badgeBgColor : DEFAULT_ALERT_CONFIG.badgeBgColor,
      badgeTextColor: typeof obj.badgeTextColor === "string" ? obj.badgeTextColor : DEFAULT_ALERT_CONFIG.badgeTextColor,
      donorColor: typeof obj.donorColor === "string" ? obj.donorColor : DEFAULT_ALERT_CONFIG.donorColor,
      connectorText: typeof obj.connectorText === "string" ? obj.connectorText : DEFAULT_ALERT_CONFIG.connectorText,
      messageColor: typeof obj.messageColor === "string" ? obj.messageColor : DEFAULT_ALERT_CONFIG.messageColor,
      durationSec: typeof obj.durationSec === "number" ? obj.durationSec : DEFAULT_ALERT_CONFIG.durationSec,
      animation: obj.animation === "slide-up" ? "slide-up" : "pop-zoom",
    };
  }
  try {
    const local = localStorage.getItem(ALERT_STORAGE_KEY);
    if (local) return { ...DEFAULT_ALERT_CONFIG, ...(JSON.parse(local) as Partial<AlertCardConfig>) };
  } catch {
    // ignore
  }
  return DEFAULT_ALERT_CONFIG;
}

function parseQueueTiers(raw: Json | undefined): CustomQueueTier[] {
  if (Array.isArray(raw)) {
    const valid = (raw as unknown[])
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item)))
      .map((item, idx) => ({
        id: typeof item.id === "string" && item.id ? item.id : `tier-${idx + 1}`,
        name: typeof item.name === "string" && item.name ? item.name : `Tier ${idx + 1}`,
        min_amount: typeof item.min_amount === "number" ? item.min_amount : Number(item.min_amount) || 0,
        priority_order: typeof item.priority_order === "number" ? item.priority_order : Number(item.priority_order) || 1,
        color: typeof item.color === "string" && item.color ? item.color : "#38bdf8",
      }));
    if (valid.length > 0) return valid;
  }
  try {
    const local = localStorage.getItem(TIERS_STORAGE_KEY);
    if (local) {
      const parsed = JSON.parse(local) as CustomQueueTier[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore
  }
  return DEFAULT_QUEUE_TIERS;
}

function formatIdr(amount: number): string {
  return `IDR${Math.round(amount).toLocaleString("en-US")}`;
}

function extractIgn(message: string | null): string {
  if (!message) return "";
  const match = message.match(/(?:ign|id|nick|nickname)\s*[:=]\s*([a-zA-Z0-9_.-]{2,32})/i);
  if (match?.[1]) return match[1];
  return message.trim().slice(0, 40);
}

export function StudioOverlayPage({ profile }: { profile: Profile }) {
  const toast = useToast();

  const [activeTab, setActiveTab] = useState<"alert" | "queue">("alert");
  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<StreamConfig | null>(null);
  const [saving, setSaving] = useState(false);
  /**
   * Why the token is missing, in words the user can act on. `null` means "no
   * problem"; an empty string means "still resolving, but bounded".
   */
  const [configError, setConfigError] = useState<string | null>(null);
  /** Where the currently displayed config came from, shown next to the token. */
  const [configSource, setConfigSource] = useState<
    "network" | "cache" | "stale-cache" | "fallback" | null
  >(null);

  // Module 1.1: Alert Generator
  const [alertCfg, setAlertCfg] = useState<AlertCardConfig>(DEFAULT_ALERT_CONFIG);
  const [platform, setPlatform] = useState<AlertPlatform>("sociabuzz");
  const [simDonor, setSimDonor] = useState("SultanGaming");
  const [simAmount, setSimAmount] = useState("10000");
  const [simMessage, setSimMessage] = useState("Gaskeun mabar bang, semangat live-nya!");
  const [previewAnimKey, setPreviewAnimKey] = useState(0);
  const [uploadingBg, setUploadingBg] = useState(false);

  // Module 1.2: Queue & Custom Tiers
  const [tiers, setTiers] = useState<CustomQueueTier[]>(DEFAULT_QUEUE_TIERS);
  const [editingTierId, setEditingTierId] = useState<string | null>(null);
  const [tierName, setTierName] = useState("");
  const [tierMinAmount, setTierMinAmount] = useState("10000");
  const [tierPriority, setTierPriority] = useState("1");
  const [tierColor, setTierColor] = useState("#38bdf8");

  const [queue, setQueue] = useState<QueueRow[]>([]);
  const [viewerName, setViewerName] = useState("");
  const [gameIgn, setGameIgn] = useState("");
  const [selectedTierId, setSelectedTierId] = useState<string>("");

  const [simWebhookDonor, setSimWebhookDonor] = useState("ViewerSultan");
  const [simWebhookAmount, setSimWebhookAmount] = useState("25000");
  const [simWebhookMsg, setSimWebhookMsg] = useState("IGN: ProPlayer99");
  const [simulatingWebhook, setSimulatingWebhook] = useState(false);
  const [showWebhookGuide, setShowWebhookGuide] = useState(false);

  const applyConfig = useCallback((cfg: StreamConfig | null) => {
    setConfig(cfg);
    if (!cfg) return;
    const parsedAlert = parseAlertConfig(cfg.alert_config);
    const parsedTiers = parseQueueTiers(cfg.queue_tiers);
    setAlertCfg(parsedAlert);
    setTiers(parsedTiers);
    setSelectedTierId(parsedTiers[0]?.id ?? "");
    localStorage.setItem(ALERT_STORAGE_KEY, JSON.stringify(parsedAlert));
    localStorage.setItem(TIERS_STORAGE_KEY, JSON.stringify(parsedTiers));
  }, []);

  /**
   * Load the stream config, preferring the Rust command.
   *
   * `fetch_stream_config` has a hard 7 s timeout and an on-disk cache, so this
   * can never leave the UI on "Menunggu token…" forever. If the desktop command
   * is unavailable (browser preview) or fails, the Supabase JS client is tried
   * once as a fallback, and any failure ends in an explicit error state.
   */
  const loadStreamConfig = useCallback(async () => {
    setConfigError(null);

    // Never block the token load on Auth: if `getSession()` is stuck mid refresh
    // this page would sit on "loading" with no token and no error. A timed-out
    // read means "no token known yet", which the Rust command reports as a real
    // HTTP/auth error the user can act on.
    const accessToken = await Promise.race([
      supabase.auth
        .getSession()
        .then(({ data }) => data.session?.access_token ?? "")
        .catch(() => ""),
      new Promise<string>((resolve) => setTimeout(() => resolve(""), 4000)),
    ]);

    if (isTauriRuntime()) {
      try {
        const result = await fetchStreamConfig(accessToken);
        applyConfig(result.config as unknown as StreamConfig);
        setConfigSource(
          result.source === "network"
            ? "network"
            : result.source === "cache"
              ? "cache"
              : "stale-cache",
        );
        if (result.warning) {
          setConfigError(result.warning);
          toast.error("Token Studio Overlay", result.warning);
        }
        return;
      } catch (err) {
        // Fall through to the direct client, but keep the reason so the final
        // error message can name the HTTP status instead of being generic.
        const detail = humanizeError(err);
        setConfigError(detail);
        console.warn("[studio-overlay] fetch_stream_config gagal:", detail);
      }
    }

    // Fallback: talk to Supabase directly from the page.
    try {
      if (!accessToken) {
        throw new Error(
          "Sesi Supabase kosong. Login ulang lewat halaman Akun, lalu muat ulang Studio Overlay.",
        );
      }
      const { data: cfg, error: cfgErr } = await supabase.rpc("get_or_create_stream_config");
      if (cfgErr) throw cfgErr;
      applyConfig(cfg);
      setConfigSource("fallback");
      setConfigError(null);
    } catch (err) {
      const detail = humanizeError(err);
      setConfigError(detail);
      toast.error("Gagal memuat Stream Config", detail);
    }
  }, [applyConfig, toast]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      await loadStreamConfig();

      const { data: qData, error: qErr } = await supabase
        .from("play_queue")
        .select("*")
        .eq("user_id", profile.id)
        .neq("status", "done")
        .order("priority_order", { ascending: false })
        .order("created_at", { ascending: true })
        .limit(80);
      if (qErr) throw qErr;
      setQueue(qData ?? []);
    } catch (err) {
      toast.error("Gagal memuat antrean", humanizeError(err));
    } finally {
      setLoading(false);
    }
  }, [loadStreamConfig, profile.id, toast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Realtime subscription for play_queue
  useEffect(() => {
    const channel = supabase
      .channel(`studio-queue:${profile.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "play_queue",
          filter: `user_id=eq.${profile.id}`,
        },
        () => {
          void supabase
            .from("play_queue")
            .select("*")
            .eq("user_id", profile.id)
            .neq("status", "done")
            .order("priority_order", { ascending: false })
            .order("created_at", { ascending: true })
            .limit(80)
            .then(({ data }) => {
              if (data) setQueue(data);
            });
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [profile.id]);

  const generatedHtml = useMemo(
    () => generateDonationAlertHtml(alertCfg, platform),
    [alertCfg, platform],
  );

  const webhookUrl = useMemo(() => {
    const base = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/+$/, "") ?? "";
    const token = config?.stream_key_token ?? "";
    return token && base ? `${base}/functions/v1/donation-webhook?token=${token}` : "";
  }, [config?.stream_key_token]);

  const sortedTiers = useMemo(
    () => [...tiers].sort((a, b) => b.priority_order - a.priority_order || b.min_amount - a.min_amount),
    [tiers],
  );

  async function saveAlertConfig(nextCfg: AlertCardConfig) {
    setAlertCfg(nextCfg);
    localStorage.setItem(ALERT_STORAGE_KEY, JSON.stringify(nextCfg));
    setSaving(true);
    try {
      const { error } = await supabase
        .from("stream_configs")
        .update({ alert_config: nextCfg as unknown as Json })
        .eq("user_id", profile.id);
      if (error) throw error;
      toast.success("Desain Alert tersimpan");
    } catch (err) {
      toast.error("Gagal menyimpan ke cloud (tersimpan lokal)", humanizeError(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleUploadBackground(file: File | null) {
    if (!file) return;
    if (!/\.(png|jpe?g|gif|webp)$/i.test(file.name)) {
      toast.error("Format tidak didukung", "Gunakan file .png, .jpg, .gif, atau .webp.");
      return;
    }
    setUploadingBg(true);
    try {
      const ext = file.name.split(".").pop()?.toLowerCase() ?? "png";
      const path = `${profile.id}/alert-bg-${Date.now()}.${ext}`;
      const { error: uploadErr } = await supabase.storage
        .from("overlay-assets")
        .upload(path, file, { upsert: true, contentType: file.type || undefined });

      if (!uploadErr) {
        const { data } = supabase.storage.from("overlay-assets").getPublicUrl(path);
        const next = { ...alertCfg, backgroundUrl: data.publicUrl };
        await saveAlertConfig(next);
        toast.success("Background berhasil diunggah ke Supabase Storage");
        return;
      }

      // Fallback to DataURL if bucket doesn't exist yet
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(new Error("Gagal membaca file"));
        reader.readAsDataURL(file);
      });
      const next = { ...alertCfg, backgroundUrl: dataUrl };
      await saveAlertConfig(next);
      toast.info("Menggunakan preview lokal", "Bucket 'overlay-assets' belum tersedia, file disematkan sebagai Data URL.");
    } catch (err) {
      toast.error("Gagal mengunggah background", humanizeError(err));
    } finally {
      setUploadingBg(false);
    }
  }

  async function handleCopyHtml() {
    try {
      await navigator.clipboard.writeText(generatedHtml);
      toast.success("Kode HTML + CSS disalin!", `Siap ditempel ke Custom Alert ${platform === "sociabuzz" ? "SociaBuzz" : "Saweria"}.`);
    } catch {
      toast.error("Gagal menyalin ke clipboard");
    }
  }

  function handleDownloadHtml() {
    const blob = new Blob([generatedHtml], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `verrgear-alert-${platform}.html`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function persistTiers(nextTiers: CustomQueueTier[]) {
    setTiers(nextTiers);
    localStorage.setItem(TIERS_STORAGE_KEY, JSON.stringify(nextTiers));
    if (!selectedTierId || !nextTiers.some((t) => t.id === selectedTierId)) {
      setSelectedTierId(nextTiers[0]?.id ?? "");
    }
    try {
      const { error } = await supabase
        .from("stream_configs")
        .update({ queue_tiers: nextTiers as unknown as Json })
        .eq("user_id", profile.id);
      if (error) throw error;
    } catch (err) {
      toast.error("Gagal menyinkronkan tier ke database", humanizeError(err));
    }
  }

  async function handleSaveTier(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = tierName.trim();
    if (!cleanName) {
      toast.error("Nama tier wajib diisi");
      return;
    }
    const minAmt = Math.max(0, Number(tierMinAmount) || 0);
    const prio = Math.max(0, Math.round(Number(tierPriority) || 0));

    if (editingTierId) {
      const next = tiers.map((t) =>
        t.id === editingTierId
          ? { ...t, name: cleanName, min_amount: minAmt, priority_order: prio, color: tierColor }
          : t,
      );
      await persistTiers(next);
      toast.success("Custom Tier diperbarui");
    } else {
      const next: CustomQueueTier[] = [
        ...tiers,
        {
          id: `tier-${Date.now()}`,
          name: cleanName,
          min_amount: minAmt,
          priority_order: prio,
          color: tierColor,
        },
      ];
      await persistTiers(next);
      toast.success("Custom Tier ditambahkan");
    }

    setEditingTierId(null);
    setTierName("");
    setTierMinAmount("10000");
    setTierPriority("1");
    setTierColor("#38bdf8");
  }

  function startEditTier(t: CustomQueueTier) {
    setEditingTierId(t.id);
    setTierName(t.name);
    setTierMinAmount(String(t.min_amount));
    setTierPriority(String(t.priority_order));
    setTierColor(t.color);
  }

  async function handleDeleteTier(id: string) {
    if (tiers.length <= 1) {
      toast.error("Minimal harus ada 1 tier antrian");
      return;
    }
    await persistTiers(tiers.filter((t) => t.id !== id));
    toast.info("Tier dihapus");
  }

  async function handleCopyWebhook() {
    if (!webhookUrl) return;
    try {
      await navigator.clipboard.writeText(webhookUrl);
      toast.success("Webhook URL disalin");
    } catch {
      toast.error("Gagal menyalin Webhook URL");
    }
  }

  async function handleRotateToken() {
    try {
      const { data, error } = await supabase.rpc("rotate_stream_token");
      if (error) throw error;
      setConfig(data);
      setConfigError(null);
      setConfigSource("network");
      toast.success("Token Webhook dirotasi", "Perbarui URL webhook di dashboard SociaBuzz/Saweria Anda.");
      // Refresh the Rust cache so the next launch does not resurrect the old token.
      if (isTauriRuntime()) {
        const { data: sessionData } = await supabase.auth.getSession();
        await fetchStreamConfig(sessionData.session?.access_token ?? "", true).catch(() => {
          // Cache refresh is best-effort; the token above is already applied.
        });
      }
    } catch (err) {
      const detail = humanizeError(err);
      setConfigError(detail);
      toast.error("Gagal merotasi token", detail);
    }
  }

  async function handleAddManualQueue(e: React.FormEvent) {
    e.preventDefault();
    const name = viewerName.trim();
    if (!name) return;
    const chosenTier = tiers.find((t) => t.id === selectedTierId) ?? sortedTiers[0];
    try {
      const { data, error } = await supabase
        .from("play_queue")
        .insert({
          user_id: profile.id,
          viewer_name: name.slice(0, 60),
          game_id_ign: gameIgn.trim().slice(0, 60),
          tier: (chosenTier?.priority_order ?? 1) > 1 ? "priority" : "regular",
          tier_name: chosenTier?.name ?? "Reguler",
          tier_color: chosenTier?.color ?? "#38bdf8",
          priority_order: chosenTier?.priority_order ?? 1,
          donation_amount: chosenTier?.min_amount ?? 0,
          status: "waiting",
        })
        .select("*")
        .single();
      if (error) throw error;
      if (data) setQueue((prev) => [...prev, data].sort((a, b) => b.priority_order - a.priority_order));
      setViewerName("");
      setGameIgn("");
      toast.success("Viewer ditambahkan ke antrian");
    } catch (err) {
      toast.error("Gagal menambah antrian", humanizeError(err));
    }
  }

  async function handleQueueStatus(id: string, status: "playing" | "done") {
    try {
      const { error } = await supabase
        .from("play_queue")
        .update({ status })
        .eq("id", id)
        .eq("user_id", profile.id);
      if (error) throw error;
      if (status === "done") {
        setQueue((prev) => prev.filter((q) => q.id !== id));
      } else {
        setQueue((prev) => prev.map((q) => (q.id === id ? { ...q, status } : q)));
      }
    } catch (err) {
      toast.error("Gagal memperbarui antrian", humanizeError(err));
    }
  }

  async function handleDeleteQueue(id: string) {
    try {
      const { error } = await supabase
        .from("play_queue")
        .delete()
        .eq("id", id)
        .eq("user_id", profile.id);
      if (error) throw error;
      setQueue((prev) => prev.filter((q) => q.id !== id));
    } catch (err) {
      toast.error("Gagal menghapus antrian", humanizeError(err));
    }
  }

  async function handleSimulateWebhook() {
    if (simulatingWebhook) return;
    setSimulatingWebhook(true);
    const amount = Math.max(0, Number(simWebhookAmount) || 0);
    const donor = simWebhookDonor.trim() || "ViewerSultan";
    const msg = simWebhookMsg.trim();

    try {
      if (webhookUrl) {
        const res = await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            donor_name: donor,
            amount,
            message: msg,
            platform: "sociabuzz",
          }),
        });
        if (res.ok) {
          const json = (await res.json()) as { queued?: boolean; matched_tier?: string | null };
          if (json.queued) {
            toast.success("Simulasi Webhook berhasil", `${donor} masuk ke tier ${json.matched_tier ?? "Custom"}.`);
          } else {
            toast.info("Donasi dicatat (tidak masuk antrian)", "Nominal di bawah minimum tier terendah.");
          }
          await loadAll();
          return;
        }
      }

      // Fallback simulation directly via Supabase client if Edge Function is not deployed yet
      const matched = [...tiers]
        .sort((a, b) => b.min_amount - a.min_amount)
        .find((t) => amount >= t.min_amount);

      await supabase.from("donations").insert({
        user_id: profile.id,
        donor_name: donor.slice(0, 80),
        amount,
        currency: "IDR",
        message: msg || null,
        platform: "sociabuzz",
        is_played: false,
      });

      if (!matched) {
        toast.info("Simulasi lokal: Donasi dicatat", "Nominal di bawah min_amount tier terendah, tidak masuk antrian.");
        return;
      }

      const { data: insertedQ, error: qErr } = await supabase
        .from("play_queue")
        .insert({
          user_id: profile.id,
          viewer_name: donor.slice(0, 60),
          game_id_ign: extractIgn(msg),
          tier: matched.priority_order > 1 ? "priority" : "regular",
          tier_name: matched.name,
          tier_color: matched.color,
          priority_order: matched.priority_order,
          donation_amount: amount,
          status: "waiting",
        })
        .select("*")
        .single();
      if (qErr) throw qErr;
      if (insertedQ) {
        setQueue((prev) =>
          [...prev, insertedQ].sort(
            (a, b) => b.priority_order - a.priority_order || a.created_at.localeCompare(b.created_at),
          ),
        );
      }
      toast.success("Simulasi Webhook masuk!", `${donor} otomatis masuk ke tier "${matched.name}".`);
    } catch (err) {
      toast.error("Simulasi Webhook gagal", humanizeError(err));
    } finally {
      setSimulatingWebhook(false);
    }
  }

  if (loading) {
    return (
      <div className="panel p-6 text-xs text-muted">
        Memuat Studio Overlay...
      </div>
    );
  }

  const previewAmountNum = Number(simAmount) || 10000;

  return (
    <div className="space-y-5">
      {/* Header + Sub-Navigation */}
      <section className="panel flex flex-wrap items-center justify-between gap-4 p-5">
        <div>
          <h2 className="text-base font-bold text-text">Studio Overlay</h2>
          <p className="text-xs text-muted">
            Generator HTML Custom Alert (SociaBuzz &amp; Saweria) &amp; Antrian Mabar Webhook Otomatis — 100% Bebas Watermark.
          </p>
        </div>

        <div className="flex items-center gap-2 rounded-lg border border-line bg-ink p-1">
          <button
            type="button"
            onClick={() => setActiveTab("alert")}
            className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === "alert"
                ? "bg-accent text-ink"
                : "text-muted hover:text-text"
            }`}
          >
            1. Custom Alert HTML Generator
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("queue")}
            className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === "queue"
                ? "bg-accent text-ink"
                : "text-muted hover:text-text"
            }`}
          >
            2. Antrian Mabar &amp; Webhook ({queue.length})
          </button>
        </div>
      </section>

      {/* MODULE 1.1: Custom Donation Alert HTML/CSS Generator */}
      {activeTab === "alert" && (
        <div className="grid gap-5 lg:grid-cols-[400px_1fr]">
          {/* Controls */}
          <section className="panel space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-text">Kustomisasi Kartu Alert</h3>
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveAlertConfig(alertCfg)}
                className="btn btn-primary h-8 px-3 text-xs"
              >
                {saving ? "Menyimpan..." : "Simpan Desain"}
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-muted">
                Background Image / GIF Full-Bleed
              </label>
              <div className="flex gap-2">
                <input
                  type="url"
                  value={alertCfg.backgroundUrl}
                  onChange={(e) => setAlertCfg({ ...alertCfg, backgroundUrl: e.target.value })}
                  placeholder="https://... atau upload file"
                  className="input h-9 flex-1 text-xs"
                />
                <label className="btn btn-secondary h-9 cursor-pointer px-3 text-xs">
                  {uploadingBg ? "..." : "Upload"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    className="hidden"
                    onChange={(e) => void handleUploadBackground(e.target.files?.[0] ?? null)}
                  />
                </label>
              </div>
              {alertCfg.backgroundUrl && (
                <button
                  type="button"
                  onClick={() => setAlertCfg({ ...alertCfg, backgroundUrl: "" })}
                  className="text-[11px] text-muted underline hover:text-text"
                >
                  Hapus background
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] font-medium text-muted">Bg Pill Nominal</label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="color"
                    value={alertCfg.badgeBgColor}
                    onChange={(e) => setAlertCfg({ ...alertCfg, badgeBgColor: e.target.value })}
                    className="h-8 w-10 cursor-pointer rounded border border-line bg-ink"
                  />
                  <span className="mono text-xs text-muted">{alertCfg.badgeBgColor}</span>
                </div>
              </div>
              <div>
                <label className="text-[11px] font-medium text-muted">Teks Pill Nominal</label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="color"
                    value={alertCfg.badgeTextColor}
                    onChange={(e) => setAlertCfg({ ...alertCfg, badgeTextColor: e.target.value })}
                    className="h-8 w-10 cursor-pointer rounded border border-line bg-ink"
                  />
                  <span className="mono text-xs text-muted">{alertCfg.badgeTextColor}</span>
                </div>
              </div>
              <div>
                <label className="text-[11px] font-medium text-muted">Warna Nama Donatur</label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="color"
                    value={alertCfg.donorColor}
                    onChange={(e) => setAlertCfg({ ...alertCfg, donorColor: e.target.value })}
                    className="h-8 w-10 cursor-pointer rounded border border-line bg-ink"
                  />
                  <span className="mono text-xs text-muted">{alertCfg.donorColor}</span>
                </div>
              </div>
              <div>
                <label className="text-[11px] font-medium text-muted">Warna Pesan Donasi</label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="color"
                    value={alertCfg.messageColor}
                    onChange={(e) => setAlertCfg({ ...alertCfg, messageColor: e.target.value })}
                    className="h-8 w-10 cursor-pointer rounded border border-line bg-ink"
                  />
                  <span className="mono text-xs text-muted">{alertCfg.messageColor}</span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-[11px] font-medium text-muted">Teks Penghubung</label>
                <input
                  type="text"
                  value={alertCfg.connectorText}
                  onChange={(e) => setAlertCfg({ ...alertCfg, connectorText: e.target.value })}
                  className="input mt-1 h-9 w-full text-xs"
                />
              </div>
              <div>
                <label className="text-[11px] font-medium text-muted">Durasi (dtk)</label>
                <input
                  type="number"
                  min={2}
                  max={30}
                  value={alertCfg.durationSec}
                  onChange={(e) =>
                    setAlertCfg({ ...alertCfg, durationSec: Math.max(2, Number(e.target.value) || 6) })
                  }
                  className="input mt-1 h-9 w-full text-xs"
                />
              </div>
              <div>
                <label className="text-[11px] font-medium text-muted">Animasi</label>
                <select
                  value={alertCfg.animation}
                  onChange={(e) =>
                    setAlertCfg({ ...alertCfg, animation: e.target.value as AlertAnimation })
                  }
                  className="input mt-1 h-9 w-full text-xs"
                >
                  <option value="pop-zoom">Pop Zoom</option>
                  <option value="slide-up">Slide Up</option>
                </select>
              </div>
            </div>

            <div className="border-t border-line pt-3">
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">
                Simulasi Data Preview
              </p>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={simDonor}
                  onChange={(e) => setSimDonor(e.target.value)}
                  placeholder="Nama Donatur"
                  className="input h-8 text-xs"
                />
                <input
                  type="number"
                  value={simAmount}
                  onChange={(e) => setSimAmount(e.target.value)}
                  placeholder="Nominal"
                  className="input h-8 text-xs"
                />
              </div>
              <input
                type="text"
                value={simMessage}
                onChange={(e) => setSimMessage(e.target.value)}
                placeholder="Pesan donasi..."
                className="input mt-2 h-8 w-full text-xs"
              />
            </div>
          </section>

          {/* Live Preview & Output Code */}
          <div className="space-y-5">
            <section className="panel p-5">
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-text">Live Preview Kartu Alert</h3>
                  <p className="text-[11px] text-muted">Wide Banner Card (max-width 600px × 260px)</p>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewAnimKey((k) => k + 1)}
                  className="btn btn-secondary h-8 px-3 text-xs"
                >
                  <Icon name="play" size={13} />
                  Putar Animasi
                </button>
              </div>

              <div className="flex min-h-[290px] items-center justify-center rounded-xl border border-line bg-[#06070c] p-4">
                <div
                  key={previewAnimKey}
                  className="relative w-full max-w-[600px] overflow-hidden"
                  style={{
                    height: "260px",
                    borderRadius: "20px",
                    boxShadow: "0 20px 40px rgba(0,0,0,0.6)",
                    backgroundColor: "#0a0c18",
                    animation:
                      alertCfg.animation === "slide-up"
                        ? "vgSlideUpPreview 0.45s cubic-bezier(0.22, 1, 0.36, 1)"
                        : "vgPopZoomPreview 0.45s cubic-bezier(0.22, 1, 0.36, 1)",
                  }}
                >
                  {alertCfg.backgroundUrl ? (
                    <img
                      src={alertCfg.backgroundUrl}
                      alt="Alert background preview"
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  ) : (
                    <div
                      className="absolute inset-0"
                      style={{
                        background: "radial-gradient(circle at 50% 30%, #1e293b 0%, #0a0c18 100%)",
                      }}
                    />
                  )}
                  <div
                    className="absolute inset-0"
                    style={{
                      background:
                        "linear-gradient(to top, rgba(10,12,24,0.92) 0%, rgba(10,12,24,0.4) 45%, transparent 100%)",
                    }}
                  />
                  <div className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 px-6 py-5 text-center">
                    <div className="flex flex-wrap items-center justify-center gap-2 text-[18px] leading-snug">
                      <span
                        className="inline-flex items-center rounded-full px-4 py-1 text-[15px] font-extrabold shadow-md"
                        style={{
                          backgroundColor: alertCfg.badgeBgColor,
                          color: alertCfg.badgeTextColor,
                        }}
                      >
                        {formatIdr(previewAmountNum)}
                      </span>
                      <span className="font-semibold text-white">
                        {alertCfg.connectorText || "dari"}
                      </span>
                      <span
                        className="font-extrabold drop-shadow"
                        style={{ color: alertCfg.donorColor }}
                      >
                        {simDonor || "SultanGaming"}
                      </span>
                    </div>
                    <p
                      className="max-w-[92%] text-[16px] font-semibold leading-snug drop-shadow"
                      style={{ color: alertCfg.messageColor }}
                    >
                      {simMessage || "Semangat live-nya bang!"}
                    </p>
                  </div>
                </div>
              </div>
              <style>{`
                @keyframes vgPopZoomPreview {
                  0% { opacity: 0; transform: scale(0.78); }
                  65% { opacity: 1; transform: scale(1.04); }
                  100% { opacity: 1; transform: scale(1); }
                }
                @keyframes vgSlideUpPreview {
                  0% { opacity: 0; transform: translateY(36px) scale(0.97); }
                  70% { opacity: 1; transform: translateY(-4px) scale(1.01); }
                  100% { opacity: 1; transform: translateY(0) scale(1); }
                }
              `}</style>
            </section>

            {/* Output HTML + CSS */}
            <section className="panel space-y-3 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-text">Kode HTML + CSS Siap Copy-Paste</h3>
                  <div className="flex rounded-md border border-line bg-ink p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setPlatform("sociabuzz")}
                      className={`rounded px-2.5 py-1 font-medium ${
                        platform === "sociabuzz" ? "bg-accent text-ink" : "text-muted hover:text-text"
                      }`}
                    >
                      SociaBuzz
                    </button>
                    <button
                      type="button"
                      onClick={() => setPlatform("saweria")}
                      className={`rounded px-2.5 py-1 font-medium ${
                        platform === "saweria" ? "bg-accent text-ink" : "text-muted hover:text-text"
                      }`}
                    >
                      Saweria
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyHtml()}
                    className="btn btn-primary h-8 px-3 text-xs"
                  >
                    <Icon name="copy" size={13} />
                    Copy Kode HTML
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadHtml}
                    className="btn btn-secondary h-8 px-3 text-xs"
                  >
                    Download .html
                  </button>
                </div>
              </div>

              <textarea
                readOnly
                value={generatedHtml}
                rows={10}
                className="mono w-full rounded-lg border border-line bg-ink p-3 text-[11px] leading-relaxed text-zinc-300 focus:outline-none"
              />
            </section>
          </div>
        </div>
      )}

      {/* MODULE 1.2: Antrian Mabar Otomatis + Custom Tier + Webhook */}
      {activeTab === "queue" && (
        <div className="space-y-5">
          {/* Webhook URL Banner */}
          <section className="panel space-y-3 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-text">Webhook Otomatis SociaBuzz &amp; Saweria</h3>
                <p className="text-xs text-muted">
                  Tempelkan URL di bawah ini ke menu Webhook di dashboard SociaBuzz Tribe atau Saweria Anda.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowWebhookGuide((v) => !v)}
                  className="btn btn-secondary h-8 px-3 text-xs"
                >
                  {showWebhookGuide ? "Tutup Panduan" : "Panduan Setup"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleRotateToken()}
                  className="btn btn-secondary h-8 px-3 text-xs"
                >
                  Rotate Token
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                readOnly
                value={
                  webhookUrl ||
                  (loading
                    ? "Memuat token… (maks. 7 detik)"
                    : configError
                      ? "Token belum tersedia — lihat pesan error di bawah"
                      : "Token belum tersedia — tekan Rotate Token")
                }
                className="input mono h-9 flex-1 text-xs"
              />
              <button
                type="button"
                disabled={!webhookUrl}
                onClick={() => void handleCopyWebhook()}
                className="btn btn-primary h-9 px-4 text-xs"
              >
                <Icon name="copy" size={13} />
                Copy Webhook URL
              </button>
            </div>

            {/* Explicit state instead of an endless "Menunggu token…": either we
                know where the value came from, or we print why not. A warning is
                not the same as a failure — when the token is on screen, say what
                is degraded; only call it a failure when there is no token. */}
            {configError && webhookUrl && (
              <p className="text-[11px] leading-relaxed text-premium">
                <span className="font-semibold">Peringatan:</span> {configError}
              </p>
            )}
            {configError && !webhookUrl && (
              <p className="text-xs leading-relaxed text-danger">
                <span className="font-semibold">Token gagal dimuat:</span> {configError}
              </p>
            )}
            {!configError && webhookUrl && configSource && (
              <p className="text-[11px] text-dim">
                {configSource === "network"
                  ? "Token tersinkron dari Supabase."
                  : configSource === "cache"
                    ? "Token dari cache lokal (fresh)."
                    : configSource === "stale-cache"
                      ? "Token dari cache lokal (mungkin sudah lama)."
                      : "Token dari jalur cadangan Supabase JS."}
              </p>
            )}
            {!configError && !webhookUrl && !loading && (
              <p className="text-xs leading-relaxed text-premium">
                <span className="font-semibold">Token kosong di database.</span> Tekan{" "}
                <strong className="text-text">Rotate Token</strong> untuk membuat token baru, atau
                login ulang lewat halaman Akun bila sesi Supabase sudah kedaluwarsa.
              </p>
            )}

            {showWebhookGuide && (
              <div className="rounded-lg border border-line bg-ink p-3.5 text-xs text-muted space-y-1.5">
                <p className="font-semibold text-text">Cara Menghubungkan:</p>
                <p>1. Salin Webhook URL di atas.</p>
                <p>2. Di <strong className="text-text">SociaBuzz Tribe</strong>: buka Settings → Webhook → paste URL → aktifkan event Donation.</p>
                <p>3. Di <strong className="text-text">Saweria</strong>: buka Integrasi → Webhook → aktifkan dan paste URL di atas.</p>
                <p>4. Penonton yang menuliskan <span className="mono text-text">IGN: NamaGame</span> di pesan donasi akan otomatis diekstrak ke antrian sesuai Custom Tier.</p>
              </div>
            )}
          </section>

          <div className="grid gap-5 lg:grid-cols-[380px_1fr]">
            {/* Custom Tier Builder */}
            <section className="panel space-y-4 p-5">
              <div>
                <h3 className="text-sm font-bold text-text">Custom Tier Builder</h3>
                <p className="text-[11px] text-muted">
                  Prioritas lebih besar otomatis naik ke posisi paling atas antrian.
                </p>
              </div>

              <form onSubmit={(e) => void handleSaveTier(e)} className="space-y-3 rounded-lg border border-line bg-ink p-3.5">
                <div>
                  <label className="text-[11px] font-medium text-muted">Nama Tier</label>
                  <input
                    type="text"
                    value={tierName}
                    onChange={(e) => setTierName(e.target.value)}
                    placeholder="Contoh: VIP Fast-Track"
                    className="input mt-1 h-8 w-full text-xs"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[11px] font-medium text-muted">Min Donate (Rp)</label>
                    <input
                      type="number"
                      min={0}
                      value={tierMinAmount}
                      onChange={(e) => setTierMinAmount(e.target.value)}
                      className="input mt-1 h-8 w-full text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-medium text-muted">Prioritas (Angka)</label>
                    <input
                      type="number"
                      min={0}
                      value={tierPriority}
                      onChange={(e) => setTierPriority(e.target.value)}
                      className="input mt-1 h-8 w-full text-xs"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={tierColor}
                      onChange={(e) => setTierColor(e.target.value)}
                      className="h-8 w-10 cursor-pointer rounded border border-line bg-raised"
                    />
                    <span className="mono text-xs text-muted">{tierColor}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {editingTierId && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingTierId(null);
                          setTierName("");
                        }}
                        className="btn btn-secondary h-8 px-2.5 text-xs"
                      >
                        Batal
                      </button>
                    )}
                    <button type="submit" className="btn btn-primary h-8 px-3 text-xs">
                      {editingTierId ? "Update Tier" : "+ Tambah Tier"}
                    </button>
                  </div>
                </div>
              </form>

              <div className="space-y-2">
                {sortedTiers.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center justify-between rounded-lg border border-line bg-ink px-3 py-2.5"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span
                          className="inline-block rounded-full px-2.5 py-0.5 text-[11px] font-bold text-black"
                          style={{ backgroundColor: t.color }}
                        >
                          {t.name}
                        </span>
                        <span className="mono text-[11px] text-muted">Prio {t.priority_order}</span>
                      </div>
                      <p className="text-[11px] text-muted">
                        Min. Rp {t.min_amount.toLocaleString("id-ID")}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => startEditTier(t)}
                        className="rounded border border-line px-2 py-1 text-[11px] text-muted hover:text-text"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteTier(t.id)}
                        className="rounded border border-line px-2 py-1 text-[11px] text-red-400 hover:bg-red-500/10"
                      >
                        Hapus
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Real-Time Play Queue & Simulation */}
            <section className="panel space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-text">Daftar Antrian Mabar Real-Time</h3>
                  <p className="text-[11px] text-muted">
                    Diurutkan otomatis berdasarkan Prioritas Tier tertinggi, lalu waktu masuk.
                  </p>
                </div>
              </div>

              {/* Simulasi Webhook Masuk */}
              <div className="rounded-lg border border-line bg-ink p-3.5">
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Simulasi Webhook Masuk
                </p>
                <div className="grid gap-2 sm:grid-cols-[1fr_110px_1fr_auto]">
                  <input
                    type="text"
                    value={simWebhookDonor}
                    onChange={(e) => setSimWebhookDonor(e.target.value)}
                    placeholder="Nama Donatur"
                    className="input h-8 text-xs"
                  />
                  <input
                    type="number"
                    value={simWebhookAmount}
                    onChange={(e) => setSimWebhookAmount(e.target.value)}
                    placeholder="Nominal"
                    className="input h-8 text-xs"
                  />
                  <input
                    type="text"
                    value={simWebhookMsg}
                    onChange={(e) => setSimWebhookMsg(e.target.value)}
                    placeholder="Pesan / IGN"
                    className="input h-8 text-xs"
                  />
                  <button
                    type="button"
                    disabled={simulatingWebhook}
                    onClick={() => void handleSimulateWebhook()}
                    className="btn btn-secondary h-8 px-3 text-xs"
                  >
                    {simulatingWebhook ? "..." : "Simulasi Webhook"}
                  </button>
                </div>
              </div>

              {/* Tambah Manual */}
              <form
                onSubmit={(e) => void handleAddManualQueue(e)}
                className="grid gap-2 rounded-lg border border-line bg-ink p-3.5 sm:grid-cols-[1fr_1fr_150px_auto]"
              >
                <input
                  type="text"
                  value={viewerName}
                  onChange={(e) => setViewerName(e.target.value)}
                  placeholder="Nama Viewer"
                  className="input h-8 text-xs"
                />
                <input
                  type="text"
                  value={gameIgn}
                  onChange={(e) => setGameIgn(e.target.value)}
                  placeholder="Game ID / IGN"
                  className="input h-8 text-xs"
                />
                <select
                  value={selectedTierId}
                  onChange={(e) => setSelectedTierId(e.target.value)}
                  className="input h-8 text-xs"
                >
                  {sortedTiers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} (P{t.priority_order})
                    </option>
                  ))}
                </select>
                <button type="submit" className="btn btn-primary h-8 px-3 text-xs">
                  + Tambah Manual
                </button>
              </form>

              {/* Queue Items */}
              <div className="space-y-2">
                {queue.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-line py-10 text-center text-xs text-muted">
                    Belum ada antrian mabar aktif. Gunakan Tambah Manual atau Simulasi Webhook Masuk.
                  </div>
                ) : (
                  queue.map((item, index) => (
                    <div
                      key={item.id}
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 ${
                        item.status === "playing"
                          ? "border-accent/60 bg-accent/5"
                          : "border-line bg-ink"
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <span className="mono text-xs font-bold text-muted">#{index + 1}</span>
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-text">{item.viewer_name}</span>
                            <span
                              className="rounded-full px-2.5 py-0.5 text-[11px] font-bold text-black"
                              style={{ backgroundColor: item.tier_color || "#38bdf8" }}
                            >
                              {item.tier_name || item.tier}
                            </span>
                            {item.donation_amount > 0 && (
                              <span className="mono text-[11px] text-emerald-400">
                                Rp {Number(item.donation_amount).toLocaleString("id-ID")}
                              </span>
                            )}
                            {item.status === "playing" && (
                              <span className="rounded bg-accent/20 px-2 py-0.5 text-[10px] font-bold uppercase text-accent">
                                Sedang Main
                              </span>
                            )}
                          </div>
                          {item.game_id_ign && (
                            <p className="mono mt-0.5 text-xs text-muted">IGN: {item.game_id_ign}</p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {item.status !== "playing" && (
                          <button
                            type="button"
                            onClick={() => void handleQueueStatus(item.id, "playing")}
                            className="btn btn-primary h-7 px-2.5 text-[11px]"
                          >
                            Mulai Main
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleQueueStatus(item.id, "done")}
                          className="btn btn-secondary h-7 px-2.5 text-[11px]"
                        >
                          Selesai
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteQueue(item.id)}
                          className="rounded border border-line px-2.5 py-1 text-[11px] text-red-400 hover:bg-red-500/10"
                        >
                          Hapus
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
