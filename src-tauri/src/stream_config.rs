//! Studio Overlay stream-config bootstrap (token, theme, queue tiers).
//!
//! Why this lives in Rust instead of the page: the overlay UI used to open with
//! `supabase.rpc("get_or_create_stream_config")` and render "Menunggu token…"
//! until that promise settled. When the session was stale, the request hung or
//! silently failed, the promise never resolved, and the label stayed forever.
//!
//! This command makes the bootstrap a bounded operation:
//!
//! * every HTTP call has a hard timeout, so it cannot hang;
//! * the last successful response is cached on disk, so a warm start paints the
//!   token immediately and a flaky network degrades to "stale cache + warning"
//!   instead of an empty screen;
//! * the HTTP status and the exact failure reason are returned to the UI, so the
//!   page can show a real error instead of waiting.
//!
//! Nothing here invents a token: if there is no session and no cache, the call
//! fails with a message the user can act on.

use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Hard ceiling for one Supabase round-trip. The brief asks for 5–8 s; 7 s
/// leaves room for a cold DNS lookup while still feeling instant on a failure.
const HTTP_TIMEOUT_SECS: u64 = 7;

/// A cache younger than this is served without touching the network at all, so
/// switching to the Studio Overlay tab is always instant.
const CACHE_FRESH_SECS: u64 = 15 * 60;

const CACHE_FILE: &str = "stream_config_cache.json";

/// Compiled defaults. Intentionally empty in the public tree: no project URL
/// or key is carried in tracked source. Production builds bake the values in
/// at compile time with `VERRGEAR_SUPABASE_URL` / `VERRGEAR_SUPABASE_ANON_KEY`
/// (both are the publishable client values, never a service-role secret), and
/// the same env vars also work as runtime overrides.
const DEFAULT_SUPABASE_URL: &str = "";
const DEFAULT_SUPABASE_ANON_KEY: &str = "";

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct CachedConfig {
    config: Value,
    fetched_at: u64,
}

/// What the frontend receives. `source` tells the UI how much to trust it.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StreamConfigPayload {
    pub config: Value,
    /// `network` | `cache` | `stale-cache`
    pub source: String,
    /// HTTP status of the call that produced this payload (0 when not attempted).
    pub http_status: u16,
    pub fetched_at: u64,
    /// Age of the cached copy in seconds.
    pub age_secs: u64,
    /// Non-fatal problem worth surfacing as a toast (stale token, offline, …).
    pub warning: Option<String>,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn env_or_default(key: &str, fallback: &str) -> String {
    // Runtime override first (handy for self-hosted Supabase), then the
    // build-time value, then the compiled default.
    let runtime = std::env::var(key).ok().filter(|v| !v.trim().is_empty());
    let compile_time = match key {
        "VERRGEAR_SUPABASE_URL" => option_env!("VERRGEAR_SUPABASE_URL"),
        "VERRGEAR_SUPABASE_ANON_KEY" => option_env!("VERRGEAR_SUPABASE_ANON_KEY"),
        _ => None,
    }
    .filter(|v| !v.trim().is_empty());
    runtime
        .or_else(|| compile_time.map(str::to_string))
        .unwrap_or_else(|| fallback.to_string())
}

fn supabase_base() -> Result<String, String> {
    let raw = env_or_default("VERRGEAR_SUPABASE_URL", DEFAULT_SUPABASE_URL);
    let trimmed = raw.trim().trim_end_matches('/').to_string();
    if trimmed.is_empty() {
        return Err(
            "URL Supabase belum dikonfigurasi. Set VERRGEAR_SUPABASE_URL (env runtime) \
             atau bake saat build desktop."
                .to_string(),
        );
    }
    if !trimmed.starts_with("https://") {
        return Err(format!(
            "URL Supabase tidak valid: {trimmed}. Harus diawali https://<ref>.supabase.co."
        ));
    }
    Ok(trimmed)
}

fn supabase_key() -> Result<String, String> {
    let key = env_or_default("VERRGEAR_SUPABASE_ANON_KEY", DEFAULT_SUPABASE_ANON_KEY);
    if key.trim().is_empty() {
        return Err(
            "Publishable key Supabase belum dikonfigurasi. Set VERRGEAR_SUPABASE_ANON_KEY \
             (env runtime) atau bake saat build desktop."
                .to_string(),
        );
    }
    Ok(key.trim().to_string())
}

