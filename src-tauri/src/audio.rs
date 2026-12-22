//! VERR GEAR — Microphone mute toggle (Windows Core Audio).
//!
//! Drives the *default capture endpoint* mute flag through `IAudioEndpointVolume`,
//! which is exactly what the Windows volume flyout does — no audio driver hooking,
//! no virtual cable, nothing that anti-cheat would object to.
//!
//! COM is initialized per call on this thread with `COINIT_MULTITHREADED`. If the
//! thread already joined an apartment, `RPC_E_CHANGED_MODE` is treated as "already
//! initialized" instead of a failure, and `CoUninitialize` is only called when we
//! were the one who initialized.

use serde::Serialize;

use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{
    eCapture, eConsole, IMMDeviceEnumerator, MMDeviceEnumerator,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MicMuteStatus {
    pub muted: bool,
    pub device: String,
}

struct ComGuard {
    should_uninit: bool,
}

impl ComGuard {
    fn new() -> Self {
        // S_OK / S_FALSE => we own the init. RPC_E_CHANGED_MODE => someone else did.
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Self {
            should_uninit: hr.is_ok(),
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe { CoUninitialize() };
        }
    }
}

fn default_capture_volume() -> Result<(IAudioEndpointVolume, String), String> {
    let _guard = ComGuard::new();
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| {
                format!("Gagal membuka enumerator audio Windows: {e}. Pastikan ada device input aktif.")
            })?;

        let device = enumerator.GetDefaultAudioEndpoint(eCapture, eConsole).map_err(|e| {
            format!("Tidak ada mikrofon default yang aktif: {e}.")
        })?;

        let mut device_name = String::from("Default microphone");
        if let Ok(id) = device.GetId() {
            let raw = id.to_string().unwrap_or_default();
            if let Some(tail) = raw.rsplit('.').next() {
                if !tail.trim().is_empty() {
                    device_name = format!("Default microphone ({tail})");
                }
            }
        }

        let volume: IAudioEndpointVolume = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("Gagal mengakses kontrol volume mikrofon: {e}"))?;

        Ok((volume, device_name))
    }
}

fn read_muted() -> Result<MicMuteStatus, String> {
    let (volume, device) = default_capture_volume()?;
    let muted = unsafe { volume.GetMute() }
        .map_err(|e| format!("Gagal membaca status mute mikrofon: {e}"))?
        .as_bool();
    Ok(MicMuteStatus { muted, device })
}

fn set_muted(muted: bool) -> Result<MicMuteStatus, String> {
    let (volume, device) = default_capture_volume()?;
    unsafe { volume.SetMute(muted, std::ptr::null()) }
        .map_err(|e| format!("Gagal mengubah status mute mikrofon: {e}"))?;
    let now = unsafe { volume.GetMute() }
        .map_err(|e| format!("Gagal memverifikasi status mute mikrofon: {e}"))?
        .as_bool();
    Ok(MicMuteStatus {
        muted: now,
        device,
    })
}

#[tauri::command]
pub async fn get_mic_mute() -> Result<MicMuteStatus, String> {
    tauri::async_runtime::spawn_blocking(read_muted)
        .await
        .map_err(|e| format!("Task audio gagal: {e}"))?
}

#[tauri::command]
pub async fn set_mic_mute(muted: bool) -> Result<MicMuteStatus, String> {
    tauri::async_runtime::spawn_blocking(move || set_muted(muted))
        .await
        .map_err(|e| format!("Task audio gagal: {e}"))?
}

/// Toggle the default microphone. Used by the LAN stream deck
/// (`TOGGLE_MUTE_MIC`) and by the global shortcut path.
#[tauri::command]
pub async fn toggle_mic_mute() -> Result<MicMuteStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let current = read_muted()?;
        set_muted(!current.muted)
    })
    .await
    .map_err(|e| format!("Task audio gagal: {e}"))?
}