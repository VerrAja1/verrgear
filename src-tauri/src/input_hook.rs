//! VERR GEAR — Global low-level keyboard & mouse listener (Fase 2).
//!
//! Windows `SetWindowsHookExW` (`WH_KEYBOARD_LL` + `WH_MOUSE_LL`) berjalan di
//! dedicated thread dengan message pump sendiri. Callback hook seminimal mungkin:
//! validasi + kirim ke channel, lalu emitter thread yang memanggil `app.emit`
//! sehingga latensi input tetap rendah dan UI tidak pernah terblokir.
//!
//! Tidak ada injeksi DLL ke game/emulator — ini murni hook level OS yang legal.

use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter};
use tokio::sync::broadcast;
use tokio::sync::mpsc as async_mpsc;
use windows::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetCursorPos, GetMessageW, GetSystemMetrics, PeekMessageW,
    PostThreadMessageW, SetWindowsHookExW, TranslateMessage, UnhookWindowsHookEx, KBDLLHOOKSTRUCT,
    MSG, MSLLHOOKSTRUCT, PM_NOREMOVE, SM_CXSCREEN, SM_CXVIRTUALSCREEN, SM_CYSCREEN,
    SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, WH_KEYBOARD_LL, WH_MOUSE_LL,
    WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP,
    WM_MOUSEHWHEEL, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_QUIT, WM_RBUTTONDOWN, WM_RBUTTONUP,
    WM_SYSKEYDOWN, WM_SYSKEYUP, WM_XBUTTONDOWN, WM_XBUTTONUP,
};

const MOVE_THROTTLE_MS: u64 = 16;
const POLL_INTERVAL_MS: u64 = 8;
/// Events buffered per broadcast subscriber. A browser source that stalls is
/// told it lagged and re-syncs on the next press instead of stalling the hook.
const BROADCAST_CAPACITY: usize = 256;

/// All keyboard VK codes monitored by the `GetAsyncKeyState` hybrid engine.
const POLLED_KEYS: &[u32] = &[
    0x08, 0x09, 0x0D, 0x13, 0x14, 0x1B, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28,
    0x2C, 0x2D, 0x2E, // Digits 0-9
    0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, // Letters A-Z
    0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4A, 0x4B, 0x4C, 0x4D, 0x4E, 0x4F,
    0x50, 0x51, 0x52, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5A, // Win / Menu / Numpad
    0x5B, 0x5C, 0x5D, 0x60, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6A, 0x6B,
    0x6D, 0x6E, 0x6F, // F1-F12
    0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7A, 0x7B,
    // Locks & Left/Right Modifiers
    0x90, 0x91, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5, // OEM punctuation
    0xBA, 0xBB, 0xBC, 0xBD, 0xBE, 0xBF, 0xC0, 0xDB, 0xDC, 0xDD, 0xDE,
];

/// Mouse button VK codes monitored by the `GetAsyncKeyState` hybrid engine.
const POLLED_MOUSE: &[(u32, &str, &str)] = &[
    (0x01, "MouseLeft", "LMB"),
    (0x02, "MouseRight", "RMB"),
    (0x04, "MouseMiddle", "MMB"),
    (0x05, "MouseX1", "X1"),
    (0x06, "MouseX2", "X2"),
];

// ---------------------------------------------------------------------------
// Payload & status
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug)]
pub struct InputEventPayload {
    /// `key_down` | `key_up` | `mouse_down` | `mouse_up` | `mouse_wheel` | `mouse_move`
    pub kind: String,
    /// Alias matching the standard event contract (`key_down`, `key_up`, `mouse_move`, …)
    pub event_type: String,
    /// W3C-style code (`KeyW`, `Space`, `MouseLeft`, `WheelUp`, …)
    pub code: String,
    /// Uppercase standard key name (`"ESC"`, `"1"`..`"5"`, `"TAB"`, `"Q"`..`"T"`, `"CAPS"`, `"A"`..`"G"`, `"SHIFT"`, `"Z"`..`"B"`, `"CTRL"`, `"ALT"`, `"SPACE"`, `"LMB"`, …)
    pub key: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vk: Option<u32>,
    /// Normalized pointer position 0..1 (mouse_move).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    /// Relative mouse movement delta in screen pixels since last emitted move.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dx: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dy: Option<i32>,
    /// Wheel notches (positive = up / right, negative = down / left).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delta: Option<i32>,
    pub ts: u64,
}

