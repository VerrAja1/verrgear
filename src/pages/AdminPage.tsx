import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { supabase } from "../lib/supabase";
import { humanizeError } from "../lib/errors";
import {
  durationLabel,
  formatDate,
  formatDateTime,
  keyStatus,
  type KeyStatus,
  type LicenseKey,
  type Profile,
} from "../lib/format";
import { Icon } from "../components/Icon";

type KeyRow = LicenseKey & { used_profile: { username: string } | null };
type Filter = "all" | KeyStatus;

const DURATION_OPTIONS: Array<{ label: string; value: number | null }> = [
  { label: "7 hari", value: 7 },
  { label: "30 hari", value: 30 },
  { label: "90 hari", value: 90 },
  { label: "365 hari", value: 365 },
  { label: "Lifetime", value: null },
];

const STATUS_STYLE: Record<KeyStatus, { label: string; className: string }> = {
  unused: { label: "Unused", className: "border-line-strong text-muted" },
  active: { label: "Active", className: "border-ok/40 text-ok" },
  expired: { label: "Expired", className: "border-premium/40 text-premium" },
  revoked: { label: "Revoked", className: "border-danger/40 text-danger" },
};

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "Semua" },
  { id: "unused", label: "Unused" },
  { id: "active", label: "Active" },
  { id: "expired", label: "Expired" },
  { id: "revoked", label: "Revoked" },
];

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function AdminPage({ profile }: { profile: Profile }) {
  if (profile.role !== "admin") {
    return (
      <div className="panel max-w-lg p-7">
        <div className="flex items-center gap-2 text-danger">
          <Icon name="lock" size={18} />
          <h2 className="text-sm font-semibold">Akses ditolak</h2>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-muted">
          Halaman ini hanya untuk akun dengan role admin. Permintaan data tetap ditolak oleh Row Level
          Security di server meskipun halaman dibuka paksa.
        </p>
      </div>
    );
  }
  return <AdminPanel />;
}

