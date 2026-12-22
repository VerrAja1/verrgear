// ============================================================================
// VERR GEAR — Donation Webhook Edge Function (Deno)
//
// Menerima POST webhook donasi dari Saweria, SociaBuzz, Trakteer, atau JSON
// generik, memvalidasi token / HMAC terhadap tabel `stream_configs`, lalu
// menyimpan donasi ke tabel `donations` memakai SUPABASE_SERVICE_ROLE_KEY
// (hanya tersedia di runtime server Edge Function — tidak pernah dikirim ke
// client React).
//
// Deploy:
//   supabase functions deploy donation-webhook --no-verify-jwt
//
// URL webhook untuk streamer:
//   https://<project-ref>.supabase.co/functions/v1/donation-webhook?token=<stream_key_token>
//
// Autentikasi yang didukung:
//   1. Query param   : ?token=<stream_key_token>
//   2. Header        : x-webhook-token: <stream_key_token>
//   3. HMAC (opsional, wajib jika header signature dikirim):
//        x-webhook-signature: sha256=<hex hmac-sha256(raw body, stream_key_token)>
//        (header `x-signature` juga diterima)
//
// Format payload yang dikenali (otomatis):
//   - Saweria  : { donator_name, amount_raw | amount, message, ... }
//   - SociaBuzz: { name | donor_name, amount, message, ... } atau { data: {...} }
//   - Trakteer : { supporter_name | donator: { name }, amount, message, ... }
//   - Generik  : { donor_name | name, amount, currency?, message?, platform? }
// ============================================================================

import { createClient } from "npm:@supabase/supabase-js@2";

type Platform = "saweria" | "sociabuzz" | "trakteer" | "custom";

type QueueTier = {
  id?: string;
  name: string;
  min_amount: number;
  priority_order: number;
  color: string;
};

type StreamConfig = {
  user_id: string;
  stream_key_token: string;
  priority_queue_enabled: boolean;
  min_priority_amount: number | string;
  queue_tiers?: QueueTier[] | null;
};

type NormalizedDonation = {
  donor_name: string;
  amount: number;
  currency: string;
  message: string | null;
  platform: Platform;
};

const PLATFORMS: Platform[] = ["saweria", "sociabuzz", "trakteer", "custom"];

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "content-type, x-webhook-token, x-webhook-signature, x-signature",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8" },
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function normalizePlatform(value: unknown): Platform | null {
  if (typeof value !== "string") return null;
  const lower = value.trim().toLowerCase();
  return (PLATFORMS as string[]).includes(lower) ? (lower as Platform) : null;
}

/** Parse nominal dari angka atau string format Indonesia ("Rp 10.000", "10,000.50"). */
function parseAmount(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value !== "string") return Number.NaN;

  let cleaned = value.trim().replace(/[^0-9.,-]/g, "");
  if (!cleaned) return Number.NaN;

  const hasComma = cleaned.includes(",");
  const hasDot = cleaned.includes(".");

  if (hasComma && hasDot) {
    if (cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")) {
      // 10.000,50 → format Indonesia
      cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      // 10,000.50 → format Inggris
      cleaned = cleaned.replace(/,/g, "");
    }
  } else if (hasComma) {
    // 10,000 → ribuan; 10,5 → desimal
    cleaned = /,\d{3}$/.test(cleaned) ? cleaned.replace(/,/g, "") : cleaned.replace(",", ".");
  } else if (hasDot) {
    const parts = cleaned.split(".");
    if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3)) {
      // 10.000 atau 1.250.000 → ribuan
      cleaned = parts.join("");
    }
  }

  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function detectPlatform(
  body: Record<string, unknown>,
  hint: string | null,
): Platform {
  const explicit =
    normalizePlatform(hint) ??
    normalizePlatform(body.platform) ??
    normalizePlatform(body.source) ??
    normalizePlatform(body.provider);
  if (explicit) return explicit;

  const raw = JSON.stringify(body).toLowerCase();
  if (
    raw.includes("saweria") ||
    "donator_email" in body ||
    "amount_raw" in body ||
    "amount_formatted" in body
  ) {
    return "saweria";
  }
  if (raw.includes("sociabuzz")) return "sociabuzz";
  if (
    raw.includes("trakteer") ||
    "supporter_name" in body ||
    "supporter_message" in body ||
    Object.keys(asRecord(body.supporter)).length > 0
  ) {
    return "trakteer";
  }
  return "custom";
}

