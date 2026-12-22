import type { Tables } from "./database.types";

export type LicenseKey = Tables<"license_keys">;
export type Profile = Tables<"profiles">;

export type KeyStatus = "unused" | "active" | "expired" | "revoked";

/** A license is active when tier is premium and it never expires or expires in the future. */
export function isPremiumActive(profile: Pick<Profile, "tier" | "premium_until">): boolean {
  if (profile.tier !== "premium") return false;
  return profile.premium_until === null || new Date(profile.premium_until).getTime() > Date.now();
}

export function isLifetime(profile: Pick<Profile, "tier" | "premium_until">): boolean {
  return profile.tier === "premium" && profile.premium_until === null;
}

export function keyStatus(key: LicenseKey, now = Date.now()): KeyStatus {
  if (key.revoked_at) return "revoked";
  if (!key.is_used) return "unused";
  if (key.expires_at && new Date(key.expires_at).getTime() <= now) return "expired";
  return "active";
}

export function durationLabel(days: number | null): string {
  if (days === null) return "Lifetime";
  return `${days} hari`;
}

const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const dateFormatter = new Intl.DateTimeFormat("id-ID", {
  day: "2-digit",
  month: "short",
  year: "numeric",
});

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return dateTimeFormatter.format(d);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return dateFormatter.format(d);
}

/** Human countdown for an active premium license. */
export function remainingLabel(premiumUntil: string | null, now = Date.now()): string {
  if (premiumUntil === null) return "Aktif permanen";
  const diff = new Date(premiumUntil).getTime() - now;
  if (diff <= 0) return "Kedaluwarsa";

  const totalMinutes = Math.floor(diff / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return `${days} hari ${hours} jam lagi`;
  if (hours > 0) return `${hours} jam ${minutes} menit lagi`;
  return `${minutes} menit lagi`;
}