fn cache_path() -> Option<PathBuf> {
    // Same folder the rest of the app already uses for its config/tweaks cache.
    std::env::var_os("APPDATA").map(|base| {
        PathBuf::from(base)
            .join("com.verrgear.desktop")
            .join(CACHE_FILE)
    })
}

fn read_cache() -> Option<CachedConfig> {
    let path = cache_path()?;
    let body = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<CachedConfig>(&body).ok()
}

fn write_cache(config: &Value) -> Option<u64> {
    let path = cache_path()?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).ok()?;
    }
    let stamp = now_secs();
    let body = serde_json::to_string(&CachedConfig {
        config: config.clone(),
        fetched_at: stamp,
    })
    .ok()?;
    std::fs::write(path, body).ok()?;
    Some(stamp)
}

fn payload_from_cache(
    cached: CachedConfig,
    source: &str,
    http_status: u16,
    warning: Option<String>,
) -> StreamConfigPayload {
    let age = now_secs().saturating_sub(cached.fetched_at);
    StreamConfigPayload {
        config: cached.config,
        source: source.to_string(),
        http_status,
        fetched_at: cached.fetched_at,
        age_secs: age,
        warning,
    }
}

/// Human-readable explanation for a Supabase HTTP status.
fn status_hint(status: u16) -> String {
    match status {
        400 => "Permintaan ditolak (HTTP 400) — bentuk RPC tidak cocok dengan database.".to_string(),
        401 => "Sesi Supabase kedaluwarsa (HTTP 401). Login ulang, lalu muat ulang halaman."
            .to_string(),
        403 => "Akses ditolak RLS (HTTP 403). Pastikan policy stream_configs aktif untuk user ini."
            .to_string(),
        404 => "Fungsi get_or_create_stream_config tidak ditemukan (HTTP 404). Terapkan migration studio_overlay."
            .to_string(),
        429 => "Terlalu banyak permintaan (HTTP 429). Coba lagi beberapa detik.".to_string(),
        500..=599 => format!(
            "Supabase mengembalikan error server (HTTP {status}). Cek log proyek."
        ),
        _ => format!("Supabase membalas HTTP {status}."),
    }
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .connect_timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| format!("Gagal menyiapkan HTTP client: {e}"))
}

/// POST `rest/v1/rpc/get_or_create_stream_config` with the user's access token.
async fn request_remote(access_token: &str) -> Result<(Value, u16), String> {
    let base = supabase_base()?;
    let key = supabase_key()?;
    let url = format!("{base}/rest/v1/rpc/get_or_create_stream_config");

    let response = client()?
        .post(&url)
        .header("apikey", &key)
        .header("Authorization", format!("Bearer {access_token}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .body("{}")
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                format!(
                    "Supabase tidak merespons dalam {HTTP_TIMEOUT_SECS} detik (timeout). Cek koneksi internet."
                )
            } else if e.is_connect() {
                format!("Tidak bisa terhubung ke Supabase ({url}): {e}. Cek koneksi/DNS.")
            } else {
                format!("Permintaan Supabase gagal: {e}")
            }
        })?;

    let status = response.status().as_u16();
    let body = response.text().await.unwrap_or_default();

    if !(200..300).contains(&status) {
        // Supabase puts a JSON `{message, details, hint}` body on errors; surface it.
        let detail = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| {
                v.get("message")
                    .and_then(|m| m.as_str())
                    .map(str::to_string)
                    .or_else(|| v.get("error").and_then(|m| m.as_str()).map(str::to_string))
            })
            .filter(|m| !m.trim().is_empty());
        let hint = status_hint(status);
        return Err(match detail {
            Some(message) => format!("{hint} Pesan server: {message}"),
            None => hint,
        });
    }

    let parsed: Value = serde_json::from_str(&body)
        .map_err(|e| format!("Respons Supabase bukan JSON valid: {e}"))?;

    // The RPC returns a single row. An empty array means the row could not be
    // created, which is a real failure, not a "wait a bit longer".
    let config = match &parsed {
        Value::Array(rows) => rows.first().cloned().ok_or_else(|| {
            "Supabase mengembalikan array kosong: stream_configs tidak terbuat untuk user ini."
                .to_string()
        })?,
        Value::Null => {
            return Err(
                "Supabase mengembalikan null: sesi tidak punya akses ke stream_configs.".to_string(),
            )
        }
        other => other.clone(),
    };

    Ok((config, status))
}

