import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import { getDeviceId, isHardwareHwid } from "../lib/device";
import { humanizeError } from "../lib/errors";
import { formatDateTime, type Profile } from "../lib/format";
import { Icon } from "../components/Icon";

type RedeemResult = {
  success: boolean;
  tier: string;
  is_lifetime: boolean;
  premium_until: string | null;
  duration_days: number | null;
};

export function RedeemPage({
  profile,
  onRedeemed,
  onBack,
}: {
  profile: Profile;
  onRedeemed: () => Promise<void>;
  onBack: () => void;
}) {
  const [hwid, setHwid] = useState<string>("");
  const [hwidReady, setHwidReady] = useState(false);
  const [code, setCode] = useState("");
  const [lockDevice, setLockDevice] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RedeemResult | null>(null);

  // The HWID comes from Rust (`get_hwid`), so it is resolved asynchronously.
  useEffect(() => {
    let cancelled = false;
    getDeviceId()
      .then((value) => {
        if (cancelled) return;
        setHwid(value);
        setHwidReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setHwid("UNAVAILABLE");
        setHwidReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    const trimmed = code.trim();
    if (!trimmed) {
      setError("Masukkan kode license key terlebih dahulu.");
      return;
    }

    if (lockDevice && !isHardwareHwid(hwid)) {
      setError(
        "HWID perangkat belum terbaca, jadi key tidak bisa dikunci ke perangkat ini. " +
          "Jalankan lewat aplikasi desktop VERR GEAR, atau matikan opsi kunci perangkat.",
      );
      return;
    }

    setBusy(true);
    setError(null);
    setResult(null);

    const { data, error: rpcError } = await supabase.rpc("redeem_license_key", {
      p_key_code: trimmed,
      p_hwid: lockDevice ? hwid : undefined,
    });

    if (rpcError) {
      setError(humanizeError(rpcError));
      setBusy(false);
      return;
    }

    setResult(data as unknown as RedeemResult);
    setCode("");
    try {
      await onRedeemed();
    } catch {
      // Profile refresh errors are surfaced by the app shell; the redeem itself succeeded.
    }
    setBusy(false);
  }

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-8">
        <h2 className="text-[28px] font-bold leading-tight tracking-[-0.04em]">Redeem license key</h2>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
          Satu key berlaku untuk satu akun. Key langsung mengubah tier akunmu menjadi Premium dan
          memperpanjang masa aktif — tanpa menghapus data.
        </p>
      </div>

      {result ? (
        <div className="panel border-ok/40 p-7">
          <div className="flex items-center gap-2 text-ok">
            <Icon name="check" size={18} />
            <span className="text-sm font-semibold">Lisensi aktif</span>
          </div>
          <p className="mt-4 text-[34px] font-extrabold leading-none tracking-[-0.045em]">
            Premium {result.is_lifetime ? "Lifetime" : `${result.duration_days} hari`}
          </p>
          <p className="mt-3 text-sm text-muted">
            {result.is_lifetime
              ? "Berlaku permanen tanpa tanggal kedaluwarsa."
              : `Masa aktif sampai ${formatDateTime(result.premium_until)}.`}
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <button type="button" className="btn btn-primary" onClick={onBack}>
              Kembali ke dasbor
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setResult(null)}
            >
              Redeem key lain
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="panel p-7" noValidate>
          <label htmlFor="license-code" className="label">
            Kode license key
          </label>
          <input
            id="license-code"
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="VERR-30D-XXXX-XXXX-XXXX-XXXX"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={64}
            className="mono field h-12 text-[15px] tracking-[0.04em]"
            aria-describedby="license-code-hint"
            disabled={busy}
          />
          <p id="license-code-hint" className="mt-2 text-[12px] text-dim">
            Format: VERR-&#123;durasi&#125;-&#123;random&#125;, misalnya VERR-30D-A1B2-C3D4-E5F6-7890.
          </p>

          <div className="mt-6 border-t border-line pt-5">
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={lockDevice}
                onChange={(e) => setLockDevice(e.target.checked)}
                disabled={busy || !hwidReady || !isHardwareHwid(hwid)}
                className="mt-0.5 h-4 w-4 accent-[#ff4d3d]"
              />
              <span>
                <span className="block text-[13px] font-medium text-text">Kunci ke perangkat ini</span>
                <span className="mt-0.5 block text-[12px] leading-relaxed text-muted">
                  {!hwidReady
                    ? "Membaca HWID perangkat…"
                    : isHardwareHwid(hwid)
                      ? "Key hanya bisa dipakai di perangkat ini (MachineGuid + CPU + disk, di-hash)."
                      : "HWID hardware tidak tersedia di browser — buka lewat aplikasi desktop untuk mengunci key."}
                </span>
              </span>
            </label>
            <p className="mono mt-3 ml-7 truncate text-[11px] text-dim" title={hwid}>
              HWID {hwidReady ? hwid : "…"}
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-6 flex gap-3 border border-danger/35 bg-danger/5 p-4 text-[13px] leading-relaxed text-[#ff8a80]"
            >
              <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button type="submit" className="btn btn-primary mt-7 w-full" disabled={busy}>
            <Icon name="key" size={16} />
            {busy ? "Memvalidasi key…" : "Aktifkan lisensi"}
          </button>
        </form>
      )}

      <div className="mt-6 grid gap-px border border-line bg-line sm:grid-cols-3">
        <div className="bg-ink px-4 py-4">
          <p className="text-[12px] font-medium text-muted">Status akun sekarang</p>
          <p className="mono mt-1.5 text-[13px] text-text">
            {profile.tier === "premium" ? "Premium" : "Free"}
            {profile.tier === "premium" && profile.premium_until
              ? ` · s/d ${formatDateTime(profile.premium_until)}`
              : profile.tier === "premium"
                ? " · Lifetime"
                : ""}
          </p>
        </div>
        <div className="bg-ink px-4 py-4">
          <p className="text-[12px] font-medium text-muted">Durasi key</p>
          <p className="mono mt-1.5 text-[13px] text-text">7 / 30 / 90 / 365 hari</p>
          <p className="mono text-[13px] text-text">Lifetime</p>
        </div>
        <div className="bg-ink px-4 py-4">
          <p className="text-[12px] font-medium text-muted">Validasi</p>
          <p className="mt-1.5 text-[13px] text-text">Server-side, atomik, row-locked</p>
          <p className="text-[12px] text-dim">Key terpakai / dicabut ditolak</p>
        </div>
      </div>
    </div>
  );
}