#[derive(Serialize, Clone)]
pub struct InputHookStatus {
    pub running: bool,
    pub emit_mouse_move: bool,
}

// ---------------------------------------------------------------------------
// Globals (single hook instance per app, lock-free hot path inside hooks)
// ---------------------------------------------------------------------------

static RUNNING: AtomicBool = AtomicBool::new(false);
static EMIT_MOUSE_MOVE: AtomicBool = AtomicBool::new(true);
static HOOK_THREAD_ID: AtomicU32 = AtomicU32::new(0);
static LAST_MOVE_TS_MS: AtomicU64 = AtomicU64::new(0);
static HAS_LAST_POS: AtomicBool = AtomicBool::new(false);
static LAST_MOUSE_X: AtomicI32 = AtomicI32::new(0);
static LAST_MOUSE_Y: AtomicI32 = AtomicI32::new(0);
static EMITTER: OnceLock<async_mpsc::UnboundedSender<InputEventPayload>> = OnceLock::new();
/// Fan-out for consumers that are not the webview — currently the OBS Browser
/// Source, which receives the same events over a WebSocket. Unlike `EMITTER`
/// this channel exists before the first press, so a source that connects while
/// the hook is idle still gets everything that happens next.
static BROADCAST: OnceLock<broadcast::Sender<InputEventPayload>> = OnceLock::new();
static HOOK_THREAD: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);
static POLL_THREAD: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);

/// Shared atomic pressed-state bitmap for VK codes 0..=255.
/// Both `WH_KEYBOARD_LL`/`WH_MOUSE_LL` and the `GetAsyncKeyState` poller transition
/// this bitmap atomically so there are zero duplicate events and zero stuck keys.
const FALSE_INIT: AtomicBool = AtomicBool::new(false);
static KEY_STATES: [AtomicBool; 256] = [FALSE_INIT; 256];

fn reset_key_states() {
    for state in &KEY_STATES {
        state.store(false, Ordering::Relaxed);
    }
}

fn emit_key_transition(vk: u32, down: bool) {
    let norm = normalize_vk(vk);
    let idx = (norm as usize) & 0xFF;
    let was_down = KEY_STATES[idx].swap(down, Ordering::AcqRel);
    if was_down == down {
        return;
    }
    let kind = if down { "key_down" } else { "key_up" };
    let (key_code, label) = vk_to_code(norm);
    push_event(InputEventPayload {
        kind: kind.to_string(),
        event_type: kind.to_string(),
        code: key_code,
        key: label.clone(),
        label,
        vk: Some(norm),
        x: None,
        y: None,
        dx: None,
        dy: None,
        delta: None,
        ts: now_ms(),
    });
}

fn emit_mouse_button_transition(vk: u32, btn_code: &str, label: &str, down: bool) {
    let idx = (vk as usize) & 0xFF;
    let was_down = KEY_STATES[idx].swap(down, Ordering::AcqRel);
    if was_down == down {
        return;
    }
    let kind = if down { "mouse_down" } else { "mouse_up" };
    push_event(InputEventPayload {
        kind: kind.to_string(),
        event_type: kind.to_string(),
        code: btn_code.to_string(),
        key: label.to_string(),
        label: label.to_string(),
        vk: Some(vk),
        x: None,
        y: None,
        dx: None,
        dy: None,
        delta: None,
        ts: now_ms(),
    });
}

