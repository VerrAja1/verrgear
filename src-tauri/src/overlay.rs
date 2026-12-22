//! VERR GEAR — Transparent overlay windows (Input Overlay & Studio Overlay) + helpers tray.
//!
//! Semua jendela overlay dibuat dari Rust (bukan dari JS) sehingga tidak butuh
//! permission pembuatan window di frontend. Jendela transparan, tanpa dekorasi,
//! selalu di atas, dan mendukung click-through.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

use crate::optimizer;

pub const INPUT_OVERLAY_LABEL: &str = "input-overlay";
pub const STUDIO_OVERLAY_LABEL: &str = "studio-overlay";
pub const MAIN_WINDOW_LABEL: &str = "main";

/// Window titles are a public contract: OBS lists windows by title, and the UI
/// prints these exact strings in the "Window Capture" instructions. They used to
/// drift apart (the UI showed a hyphen, the OS title used an em dash), so both
/// now come from here and the UI reads them back over `get_overlay_window_titles`.
pub const INPUT_OVERLAY_TITLE: &str = "VERR GEAR - Input Overlay";
pub const STUDIO_OVERLAY_TITLE: &str = "VERR GEAR - Studio Overlay";
const TRAY_ID: &str = "verrgear-tray";
const MENU_SHOW: &str = "tray-show";
const MENU_TOGGLE_OVERLAY: &str = "tray-toggle-overlay";
const MENU_QUICK_CLEAN: &str = "tray-quick-clean";
const MENU_QUIT: &str = "tray-quit";

const OBS_TEMPLATE: &str = include_str!("../templates/obs-overlay.html");

// ---------------------------------------------------------------------------
// State & payloads
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CustomSprites {
    #[serde(default)]
    pub idle: String,
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub mouse: String,
    #[serde(default)]
    pub both: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayConfig {
    /// `full` (Full Keyboard + Mouse) atau `wasd` (WASD Minimalis).
    pub layout: String,
    /// `dark` atau `light`.
    pub theme: String,
    pub show_trail: bool,
    /// `bongo_mver` | `umeru` | `bongo` | `bongo_desk` | `leobog` | `custom`.
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default)]
    pub custom_sprites: CustomSprites,
    #[serde(default)]
    pub custom_url: String,
    #[serde(default)]
    pub key_bg: String,
    #[serde(default)]
    pub key_active: String,
    #[serde(default)]
    pub glow_color: String,
    #[serde(default = "default_opacity")]
    pub opacity: f32,
    #[serde(default)]
    pub show_cps: bool,
    #[serde(default)]
    pub show_nohboard: bool,
    /// Whole-canvas shift in % of the overlay canvas (clamped ±60).
    #[serde(default)]
    pub offset_x: f64,
    #[serde(default)]
    pub offset_y: f64,
    /// Whole-canvas scale around its centre (0.4..=2.5).
    #[serde(default = "default_scale")]
    pub scale: f64,
    /// Typing-hand layer shift in % of the canvas (clamped ±50).
    #[serde(default)]
    pub hand_offset_x: f64,
    #[serde(default)]
    pub hand_offset_y: f64,
    /// Character (bust + raised hand) shift in % of the canvas (clamped ±50).
    #[serde(default)]
    pub l2d_offset_x: f64,
    #[serde(default)]
    pub l2d_offset_y: f64,
    /// Character scale around the canvas centre (0.4..=2.5).
    #[serde(default = "default_scale")]
    pub l2d_scale: f64,
}

fn default_mode() -> String {
    // The primary model is the Bongo Cat Mver pack from BONGOUMERUSOURCE.
    "bongo_mver".to_string()
}
fn default_opacity() -> f32 {
    1.0
}
fn default_scale() -> f64 {
    1.0
}

impl Default for OverlayConfig {
    fn default() -> Self {
        Self {
            layout: "full".to_string(),
            theme: "dark".to_string(),
            show_trail: true,
            mode: default_mode(),
            custom_sprites: CustomSprites::default(),
            custom_url: String::new(),
            key_bg: String::new(),
            key_active: String::new(),
            glow_color: String::new(),
            opacity: 1.0,
            show_cps: false,
            show_nohboard: false,
            offset_x: 0.0,
            offset_y: 0.0,
            scale: 1.0,
            hand_offset_x: 0.0,
            hand_offset_y: 0.0,
            l2d_offset_x: 0.0,
            l2d_offset_y: 0.0,
            l2d_scale: 1.0,
        }
    }
}

