//! VERR GEAR — Global shortcuts (Fase 4).
//!
//! Shortcut opsional yang bekerja walau jendela utama sedang di-minimize ke tray:
//! - `CommandOrControl+Shift+H` → buka/tutup jendela Input Overlay
//! - `CommandOrControl+Shift+X` → toggle click-through Input Overlay
//! - `CommandOrControl+Shift+L` → Quick Clean RAM + Temp
//!
//! Semua shortcut dapat diubah/dimatikan dari UI Optimizer. Konfigurasi disimpan
//! di `app_config_dir/hotkeys.json` sehingga tetap aktif setelah restart.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::Mutex;

use tauri::{AppHandle, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

use crate::overlay;

pub const DEFAULT_TOGGLE_OVERLAY: &str = "CommandOrControl+Shift+H";
pub const DEFAULT_TOGGLE_CLICKTHROUGH: &str = "CommandOrControl+Shift+X";
pub const DEFAULT_QUICK_CLEAN: &str = "CommandOrControl+Shift+L";

const HOTKEYS_FILE: &str = "hotkeys.json";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HotkeySettings {
    pub enabled: bool,
    pub toggle_overlay: String,
    pub toggle_clickthrough: String,
    pub quick_clean: String,
}

impl Default for HotkeySettings {
    fn default() -> Self {
        Self {
            enabled: true,
            toggle_overlay: DEFAULT_TOGGLE_OVERLAY.to_string(),
            toggle_clickthrough: DEFAULT_TOGGLE_CLICKTHROUGH.to_string(),
            quick_clean: DEFAULT_QUICK_CLEAN.to_string(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyStatus {
    pub settings: HotkeySettings,
    pub warnings: Vec<String>,
}

pub struct HotkeyState {
    settings: Mutex<HotkeySettings>,
    warnings: Mutex<Vec<String>>,
}

impl Default for HotkeyState {
    fn default() -> Self {
        Self {
            settings: Mutex::new(HotkeySettings::default()),
            warnings: Mutex::new(Vec::new()),
        }
    }
}

fn normalize(settings: &HotkeySettings) -> HotkeySettings {
    HotkeySettings {
        enabled: settings.enabled,
        toggle_overlay: settings.toggle_overlay.trim().to_string(),
        toggle_clickthrough: settings.toggle_clickthrough.trim().to_string(),
        quick_clean: settings.quick_clean.trim().to_string(),
    }
}

fn parse(raw: &str) -> Result<Shortcut, String> {
    Shortcut::from_str(raw).map_err(|_| format!("Shortcut tidak valid: {raw}"))
}

fn validate(settings: &HotkeySettings) -> Result<(), String> {
    let mut seen: Vec<String> = Vec::new();
    for (label, raw) in [
        ("Toggle overlay", &settings.toggle_overlay),
        ("Toggle click-through", &settings.toggle_clickthrough),
        ("Quick clean", &settings.quick_clean),
    ] {
        if raw.is_empty() {
            continue;
        }
        let parsed = parse(raw).map_err(|e| format!("{label}: {e}"))?;
        let key = format!("{:?}+{:?}", parsed.mods, parsed.key);
        if seen.iter().any(|s| s == &key) {
            return Err(format!(
                "{label}: shortcut {raw} dipakai oleh aksi lain. Gunakan kombinasi berbeda."
            ));
        }
        seen.push(key);
    }
    Ok(())
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Folder konfigurasi tidak tersedia: {e}"))?;
    Ok(dir.join(HOTKEYS_FILE))
}

fn load_settings(app: &AppHandle) -> HotkeySettings {
    config_path(app)
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<HotkeySettings>(&s).ok())
        .map(|s| normalize(&s))
        .unwrap_or_default()
}

fn save_settings(app: &AppHandle, settings: &HotkeySettings) -> Result<(), String> {
    let path = config_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Gagal membuat folder konfigurasi: {e}"))?;
    }
    let body = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(path, body).map_err(|e| format!("Gagal menyimpan hotkey: {e}"))
}

/// Unregister everything, then register the active shortcuts. Failures (e.g. a
/// combination already owned by another app) are returned as human-readable warnings
/// instead of aborting so the remaining shortcuts keep working.
fn apply_shortcuts(app: &AppHandle, settings: &HotkeySettings) -> Vec<String> {
    let _ = app.global_shortcut().unregister_all();
    let mut warnings = Vec::new();
    if !settings.enabled {
        return warnings;
    }
    for (label, raw) in [
        ("Toggle overlay", &settings.toggle_overlay),
        ("Toggle click-through", &settings.toggle_clickthrough),
        ("Quick clean", &settings.quick_clean),
    ] {
        if raw.is_empty() {
            continue;
        }
        match parse(raw) {
            Ok(shortcut) => {
                if let Err(e) = app.global_shortcut().register(shortcut) {
                    warnings.push(format!(
                        "{label} ({raw}) gagal didaftarkan — mungkin sudah dipakai aplikasi lain. {e}"
                    ));
                }
            }
            Err(e) => warnings.push(format!("{label}: {e}")),
        }
    }
    warnings
}

fn action_for(state: &HotkeyState, shortcut: &Shortcut) -> Option<&'static str> {
    let settings = state.settings.lock().ok()?;
    if !settings.enabled {
        return None;
    }
    let target_id = shortcut.id();
    let matches = |raw: &str| {
        !raw.is_empty()
            && parse(raw)
                .map(|parsed| parsed.id() == target_id)
                .unwrap_or(false)
    };
    if matches(&settings.toggle_overlay) {
        Some("toggle_overlay")
    } else if matches(&settings.toggle_clickthrough) {
        Some("toggle_clickthrough")
    } else if matches(&settings.quick_clean) {
        Some("quick_clean")
    } else {
        None
    }
}

/// Dipanggil oleh handler plugin global-shortcut saat tombol pintas ditekan.
pub fn handle(app: &AppHandle, shortcut: &Shortcut) {
    let state = app.state::<HotkeyState>();
    match action_for(&state, shortcut) {
        Some("toggle_overlay") => overlay::toggle_input_overlay(app),
        Some("toggle_clickthrough") => overlay::toggle_overlay_clickthrough(app),
        Some("quick_clean") => overlay::run_quick_clean(app),
        _ => {}
    }
}

/// Dipanggil sekali saat aplikasi start.
pub fn setup(app: &AppHandle) -> Result<(), String> {
    let settings = load_settings(app);
    let warnings = apply_shortcuts(app, &settings);
    let state = app.state::<HotkeyState>();
    if let Ok(mut guard) = state.settings.lock() {
        *guard = settings;
    }
    if let Ok(mut guard) = state.warnings.lock() {
        *guard = warnings.clone();
    }
    for warning in warnings {
        eprintln!("[verrgear:hotkeys] {warning}");
    }
    Ok(())
}

fn status_for(state: &HotkeyState) -> HotkeyStatus {
    HotkeyStatus {
        settings: state
            .settings
            .lock()
            .map(|s| s.clone())
            .unwrap_or_default(),
        warnings: state.warnings.lock().map(|w| w.clone()).unwrap_or_default(),
    }
}

#[tauri::command]
pub fn get_hotkey_settings(state: State<'_, HotkeyState>) -> HotkeyStatus {
    status_for(&state)
}

#[tauri::command]
pub fn set_hotkey_settings(
    app: AppHandle,
    state: State<'_, HotkeyState>,
    settings: HotkeySettings,
) -> Result<HotkeyStatus, String> {
    let cleaned = normalize(&settings);
    validate(&cleaned)?;
    let warnings = apply_shortcuts(&app, &cleaned);
    save_settings(&app, &cleaned)?;
    if let Ok(mut guard) = state.settings.lock() {
        *guard = cleaned;
    }
    if let Ok(mut guard) = state.warnings.lock() {
        *guard = warnings;
    }
    Ok(status_for(&state))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_settings_are_valid() {
        let settings = HotkeySettings::default();
        assert!(settings.enabled);
        assert!(validate(&settings).is_ok());
    }

    #[test]
    fn rejects_invalid_shortcut() {
        let settings = HotkeySettings {
            enabled: true,
            toggle_overlay: "NotARealKey+Shift+???".to_string(),
            ..HotkeySettings::default()
        };
        assert!(validate(&settings).is_err());
    }

    #[test]
    fn rejects_duplicate_shortcuts() {
        let settings = HotkeySettings {
            enabled: true,
            toggle_overlay: "CommandOrControl+Shift+H".to_string(),
            toggle_clickthrough: "CommandOrControl+Shift+H".to_string(),
            quick_clean: "CommandOrControl+Shift+L".to_string(),
        };
        assert!(validate(&settings).is_err());
    }

    #[test]
    fn empty_shortcut_disables_action() {
        let settings = HotkeySettings {
            enabled: true,
            toggle_overlay: String::new(),
            toggle_clickthrough: "CommandOrControl+Shift+X".to_string(),
            quick_clean: String::new(),
        };
        assert!(validate(&settings).is_ok());
    }
}
