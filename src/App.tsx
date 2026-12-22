import { lazy, Suspense, useEffect, useState } from "react";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { ToastProvider, useToast } from "./context/ToastContext";
import { BrandMark, Icon, type IconName } from "./components/Icon";
import { listenTauri } from "./lib/tauri";
import { useLanCommands } from "./lib/lanCommands";
import { isLifetime, isPremiumActive, type Profile } from "./lib/format";
import type { Page } from "./lib/nav";

// Setiap halaman dimuat on demand. Overlay window hanya butuh komponen window-nya
// sendiri, jadi memuat seluruh aplikasi di sana (dulu 1 chunk 624 kB) boros dan
// bikin overlay telat tampil.
const LoginPage = lazy(() =>
  import("./pages/LoginPage").then((m) => ({ default: m.LoginPage })),
);
const DashboardPage = lazy(() =>
  import("./pages/DashboardPage").then((m) => ({ default: m.DashboardPage })),
);
const OptimizerPage = lazy(() =>
  import("./pages/OptimizerPage").then((m) => ({ default: m.OptimizerPage })),
);
const InputOverlayPage = lazy(() =>
  import("./pages/InputOverlayPage").then((m) => ({ default: m.InputOverlayPage })),
);
const StudioOverlayPage = lazy(() =>
  import("./pages/StudioOverlayPage").then((m) => ({ default: m.StudioOverlayPage })),
);
const MobileConnectPage = lazy(() =>
  import("./pages/MobileConnectPage").then((m) => ({ default: m.MobileConnectPage })),
);
const RedeemPage = lazy(() =>
  import("./pages/RedeemPage").then((m) => ({ default: m.RedeemPage })),
);
const AdminPage = lazy(() =>
  import("./pages/AdminPage").then((m) => ({ default: m.AdminPage })),
);
const InputOverlayWindow = lazy(() =>
  import("./windows/InputOverlayWindow").then((m) => ({ default: m.InputOverlayWindow })),
);
const StudioOverlayWindow = lazy(() =>
  import("./windows/StudioOverlayWindow").then((m) => ({ default: m.StudioOverlayWindow })),
);

const PAGE_TITLES: Record<Page, string> = {
  dashboard: "Dasbor",
  optimizer: "Optimizer",
  "input-overlay": "Input Overlay",
  "studio-overlay": "Studio Overlay",
  "mobile-connect": "Mobile Connect",
  redeem: "Redeem license key",
  admin: "Admin panel",
};

export default function App() {
  const params = new URLSearchParams(window.location.search);
  const windowMode = params.get("window");

  if (windowMode === "overlay") {
    return (
      <Suspense fallback={null}>
        <InputOverlayWindow />
      </Suspense>
    );
  }

  if (windowMode === "studio-overlay") {
    return (
      <Suspense fallback={null}>
        <StudioOverlayWindow token={params.get("token") ?? ""} />
      </Suspense>
    );
  }

  return (
    <ToastProvider>
      <AuthProvider>
        <Gateway />
      </AuthProvider>
    </ToastProvider>
  );
}

function Gateway() {
  const { session, profile, initializing, profileLoading, profileError, refreshProfile, signOut } =
    useAuth();

  if (initializing) return <Splash />;
  if (!session) {
    return (
      <Suspense fallback={<Splash label="Memuat halaman login…" />}>
        <LoginPage />
      </Suspense>
    );
  }
  if (profileLoading && !profile) return <Splash label="Memuat profil akun…" />;

  if (!profile) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="panel w-full max-w-md p-7">
          <div className="flex items-center gap-2 text-danger">
            <Icon name="alert" size={18} />
            <h1 className="text-sm font-semibold">Profil tidak dapat dimuat</h1>
          </div>
          <p className="mt-3 text-sm leading-relaxed text-muted">
            {profileError ?? "Terjadi kesalahan saat mengambil profil dari server."}
          </p>
          <div className="mt-6 flex gap-3">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void refreshProfile().catch(() => undefined)}
            >
              <Icon name="refresh" size={15} />
              Coba lagi
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => void signOut()}>
              Keluar
            </button>
          </div>
        </div>
      </div>
    );
  }

  return <Workspace profile={profile} refreshProfile={refreshProfile} signOut={signOut} />;
}

