import { useState, type FormEvent } from "react";
import { useAuth } from "../context/AuthContext";
import { BrandMark, Icon } from "../components/Icon";
import { isDesktopShell } from "../lib/device";

type Mode = "login" | "register";

export function LoginPage() {
  const { signIn, signUp } = useAuth();
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
    setNotice(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    setError(null);
    setNotice(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password) {
      setError("Email dan password wajib diisi.");
      return;
    }

    setBusy(true);
    try {
      if (mode === "register") {
        const cleanUsername = username.trim().toLowerCase();
        if (!/^[a-z0-9_]{3,24}$/.test(cleanUsername)) {
          setError("Username 3–24 karakter: hanya huruf kecil, angka, atau garis bawah.");
          return;
        }
        if (password.length < 6) {
          setError("Password minimal 6 karakter.");
          return;
        }

        const { needsEmailConfirmation } = await signUp(cleanEmail, password, cleanUsername);
        if (needsEmailConfirmation) {
          setNotice(
            `Akun dibuat. Link konfirmasi sudah dikirim ke ${cleanEmail} — buka email itu, lalu masuk di sini.`,
          );
          setMode("login");
          setPassword("");
        }
      } else {
        await signIn(cleanEmail, password);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Permintaan gagal. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-full grid-cols-1 lg:grid-cols-[1.08fr_0.92fr]">
      <section className="relative hidden flex-col justify-between overflow-hidden border-r border-line bg-surface p-12 lg:flex xl:p-16">
        <div className="tech-grid pointer-events-none absolute inset-0 opacity-80 [mask-image:linear-gradient(to_bottom,black,transparent_88%)]" />
        <div className="relative">
          <BrandMark />
        </div>

        <div className="relative max-w-2xl">
          <p className="mono text-xs text-accent">Studio utility untuk Windows</p>
          <h1 className="mt-5 text-[60px] font-extrabold leading-[0.92] tracking-[-0.055em] xl:text-[80px]">
            Semua alat
            <br />
            streaming,
            <br />
            <span className="text-accent">satu tempat.</span>
          </h1>
          <p className="mt-7 max-w-md text-[15px] leading-relaxed text-muted">
            Optimizer, input overlay, studio overlay, dan remote stream deck untuk HP — berjalan di atas
            core Rust yang ringan.
          </p>
        </div>

        <dl className="relative grid max-w-xl grid-cols-2 gap-x-10 gap-y-4 border-t border-line pt-6 text-[13px]">
          <div>
            <dt className="text-dim">Platform</dt>
            <dd className="mt-0.5 text-text">Windows 10 &amp; 11 (x64)</dd>
          </div>
          <div>
            <dt className="text-dim">Shell</dt>
            <dd className="mt-0.5 text-text">
              {isDesktopShell() ? "Tauri v2 · Rust core" : "Mode browser pengembangan"}
            </dd>
          </div>
          <div>
            <dt className="text-dim">Sinkronisasi</dt>
            <dd className="mt-0.5 text-text">Supabase Auth &amp; Realtime</dd>
          </div>
          <div>
            <dt className="text-dim">Watermark</dt>
            <dd className="mt-0.5 text-text">Nol — di tier Free maupun Premium</dd>
          </div>
        </dl>
      </section>

      <section className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-[380px]">
          <div className="mb-10 lg:hidden">
            <BrandMark />
          </div>

          <h2 className="text-[30px] font-bold leading-tight tracking-[-0.04em]">
            {mode === "login" ? "Masuk ke VERR GEAR" : "Buat akun baru"}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            {mode === "login"
              ? "Pakai email dan password yang sama di PC maupun HP."
              : "Username akan tampil di profil dan chat komunitas."}
          </p>

          <div className="mt-8 flex gap-6 border-b border-line" role="tablist" aria-label="Mode autentikasi">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              onClick={() => switchMode("login")}
              className={`-mb-px border-b-2 pb-2.5 text-[13px] font-semibold transition-colors ${
                mode === "login"
                  ? "border-accent text-text"
                  : "border-transparent text-muted hover:text-text"
              }`}
            >
              Masuk
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              onClick={() => switchMode("register")}
              className={`-mb-px border-b-2 pb-2.5 text-[13px] font-semibold transition-colors ${
                mode === "register"
                  ? "border-accent text-text"
                  : "border-transparent text-muted hover:text-text"
              }`}
            >
              Daftar
            </button>
          </div>

          {notice && (
            <div
              role="status"
              className="mt-6 flex gap-3 border border-ok/30 bg-ok/5 p-4 text-[13px] leading-relaxed text-ok"
            >
              <Icon name="check" size={16} className="mt-0.5 shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mt-6 flex gap-3 border border-danger/35 bg-danger/5 p-4 text-[13px] leading-relaxed text-[#ff8a80]"
            >
              <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-5" noValidate>
            <div>
              <label htmlFor="auth-email" className="label">
                Email
              </label>
              <input
                id="auth-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                placeholder="nama@email.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="field"
                required
              />
            </div>

            {mode === "register" && (
              <div>
                <label htmlFor="auth-username" className="label">
                  Username
                </label>
                <input
                  id="auth-username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="contoh: verr_pro"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="field mono"
                  maxLength={24}
                  required
                />
                <p className="mt-1.5 text-[11px] text-dim">
                  3–24 karakter, huruf kecil, angka, atau garis bawah.
                </p>
              </div>
            )}

            <div>
              <label htmlFor="auth-password" className="label">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                placeholder={mode === "login" ? "Password kamu" : "Minimal 6 karakter"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="field"
                required
              />
            </div>

            <button type="submit" className="btn btn-primary w-full" disabled={busy}>
              {busy ? "Memproses…" : mode === "login" ? "Masuk" : "Daftar sekarang"}
            </button>
          </form>

          <p className="mt-6 text-[13px] text-muted">
            {mode === "login" ? (
              <>
                Belum punya akun?{" "}
                <button
                  type="button"
                  onClick={() => switchMode("register")}
                  className="font-semibold text-text underline decoration-line-strong underline-offset-4 hover:decoration-accent"
                >
                  Daftar
                </button>
              </>
            ) : (
              <>
                Sudah punya akun?{" "}
                <button
                  type="button"
                  onClick={() => switchMode("login")}
                  className="font-semibold text-text underline decoration-line-strong underline-offset-4 hover:decoration-accent"
                >
                  Masuk
                </button>
              </>
            )}
          </p>
        </div>
      </section>
    </div>
  );
}
