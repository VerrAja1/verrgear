const RPC_ERRORS: Record<string, string> = {
  NOT_AUTHENTICATED: "Sesi kamu sudah berakhir. Silakan masuk lagi.",
  INVALID_KEY: "Key tidak ditemukan. Periksa kembali penulisannya.",
  KEY_REVOKED: "Key ini sudah dicabut oleh admin.",
  KEY_ALREADY_USED: "Key ini sudah pernah dipakai di akun lain.",
  KEY_EXPIRED: "Key ini sudah kedaluwarsa.",
  HWID_MISMATCH: "Key ini terkunci untuk perangkat lain.",
  PROFILE_NOT_FOUND: "Profil akun belum siap. Coba muat ulang.",
  FORBIDDEN: "Akun kamu bukan admin. Akses ditolak.",
  INVALID_DURATION: "Durasi key tidak valid.",
  INVALID_COUNT: "Jumlah key harus 1 sampai 100.",
  KEY_NOT_FOUND: "Key tidak ditemukan.",
  GENERATION_FAILED: "Gagal membuat key unik. Coba lagi.",
};

const AUTH_ERRORS: Array<[RegExp, string]> = [
  [/invalid login credentials/i, "Email atau password salah."],
  [/email not confirmed/i, "Email belum dikonfirmasi. Cek kotak masuk kamu."],
  [/user already registered/i, "Email ini sudah terdaftar. Silakan masuk."],
  [/password should be at least/i, "Password minimal 6 karakter."],
  [/unable to validate email/i, "Format email tidak valid."],
  [/rate limit|too many requests/i, "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi."],
  [/failed to fetch|network/i, "Tidak bisa terhubung ke server. Periksa koneksi internet."],
];

function rawMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const e = error as { message?: unknown; error_description?: unknown };
    if (typeof e.message === "string") return e.message;
    if (typeof e.error_description === "string") return e.error_description;
  }
  return "";
}

/** Turn Postgres / Auth / RPC errors into copy a streamer can act on. */
export function humanizeError(error: unknown): string {
  const message = rawMessage(error).trim();
  if (!message) return "Terjadi kesalahan yang tidak terduga. Coba lagi.";

  for (const [code, text] of Object.entries(RPC_ERRORS)) {
    if (message.includes(code)) return text;
  }
  for (const [pattern, text] of AUTH_ERRORS) {
    if (pattern.test(message)) return text;
  }

  // Postgres unique violation on profiles.username
  if (/duplicate key value.*username|profiles_username/i.test(message)) {
    return "Username sudah dipakai. Pilih username lain.";
  }
  if (/duplicate key value.*key_code/i.test(message)) {
    return "Key dengan kode itu sudah ada.";
  }
  if (/violates check constraint.*username/i.test(message)) {
    return "Username hanya boleh huruf kecil, angka, dan garis bawah (3–24 karakter).";
  }

  return message;
}