/// Bounds shared with `OVERLAY_ADJUST_LIMITS` in `src/lib/tauri.ts`.
const ADJUST_OFFSET_LIMIT: f64 = 60.0;
const ADJUST_HAND_LIMIT: f64 = 50.0;
const ADJUST_SCALE_MIN: f64 = 0.4;
const ADJUST_SCALE_MAX: f64 = 2.5;

fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        fallback
    }
}

fn clamp_offset(value: f64, limit: f64) -> f64 {
    let rounded = (finite_or(value, 0.0) * 100.0).round() / 100.0;
    rounded.clamp(-limit, limit)
}

fn clamp_scale(value: f64) -> f64 {
    let rounded = (finite_or(value, 1.0) * 1000.0).round() / 1000.0;
    rounded.clamp(ADJUST_SCALE_MIN, ADJUST_SCALE_MAX)
}

pub struct OverlayState {
    pub click_through: AtomicBool,
    pub config: Mutex<OverlayConfig>,
}

impl Default for OverlayState {
    fn default() -> Self {
        Self {
            // Click-through starts OFF for the Input Overlay. A window that is
            // created already ignoring the cursor cannot be moved, resized or
            // clicked at all, which is what made the overlay feel "stuck" after
            // the first open. The page turns it on from a user toggle after the
            // window has actually mounted.
            click_through: AtomicBool::new(false),
            config: Mutex::new(OverlayConfig::default()),
        }
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct OverlayStatus {
    pub open: bool,
    pub click_through: bool,
    pub label: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OverlayStateEvent {
    pub open: bool,
    pub click_through: bool,
    pub studio_open: bool,
}

/// The exact `title` each overlay window is created with (the string OBS lists
/// in Window Capture). Sent to the UI so instructions can never show a title the
/// OS does not actually use.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OverlayWindowTitles {
    pub input: String,
    pub studio: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StudioTestAlert {
    pub donor_name: String,
    pub amount: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u32>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ObsExportResult {
    pub file_path: String,
    pub file_url: String,
    pub bytes: usize,
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn current_config(state: &OverlayState) -> Result<OverlayConfig, String> {
    // Poison-tolerant: a panic elsewhere must never turn the overlay config into
    // a permanent "tidak tersedia" error for every later command.
    Ok(state
        .config
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone())
}

fn store_config(state: &OverlayState, next: OverlayConfig) {
    let mut guard = state
        .config
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *guard = next;
}

fn status_for(app: &AppHandle, state: &OverlayState, label: &str) -> OverlayStatus {
    OverlayStatus {
        open: app.get_webview_window(label).is_some(),
        click_through: state.click_through.load(Ordering::SeqCst),
        label: label.to_string(),
    }
}

fn emit_overlay_state(app: &AppHandle, state: &OverlayState) {
    let payload = OverlayStateEvent {
        open: app.get_webview_window(INPUT_OVERLAY_LABEL).is_some(),
        click_through: state.click_through.load(Ordering::SeqCst),
        studio_open: app.get_webview_window(STUDIO_OVERLAY_LABEL).is_some(),
    };
    let _ = app.emit("overlay-state", payload);
}

/// Emit status overlay terbaru (dipakai saat jendela overlay ditutup dari sisi OS).
pub fn emit_overlay_state_event(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    emit_overlay_state(app, &state);
}

/// Applies click-through. **Non-fatal by contract**: `set_ignore_cursor_events`
/// can be refused by the OS (UIPI, older WebView2, a window that is mid-recreate),
/// and that must never stop the overlay from being shown or reported, because the
/// caller's error path used to skip `.show()` entirely — the window existed, was
/// invisible, and the page looked "dead".
fn apply_click_through(window: &WebviewWindow, ignore: bool) -> Result<(), String> {
    window
        .set_ignore_cursor_events(ignore)
        .map_err(|e| format!("Gagal mengatur mode click-through overlay: {e}"))
}

/// Same as [`apply_click_through`] but only logs. Use inside open/reveal paths.
fn try_apply_click_through(window: &WebviewWindow, ignore: bool) {
    if let Err(err) = window.set_ignore_cursor_events(ignore) {
        eprintln!("[verrgear:overlay] set_ignore_cursor_events({ignore}) dilewati: {err}");
    }
}

/// Pure clamp math: keep `win` fully inside `area` without ever growing it.
/// Returns `(x, y, width, height)`. Extracted so it can be unit-tested without a
/// real window — off-screen overlays happen after monitor unplug / DPI changes.
fn clamp_rect(
    area_pos: (f64, f64),
    area_size: (f64, f64),
    win_pos: (f64, f64),
    win_size: (f64, f64),
) -> (f64, f64, f64, f64) {
    let (ax, ay) = area_pos;
    let (aw, ah) = area_size;
    let (wx, wy) = win_pos;
    let (ww, wh) = win_size;

    let width = ww.min(aw).max(1.0);
    let height = wh.min(ah).max(1.0);
    let max_x = (ax + aw - width).max(ax);
    let max_y = (ay + ah - height).max(ay);

    (wx.clamp(ax, max_x), wy.clamp(ay, max_y), width, height)
}

/// Clamp an overlay window to the monitor it currently sits on (falling back to
/// the primary monitor). Stops an overlay from being stranded off-screen after a
/// resolution change, a DPI change, or unplugging the monitor it was dragged to.
fn clamp_to_monitor(window: &WebviewWindow) -> Result<(), String> {
    let monitor = match window.current_monitor() {
        Ok(Some(m)) => Some(m),
        _ => window.primary_monitor().ok().flatten(),
    };
    let Some(monitor) = monitor else {
        return Ok(());
    };

    let scale = monitor.scale_factor().max(0.1);
    let area_pos = monitor.position().to_logical::<f64>(scale);
    let area_size = monitor.size().to_logical::<f64>(scale);

    let win_pos = match window.outer_position() {
        Ok(p) => p.to_logical::<f64>(scale),
        Err(_) => return Ok(()),
    };
    let win_size = match window.inner_size() {
        Ok(s) => s.to_logical::<f64>(scale),
        Err(_) => return Ok(()),
    };

    let (x, y, width, height) = clamp_rect(
        (area_pos.x, area_pos.y),
        (area_size.width, area_size.height),
        (win_pos.x, win_pos.y),
        (win_size.width, win_size.height),
    );

    if (width - win_size.width).abs() > 0.5 || (height - win_size.height).abs() > 0.5 {
        let _ = window.set_size(tauri::LogicalSize::new(width, height));
    }
    if (x - win_pos.x).abs() > 0.5 || (y - win_pos.y).abs() > 0.5 {
        let _ = window.set_position(tauri::LogicalPosition::new(x, y));
    }
    Ok(())
}

/// Safe reveal order used by both overlays:
/// clamp to the active monitor first (a window created on an unplugged display
/// stays off-screen otherwise), then `.show()`, then `.unminimize()` and
/// `.set_focus()`, and only then touch click-through.
///
/// `.unminimize()` is not optional: an overlay that the user minimized (or that
/// the shell minimized with the main window) still reports `open == true`, so a
/// bare `.show()` left it in the taskbar and the button looked like a no-op.
/// `.set_focus()` is what brings that window in front of the game/OBS preview.
///
/// Only `.show()` is fatal — it means the window genuinely cannot be presented,
/// so the window is closed again and the caller's status stays truthful. Clamp,
/// unminimize and focus are best-effort and never block the reveal; their errors
/// are logged because a hidden failure here is exactly what made the old code
/// look like it "did nothing".
fn reveal_overlay(window: &WebviewWindow, title: &str) -> Result<(), String> {
    if let Err(err) = clamp_to_monitor(window) {
        eprintln!("[verrgear:overlay] clamp ke monitor untuk {title} dilewati: {err}");
    }
    if let Err(e) = window.show() {
        let _ = window.close();
        return Err(format!("Jendela {title} gagal ditampilkan: {e}"));
    }
    if let Err(e) = window.unminimize() {
        eprintln!("[verrgear:overlay] unminimize {title} dilewati: {e}");
    }
    if let Err(e) = window.set_focus() {
        eprintln!("[verrgear:overlay] set_focus {title} dilewati: {e}");
    }
    // `show()` returning Ok is not proof the window reached the screen: the shell
    // can still hold it minimized, and a window created while the app was
    // starting keeps `visible == false`. Re-assert and verify so the caller gets a
    // real error instead of a button that looks like a no-op.
    if !window.is_visible().unwrap_or(false) {
        eprintln!("[verrgear:overlay] {title} masih tidak terlihat setelah show(), paksa tampil ulang");
        let _ = window.unminimize();
        let _ = window.show();
        if !window.is_visible().unwrap_or(false) {
            return Err(format!(
                "Jendela {title} dibuat tetapi tidak bisa ditampilkan (masih tersembunyi/minimized). \
                 Coba minimize lalu restore aplikasi, atau tutup dan buka ulang overlay."
            ));
        }
    }
    eprintln!(
        "[verrgear:overlay] reveal {title} ok visible={:?} pos={:?} size={:?}",
        window.is_visible(),
        window.outer_position(),
        window.inner_size()
    );
    Ok(())
}

fn open_input_overlay_internal(app: &AppHandle, state: &OverlayState) -> Result<OverlayStatus, String> {
    let click_through = state.click_through.load(Ordering::SeqCst);
    let config = current_config(state)?;

    if let Some(window) = app.get_webview_window(INPUT_OVERLAY_LABEL) {
        reveal_overlay(&window, INPUT_OVERLAY_TITLE)?;
        try_apply_click_through(&window, click_through);
        let _ = window.emit("overlay-config", &config);
        return Ok(status_for(app, state, INPUT_OVERLAY_LABEL));
    }

    let window = WebviewWindowBuilder::new(
        app,
        INPUT_OVERLAY_LABEL,
        WebviewUrl::App("index.html?window=overlay".into()),
    )
    .title(INPUT_OVERLAY_TITLE)
    .inner_size(900.0, 320.0)
    .min_inner_size(320.0, 120.0)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    // A taskbar entry is the only way back to an overlay that ended up behind a
    // fullscreen game or off-screen, so the Input Overlay keeps one (`false`
    // means "do not hide it"). It is independent from OBS Window Capture: OBS
    // matches the exact title below and never needs the overlay to be hidden.
    .skip_taskbar(false)
    .shadow(false)
    .resizable(true)
    .focused(false)
    .center()
    .visible(false)
    .build()
    .map_err(|e| format!("Gagal membuat jendela Input Overlay: {e}"))?;

    // An explicit non-zero size before the first paint stops WebView2 from
    // flashing a 0x0 surface (which reads as "nothing happened").
    if let Err(e) = window.set_size(tauri::LogicalSize::new(900.0f64, 320.0f64)) {
        eprintln!("[verrgear:overlay] set_size awal Input Overlay dilewati: {e}");
    }

    reveal_overlay(&window, INPUT_OVERLAY_TITLE)?;
    try_apply_click_through(&window, click_through);
    let _ = window.emit("overlay-config", &config);
    Ok(status_for(app, state, INPUT_OVERLAY_LABEL))
}

fn close_input_overlay_internal(app: &AppHandle, state: &OverlayState) -> Result<OverlayStatus, String> {
    if let Some(window) = app.get_webview_window(INPUT_OVERLAY_LABEL) {
        window
            .close()
            .map_err(|e| format!("Gagal menutup jendela Input Overlay: {e}"))?;
    }
    Ok(status_for(app, state, INPUT_OVERLAY_LABEL))
}

// ---------------------------------------------------------------------------
// Input overlay commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn open_overlay_window(
    app: AppHandle,
    state: State<'_, OverlayState>,
) -> Result<OverlayStatus, String> {
    let result = open_input_overlay_internal(&app, &state);
    emit_overlay_state(&app, &state);
    result
}

#[tauri::command]
pub fn close_overlay_window(
    app: AppHandle,
    state: State<'_, OverlayState>,
) -> Result<OverlayStatus, String> {
    let result = close_input_overlay_internal(&app, &state);
    emit_overlay_state(&app, &state);
    result
}

#[tauri::command]
pub fn set_overlay_clickthrough(
    app: AppHandle,
    state: State<'_, OverlayState>,
    ignore: bool,
) -> Result<OverlayStatus, String> {
    if let Some(window) = app.get_webview_window(INPUT_OVERLAY_LABEL) {
        apply_click_through(&window, ignore)?;
    }
    state.click_through.store(ignore, Ordering::SeqCst);
    emit_overlay_state(&app, &state);
    Ok(status_for(&app, &state, INPUT_OVERLAY_LABEL))
}

#[tauri::command]
pub fn is_overlay_open(app: AppHandle) -> bool {
    app.get_webview_window(INPUT_OVERLAY_LABEL).is_some()
}

#[tauri::command]
pub fn get_overlay_status(app: AppHandle, state: State<'_, OverlayState>) -> OverlayStatus {
    status_for(&app, &state, INPUT_OVERLAY_LABEL)
}

#[tauri::command]
pub fn update_overlay_config(
    app: AppHandle,
    state: State<'_, OverlayState>,
    config: OverlayConfig,
) -> Result<OverlayConfig, String> {
    let layout = config.layout.trim().to_ascii_lowercase();
    let theme = config.theme.trim().to_ascii_lowercase();
    if layout != "full" && layout != "wasd" {
        return Err("Layout overlay tidak dikenal. Pilih Full Keyboard + Mouse atau WASD Minimalis.".to_string());
    }
    if theme != "dark" && theme != "light" {
        return Err("Tema overlay tidak dikenal. Pilih Dark Minimalis atau Light Minimalis.".to_string());
    }
    let cleaned = OverlayConfig {
        layout,
        theme,
        show_trail: config.show_trail,
        // `classic` was the NohBoard mode and `umaru`/`chibi` were the retired
        // character packs; old saved configs still say so, and both map onto a
        // mode that exists today rather than snapping back to the default.
        mode: match config.mode.trim().to_ascii_lowercase().as_str() {
            "bongo_mver" => "bongo_mver".to_string(),
            "umeru" | "uremu" | "bongo_umeru" => "umeru".to_string(),
            "bongo" => "bongo".to_string(),
            "bongo_desk" => "bongo_desk".to_string(),
            "leobog" => "leobog".to_string(),
            "custom" => "custom".to_string(),
            "umaru" | "chibi" => "bongo".to_string(),
            _ => "bongo_mver".to_string(),
        },
        custom_sprites: config.custom_sprites,
        custom_url: config.custom_url,
        key_bg: config.key_bg,
        key_active: config.key_active,
        glow_color: config.glow_color,
        opacity: config.opacity.clamp(0.2, 1.0),
        show_cps: config.show_cps,
        show_nohboard: config.show_nohboard,
        offset_x: clamp_offset(config.offset_x, ADJUST_OFFSET_LIMIT),
        offset_y: clamp_offset(config.offset_y, ADJUST_OFFSET_LIMIT),
        scale: clamp_scale(config.scale),
        hand_offset_x: clamp_offset(config.hand_offset_x, ADJUST_HAND_LIMIT),
        hand_offset_y: clamp_offset(config.hand_offset_y, ADJUST_HAND_LIMIT),
        l2d_offset_x: clamp_offset(config.l2d_offset_x, ADJUST_HAND_LIMIT),
        l2d_offset_y: clamp_offset(config.l2d_offset_y, ADJUST_HAND_LIMIT),
        l2d_scale: clamp_scale(config.l2d_scale),
    };
    {
        store_config(&state, cleaned.clone());
    }
    let _ = app.emit("overlay-config", &cleaned);
    Ok(cleaned)
}

#[tauri::command]
pub fn get_overlay_config(state: State<'_, OverlayState>) -> Result<OverlayConfig, String> {
    current_config(&state)
}

/// Titles the OS actually uses for both overlays (read back by the UI so the OBS
/// Window Capture instructions can never name a window that does not exist).
#[tauri::command]
pub fn get_overlay_window_titles() -> OverlayWindowTitles {
    OverlayWindowTitles {
        input: INPUT_OVERLAY_TITLE.to_string(),
        studio: STUDIO_OVERLAY_TITLE.to_string(),
    }
}

// ---------------------------------------------------------------------------
// Studio overlay window commands
// ---------------------------------------------------------------------------

fn sanitize_token(token: &str) -> String {
    token
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect()
}

#[tauri::command]
pub fn open_studio_overlay_window(
    app: AppHandle,
    state: State<'_, OverlayState>,
    token: String,
) -> Result<OverlayStatus, String> {
    let token = sanitize_token(&token);
    if token.is_empty() {
        return Err("Token overlay belum tersedia. Muat ulang tab Studio Overlay terlebih dahulu.".to_string());
    }

    if let Some(window) = app.get_webview_window(STUDIO_OVERLAY_LABEL) {
        reveal_overlay(&window, STUDIO_OVERLAY_TITLE)?;
        try_apply_click_through(&window, true);
        let _ = window.emit("studio-token-updated", &token);
        emit_overlay_state(&app, &state);
        return Ok(OverlayStatus {
            open: true,
            click_through: true,
            label: STUDIO_OVERLAY_LABEL.to_string(),
        });
    }

    let url = format!("index.html?window=studio-overlay&token={token}");
    let window = WebviewWindowBuilder::new(&app, STUDIO_OVERLAY_LABEL, WebviewUrl::App(url.into()))
        .title(STUDIO_OVERLAY_TITLE)
        .inner_size(520.0, 760.0)
        .min_inner_size(320.0, 360.0)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(true)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| format!("Gagal membuat jendela Studio Overlay: {e}"))?;

    reveal_overlay(&window, STUDIO_OVERLAY_TITLE)?;
    try_apply_click_through(&window, true);
    emit_overlay_state(&app, &state);

    Ok(OverlayStatus {
        open: true,
        click_through: true,
        label: STUDIO_OVERLAY_LABEL.to_string(),
    })
}

#[tauri::command]
pub fn close_studio_overlay_window(
    app: AppHandle,
    state: State<'_, OverlayState>,
) -> Result<OverlayStatus, String> {
    if let Some(window) = app.get_webview_window(STUDIO_OVERLAY_LABEL) {
        window
            .close()
            .map_err(|e| format!("Gagal menutup jendela Studio Overlay: {e}"))?;
    }
    emit_overlay_state(&app, &state);
    Ok(OverlayStatus {
        open: false,
        click_through: true,
        label: STUDIO_OVERLAY_LABEL.to_string(),
    })
}

#[tauri::command]
pub fn is_studio_overlay_open(app: AppHandle) -> bool {
    app.get_webview_window(STUDIO_OVERLAY_LABEL).is_some()
}

#[tauri::command]
pub fn notify_studio_overlay(app: AppHandle, alert: StudioTestAlert) -> Result<(), String> {
    app.emit("studio-test-alert", &alert)
        .map_err(|e| format!("Gagal mengirim test alert ke jendela overlay: {e}"))
}

// ---------------------------------------------------------------------------
// OBS standalone overlay export (works directly in OBS Browser Source)
// ---------------------------------------------------------------------------

fn escape_json_for_script(value: &str) -> String {
    serde_json::to_string(value)
        .unwrap_or_else(|_| "\"\"".to_string())
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026")
}

fn build_obs_html(supabase_url: &str, anon_key: &str, token: &str) -> Result<String, String> {
    let base = supabase_url.trim().trim_end_matches('/');
    if !(base.starts_with("https://") || base.starts_with("http://localhost") || base.starts_with("http://127.0.0.1")) {
        return Err("URL Supabase tidak valid. Gunakan URL proyek https://<ref>.supabase.co.".to_string());
    }
    if anon_key.trim().is_empty() {
        return Err("Publishable key Supabase tidak tersedia untuk ekspor overlay.".to_string());
    }
    let rest_url = format!("{base}/rest/v1/rpc/get_overlay_snapshot");
    let mark_url = format!("{base}/rest/v1/rpc/mark_donation_played");
    let config_json = format!(
        "{{\"restUrl\":{},\"markUrl\":{},\"anonKey\":{},\"token\":{}}}",
        escape_json_for_script(&rest_url),
        escape_json_for_script(&mark_url),
        escape_json_for_script(anon_key.trim()),
        escape_json_for_script(token),
    );
    Ok(OBS_TEMPLATE.replace("__VERRGEAR_CONFIG__", &config_json))
}

#[tauri::command]
pub fn export_obs_overlay(
    app: AppHandle,
    token: String,
    supabase_url: String,
    supabase_anon_key: String,
) -> Result<ObsExportResult, String> {
    let token = sanitize_token(&token);
    if token.is_empty() {
        return Err("Token overlay belum tersedia. Muat ulang tab Studio Overlay terlebih dahulu.".to_string());
    }
    let html = build_obs_html(&supabase_url, &supabase_anon_key, &token)?;

    let base_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Folder data aplikasi tidak tersedia: {e}"))?;
    let out_dir: PathBuf = base_dir.join("obs-overlay");
    fs::create_dir_all(&out_dir)
        .map_err(|e| format!("Gagal membuat folder ekspor overlay: {e}"))?;

    let short: String = token.chars().take(8).collect();
    let file_path = out_dir.join(format!("verrgear-overlay-{short}.html"));
    fs::write(&file_path, html.as_bytes())
        .map_err(|e| format!("Gagal menulis file overlay OBS: {e}"))?;

    let path_str = file_path.to_string_lossy().replace('\\', "/");
    let encoded = path_str
        .replace(' ', "%20")
        .replace('#', "%23")
        .trim_start_matches('/')
        .to_string();
    let file_url = format!("file:///{encoded}");

    Ok(ObsExportResult {
        file_path: file_path.to_string_lossy().to_string(),
        file_url,
        bytes: html.len(),
    })
}

// ---------------------------------------------------------------------------
// System Tray helpers
// ---------------------------------------------------------------------------

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn toggle_input_overlay(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    if app.get_webview_window(INPUT_OVERLAY_LABEL).is_some() {
        let _ = close_input_overlay_internal(app, &state);
    } else {
        let _ = open_input_overlay_internal(app, &state);
    }
    emit_overlay_state(app, &state);
}

pub fn toggle_overlay_clickthrough(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    let next = !state.click_through.load(Ordering::SeqCst);
    if let Some(window) = app.get_webview_window(INPUT_OVERLAY_LABEL) {
        let _ = apply_click_through(&window, next);
    }
    state.click_through.store(next, Ordering::SeqCst);
    emit_overlay_state(app, &state);
}

/// Quick Clean dari tray / hotkey global: temp + RAM di background, hasil di-emit
/// sebagai `quick-clean-result` agar UI menampilkan toast.
pub fn run_quick_clean(app: &AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let payload = match tauri::async_runtime::spawn_blocking(optimizer::quick_clean_blocking).await {
            Ok(result) => result,
            Err(e) => optimizer::QuickCleanResult {
                ok: false,
                deleted_files: 0,
                freed_mb: 0.0,
                ram_freed_mb: 0.0,
                requires_admin: false,
                message: format!("Quick Clean gagal dijalankan: {e}"),
                completed_at_ms: optimizer::now_ms(),
            },
        };
        let _ = handle.emit("quick-clean-result", &payload);
    });
}

pub fn quit_app(app: &AppHandle) {
    crate::input_hook::shutdown();
    crate::injection::shutdown();
    crate::tweaks::shutdown();
    crate::overlay_stream::shutdown(&app.state::<crate::overlay_stream::OverlayStreamState>());
    app.exit(0);
}

// ---------------------------------------------------------------------------
// JS-callable wrappers for the tray / hotkey actions
// ---------------------------------------------------------------------------
//
// The tray and the global shortcuts drive these same helpers, but the frontend
// (LAN stream deck, command palette) had no way to trigger them. These are thin
// wrappers so there is exactly one implementation per action.

#[tauri::command]
pub fn toggle_input_overlay_window(app: AppHandle) {
    toggle_input_overlay(&app);
}

#[tauri::command]
pub fn toggle_overlay_clickthrough_mode(app: AppHandle) {
    toggle_overlay_clickthrough(&app);
}

// ---------------------------------------------------------------------------
// Tray setup
// ---------------------------------------------------------------------------

pub fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let show_item = MenuItem::with_id(app, MENU_SHOW, "Buka VERRGEAR", true, None::<&str>)?;
    let overlay_item = MenuItem::with_id(
        app,
        MENU_TOGGLE_OVERLAY,
        "Toggle Input Overlay",
        true,
        None::<&str>,
    )?;
    let clean_item = MenuItem::with_id(
        app,
        MENU_QUICK_CLEAN,
        "Quick Clean RAM/Temp",
        true,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "Keluar", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[&show_item, &overlay_item, &clean_item, &separator, &quit_item],
    )?;

    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("VERR GEAR — Streamer & Gaming Utility Hub")
        .on_menu_event(|app, event| match event.id.as_ref() {
            MENU_SHOW => {
                show_main_window(app);
                let _ = app.emit(
                    "tray-navigate",
                    serde_json::json!({ "page": "dashboard" }),
                );
            }
            MENU_TOGGLE_OVERLAY => toggle_input_overlay(app),
            MENU_QUICK_CLEAN => run_quick_clean(app),
            MENU_QUIT => quit_app(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }

    tray.build(app)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_tokens() {
        assert_eq!(sanitize_token("  abc123-_-XYZ  "), "abc123XYZ");
        assert_eq!(sanitize_token("../../etc"), "etc");
        assert_eq!(sanitize_token(""), "");
    }

    #[test]
    fn builds_obs_html_with_config() {
        let html = build_obs_html("https://example.supabase.co/", "anon-key", "tok123").unwrap();
        assert!(!html.contains("__VERRGEAR_CONFIG__"));
        assert!(html.contains("https://example.supabase.co/rest/v1/rpc/get_overlay_snapshot"));
        assert!(html.contains("\"token\":\"tok123\""));
        assert!(html.contains("\"anonKey\":\"anon-key\""));
    }

    #[test]
    fn rejects_invalid_supabase_url() {
        assert!(build_obs_html("javascript:alert(1)", "anon", "tok").is_err());
        assert!(build_obs_html("https://ok.supabase.co", "", "tok").is_err());
    }

    #[test]
    fn escapes_script_breaking_characters() {
        let out = escape_json_for_script("</script><script>");
        assert!(!out.contains("</script>"));
        assert!(out.contains("\\u003c"));
    }

    #[test]
    fn default_overlay_config_is_sane() {
        let cfg = OverlayConfig::default();
        assert_eq!(cfg.layout, "full");
        assert_eq!(cfg.theme, "dark");
        assert!(cfg.show_trail);
        assert_eq!(cfg.offset_x, 0.0);
        assert_eq!(cfg.offset_y, 0.0);
        assert_eq!(cfg.scale, 1.0);
        assert_eq!(cfg.hand_offset_x, 0.0);
        assert_eq!(cfg.l2d_offset_y, 0.0);
        assert_eq!(cfg.l2d_scale, 1.0);
    }

    #[test]
    fn position_adjustments_clamp_and_guard_non_finite_values() {
        assert_eq!(clamp_offset(120.0, ADJUST_OFFSET_LIMIT), 60.0);
        assert_eq!(clamp_offset(-999.0, ADJUST_HAND_LIMIT), -50.0);
        assert_eq!(clamp_offset(3.456, ADJUST_OFFSET_LIMIT), 3.46);
        assert_eq!(clamp_offset(f64::NAN, ADJUST_OFFSET_LIMIT), 0.0);
        assert_eq!(clamp_scale(0.1), ADJUST_SCALE_MIN);
        assert_eq!(clamp_scale(9.0), ADJUST_SCALE_MAX);
        assert_eq!(clamp_scale(1.2345), 1.235);
        assert_eq!(clamp_scale(f64::INFINITY), 1.0);
    }

    #[test]
    fn clamp_rect_pulls_offscreen_window_back_in() {
        // Window dragged past the right/bottom edge of a 1920x1080 monitor.
        let (x, y, w, h) = clamp_rect((0.0, 0.0), (1920.0, 1080.0), (1900.0, 1000.0), (900.0, 320.0));
        assert_eq!((x, y), (1020.0, 760.0));
        assert_eq!((w, h), (900.0, 320.0));
    }

    #[test]
    fn clamp_rect_handles_negative_monitor_origin() {
        // Secondary monitor to the left of the primary: origin is negative.
        let (x, y, _, _) =
            clamp_rect((-1920.0, 0.0), (1920.0, 1080.0), (-2500.0, -50.0), (900.0, 320.0));
        assert_eq!((x, y), (-1920.0, 0.0));
    }

    #[test]
    fn clamp_rect_shrinks_oversized_window() {
        let (_, _, w, h) = clamp_rect((0.0, 0.0), (1280.0, 720.0), (0.0, 0.0), (4000.0, 3000.0));
        assert_eq!((w, h), (1280.0, 720.0));
    }

    #[test]
    fn clamp_rect_leaves_a_fitting_window_untouched() {
        let (x, y, w, h) = clamp_rect((0.0, 0.0), (1920.0, 1080.0), (100.0, 200.0), (900.0, 320.0));
        assert_eq!((x, y, w, h), (100.0, 200.0, 900.0, 320.0));
    }
}
