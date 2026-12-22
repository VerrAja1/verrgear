//! Open-core stub for the private 2x FPS injector.
//!
//! The real injector loads the MIT-licensed `UncapEngine` payload into the
//! running emulator through a message-hook loader with a remote-thread
//! fallback, and reads its telemetry from shared memory. Both the loader and
//! the payload are closed-core and are **not** part of the public repository.
//! This stub keeps the command surface identical so the app compiles and the
//! Optimizer page degrades honestly: the status command reports the payload as
//! absent, and every action explains that the engine only exists in the full
//! build.
//!
//! The real implementation is compiled in with `--features pro` from
//! `src-tauri/src/injection.rs` (private tree only).

use serde::{Deserialize, Serialize};
use tauri::State;

const UNAVAILABLE: &str =
    "2x FPS injector tidak tersedia di build open-core ini — modul premium hanya ada di \
     build lengkap VERR GEAR.";

// ---------------------------------------------------------------------------
// Payload types — mirrored from the real module so the frontend contract is
// identical in both builds.
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Telemetry {
    pub valid: bool,
    pub fps: f64,
    pub avg_ms: f64,
    pub p95_ms: f64,
    pub min_ms: f64,
    pub max_ms: f64,
    pub frames: u64,
    pub dropped: u64,
    pub flags: u32,
    pub refresh_hz: u32,
    pub width: u32,
    pub height: u32,
    pub timer_ms: f64,
    pub sync_interval: i32,
    pub forced_sync: i32,
    pub timer_granted: bool,
    pub timer_refused: bool,
    pub armed: bool,
    pub uncapped: bool,
    pub tearing: bool,
    pub gl_hooked: bool,
    pub vk_hooked: bool,
    pub present_hooked: bool,
    pub fake_fps: bool,
    pub priority_above: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetInfo {
    pub emulator: String,
    pub label: String,
    pub pid: u32,
    pub exe: String,
    pub path: Option<String>,
    pub via_child: bool,
    pub has_window: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InjectionStatus {
    pub payload_path: String,
    pub payload_ready: bool,
    pub payload_sha256: Option<String>,
    pub payload_error: Option<String>,
    pub elevated: bool,
    pub multiplier: u32,
    pub target: Option<TargetInfo>,
    pub injected: bool,
    pub telemetry: Telemetry,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InjectionResult {
    pub ok: bool,
    pub message: String,
    pub target: Option<TargetInfo>,
    pub telemetry: Telemetry,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct InjectionConfig {
    /// Kept for config-file compatibility with the full build.
    payload_path: String,
}

/// Kept so `lib.rs` can `.manage()` the same state shape in both builds. The
/// open build has no busy lock or multiplier to track.
#[derive(Default)]
pub struct InjectionState;

// ---------------------------------------------------------------------------
// Commands — same surface as the real engine, always honest about absence.
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn get_injection_status(app: tauri::AppHandle) -> InjectionStatus {
    let _ = (app, InjectionConfig::default());
    InjectionStatus {
        payload_path: String::new(),
        payload_ready: false,
        payload_sha256: None,
        payload_error: Some(UNAVAILABLE.to_string()),
        elevated: false,
        multiplier: 2,
        target: None,
        injected: false,
        telemetry: Telemetry::default(),
    }
}

#[tauri::command]
pub async fn inject_payload(
    app: tauri::AppHandle,
    state: State<'_, InjectionState>,
    emulator: Option<String>,
    multiplier: Option<u32>,
) -> Result<InjectionResult, String> {
    let _ = (app, state, emulator, multiplier);
    Err(UNAVAILABLE.to_string())
}

#[tauri::command]
pub async fn eject_payload(
    app: tauri::AppHandle,
    state: State<'_, InjectionState>,
) -> Result<InjectionResult, String> {
    let _ = (app, state);
    Err(UNAVAILABLE.to_string())
}

#[tauri::command]
pub async fn set_emulator_priority(
    state: State<'_, InjectionState>,
    above_normal: bool,
) -> Result<InjectionResult, String> {
    let _ = (state, above_normal);
    Err(UNAVAILABLE.to_string())
}

#[tauri::command]
pub fn set_fps_multiplier(
    app: tauri::AppHandle,
    state: State<'_, InjectionState>,
    multiplier: u32,
) -> Result<u32, String> {
    let _ = (app, state, multiplier);
    Err(UNAVAILABLE.to_string())
}

/// Nothing is ever armed in the open build, so app exit has nothing to disarm.
pub fn shutdown() {}
