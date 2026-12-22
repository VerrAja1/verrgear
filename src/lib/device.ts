import { invokeTauri, isTauriRuntime, type HwidInfo } from "./tauri";

/**
 * Cache key. Versioned on purpose: the pre-1.0 build stored a random
 * `VG-XXXXXXXX-...` string here, and we must never keep serving that value once
 * the real machine digest exists — a license bound to the fake one would be
 * unreadable forever.
 */
const HWID_STORAGE_KEY = "verrgear.hwid.v2";

/** `VG-XXXX-XXXX-XXXX-XXXX-XXXX` — matches the Rust `is_valid_hwid_format`. */
export function isValidHwid(value: string): boolean {
  if (value.length !== 27 || !value.startsWith("VG-")) return false;
  const body = value.slice(3);
  if (body.length !== 24) return false;
  return [...body].every((c, i) =>
    i % 5 === 4 ? c === "-" : /[0-9A-Fa-f]/.test(c),
  );
}

function readCached(): string | null {
  try {
    const value = localStorage.getItem(HWID_STORAGE_KEY);
    return value && isValidHwid(value) ? value : null;
  } catch {
    return null;
  }
}

function writeCached(value: string): void {
  try {
    localStorage.setItem(HWID_STORAGE_KEY, value);
  } catch {
    /* private mode / quota — the HWID still works for this session */
  }
}

/**
 * Hardware ID of this machine.
 *
 * The authoritative source is the Rust `get_hwid` command (MachineGuid + CPU +
 * board + system disk, salted and hashed). Raw identifiers never cross into JS.
 *
 * In a plain browser (the Vite dev preview) there is no machine identity to
 * read, so we fall back to a stable per-install value in localStorage. That
 * fallback is explicitly *not* a hardware ID and the UI says so.
 */
export async function getDeviceId(): Promise<string> {
  if (isTauriRuntime()) {
    try {
      const info = await invokeTauri<HwidInfo>("get_hwid");
      if (isValidHwid(info.hwid)) {
        writeCached(info.hwid);
        return info.hwid;
      }
    } catch {
      /* fall through to the cached value */
    }
  }

  const cached = readCached();
  if (cached) return cached;

  if (isTauriRuntime()) {
    // Desktop build but the command failed: be honest instead of inventing an ID.
    return "UNAVAILABLE";
  }

  const fallback = `BROWSER-${randomHex(8)}`;
  try {
    localStorage.setItem(HWID_STORAGE_KEY, fallback);
  } catch {
    /* ignore */
  }
  return fallback;
}

/** True only when the value is a real machine digest from the Rust command. */
export function isHardwareHwid(value: string): boolean {
  return isValidHwid(value);
}

function randomHex(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** True when running inside the Tauri desktop shell (vs. a plain browser). */
export function isDesktopShell(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}