/** Normalisasi payload Saweria / SociaBuzz / Trakteer / generik menjadi satu bentuk. */
function normalizeDonation(
  body: Record<string, unknown>,
  hint: string | null,
): NormalizedDonation | null {
  const data = asRecord(body.data);
  const donator = asRecord(body.donator);
  const donorNested =
    Object.keys(donator).length > 0
      ? donator
      : Object.keys(asRecord(body.donor)).length > 0
        ? asRecord(body.donor)
        : Object.keys(asRecord(body.supporter)).length > 0
          ? asRecord(body.supporter)
          : Object.keys(asRecord(data.donator)).length > 0
            ? asRecord(data.donator)
            : asRecord(data.donor);

  const merged: Record<string, unknown> = { ...data, ...body };
  const donorName = firstString(
    merged.donator_name,
    merged.donor_name,
    merged.supporter_name,
    merged.sender_name,
    merged.name,
    merged.username,
    merged.user,
    donorNested.name,
    donorNested.donator_name,
    donorNested.donor_name,
    donorNested.username,
    merged.from,
  );

  const rawAmount =
    merged.amount_raw ??
    donorNested.amount_raw ??
    merged.amount_gross ??
    merged.amount ??
    donorNested.amount ??
    merged.total ??
    merged.nominal ??
    merged.value ??
    merged.donation ??
    merged.tip;
  const amount = parseAmount(rawAmount);

  const message = firstString(
    merged.message,
    merged.comment,
    merged.note,
    merged.pesan,
    merged.support_message,
    merged.description,
    donorNested.message,
    donorNested.comment,
  );

  const currencyRaw = firstString(merged.currency, merged.currency_code, donorNested.currency, "IDR")
    .toUpperCase()
    .replace(/[^A-Z]/g, "");
  const currency = currencyRaw.length >= 3 && currencyRaw.length <= 5 ? currencyRaw : "IDR";

  if (!donorName && Number.isNaN(amount)) return null;

  return {
    donor_name: (donorName || "Anonim").slice(0, 80),
    amount: Number.isNaN(amount) ? 0 : Math.max(0, Math.round(amount * 100) / 100),
    currency,
    message: message ? message.slice(0, 500) : null,
    platform: detectPlatform(body, hint),
  };
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return toHex(signature);
}