fn emit_mouse_move(pt_x: i32, pt_y: i32, ts: u64) {
    if !EMIT_MOUSE_MOVE.load(Ordering::Relaxed) {
        return;
    }
    let prev_ts = LAST_MOVE_TS_MS.load(Ordering::Relaxed);
    if ts.saturating_sub(prev_ts) < MOVE_THROTTLE_MS {
        return;
    }
    LAST_MOVE_TS_MS.store(ts, Ordering::Relaxed);
    let (dx, dy) = if HAS_LAST_POS.swap(true, Ordering::Relaxed) {
        let px = LAST_MOUSE_X.swap(pt_x, Ordering::Relaxed);
        let py = LAST_MOUSE_Y.swap(pt_y, Ordering::Relaxed);
        (pt_x - px, pt_y - py)
    } else {
        LAST_MOUSE_X.store(pt_x, Ordering::Relaxed);
        LAST_MOUSE_Y.store(pt_y, Ordering::Relaxed);
        (0, 0)
    };
    let (x, y) = screen_ratio(pt_x, pt_y);
    push_event(InputEventPayload {
        kind: "mouse_move".to_string(),
        event_type: "mouse_move".to_string(),
        code: "MouseMove".to_string(),
        key: "MOVE".to_string(),
        label: String::new(),
        vk: None,
        x: Some(x),
        y: Some(y),
        dx: Some(dx),
        dy: Some(dy),
        delta: None,
        ts,
    });
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn current_status() -> InputHookStatus {
    InputHookStatus {
        running: RUNNING.load(Ordering::SeqCst),
        emit_mouse_move: EMIT_MOUSE_MOVE.load(Ordering::SeqCst),
    }
}

fn emit_status(app: &AppHandle) {
    let _ = app.emit("input-hook-state", current_status());
}

fn push_event(payload: InputEventPayload) {
    let sender = BROADCAST.get_or_init(|| broadcast::channel(BROADCAST_CAPACITY).0);
    // No subscribers is the normal case (nobody opened a browser source).
    let _ = sender.send(payload.clone());
    if let Some(sender) = EMITTER.get() {
        let _ = sender.send(payload);
    }
}

/// A stream of input events for a consumer outside the webview.
pub fn subscribe_events() -> broadcast::Receiver<InputEventPayload> {
    BROADCAST
        .get_or_init(|| broadcast::channel(BROADCAST_CAPACITY).0)
        .subscribe()
}

/// Publishes an event to the broadcast fan-out.
///
/// Exists so the Browser Source socket can be proved end to end without a real
/// global hook installed on the machine running the tests.
#[cfg(test)]
pub fn publish_for_test(payload: InputEventPayload) {
    push_event(payload);
}

/// A minimal `key_down` payload for tests.
#[cfg(test)]
pub fn test_event(code: &str) -> InputEventPayload {
    InputEventPayload {
        kind: "key_down".to_string(),
        event_type: "key_down".to_string(),
        code: code.to_string(),
        key: code.to_string(),
        label: code.to_string(),
        vk: None,
        x: None,
        y: None,
        dx: None,
        dy: None,
        delta: None,
        ts: 1,
    }
}

fn ensure_emitter(app: &AppHandle) {
    if EMITTER.get().is_some() {
        return;
    }
    let (tx, mut rx) = async_mpsc::unbounded_channel::<InputEventPayload>();
    if EMITTER.set(tx).is_ok() {
        let handle = app.clone();
        let _ = thread::Builder::new()
            .name("verrgear-input-emitter".to_string())
            .spawn(move || {
                while let Some(payload) = rx.blocking_recv() {
                    let _ = handle.emit("input-event", &payload);
                }
            });
    }
}

// ---------------------------------------------------------------------------
// Pure VK → W3C code mapping
// ---------------------------------------------------------------------------

fn named(code: &str, label: &str) -> (String, String) {
    (code.to_string(), label.to_string())
}

/// Map a Windows virtual-key code to a W3C `KeyboardEvent.code` and short label.
pub fn vk_to_code(vk: u32) -> (String, String) {
    match vk {
        // Letters
        0x41..=0x5A => {
            let ch = char::from_u32(vk).unwrap_or('A');
            (format!("Key{ch}"), ch.to_string())
        }
        // Top-row digits
        0x30..=0x39 => {
            let ch = char::from_u32(vk).unwrap_or('0');
            (format!("Digit{ch}"), ch.to_string())
        }
        // F1..F24
        0x70..=0x87 => {
            let n = vk - 0x6F;
            (format!("F{n}"), format!("F{n}"))
        }
        // Numpad digits
        0x60..=0x69 => {
            let n = vk - 0x60;
            (format!("Numpad{n}"), format!("Num{n}"))
        }
        0x08 => named("Backspace", "BACKSPACE"),
        0x09 => named("Tab", "TAB"),
        0x0D => named("Enter", "ENTER"),
        0x13 => named("Pause", "PAUSE"),
        0x14 => named("CapsLock", "CAPS"),
        0x1B => named("Escape", "ESC"),
        0x20 => named("Space", "SPACE"),
        0x21 => named("PageUp", "PGUP"),
        0x22 => named("PageDown", "PGDN"),
        0x23 => named("End", "END"),
        0x24 => named("Home", "HOME"),
        0x25 => named("ArrowLeft", "←"),
        0x26 => named("ArrowUp", "↑"),
        0x27 => named("ArrowRight", "→"),
        0x28 => named("ArrowDown", "↓"),
        0x2C => named("PrintScreen", "PRTSC"),
        0x2D => named("Insert", "INS"),
        0x2E => named("Delete", "DEL"),
        0x5B => named("MetaLeft", "WIN"),
        0x5C => named("MetaRight", "WIN"),
        0x5D => named("ContextMenu", "MENU"),
        0x6A => named("NumpadMultiply", "NUM*"),
        0x6B => named("NumpadAdd", "NUM+"),
        0x6D => named("NumpadSubtract", "NUM-"),
        0x6E => named("NumpadDecimal", "NUM."),
        0x6F => named("NumpadDivide", "NUM/"),
        0x90 => named("NumLock", "NUMLK"),
        0x91 => named("ScrollLock", "SCRLK"),
        0xA0 | 0x10 => named("ShiftLeft", "SHIFT"),
        0xA1 => named("ShiftRight", "SHIFT"),
        0xA2 | 0x11 => named("ControlLeft", "CTRL"),
        0xA3 => named("ControlRight", "CTRL"),
        0xA4 | 0x12 => named("AltLeft", "ALT"),
        0xA5 => named("AltRight", "ALT"),
        0xBA => named("Semicolon", ";"),
        0xBB => named("Equal", "="),
        0xBC => named("Comma", ","),
        0xBD => named("Minus", "-"),
        0xBE => named("Period", "."),
        0xBF => named("Slash", "/"),
        0xC0 => named("Backquote", "`"),
        0xDB => named("BracketLeft", "["),
        0xDC => named("Backslash", "\\"),
        0xDD => named("BracketRight", "]"),
        0xDE => named("Quote", "'"),
        other => (format!("VK_{other:02X}"), format!("0x{other:X}")),
    }
}

/// Normalize virtual-key codes that may arrive as generic modifiers.
fn normalize_vk(vk: u32) -> u32 {
    match vk {
        0x10 => 0xA0,
        0x11 => 0xA2,
        0x12 => 0xA4,
        _ => vk,
    }
}

// ---------------------------------------------------------------------------
// Low-level hook callbacks
// ---------------------------------------------------------------------------

unsafe extern "system" fn keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 && RUNNING.load(Ordering::Relaxed) {
        let info = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        let msg = wparam.0 as u32;
        match msg {
            WM_KEYDOWN | WM_SYSKEYDOWN => emit_key_transition(info.vkCode, true),
            WM_KEYUP | WM_SYSKEYUP => emit_key_transition(info.vkCode, false),
            _ => {}
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

fn screen_ratio(x: i32, y: i32) -> (f64, f64) {
    unsafe {
        let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        let (ox, oy, w, h) = if vw > 0 && vh > 0 {
            (vx, vy, vw as f64, vh as f64)
        } else {
            (
                0,
                0,
                GetSystemMetrics(SM_CXSCREEN).max(1) as f64,
                GetSystemMetrics(SM_CYSCREEN).max(1) as f64,
            )
        };
        (
            (((x - ox) as f64) / w).clamp(0.0, 1.0),
            (((y - oy) as f64) / h).clamp(0.0, 1.0),
        )
    }
}

unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 && RUNNING.load(Ordering::Relaxed) {
        let info = &*(lparam.0 as *const MSLLHOOKSTRUCT);
        let msg = wparam.0 as u32;
        let ts = now_ms();
        match msg {
            WM_MOUSEMOVE => {
                emit_mouse_move(info.pt.x, info.pt.y, ts);
            }
            WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_XBUTTONDOWN => {
                let (vk, btn_code, label) = mouse_button_vk_code(msg, info.mouseData);
                emit_mouse_button_transition(vk, btn_code, label, true);
            }
            WM_LBUTTONUP | WM_RBUTTONUP | WM_MBUTTONUP | WM_XBUTTONUP => {
                let (vk, btn_code, label) = mouse_button_vk_code(msg, info.mouseData);
                emit_mouse_button_transition(vk, btn_code, label, false);
            }
            WM_MOUSEWHEEL | WM_MOUSEHWHEEL => {
                let raw = ((info.mouseData >> 16) & 0xFFFF) as u16 as i16 as i32;
                let notches = if raw == 0 { 0 } else { raw / 120 };
                let delta = if notches == 0 { raw.signum() } else { notches };
                let (wheel_code, label) = if msg == WM_MOUSEWHEEL {
                    if delta >= 0 {
                        ("WheelUp", "Scroll ↑")
                    } else {
                        ("WheelDown", "Scroll ↓")
                    }
                } else if delta >= 0 {
                    ("WheelRight", "Scroll →")
                } else {
                    ("WheelLeft", "Scroll ←")
                };
                push_event(InputEventPayload {
                    kind: "mouse_wheel".to_string(),
                    event_type: "mouse_wheel".to_string(),
                    code: wheel_code.to_string(),
                    key: wheel_code.to_ascii_uppercase(),
                    label: label.to_string(),
                    vk: None,
                    x: None,
                    y: None,
                    dx: None,
                    dy: None,
                    delta: Some(delta),
                    ts,
                });
            }
            _ => {}
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

fn mouse_button_vk_code(msg: u32, mouse_data: u32) -> (u32, &'static str, &'static str) {
    match msg {
        WM_LBUTTONDOWN | WM_LBUTTONUP => (0x01, "MouseLeft", "LMB"),
        WM_RBUTTONDOWN | WM_RBUTTONUP => (0x02, "MouseRight", "RMB"),
        WM_MBUTTONDOWN | WM_MBUTTONUP => (0x04, "MouseMiddle", "MMB"),
        WM_XBUTTONDOWN | WM_XBUTTONUP => {
            let xbtn = (mouse_data >> 16) & 0xFFFF;
            if xbtn == 2 {
                (0x06, "MouseX2", "X2")
            } else {
                (0x05, "MouseX1", "X1")
            }
        }
        _ => (0x00, "MouseUnknown", "MOUSE"),
    }
}

#[cfg(test)]
fn mouse_button_code(msg: u32, mouse_data: u32) -> (String, String) {
    let (_, code, label) = mouse_button_vk_code(msg, mouse_data);
    (code.to_string(), label.to_string())
}

// ---------------------------------------------------------------------------
// Hybrid GetAsyncKeyState + GetCursorPos polling thread (~120Hz)
// ---------------------------------------------------------------------------
// Guarantees keyboard & mouse detection even if WH_KEYBOARD_LL is blocked by
// UIPI (elevated games/emulators), swallowed by another hook, or timed out.

fn poll_thread_main() {
    let interval = Duration::from_millis(POLL_INTERVAL_MS);
    let mut last_pt = POINT { x: i32::MIN, y: i32::MIN };

    while RUNNING.load(Ordering::Relaxed) {
        unsafe {
            // 1. Poll every keyboard virtual key
            for &vk in POLLED_KEYS {
                let down = (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0;
                emit_key_transition(vk, down);
            }

            // 2. Poll mouse buttons
            for &(vk, code, label) in POLLED_MOUSE {
                let down = (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0;
                emit_mouse_button_transition(vk, code, label, down);
            }

            // 3. Poll cursor position for smooth tracking
            if EMIT_MOUSE_MOVE.load(Ordering::Relaxed) {
                let mut pt = POINT::default();
                if GetCursorPos(&mut pt).is_ok() && (pt.x != last_pt.x || pt.y != last_pt.y) {
                    last_pt = pt;
                    emit_mouse_move(pt.x, pt.y, now_ms());
                }
            }
        }
        thread::sleep(interval);
    }
}

// ---------------------------------------------------------------------------
// Hook thread
// ---------------------------------------------------------------------------

fn hook_thread_main(ready: mpsc::SyncSender<Result<(), String>>) {
    unsafe {
        // Ensure a Windows message queue exists on this thread before hooks/PostThreadMessageW run.
        let mut msg: MSG = std::mem::zeroed();
        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);

        let module = match GetModuleHandleW(None) {
            Ok(m) => m,
            Err(e) => {
                let _ = ready.send(Err(format!("Gagal mengambil module handle: {e}")));
                return;
            }
        };
        let hinstance = windows::Win32::Foundation::HINSTANCE(module.0);

        let keyboard = match SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), Some(hinstance), 0) {
            Ok(h) => h,
            Err(e) => {
                let _ = ready.send(Err(format!("Gagal memasang keyboard hook: {e}")));
                return;
            }
        };
        let mouse = match SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), Some(hinstance), 0) {
            Ok(h) => h,
            Err(e) => {
                let _ = UnhookWindowsHookEx(keyboard);
                let _ = ready.send(Err(format!("Gagal memasang mouse hook: {e}")));
                return;
            }
        };

        HOOK_THREAD_ID.store(GetCurrentThreadId(), Ordering::SeqCst);
        let _ = ready.send(Ok(()));

        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        let _ = UnhookWindowsHookEx(keyboard);
        let _ = UnhookWindowsHookEx(mouse);
        HOOK_THREAD_ID.store(0, Ordering::SeqCst);
    }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn start_input_hook(app: AppHandle, emit_mouse_move: Option<bool>) -> Result<InputHookStatus, String> {
    let mut thread_guard = HOOK_THREAD
        .lock()
        .map_err(|_| "State hook thread tidak tersedia.".to_string())?;
    if let Some(handle) = thread_guard.as_ref() {
        if !handle.is_finished() {
            if let Some(flag) = emit_mouse_move {
                EMIT_MOUSE_MOVE.store(flag, Ordering::SeqCst);
            }
            emit_status(&app);
            return Ok(current_status());
        }
    }

    ensure_emitter(&app);
    if let Some(flag) = emit_mouse_move {
        EMIT_MOUSE_MOVE.store(flag, Ordering::SeqCst);
    }
    RUNNING.store(true, Ordering::SeqCst);
    reset_key_states();
    LAST_MOVE_TS_MS.store(0, Ordering::Relaxed);
    HAS_LAST_POS.store(false, Ordering::Relaxed);

    // Start the GetAsyncKeyState + GetCursorPos hybrid poller thread
    if let Ok(mut poll_guard) = POLL_THREAD.lock() {
        let needs_spawn = poll_guard
            .as_ref()
            .map(|h| h.is_finished())
            .unwrap_or(true);
        if needs_spawn {
            if let Ok(ph) = thread::Builder::new()
                .name("verrgear-input-poller".to_string())
                .spawn(poll_thread_main)
            {
                *poll_guard = Some(ph);
            }
        }
    }

    let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
    let handle = thread::Builder::new()
        .name("verrgear-input-hook".to_string())
        .spawn(move || hook_thread_main(ready_tx))
        .map_err(|e| {
            RUNNING.store(false, Ordering::SeqCst);
            format!("Gagal membuat thread input hook: {e}")
        })?;

    match ready_rx.recv_timeout(Duration::from_secs(4)) {
        Ok(Ok(())) => {
            *thread_guard = Some(handle);
            emit_status(&app);
            Ok(current_status())
        }
        Ok(Err(e)) => {
            RUNNING.store(false, Ordering::SeqCst);
            let _ = handle.join();
            Err(e)
        }
        Err(_) => {
            RUNNING.store(false, Ordering::SeqCst);
            let tid = HOOK_THREAD_ID.load(Ordering::SeqCst);
            unsafe {
                if tid != 0 {
                    let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
                }
            }
            let _ = handle.join();
            Err("Input hook tidak merespons saat dipasang. Coba lagi.".to_string())
        }
    }
}

fn stop_internal() {
    RUNNING.store(false, Ordering::SeqCst);
    if let Ok(mut guard) = HOOK_THREAD.lock() {
        let tid = HOOK_THREAD_ID.load(Ordering::SeqCst);
        if tid != 0 {
            unsafe {
                let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }
        if let Some(handle) = guard.take() {
            let _ = handle.join();
        }
    }
    if let Ok(mut poll_guard) = POLL_THREAD.lock() {
        if let Some(handle) = poll_guard.take() {
            let _ = handle.join();
        }
    }
    reset_key_states();
    HOOK_THREAD_ID.store(0, Ordering::SeqCst);
}

#[tauri::command]
pub fn stop_input_hook(app: AppHandle) -> Result<InputHookStatus, String> {
    stop_internal();
    emit_status(&app);
    Ok(current_status())
}

#[tauri::command]
pub fn get_input_hook_status() -> InputHookStatus {
    current_status()
}

/// Stop hook saat aplikasi keluar (dipanggil dari tray quit).
pub fn shutdown() {
    stop_internal();
}

// ---------------------------------------------------------------------------
// Unit tests (pure mapping)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_letters_and_digits() {
        assert_eq!(vk_to_code(0x57), ("KeyW".to_string(), "W".to_string()));
        assert_eq!(vk_to_code(0x41), ("KeyA".to_string(), "A".to_string()));
        assert_eq!(vk_to_code(0x30), ("Digit0".to_string(), "0".to_string()));
        assert_eq!(vk_to_code(0x39), ("Digit9".to_string(), "9".to_string()));
    }

    #[test]
    fn maps_special_keys() {
        assert_eq!(vk_to_code(0x20).0, "Space");
        assert_eq!(vk_to_code(0x1B).0, "Escape");
        assert_eq!(vk_to_code(0xA0).0, "ShiftLeft");
        assert_eq!(vk_to_code(0xA3).0, "ControlRight");
        assert_eq!(vk_to_code(0x70).0, "F1");
        assert_eq!(vk_to_code(0x7B).0, "F12");
        assert_eq!(vk_to_code(0x26).0, "ArrowUp");
    }

    #[test]
    fn unknown_vk_has_stable_fallback() {
        let (code, label) = vk_to_code(0xFE);
        assert_eq!(code, "VK_FE");
        assert_eq!(label, "0xFE");
    }

    #[test]
    fn normalizes_generic_modifiers() {
        assert_eq!(normalize_vk(0x10), 0xA0);
        assert_eq!(normalize_vk(0x11), 0xA2);
        assert_eq!(normalize_vk(0x12), 0xA4);
        assert_eq!(normalize_vk(0x57), 0x57);
    }

    #[test]
    fn maps_mouse_buttons() {
        assert_eq!(mouse_button_code(WM_LBUTTONDOWN, 0).0, "MouseLeft");
        assert_eq!(mouse_button_code(WM_RBUTTONUP, 0).0, "MouseRight");
        assert_eq!(mouse_button_code(WM_MBUTTONDOWN, 0).0, "MouseMiddle");
        assert_eq!(mouse_button_code(WM_XBUTTONDOWN, 1 << 16).0, "MouseX1");
        assert_eq!(mouse_button_code(WM_XBUTTONUP, 2 << 16).0, "MouseX2");
    }
}