function AdminPanel() {
  const now = useNow(30_000);
  const { refreshProfile } = useAuth();

  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");

  const [duration, setDuration] = useState<number | null>(30);
  // Kept as text so the field can be cleared mid-edit; clamped on blur and validated on submit.
  const [countInput, setCountInput] = useState("10");
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [generated, setGenerated] = useState<LicenseKey[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedAll, setCopiedAll] = useState(false);

  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadKeys = useCallback(async () => {
    setLoadError(null);
    const { data, error } = await supabase
      .from("license_keys")
      .select("*, used_profile:profiles!license_keys_used_by_fkey(username)")
      .order("created_at", { ascending: false })
      .limit(500);

    if (error) {
      setLoadError(humanizeError(error));
    } else {
      setKeys((data ?? []) as unknown as KeyRow[]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  const counts = useMemo(() => {
    const result: Record<Filter, number> = { all: keys.length, unused: 0, active: 0, expired: 0, revoked: 0 };
    for (const key of keys) result[keyStatus(key, now)] += 1;
    return result;
  }, [keys, now]);

  const visibleKeys = useMemo(
    () => (filter === "all" ? keys : keys.filter((key) => keyStatus(key, now) === filter)),
    [keys, filter, now],
  );

  const parsedCount = Number.parseInt(countInput, 10);
  const countValid = Number.isInteger(parsedCount) && parsedCount >= 1 && parsedCount <= 100;

  async function handleGenerate() {
    if (generating) return;
    setGenError(null);
    setActionError(null);
    if (!countValid) {
      setGenError("Jumlah key harus angka 1 sampai 100.");
      return;
    }
    setGenerating(true);

    const { data, error } = await supabase.rpc("admin_generate_license_keys", {
      // Postgres accepts NULL here for a Lifetime key; the generated type only says `number`.
      p_duration_days: duration as number,
      p_count: parsedCount,
    });

    setGenerating(false);
    if (error) {
      setGenError(humanizeError(error));
      return;
    }

    const rows = (data ?? []) as LicenseKey[];
    setGenerated((previous) => [...rows, ...previous]);
    await loadKeys();
  }

  async function handleCopyAll() {
    const ok = await copyText(generated.map((key) => key.key_code).join("\n"));
    if (!ok) {
      setGenError("Gagal menyalin ke clipboard. Salin manual dari daftar.");
      return;
    }
    setCopiedAll(true);
    window.setTimeout(() => setCopiedAll(false), 1800);
  }

  async function handleCopyOne(key: LicenseKey) {
    const ok = await copyText(key.key_code);
    if (!ok) {
      setGenError("Gagal menyalin ke clipboard. Salin manual dari daftar.");
      return;
    }
    setCopiedId(key.id);
    window.setTimeout(() => setCopiedId((current) => (current === key.id ? null : current)), 1800);
  }

  async function handleRevoke(id: string) {
    if (revokingId) return;
    setRevokingId(id);
    setActionError(null);

    const { error } = await supabase.rpc("admin_revoke_license_key", { p_key_id: id });

    setRevokingId(null);
    if (error) {
      setActionError(humanizeError(error));
      return;
    }
    setConfirmId(null);
    // Revoking an active key downgrades its holder — possibly the caller — so pull a fresh profile.
    await Promise.all([loadKeys(), refreshProfile().catch(() => null)]);
  }

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-[28px] font-bold leading-tight tracking-[-0.04em]">Admin panel</h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
          Generate batch license key, pantau status pemakaian, dan cabut key yang bocor. Semua aksi
          diverifikasi ulang oleh RLS dan fungsi server sebagai role admin.
        </p>
      </div>

      <section className="panel p-6" aria-labelledby="generate-heading">
        <h3 id="generate-heading" className="text-sm font-semibold">
          Batch generate license key
        </h3>

        <div className="mt-5 grid gap-6 md:grid-cols-[1fr_auto]">
          <div>
            <span className="label" id="duration-label">
              Durasi
            </span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby="duration-label">
              {DURATION_OPTIONS.map((option) => {
                const active = duration === option.value;
                return (
                  <button
                    key={option.label}
                    type="button"
                    aria-pressed={active}
                    disabled={generating}
                    onClick={() => setDuration(option.value)}
                    className={`h-9 border px-3 text-[13px] font-medium transition-colors disabled:opacity-50 ${
                      active
                        ? "border-accent bg-accent/10 text-text"
                        : "border-line text-muted hover:border-line-strong hover:text-text"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[12px] text-dim">
              Key diformat VERR-&#123;durasi&#125;-&#123;random&#125; dan dibuat langsung di database.
            </p>
          </div>

          <div className="flex items-start gap-3">
            <div>
              <label htmlFor="gen-count" className="label">
                Jumlah
              </label>
              <input
                id="gen-count"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                maxLength={3}
                value={countInput}
                disabled={generating}
                aria-invalid={!countValid}
                aria-describedby="gen-count-hint"
                onChange={(e) => setCountInput(e.target.value.replace(/\D/g, "").slice(0, 3))}
                onBlur={() => {
                  const n = Number.parseInt(countInput, 10);
                  if (!Number.isFinite(n)) setCountInput("10");
                  else setCountInput(String(Math.min(100, Math.max(1, n))));
                }}
                className={`mono field h-10 w-24 text-[14px] ${countValid ? "" : "border-danger"}`}
              />
              <p
                id="gen-count-hint"
                className={`mt-1.5 text-[11px] ${countValid ? "text-dim" : "text-danger"}`}
              >
                {countValid ? "1–100 key" : "Harus 1–100"}
              </p>
            </div>
            <div className="pt-[22px]">
              <button
                type="button"
                className="btn btn-primary h-10"
                disabled={generating}
                onClick={() => void handleGenerate()}
              >
                <Icon name="spark" size={16} />
                {generating ? "Membuat…" : "Generate"}
              </button>
            </div>
          </div>
        </div>

        {genError && (
          <div
            role="alert"
            className="mt-5 flex gap-3 border border-danger/35 bg-danger/5 p-3.5 text-[13px] text-[#ff8a80]"
          >
            <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
            <span>{genError}</span>
          </div>
        )}

        {generated.length > 0 && (
          <div className="mt-6 border border-line bg-ink">
            <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
              <p className="text-[13px] font-medium text-text">
                Baru dibuat · <span className="mono">{generated.length}</span> key
              </p>
              <button
                type="button"
                className="btn btn-secondary h-8 px-2.5 text-[12px]"
                onClick={() => void handleCopyAll()}
              >
                <Icon name={copiedAll ? "check" : "copy"} size={14} />
                {copiedAll ? "Tersalin" : "Salin semua"}
              </button>
            </div>
            <ul className="max-h-64 divide-y divide-line/70 overflow-y-auto">
              {generated.map((key) => (
                <li key={key.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <span className="mono truncate text-[13px] text-text">{key.key_code}</span>
                  <span className="flex shrink-0 items-center gap-3">
                    <span className="text-[12px] text-muted">{durationLabel(key.duration_days)}</span>
                    <button
                      type="button"
                      aria-label={`Salin ${key.key_code}`}
                      onClick={() => void handleCopyOne(key)}
                      className="text-muted transition-colors hover:text-text"
                    >
                      <Icon name={copiedId === key.id ? "check" : "copy"} size={14} />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="keys-heading">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-6 py-4">
          <div>
            <h3 id="keys-heading" className="text-sm font-semibold">
              Daftar license key
            </h3>
            <p className="mono mt-1 text-[11px] text-dim">
              {counts.all} total · {counts.unused} unused · {counts.active} active · {counts.expired} expired ·{" "}
              {counts.revoked} revoked
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary h-8 px-2.5 text-[12px]"
            onClick={() => {
              setLoading(true);
              void loadKeys();
            }}
            disabled={loading}
          >
            <Icon name="refresh" size={14} />
            Muat ulang
          </button>
        </div>

        <div className="flex flex-wrap gap-1 border-b border-line px-6 py-3" role="tablist" aria-label="Filter status key">
          {FILTERS.map((item) => {
            const active = filter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(item.id)}
                className={`inline-flex h-8 items-center gap-1.5 px-2.5 text-[12px] font-medium transition-colors ${
                  active ? "bg-raised text-text" : "text-muted hover:text-text"
                }`}
              >
                {item.label}
                <span className="mono text-[10px] text-dim">{counts[item.id]}</span>
              </button>
            );
          })}
        </div>

        {actionError && (
          <div
            role="alert"
            className="mx-6 mt-4 flex gap-3 border border-danger/35 bg-danger/5 p-3.5 text-[13px] text-[#ff8a80]"
          >
            <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
            <span>{actionError}</span>
          </div>
        )}

        {loadError && (
          <div
            role="alert"
            className="mx-6 mt-4 flex gap-3 border border-danger/35 bg-danger/5 p-3.5 text-[13px] text-[#ff8a80]"
          >
            <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
            <span>{loadError}</span>
          </div>
        )}

        {loading ? (
          <div className="space-y-2 p-6" aria-label="Memuat daftar key">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="h-9 animate-pulse bg-raised" />
            ))}
          </div>
        ) : visibleKeys.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm text-muted">
              {keys.length === 0
                ? "Belum ada key di database. Buat batch pertamamu lewat form di atas."
                : "Tidak ada key dengan status ini."}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] border-collapse text-left">
              <thead>
                <tr className="border-b border-line text-[11px] text-dim">
                  <th className="whitespace-nowrap px-6 py-3 font-medium">Kode</th>
                  <th className="whitespace-nowrap px-3 py-3 font-medium">Status</th>
                  <th className="whitespace-nowrap px-3 py-3 font-medium">Durasi</th>
                  <th className="whitespace-nowrap px-3 py-3 font-medium">Pemakai</th>
                  <th className="whitespace-nowrap px-3 py-3 font-medium">HWID</th>
                  <th className="whitespace-nowrap px-3 py-3 font-medium">Aktif sampai</th>
                  <th className="whitespace-nowrap px-3 py-3 font-medium">Dibuat</th>
                  <th className="whitespace-nowrap px-6 py-3 text-right font-medium">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/70">
                {visibleKeys.map((key) => {
                  const status = keyStatus(key, now);
                  const style = STATUS_STYLE[status];
                  const isRevoked = status === "revoked";
                  const isConfirming = confirmId === key.id;
                  const isRevoking = revokingId === key.id;

                  return (
                    <tr key={key.id} className="text-[13px] transition-colors hover:bg-raised/40">
                      <td className="mono whitespace-nowrap px-6 py-3 text-[12px] text-text">{key.key_code}</td>
                      <td className="whitespace-nowrap px-3 py-3">
                        <span
                          className={`inline-flex items-center border px-2 py-0.5 text-[11px] font-medium ${style.className}`}
                        >
                          {style.label}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-muted">{durationLabel(key.duration_days)}</td>
                      <td className="whitespace-nowrap px-3 py-3 text-text">
                        {key.used_profile?.username ?? <span className="text-dim">—</span>}
                      </td>
                      <td className="mono whitespace-nowrap px-3 py-3 text-[11px] text-muted">
                        {key.hwid ?? <span className="font-sans text-dim">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-muted">
                        {key.is_used ? formatDateTime(key.expires_at) : <span className="text-dim">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-muted">{formatDate(key.created_at)}</td>
                      <td className="whitespace-nowrap px-6 py-3 text-right">
                        {isRevoked ? (
                          <span className="text-[12px] text-dim">Dicabut</span>
                        ) : isConfirming ? (
                          <span className="inline-flex items-center justify-end gap-2">
                            <button
                              type="button"
                              className="btn h-7 bg-danger px-2.5 text-[12px] text-white hover:bg-accent-soft"
                              disabled={isRevoking}
                              onClick={() => void handleRevoke(key.id)}
                            >
                              {isRevoking ? "Mencabut…" : "Yakin, cabut"}
                            </button>
                            <button
                              type="button"
                              className="btn btn-quiet h-7 px-2 text-[12px]"
                              disabled={isRevoking}
                              onClick={() => setConfirmId(null)}
                            >
                              Batal
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setActionError(null);
                              setConfirmId(key.id);
                            }}
                            className="inline-flex h-7 items-center gap-1.5 px-2 text-[12px] font-medium text-danger transition-colors hover:bg-danger/10"
                          >
                            <Icon name="ban" size={14} />
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