fn has_token(config: &Value) -> bool {
    config
        .get("stream_key_token")
        .and_then(|v| v.as_str())
        .map(|token| !token.trim().is_empty())
        .unwrap_or(false)
}

/// Fetch the Studio Overlay stream config, with a bounded wait and a local cache.
///
/// Order of preference:
/// 1. fresh cache (younger than `CACHE_FRESH_SECS`) unless `force_refresh`
/// 2. network call (7 s ceiling)
/// 3. stale cache with a warning
/// 4. a real error that names the HTTP status
#[tauri::command]
pub async fn fetch_stream_config(
    access_token: String,
    force_refresh: Option<bool>,
) -> Result<StreamConfigPayload, String> {
    let force = force_refresh.unwrap_or(false);
    let cached = read_cache();

    // 1) Warm start: no network at all.
    if !force {
        if let Some(cached) = cached.as_ref() {
            let age = now_secs().saturating_sub(cached.fetched_at);
            if age <= CACHE_FRESH_SECS && has_token(&cached.config) {
                return Ok(payload_from_cache(cached.clone(), "cache", 0, None));
            }
        }
    }

    let token = access_token.trim().to_string();
    if token.is_empty() {
        // No session. Cache is still better than an empty screen, but say so.
        return match cached {
            Some(cached) if has_token(&cached.config) => Ok(payload_from_cache(
                cached,
                "stale-cache",
                401,
                Some(
                    "Sesi Supabase kosong — token ditampilkan dari cache lokal. Login ulang untuk menyegarkan."
                        .to_string(),
                ),
            )),
            _ => Err(
                "Sesi Supabase kosong. Login ulang lewat halaman Akun, lalu muat ulang Studio Overlay."
                    .to_string(),
            ),
        };
    }

    // 2) Network.
    match request_remote(&token).await {
        Ok((config, status)) => {
            let fetched_at = write_cache(&config).unwrap_or_else(now_secs);
            let warning = if has_token(&config) {
                None
            } else {
                Some(
                    "stream_key_token kosong di database. Buka panel token lalu tekan Rotate."
                        .to_string(),
                )
            };
            Ok(StreamConfigPayload {
                config,
                source: "network".to_string(),
                http_status: status,
                fetched_at,
                age_secs: 0,
                warning,
            })
        }
        // 3) The network failed; a usable cached token beats an error screen.
        Err(error) => match cached {
            Some(cached) if has_token(&cached.config) => Ok(payload_from_cache(
                cached,
                "stale-cache",
                0,
                Some(format!(
                    "Gagal menyegarkan token: {error} Menampilkan token dari cache lokal."
                )),
            )),
            Some(cached) => Ok(payload_from_cache(
                cached,
                "stale-cache",
                0,
                Some(format!("Gagal menyegarkan token: {error}")),
            )),
            // 4) Nothing to fall back to: report the exact reason.
            None => Err(error),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_hint_names_the_failure() {
        assert!(status_hint(401).contains("HTTP 401"));
        assert!(status_hint(404).contains("HTTP 404"));
        assert!(status_hint(503).contains("HTTP 503"));
    }

    #[test]
    fn token_presence_is_trimmed() {
        assert!(has_token(&serde_json::json!({ "stream_key_token": "abc" })));
        assert!(!has_token(&serde_json::json!({ "stream_key_token": "   " })));
        assert!(!has_token(&serde_json::json!({})));
        assert!(!has_token(&serde_json::json!(null)));
    }

    #[test]
    fn rejects_non_https_supabase_url() {
        std::env::set_var("VERRGEAR_SUPABASE_URL", "http://insecure.example");
        let result = supabase_base();
        std::env::remove_var("VERRGEAR_SUPABASE_URL");
        assert!(result.is_err());
    }
}