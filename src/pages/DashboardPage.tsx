import { useEffect, useMemo, useState } from "react";
import { Icon } from "../components/Icon";
import type { Page } from "../lib/nav";
import {
  formatDate,
  formatDateTime,
  isLifetime,
  isPremiumActive,
  remainingLabel,
  type Profile,
} from "../lib/format";

const FREE_FEATURES = [
  "Cleaner temp & junk + Clear RAM standby",
  "Windows Game Mode, Startup App Manager, Flush DNS",
  "Gaming tweaks reversible: power plan, mouse accel, Game DVR, visual FX + Restore",
  "Input Overlay Standar: cluster keyboard + mouse, layout WASD",
  "Stream Health Checker & auto-detect emulator",
  "FPS unlocker 1 profil emulator + backup .bak + ClientAppSettings.json",
  "Global shortcut tray & LAN stream deck (6 perintah)",
];

const PREMIUM_FEATURES = [
  "Karakter Input Overlay: Bongo Cat (Mver, klasik, desk), Umeru + Leobog — reaktif ke tombol & LMB/RMB",
  "Sprite sendiri: paste URL atau upload PNG/GIF lokal",
  "Counter CPS/APM, NohBoard keycap grid, warna tombol, glow, opacity",
  "FPS unlocker multi-emulator sekaligus (BlueStacks, MSI, VPhantom)",
  "DLL Guard eksperimental — opt-in, default OFF, dengan audit log",
  "Studio Overlay: alert card builder, queue & tier kustom, webhook donasi",
  "Semua fitur Free tetap aktif — tanpa watermark di kedua tier",
];

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function DashboardPage({
  profile,
  onNavigate,
}: {
  profile: Profile;
  onNavigate: (page: Page) => void;
}) {
  const now = useNow(30_000);
  const premium = isPremiumActive(profile);
  const lifetime = isLifetime(profile);
  const isAdmin = profile.role === "admin";

  const tierTitle = premium ? (lifetime ? "Premium Lifetime" : "Premium") : "Free";
  const remaining = useMemo(
    () => (premium && !lifetime ? remainingLabel(profile.premium_until, now) : null),
    [premium, lifetime, profile.premium_until, now],
  );

  return (
    <div className="space-y-10">
      <section className="panel relative overflow-hidden">
        <span
          aria-hidden="true"
          className={`absolute inset-y-0 left-0 w-[3px] ${premium ? "bg-premium" : "bg-line-strong"}`}
        />
        <div className="grid gap-10 p-7 md:grid-cols-[1.15fr_1fr] md:p-8">
          <div>
            <div className="flex items-center gap-2.5">
              <span
                aria-hidden="true"
                className={`h-2 w-2 ${premium ? "bg-premium" : "bg-dim"}`}
              />
              <span className="text-xs font-medium text-muted">Status lisensi</span>
              {isAdmin && (
                <span className="ml-1 inline-flex items-center gap-1 border border-accent/40 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-accent">
                  <Icon name="shield" size={11} />
                  Admin
                </span>
              )}
            </div>

            <p className="mt-4 text-[46px] font-extrabold leading-[0.95] tracking-[-0.055em] text-text">
              {tierTitle}
            </p>

            <p className="mt-4 max-w-md text-sm leading-relaxed text-muted">
              {premium
                ? lifetime
                  ? "Semua fitur Premium terbuka permanen untuk akun ini. Data dan konfigurasi tidak akan hangus."
                  : `Masa aktif tersisa ${remaining}. Saat berakhir, akun turun ke Free tanpa menghapus data — tinggal perpanjang dengan key baru.`
                : "Kamu memakai tier Free dengan fitur inti lengkap dan tanpa watermark. Upgrade lewat license key untuk membuka seluruh fitur Premium."}
            </p>

            {premium && !lifetime && profile.premium_until && (
              <p className="mono mt-5 inline-flex items-center gap-2 border border-premium/35 px-2.5 py-1.5 text-xs text-premium">
                <Icon name="clock" size={14} />
                aktif sampai {formatDateTime(profile.premium_until)}
              </p>
            )}

            <div className="mt-7 flex flex-wrap gap-3">
              {!premium && (
                <button type="button" className="btn btn-primary" onClick={() => onNavigate("redeem")}>
                  <Icon name="key" size={16} />
                  Redeem license key
                </button>
              )}
              {premium && !isAdmin && (
                <button type="button" className="btn btn-secondary" onClick={() => onNavigate("redeem")}>
                  <Icon name="key" size={16} />
                  Perpanjang dengan key
                </button>
              )}
              {isAdmin && (
                <button type="button" className="btn btn-secondary" onClick={() => onNavigate("admin")}>
                  <Icon name="shield" size={16} />
                  Buka admin panel
                </button>
              )}
            </div>
          </div>

          <dl className="divide-y divide-line self-start border-t border-line text-[13px] md:border-l md:border-t-0 md:pl-8">
            <div className="flex items-baseline justify-between gap-4 py-2.5 md:pt-0">
              <dt className="text-dim">Username</dt>
              <dd className="mono truncate text-text">{profile.username}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 py-2.5">
              <dt className="text-dim">Role</dt>
              <dd className={isAdmin ? "font-medium text-accent" : "text-text"}>
                {isAdmin ? "Admin" : "User"}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 py-2.5">
              <dt className="text-dim">Member sejak</dt>
              <dd className="text-text">{formatDate(profile.created_at)}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 py-2.5">
              <dt className="text-dim">HWID terikat</dt>
              <dd className="mono truncate text-text">{profile.hwid ?? "Belum terikat"}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 py-2.5">
              <dt className="text-dim">Watermark</dt>
              <dd className="text-ok">Tidak ada</dd>
            </div>
          </dl>
        </div>
      </section>

      <section aria-labelledby="akses-heading">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="akses-heading" className="text-xl font-bold tracking-[-0.03em]">
              Akses fitur
            </h2>
            <p className="mt-1 text-sm text-muted">
              Kedua tier bebas watermark. Premium membuka kustomisasi dan otomasi penuh.
            </p>
          </div>
          <p className="mono text-[11px] text-dim">
            {premium ? "Semua fitur di bawah aktif" : "Fitur Premium terkunci"}
          </p>
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <div className="panel">
            <div className="flex items-center justify-between border-b border-line px-5 py-4">
              <h3 className="text-sm font-semibold">Free</h3>
              <span className="mono text-[11px] text-muted">selalu aktif</span>
            </div>
            <ul className="divide-y divide-line/70">
              {FREE_FEATURES.map((feature) => (
                <li key={feature} className="flex items-start gap-3 px-5 py-3 text-[13px] text-text">
                  <Icon name="check" size={15} className="mt-0.5 shrink-0 text-ok" />
                  <span>{feature}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className={`panel ${premium ? "" : "border-line/80"}`}>
            <div className="flex items-center justify-between border-b border-line px-5 py-4">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                Premium
                {premium && <Icon name="spark" size={14} className="text-premium" />}
              </h3>
              <span
                className={`mono text-[11px] ${premium ? "text-premium" : "text-dim"}`}
              >
                {premium ? (lifetime ? "lifetime · aktif" : "aktif") : "terkunci"}
              </span>
            </div>
            <ul className="divide-y divide-line/70">
              {PREMIUM_FEATURES.map((feature) => (
                <li
                  key={feature}
                  className={`flex items-start gap-3 px-5 py-3 text-[13px] ${
                    premium ? "text-text" : "text-muted"
                  }`}
                >
                  <Icon
                    name={premium ? "check" : "lock"}
                    size={15}
                    className={`mt-0.5 shrink-0 ${premium ? "text-premium" : "text-dim"}`}
                  />
                  <span>{feature}</span>
                </li>
              ))}
            </ul>
            {!premium && (
              <div className="border-t border-line px-5 py-3.5">
                <button
                  type="button"
                  onClick={() => onNavigate("redeem")}
                  className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-text hover:text-accent"
                >
                  Punya license key? Aktifkan di sini
                  <Icon name="chevronRight" size={14} />
                </button>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
