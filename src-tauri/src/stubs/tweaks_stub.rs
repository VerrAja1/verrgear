//! Open-core stub for the private tweak engine.
//!
//! The real one-click tweak engine (registry snapshots + restore, timer
//! resolution, power plans, per-interface network tuning, emulator CPU
//! affinity) is a closed-core module and is **not** part of the public
//! repository. This stub keeps the command surface identical to the real
//! module so the app compiles and degrades honestly: every command explains
//! that the engine is absent instead of pretending tweaks exist.
//!
//! The real implementation is compiled in with `--features pro` from
//! `src-tauri/src/tweaks.rs` (private tree only).

use serde::Serialize;

const UNAVAILABLE: &str =
    "Tweak engine tidak tersedia di build open-core ini — modul premium hanya ada di \
     build lengkap VERR GEAR.";

// ---------------------------------------------------------------------------
// Payload types — mirrored from the real module so the frontend contract is
// identical in both builds.
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TweakOption {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TweakItem {
    pub id: String,
    pub group: String,
    pub label: String,
    pub hint: String,
    /// `toggle` | `select` | `action`
    pub kind: String,
    pub options: Vec<TweakOption>,
    /// Selected option id for `select`, empty otherwise.
    pub value: String,
    /// True when the tweak is currently active.
    pub enabled: bool,
    pub needs_reboot: bool,
    pub requires_admin: bool,
    /// Live detail from the machine (e.g. "3 adapter keys patched").
    pub note: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TweaksStatus {
    pub elevated: bool,
    pub timer_ms: f64,
    pub timer_held: bool,
    pub active_power_plan: String,
    pub power_plan_name: String,
    pub target: Option<String>,
    pub target_pid: Option<u32>,
    pub bluestacks_conf: Option<String>,
    pub items: Vec<TweakItem>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TweaksApplyResult {
    pub ok: bool,
    pub applied: u32,
    pub failed: u32,
    pub messages: Vec<String>,
    pub status: TweaksStatus,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OptimizeStep {
    pub id: String,
    /// `cpu` | `memory` | `gpu` | `background`
    pub group: String,
    pub label: String,
    /// `applied` | `skipped` | `denied` | `failed`
    pub status: String,
    pub detail: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OneClickReport {
    pub ok: bool,
    pub elevated: bool,
    pub steps: Vec<OptimizeStep>,
    pub applied: u32,
    pub skipped: u32,
    pub denied: u32,
    pub failed: u32,
    pub ram_before_mb: f64,
    pub ram_after_mb: f64,
    pub ram_freed_mb: f64,
    pub power_plan: String,
    pub gpu_preference: String,
    pub emulator_priority: String,
    pub emulator_affinity: String,
    pub emulator: Option<String>,
    pub cpu_topology: String,
    pub duration_ms: u64,
    pub message: String,
}

// ---------------------------------------------------------------------------
// Commands — same surface as the real engine, always honest about absence.
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn get_tweaks_status() -> Result<TweaksStatus, String> {
    Err(UNAVAILABLE.to_string())
}

#[tauri::command]
pub async fn apply_tweak(
    _id: String,
    _enabled: bool,
    _option: Option<String>,
) -> Result<TweaksApplyResult, String> {
    Err(UNAVAILABLE.to_string())
}

#[tauri::command]
pub async fn apply_all_tweaks() -> Result<TweaksApplyResult, String> {
    Err(UNAVAILABLE.to_string())
}

#[tauri::command]
pub async fn restore_all_tweaks() -> Result<TweaksApplyResult, String> {
    Err(UNAVAILABLE.to_string())
}

#[tauri::command]
pub async fn one_click_optimize() -> Result<OneClickReport, String> {
    Err(UNAVAILABLE.to_string())
}

/// The open build never holds a timer request, so there is nothing to release.
pub fn shutdown() {}