function normalizeSignatureHeader(value: string): string {
  return value
    .trim()
    .replace(/^sha256=/i, "")
    .replace(/^0x/i, "")
    .toLowerCase();
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return json({ ok: false, error: "METHOD_NOT_ALLOWED", message: "Gunakan POST." }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return json(
      {
        ok: false,
        error: "SERVER_NOT_CONFIGURED",
        message: "SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY belum tersedia di environment Edge Function.",
      },
      500,
    );
  }

  const url = new URL(req.url);
  const token = (
    url.searchParams.get("token") ??
    url.searchParams.get("webhook_token") ??
    url.searchParams.get("webhookToken") ??
    url.searchParams.get("key") ??
    req.headers.get("x-webhook-token") ??
    req.headers.get("x-stream-token") ??
    ""
  ).trim();

  if (!token) {
    return json(
      {
        ok: false,
        error: "MISSING_TOKEN",
        message: "Sertakan stream_key_token lewat ?token=... atau header x-webhook-token.",
      },
      401,
    );
  }
  if (!/^[a-z0-9]{24,64}$/.test(token)) {
    return json(
      {
        ok: false,
        error: "INVALID_TOKEN",
        message: "Format stream_key_token tidak valid.",
      },
      401,
    );
  }

  let rawBody = "";
  try {
    rawBody = await req.text();
  } catch {
    return json({ ok: false, error: "INVALID_BODY", message: "Body request tidak bisa dibaca." }, 400);
  }
  if (!rawBody.trim()) {
    return json({ ok: false, error: "EMPTY_BODY", message: "Body JSON kosong." }, 400);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: config, error: configError } = await supabase
    .from("stream_configs")
    .select("user_id, stream_key_token, priority_queue_enabled, min_priority_amount, queue_tiers")
    .eq("stream_key_token", token)
    .maybeSingle<StreamConfig>();

  if (configError) {
    console.error("[donation-webhook] config lookup failed:", configError.message);
    return json({ ok: false, error: "LOOKUP_FAILED", message: "Gagal memverifikasi token." }, 500);
  }
  if (!config) {
    return json(
      { ok: false, error: "INVALID_TOKEN", message: "stream_key_token tidak dikenali." },
      401,
    );
  }

  // HMAC opsional: jika header signature dikirim, wajib valid terhadap raw body.
  const signatureHeader =
    req.headers.get("x-webhook-signature") ?? req.headers.get("x-signature") ?? "";
  if (signatureHeader.trim()) {
    const expected = await hmacSha256Hex(config.stream_key_token, rawBody);
    const received = normalizeSignatureHeader(signatureHeader);
    if (!timingSafeEqual(expected, received)) {
      return json(
        {
          ok: false,
          error: "INVALID_SIGNATURE",
          message: "HMAC-SHA256 signature tidak cocok dengan body request.",
        },
        401,
      );
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return json({ ok: false, error: "INVALID_JSON", message: "Body harus berupa JSON valid." }, 400);
  }
  const body = asRecord(parsed);
  if (Object.keys(body).length === 0) {
    return json({ ok: false, error: "INVALID_JSON", message: "Payload JSON harus berupa objek." }, 400);
  }

  // Abaikan event non-donasi (mis. Saweria mengirim type selain "donation").
  const eventType = firstString(body.type, body.event, body.event_type).toLowerCase();
  if (eventType && ["test", "ping", "subscriber", "follow"].includes(eventType)) {
    return json({ ok: true, ignored: true, reason: `Event ${eventType} diabaikan.` });
  }

  const platformHint = url.searchParams.get("platform");
  const donation = normalizeDonation(body, platformHint);
  if (!donation) {
    return json(
      {
        ok: false,
        error: "INVALID_PAYLOAD",
        message: "Nama donatur atau nominal tidak ditemukan di payload.",
      },
      400,
    );
  }

  const { data: inserted, error: insertError } = await supabase
    .from("donations")
    .insert({
      user_id: config.user_id,
      donor_name: donation.donor_name,
      amount: donation.amount,
      currency: donation.currency,
      message: donation.message,
      platform: donation.platform,
      is_played: false,
    })
    .select("id, donor_name, amount, currency, message, platform, created_at")
    .single();

  if (insertError || !inserted) {
    console.error("[donation-webhook] insert failed:", insertError?.message);
    return json(
      { ok: false, error: "INSERT_FAILED", message: "Gagal menyimpan donasi." },
      500,
    );
  }

  // Custom Queue Tiers: urutkan dari min_amount tertinggi ke terendah,
  // cari tier tertinggi di mana donation.amount >= tier.min_amount.
  let queued = false;
  let matchedTierName: string | null = null;
  let queueErrorMsg: string | null = null;

  const rawTiers = Array.isArray(config.queue_tiers) ? config.queue_tiers : [];
  const validTiers: QueueTier[] = rawTiers
    .filter((t) => t && typeof t === "object" && typeof t.name === "string")
    .map((t) => ({
      id: t.id,
      name: t.name.slice(0, 40),
      min_amount: Math.max(0, Number(t.min_amount) || 0),
      priority_order: Math.max(0, Math.round(Number(t.priority_order) || 1)),
      color: typeof t.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(t.color) ? t.color : "#38bdf8",
    }))
    .sort((a, b) => b.min_amount - a.min_amount || b.priority_order - a.priority_order);

  const matchedTier = validTiers.find((t) => donation.amount >= t.min_amount);

  if (matchedTier && donation.amount > 0) {
    const ignMatch = (donation.message ?? "").match(
      /(?:ign|id|nick|nickname)\s*[:=]\s*([a-zA-Z0-9_.-]{2,32})/i,
    );
    const extractedIgn = ignMatch?.[1]
      ? ignMatch[1].slice(0, 60)
      : (donation.message ?? "").trim().slice(0, 60);

    const { error: queueError } = await supabase.from("play_queue").insert({
      user_id: config.user_id,
      viewer_name: donation.donor_name.slice(0, 60),
      game_id_ign: extractedIgn,
      tier: matchedTier.priority_order > 1 ? "priority" : "regular",
      tier_name: matchedTier.name,
      tier_color: matchedTier.color,
      priority_order: matchedTier.priority_order,
      donation_amount: donation.amount,
      status: "waiting",
      position: 0,
    });
    if (queueError) {
      queueErrorMsg = queueError.message;
    } else {
      queued = true;
      matchedTierName = matchedTier.name;
    }
  }

  return json({
    ok: true,
    donation_id: inserted.id,
    donation: inserted,
    platform: donation.platform,
    queued,
    matched_tier: matchedTierName,
    queue_error: queueErrorMsg,
  });
});