function Workspace({
  profile,
  refreshProfile,
  signOut,
}: {
  profile: Profile;
  refreshProfile: () => Promise<Profile | null>;
  signOut: () => Promise<void>;
}) {
  const [page, setPage] = useState<Page>("dashboard");
  const [signOutBusy, setSignOutBusy] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const toast = useToast();

  // Stream deck dari HP: 6 perintah LAN (mute mic, soundboard, queue next/kick,
  // trigger hotkey, quick optimize). Terdaftar sekali di shell supaya tetap
  // hidup walau halaman lain sedang dibuka.
  useLanCommands({
    userId: profile.id,
    notify: (kind, title, body) => {
      if (kind === "success") toast.success(title, body);
      else if (kind === "error") toast.error(title, body);
      else toast.info(title, body);
    },
  });

  const isAdmin = profile.role === "admin";
  const premium = isPremiumActive(profile);
  const lifetime = isLifetime(profile);

  useEffect(() => {
    if (!isAdmin && page === "admin") setPage("dashboard");
  }, [isAdmin, page]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listenTauri<{ page?: string }>("tray-navigate", (payload) => {
      if (
        payload.page === "dashboard" ||
        payload.page === "optimizer" ||
        payload.page === "input-overlay" ||
        payload.page === "studio-overlay" ||
        payload.page === "redeem"
      ) {
        setPage(payload.page);
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const navItems: Array<{ id: Page; label: string; icon: IconName }> = [
    { id: "dashboard", label: "Dasbor", icon: "gauge" },
    { id: "optimizer", label: "Optimizer", icon: "zap" },
    { id: "input-overlay", label: "Input Overlay", icon: "keyboard" },
    { id: "studio-overlay", label: "Studio Overlay", icon: "radio" },
    { id: "mobile-connect", label: "Mobile Connect", icon: "radio" },
    { id: "redeem", label: "Redeem key", icon: "key" },
    ...(isAdmin ? [{ id: "admin" as Page, label: "Admin panel", icon: "shield" as IconName }] : []),
  ];

  const tierTag = isAdmin
    ? premium
      ? lifetime
        ? "ADMIN · PREMIUM LIFETIME"
        : "ADMIN · PREMIUM"
      : "ADMIN · FREE"
    : premium
      ? lifetime
        ? "PREMIUM · LIFETIME"
        : "PREMIUM"
      : "FREE";

  async function handleSignOut() {
    if (signOutBusy) return;
    setSignOutBusy(true);
    setSignOutError(null);
    try {
      await signOut();
    } catch (err) {
      setSignOutError(err instanceof Error ? err.message : "Gagal keluar.");
      setSignOutBusy(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 bg-ink">
      <aside className="flex w-[228px] shrink-0 flex-col border-r border-line bg-surface">
        <div className="flex h-16 items-center border-b border-line px-5">
          <BrandMark />
        </div>

        <nav className="flex-1 space-y-1 p-3" aria-label="Navigasi utama">
          {navItems.map((item) => {
            const active = page === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setPage(item.id)}
                aria-current={active ? "page" : undefined}
                className={`group relative flex w-full items-center gap-3 px-3 py-2.5 text-left text-[13px] font-medium transition-colors ${
                  active ? "bg-raised text-text" : "text-muted hover:bg-raised/60 hover:text-text"
                }`}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-1/2 h-5 w-[2px] -translate-y-1/2 bg-accent"
                  />
                )}
                <Icon
                  name={item.icon}
                  size={17}
                  className={active ? "text-accent" : "text-dim group-hover:text-muted"}
                />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-line p-3">
          <div className="flex items-center gap-3 px-1 py-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center border border-line-strong bg-raised text-[13px] font-semibold text-text">
              {profile.username.slice(0, 1).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-text">{profile.username}</p>
              <p className="mono text-[10px] text-muted">{tierTag}</p>
            </div>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              disabled={signOutBusy}
              title="Keluar"
              aria-label="Keluar"
              className="btn btn-quiet h-8 w-8 px-0"
            >
              <Icon name="logout" size={16} />
            </button>
          </div>
          {signOutError && <p className="px-1 pb-1 text-[11px] text-danger">{signOutError}</p>}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-line px-6 lg:px-8">
          <h1 className="truncate text-[15px] font-semibold tracking-[-0.02em]">
            {PAGE_TITLES[page]}
          </h1>
          <div className="flex items-center gap-2">
            {isAdmin && (
              <span className="inline-flex items-center gap-1.5 border border-accent/40 px-2 py-1 text-[11px] font-medium text-accent">
                <Icon name="shield" size={12} />
                Admin
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1.5 border px-2 py-1 text-[11px] font-medium ${
                premium ? "border-premium/40 text-premium" : "border-line-strong text-muted"
              }`}
            >
              <Icon name={premium ? "spark" : "user"} size={12} />
              {premium ? (lifetime ? "Premium · Lifetime" : "Premium") : "Free"}
            </span>
          </div>
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto">
          <div
            key={page}
            className={`mx-auto w-full animate-rise px-6 py-8 lg:px-8 ${
              page === "admin" ? "max-w-6xl" : "max-w-5xl"
            }`}
          >
            <Suspense fallback={<PageFallback />}>
              {page === "dashboard" && <DashboardPage profile={profile} onNavigate={setPage} />}
              {page === "optimizer" && <OptimizerPage />}
              {page === "input-overlay" && <InputOverlayPage />}
              {page === "studio-overlay" && <StudioOverlayPage profile={profile} />}
              {page === "mobile-connect" && <MobileConnectPage />}
              {page === "redeem" && (
                <RedeemPage
                  profile={profile}
                  onRedeemed={async () => {
                    await refreshProfile();
                  }}
                  onBack={() => setPage("dashboard")}
                />
              )}
              {page === "admin" && isAdmin && <AdminPage profile={profile} />}
            </Suspense>
          </div>
        </main>
      </div>
    </div>
  );
}

function PageFallback() {
  return (
    <div className="flex h-64 items-center justify-center" aria-busy="true" aria-live="polite">
      <div className="h-[2px] w-28 overflow-hidden bg-line">
        <div className="h-full w-1/2 animate-pulse-dot bg-accent" />
      </div>
    </div>
  );
}

function Splash({ label = "Menyiapkan VERR GEAR…" }: { label?: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5 bg-ink">
      <BrandMark />
      <p className="text-xs text-muted">{label}</p>
      <div className="h-[2px] w-28 overflow-hidden bg-line" aria-hidden="true">
        <div className="h-full w-1/2 animate-pulse-dot bg-accent" />
      </div>
    </div>
  );
}
