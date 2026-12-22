//! VERR GEAR — Hardware ID (HWID) fingerprint.
//!
//! Rules enforced here:
//! 1. The raw machine identifiers (MachineGuid, board, CPU, system disk) **never**
//!    leave this module. Only a salted SHA-256 digest is returned to JS, so the
//!    webview can never read or log real hardware data.
//! 2. The digest is stable across reboots and app updates (salt is versioned).
//! 3. When a source is missing (VM/undetected hardware) the digest is still
//!    deterministic — it degrades to the sources that *are* available instead of
//!    throwing, and the response says which sources were used.

use serde::Serialize;
use sha2::{Digest, Sha256};
use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY};
use winreg::RegKey;

/// Bump only when the digest algorithm changes — bumping it invalidates every
/// license key bound to an HWID, so treat it like a breaking change.
const HWID_SALT: &str = "verrgear/hwid/v1";

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HwidInfo {
    /// `VG-XXXX-XXXX-XXXX-XXXX-XXXX` — safe to display and to store server-side.
    pub hwid: String,
    /// Which machine signals contributed (names only, never values).
    pub sources: Vec<String>,
    pub platform: String,
}

fn read_hklm_string(subkey: &str, value: &str) -> Option<String> {
    let key = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(subkey, KEY_READ | KEY_WOW64_64KEY)
        .ok()?;
    let raw: String = key.get_value(value).ok()?;
    let trimmed = raw.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

/// Collect the machine signals. Order is fixed so the digest never changes.
fn collect_sources() -> Vec<(&'static str, String)> {
    let mut out: Vec<(&'static str, String)> = Vec::new();

    if let Some(v) = read_hklm_string(r"SOFTWARE\Microsoft\Cryptography", "MachineGuid") {
        out.push(("machine-guid", v));
    }
    if let Some(v) = read_hklm_string(
        r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
        "ProcessorNameString",
    ) {
        out.push(("cpu", v));
    }
    if let Some(v) = read_hklm_string(
        r"HARDWARE\DESCRIPTION\System\BIOS",
        "BaseBoardProduct",
    ) {
        out.push(("board", v));
    }
    if let Some(v) = read_hklm_string(r"SYSTEM\CurrentControlSet\Services\Disk\Enum", "0") {
        out.push(("system-disk", v));
    }

    out
}

/// Format the first 20 hex chars of the digest as five groups of four.
/// Pure function so the format can be unit-tested without touching the registry.
fn format_hwid(digest: &[u8]) -> String {
    let mut hex = String::with_capacity(64);
    for byte in digest.iter().take(10) {
        hex.push_str(&format!("{byte:02X}"));
    }
    let mut out = String::from("VG");
    for chunk in hex.as_bytes().chunks(4) {
        out.push('-');
        out.push_str(&String::from_utf8_lossy(chunk));
    }
    out
}

/// `VG-XXXX-XXXX-XXXX-XXXX-XXXX` → true. Used by the frontend contract tests and
/// by the redeem flow to reject obviously broken values before hitting the network.
pub fn is_valid_hwid_format(value: &str) -> bool {
    // "VG" + 5 groups of "-XXXX" = 2 + 5*5 = 27 chars.
    if value.len() != 27 {
        return false;
    }
    // Only the body is checked: "V" and "G" are not hex digits, so validating the
    // whole string would reject every value this module produces.
    let Some(body) = value.strip_prefix("VG-") else {
        return false;
    };
    if body.len() != 24 {
        return false;
    }
    body.char_indices()
        .all(|(i, c)| if i % 5 == 4 { c == '-' } else { c.is_ascii_hexdigit() })
}

fn compute_hwid() -> HwidInfo {
    let sources = collect_sources();
    let mut hasher = Sha256::new();
    hasher.update(HWID_SALT.as_bytes());
    for (name, value) in &sources {
        hasher.update(b"|");
        hasher.update(name.as_bytes());
        hasher.update(b"=");
        hasher.update(value.to_ascii_uppercase().as_bytes());
    }
    let digest = hasher.finalize();
    let hwid = format_hwid(&digest);
    debug_assert!(is_valid_hwid_format(&hwid), "HWID format regressed");

    HwidInfo {
        hwid,
        sources: sources.iter().map(|(name, _)| (*name).to_string()).collect(),
        platform: format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
    }
}

#[tauri::command]
pub async fn get_hwid() -> Result<HwidInfo, String> {
    tauri::async_runtime::spawn_blocking(compute_hwid)
        .await
        .map_err(|e| format!("Gagal membaca HWID perangkat: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_digest_into_grouped_shape() {
        let digest = [0xABu8; 32];
        let hwid = format_hwid(&digest);
        assert_eq!(hwid, "VG-ABAB-ABAB-ABAB-ABAB-ABAB");
        assert_eq!(hwid.len(), 27);
    }

    #[test]
    fn hwid_format_validation_accepts_own_output() {
        assert!(is_valid_hwid_format(&format_hwid(&[0x12u8; 32])));
        assert!(!is_valid_hwid_format("VG-UNAVAILABLE"));
        assert!(!is_valid_hwid_format(""));
        assert!(!is_valid_hwid_format("XX-1234-1234-1234-1234-1234"));
        assert!(!is_valid_hwid_format("VG-1234-1234-1234-1234-123")); // short
        assert!(!is_valid_hwid_format("VG-1234-1234-1234-1234-12ZZ")); // non-hex
    }

    #[test]
    fn digest_is_stable_and_sources_do_not_leak() {
        let info = compute_hwid();
        assert_eq!(info.hwid, compute_hwid().hwid, "HWID must be deterministic");
        // Only names are exported, never raw hardware strings.
        for source in &info.sources {
            assert!(source.chars().all(|c| c.is_ascii_lowercase() || c == '-'));
        }
    }
}