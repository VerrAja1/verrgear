//! VERR GEAR — Windows optimizer commands (Fase 2).
//!
//! Semua operasi berat berjalan di `spawn_blocking` agar UI tidak pernah freeze.
//! Tidak ada injeksi DLL ke game/emulator: hanya pembersihan file, registry,
//! dan konfigurasi emulator yang di-backup otomatis (`bluestacks.conf.bak`)
//! sehingga 100% reversible.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::ffi::c_void;
use std::fs;
use std::io;
use std::net::{TcpStream, ToSocketAddrs};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY};
use winreg::RegKey;

use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, LUID};
use windows::Win32::Security::{
    AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED,
    TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindow, GetWindowTextLengthW, GetWindowThreadProcessId, IsWindowVisible,
    GW_OWNER,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::ProcessStatus::EmptyWorkingSet;
use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, QueryFullProcessImageNameW,
    SetProcessWorkingSetSize, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MB: f64 = 1024.0 * 1024.0;
const TARGET_FPSS: [u32; 3] = [90, 120, 240];
const LOG_EXTENSIONS: &[&str] = &["log", "tmp", "dmp", "old", "bak"];

#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtSetSystemInformation(
        system_information_class: u32,
        system_information: *mut c_void,
        system_information_length: u32,
    ) -> i32;
}

// ---------------------------------------------------------------------------
// Payload types
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone)]
pub struct CleanResult {
    pub deleted_files: u64,
    pub freed_bytes: u64,
    pub freed_mb: f64,
    pub skipped_locked: u64,
    pub locations: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct RamClearResult {
    pub ok: bool,
    pub method: String,
    pub freed_mb: f64,
    pub before_avail_mb: f64,
    pub after_avail_mb: f64,
    pub requires_admin: bool,
    pub message: String,
}

#[derive(Serialize, Clone)]
pub struct BasicResult {
    pub ok: bool,
    pub message: String,
    pub output: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct GameModeStatus {
    pub enabled: bool,
    pub auto_game_mode_enabled: bool,
    pub allow_auto_game_mode: bool,
}

#[derive(Serialize, Clone)]
pub struct StartupApp {
    pub name: String,
    pub command: String,
    pub scope: String,
}

#[derive(Serialize, Clone)]
pub struct EmulatorInfo {
    pub id: String,
    pub label: String,
    pub detected: bool,
    pub running: bool,
    pub install_dir: Option<String>,
    pub exe_path: Option<String>,
    pub data_dir: Option<String>,
    pub conf_path: Option<String>,
    pub conf_exists: bool,
    pub conf_backup_exists: bool,
    pub source: String,
    pub custom: bool,
    /// Which config format this emulator actually uses. BlueStacks keeps a
    /// `bluestacks.conf`; VPhantom has none and keeps its own instance file.
    pub conf_kind: String,
    /// The exact path the detector looked for, so the UI can show an actionable
    /// error instead of a generic "not found".
    pub conf_expected: String,
}

#[derive(Serialize, Clone)]
pub struct DetectionResult {
    pub bluestacks: EmulatorInfo,
    pub msi_app_player: EmulatorInfo,
    pub vphantom: EmulatorInfo,
    pub running_processes: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct UnlockResult {
    pub ok: bool,
    pub message: String,
    pub emulator: String,
    pub target_fps: u32,
    pub conf_path: String,
    pub backup_path: String,
    pub backup_created: bool,
    pub updated_keys: Vec<String>,
    pub added_keys: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct RestoreResult {
    pub ok: bool,
    pub message: String,
    pub conf_path: String,
    pub restored_from: String,
}

#[derive(Serialize, Clone)]
pub struct PresetResult {
    pub ok: bool,
    pub emulator: String,
    pub label: String,
    pub files_cleaned: u64,
    pub bytes_cleaned: u64,
    pub cleaned_mb: f64,
    pub tips: Vec<String>,
    pub message: String,
}

#[derive(Serialize, Clone)]
pub struct EndpointProbe {
    pub name: String,
    pub host: String,
    pub port: u16,
    pub reachable: bool,
    pub avg_ms: Option<f64>,
    pub min_ms: Option<f64>,
    pub jitter_ms: Option<f64>,
}

#[derive(Serialize, Clone)]
pub struct BitrateRecommendation {
    pub label: String,
    pub resolution: String,
    pub fps: u32,
    pub bitrate_kbps: u32,
    pub min_upload_mbps: f64,
    pub fits_upload: Option<bool>,
}

#[derive(Serialize, Clone)]
pub struct StreamHealthReport {
    pub status: String,
    pub summary: String,
    pub avg_ping_ms: Option<f64>,
    pub jitter_ms: Option<f64>,
    pub upload_mbps: Option<f64>,
    pub suggested_kbps: u32,
    pub suggested_label: String,
    pub endpoints: Vec<EndpointProbe>,
    pub recommendations: Vec<BitrateRecommendation>,
    pub checked_at_ms: u64,
}

#[derive(Serialize, Clone)]
pub struct QuickCleanResult {
    pub ok: bool,
    pub deleted_files: u64,
    pub freed_mb: f64,
    pub ram_freed_mb: f64,
    pub requires_admin: bool,
    pub message: String,
    pub completed_at_ms: u64,
}

#[derive(Default, Serialize, Deserialize, Clone)]
struct CustomPaths {
    #[serde(default)]
    bluestacks: Option<String>,
    #[serde(default)]
    msi_app_player: Option<String>,
    #[serde(default)]
    vphantom: Option<String>,
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

fn is_reparse_point(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    meta.file_type().is_symlink() || (meta.file_attributes() & 0x0400) != 0
}

/// Validate a user-supplied filesystem path against traversal (`..`), relative
/// paths, drive roots, and reparse points / symlinks.
fn validate_user_path(raw: &str) -> Result<PathBuf, String> {
    use std::path::Component;
    let trimmed = raw.trim().trim_matches('"').trim();
    if trimmed.is_empty() {
        return Err("Path tidak boleh kosong.".to_string());
    }
    let pb = PathBuf::from(trimmed);
    if !pb.is_absolute() {
        return Err("Path harus berupa path absolut.".to_string());
    }
    if pb.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("Path tidak boleh mengandung '..'.".to_string());
    }
    if pb.parent().is_none() {
        return Err("Path tidak boleh berupa root drive.".to_string());
    }
    if let Ok(meta) = fs::symlink_metadata(&pb) {
        if is_reparse_point(&meta) {
            return Err("Path tidak boleh berupa symlink atau junction.".to_string());
        }
    }
    Ok(pb)
}

/// Recursively delete every file under `dir`, skipping locked entries and reparse
/// points, then remove emptied subdirectories. Never panics.
fn clean_dir_recursive(dir: &Path, deleted: &mut u64, bytes: &mut u64, skipped: &mut u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if is_reparse_point(&meta) {
            continue;
        }
        if meta.is_dir() {
            clean_dir_recursive(&path, deleted, bytes, skipped);
            let _ = fs::remove_dir(&path);
        } else if meta.is_file() {
            match fs::remove_file(&path) {
                Ok(()) => {
                    *deleted += 1;
                    *bytes += meta.len();
                }
                Err(_) => *skipped += 1,
            }
        }
    }
}

/// Remove only log/temp/dump files inside emulator log folders (depth limited).
fn clean_logs_recursive(
    dir: &Path,
    deleted: &mut u64,
    bytes: &mut u64,
    skipped: &mut u64,
    depth: u32,
) {
    if depth > 4 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if is_reparse_point(&meta) {
            continue;
        }
        if meta.is_dir() {
            clean_logs_recursive(&path, deleted, bytes, skipped, depth + 1);
            let _ = fs::remove_dir(&path);
        } else if meta.is_file() {
            let is_log = path
                .extension()
                .map(|e| e.to_string_lossy().to_ascii_lowercase())
                .map(|e| LOG_EXTENSIONS.contains(&e.as_str()))
                .unwrap_or(false);
            if is_log {
                match fs::remove_file(&path) {
                    Ok(()) => {
                        *deleted += 1;
                        *bytes += meta.len();
                    }
                    Err(_) => *skipped += 1,
                }
            }
        }
    }
}

/// Shallow, bounded search for an emulator executable inside a folder.
fn find_exe(dir: &Path, exe_name: &str, depth: u32) -> Option<PathBuf> {
    if depth == 0 || !dir.is_dir() {
        return None;
    }
    let direct = dir.join(exe_name);
    if direct.is_file() {
        return Some(direct);
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return None;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_dir() && !is_reparse_point(&meta) {
            if let Some(found) = find_exe(&path, exe_name, depth - 1) {
                return Some(found);
            }
        }
    }
    None
}

fn exe_in_dir(dir: &Path, exe_name: &str) -> Option<PathBuf> {
    let direct = dir.join(exe_name);
    if direct.is_file() {
        Some(direct)
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Temp / junk cleaner
// ---------------------------------------------------------------------------

pub(crate) fn clean_temp_files_blocking() -> Result<CleanResult, String> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(p) = env_dir("TEMP") {
        dirs.push(p);
    }
    if let Some(w) = env_dir("WINDIR") {
        dirs.push(w.join("Temp"));
    }
    if let Some(l) = env_dir("LOCALAPPDATA") {
        dirs.push(l.join("Temp"));
        dirs.push(l.join("CrashDumps"));
        dirs.push(
            l.join("Microsoft")
                .join("Windows")
                .join("INetCache")
                .join("IE"),
        );
    }

    let mut seen: HashSet<String> = HashSet::new();
    let mut locations: Vec<String> = Vec::new();
    let mut deleted = 0u64;
    let mut bytes = 0u64;
    let mut skipped = 0u64;

    for dir in dirs {
        if dir.parent().is_none() || !dir.is_dir() {
            continue;
        }
        if let Ok(meta) = fs::symlink_metadata(&dir) {
            if is_reparse_point(&meta) {
                continue;
            }
        }
        let key = dir.to_string_lossy().to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let before = deleted;
        clean_dir_recursive(&dir, &mut deleted, &mut bytes, &mut skipped);
        let removed_here = deleted - before;
        if removed_here > 0 {
            locations.push(format!("{} · {} file", dir.display(), removed_here));
        }
    }

    if locations.is_empty() {
        locations.push("Tidak ada file sementara yang bisa dihapus.".to_string());
    }

    Ok(CleanResult {
        deleted_files: deleted,
        freed_bytes: bytes,
        freed_mb: round2(bytes as f64 / MB),
        skipped_locked: skipped,
        locations,
    })
}

// ---------------------------------------------------------------------------
// RAM standby / working set
// ---------------------------------------------------------------------------

fn memory_status_mb() -> Option<(f64, f64)> {
    let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    unsafe { GlobalMemoryStatusEx(&mut status).ok()? };
    Some((
        status.ullAvailPhys as f64 / MB,
        status.ullTotalPhys as f64 / MB,
    ))
}

pub(crate) unsafe fn enable_privilege(name: &str) -> bool {
    let mut token = HANDLE::default();
    if OpenProcessToken(
        GetCurrentProcess(),
        TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
        &mut token,
    )
    .is_err()
    {
        return false;
    }
    let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    let mut luid = LUID::default();
    if LookupPrivilegeValueW(None, PCWSTR(wide.as_ptr()), &mut luid).is_err() {
        let _ = CloseHandle(token);
        return false;
    }
    let tp = TOKEN_PRIVILEGES {
        PrivilegeCount: 1,
        Privileges: [LUID_AND_ATTRIBUTES {
            Luid: luid,
            Attributes: SE_PRIVILEGE_ENABLED,
        }],
    };
    let ok = AdjustTokenPrivileges(token, false, Some(&tp), 0, None, None).is_ok();
    let _ = CloseHandle(token);
    ok
}

unsafe fn purge_standby_and_working_sets() -> bool {
    let _ = enable_privilege("SeProfileSingleProcessPrivilege");
    // SystemMemoryListInformation = 0x50, MemoryPurgeStandbyList = 4, MemoryEmptyWorkingSets = 2
    let purge: u32 = 4;
    let status = NtSetSystemInformation(
        0x50,
        &purge as *const u32 as *mut c_void,
        std::mem::size_of::<u32>() as u32,
    );
    if status != 0 {
        return false;
    }
    let empty: u32 = 2;
    let _ = NtSetSystemInformation(
        0x50,
        &empty as *const u32 as *mut c_void,
        std::mem::size_of::<u32>() as u32,
    );
    true
}

unsafe fn trim_own_working_set() {
    let me = GetCurrentProcess();
    let _ = SetProcessWorkingSetSize(me, usize::MAX, usize::MAX);
    let _ = EmptyWorkingSet(me);
}

pub(crate) fn clear_ram_standby_blocking() -> Result<RamClearResult, String> {
    let before = memory_status_mb().unwrap_or((0.0, 0.0));
    let system_ok = unsafe { purge_standby_and_working_sets() };
    unsafe { trim_own_working_set() };
    let after = memory_status_mb().unwrap_or(before);
    let freed = (after.0 - before.0).max(0.0);

    let (method, requires_admin, message) = if system_ok {
        (
            "standby+working_set",
            false,
            "Standby list dan working set berhasil dibersihkan.".to_string(),
        )
    } else {
        (
            "own_working_set",
            true,
            "Privilege Administrator tidak tersedia — working set aplikasi ini tetap dirapikan. Jalankan VERR GEAR sebagai Administrator untuk clear RAM menyeluruh.".to_string(),
        )
    };

    Ok(RamClearResult {
        ok: true,
        method: method.to_string(),
        freed_mb: round2(freed),
        before_avail_mb: round2(before.0),
        after_avail_mb: round2(after.0),
        requires_admin,
        message,
    })
}

// ---------------------------------------------------------------------------
// DNS flush
// ---------------------------------------------------------------------------

pub(crate) fn flush_dns_blocking() -> Result<BasicResult, String> {
    let output = Command::new("ipconfig")
        .arg("/flushdns")
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Gagal menjalankan ipconfig: {e}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let ok = output.status.success();
    let message = if ok {
        "Cache DNS Windows berhasil dibersihkan.".to_string()
    } else {
        format!(
            "ipconfig /flushdns gagal (kode {}). {}",
            output.status.code().unwrap_or(-1),
            if stderr.is_empty() {
                stdout.clone()
            } else {
                stderr.clone()
            }
        )
    };
    Ok(BasicResult {
        ok,
        message,
        output: Some(if stdout.is_empty() { stderr } else { stdout }),
    })
}

// ---------------------------------------------------------------------------
// Windows Game Mode (Registry HKCU\Software\Microsoft\GameBar)
// ---------------------------------------------------------------------------

const GAME_BAR_KEY: &str = r"Software\Microsoft\GameBar";

fn game_mode_status_blocking() -> Result<GameModeStatus, String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    match hkcu.open_subkey(GAME_BAR_KEY) {
        Ok(key) => {
            let auto: Option<u32> = key.get_value("AutoGameModeEnabled").ok();
            let allow: Option<u32> = key.get_value("AllowAutoGameMode").ok();
            let auto_on = auto.map(|v| v != 0).unwrap_or(true);
            let allow_on = allow.map(|v| v != 0).unwrap_or(true);
            Ok(GameModeStatus {
                enabled: auto_on,
                auto_game_mode_enabled: auto_on,
                allow_auto_game_mode: allow_on,
            })
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(GameModeStatus {
            enabled: true,
            auto_game_mode_enabled: true,
            allow_auto_game_mode: true,
        }),
        Err(e) => Err(format!("Gagal membaca registry Game Mode: {e}")),
    }
}

fn set_game_mode_blocking(enabled: bool) -> Result<GameModeStatus, String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (key, _) = hkcu
        .create_subkey(GAME_BAR_KEY)
        .map_err(|e| format!("Gagal membuka registry Game Mode: {e}"))?;
    let value: u32 = if enabled { 1 } else { 0 };
    key.set_value("AutoGameModeEnabled", &value)
        .map_err(|e| format!("Gagal menulis AutoGameModeEnabled: {e}"))?;
    key.set_value("AllowAutoGameMode", &value)
        .map_err(|e| format!("Gagal menulis AllowAutoGameMode: {e}"))?;
    game_mode_status_blocking()
}

fn list_startup_apps_blocking() -> Result<Vec<StartupApp>, String> {
    let mut items = Vec::new();
    let run_key = r"Software\Microsoft\Windows\CurrentVersion\Run";
    if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(run_key) {
        for (name, value) in key.enum_values().flatten() {
            let command = value.to_string();
            if !command.trim().is_empty() {
                items.push(StartupApp {
                    name,
                    command,
                    scope: "HKCU".to_string(),
                });
            }
        }
    }
    items.sort_by_key(|a| a.name.to_ascii_lowercase());
    Ok(items)
}

// ---------------------------------------------------------------------------
// Emulator auto-detection
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
pub(crate) struct EmulatorSpec {
    pub(crate) id: &'static str,
    pub(crate) label: &'static str,
    pub(crate) reg_key: Option<&'static str>,
    pub(crate) install_env: &'static str,
    pub(crate) install_rel: &'static str,
    pub(crate) data_env: &'static str,
    pub(crate) data_rel: &'static str,
    pub(crate) exe_name: &'static str,
    pub(crate) process_names: &'static [&'static str],
}

impl EmulatorSpec {
    /// Folder hints used to attribute a process image to this emulator without a
    /// registry read. BlueStacks and MSI App Player share `HD-Player.exe`, so the
    /// install folder is the only thing that tells them apart.
    pub(crate) fn path_hints(&self) -> &'static [&'static str] {
        match self.id {
            "bluestacks" => &["bluestacks_nxt", "bluestacks"],
            "msi_app_player" => &["bluestacks_msi5", "msi games", "msi app"],
            "vphantom" => &["vphantom", "phantom"],
            _ => &[],
        }
    }

    /// Config file names this emulator writes.
    ///
    /// VPhantom is a separate emulator from BlueStacks: it has **no**
    /// `bluestacks.conf`. Looking for one inside `%LOCALAPPDATA%\VPhantom` is the
    /// bug this table exists to prevent, so the two emulators never share a
    /// config lookup.
    pub(crate) fn conf_names(&self) -> &'static [&'static str] {
        match self.id {
            "bluestacks" | "msi_app_player" => &["bluestacks.conf"],
            "vphantom" => &[
                "vp_config.ini",
                "vphantom.conf",
                "VPhantom.conf",
                "vp_settings.json",
                "config.json",
                "instance.json",
            ],
            _ => &[],
        }
    }

    /// Human-readable description of what this emulator's config is, used in
    /// errors so the user knows which file to point at.
    pub(crate) fn conf_label(&self) -> &'static str {
        match self.id {
            "bluestacks" => "bluestacks.conf",
            "msi_app_player" => "bluestacks.conf (MSI App Player)",
            "vphantom" => "config VPhantom (vp_config.ini / vphantom.conf)",
            _ => "config",
        }
    }

    /// Can VERR GEAR safely rewrite this emulator's FPS keys?
    ///
    /// Only the BlueStacks-family config format is understood. VPhantom's file
    /// layout is different, so rewriting it blind could corrupt the emulator —
    /// it is detected and cleaned, but FPS changes stay manual there.
    pub(crate) fn supports_fps_conf(&self) -> bool {
        matches!(self.id, "bluestacks" | "msi_app_player")
    }

    /// The canonical first-choice data folder for this emulator.
    ///
    /// BlueStacks keeps its data in `C:\ProgramData\<flavour>`, with the CN and
    /// MSI flavours as fallbacks. VPhantom never uses `ProgramData` for its
    /// primary data; it lives under the user profile.
    pub(crate) fn data_dir_candidates(&self, install_dir: Option<&Path>) -> Vec<PathBuf> {
        let mut out: Vec<PathBuf> = Vec::new();
        match self.id {
            "bluestacks" | "msi_app_player" => {
                if let Some(base) = env_dir("ProgramData") {
                    for folder in self.programdata_flavours() {
                        out.push(base.join(folder));
                    }
                }
                if let Some(base) = env_dir("ALLUSERSPROFILE") {
                    for folder in self.programdata_flavours() {
                        out.push(base.join(folder));
                    }
                }
                for folder in self.programdata_flavours() {
                    out.push(PathBuf::from(r"C:\ProgramData").join(folder));
                }
            }
            "vphantom" => {
                if let Some(local) = env_dir("LOCALAPPDATA") {
                    out.push(local.join("VPhantom"));
                    out.push(local.join("Programs").join("VPhantom"));
                }
                if let Some(roam) = env_dir("APPDATA") {
                    out.push(roam.join("VPhantom"));
                }
                if let Some(program_data) = env_dir("ProgramData") {
                    out.push(program_data.join("VPhantom"));
                }
                if let Some(program_files) = env_dir("ProgramFiles") {
                    out.push(program_files.join("VPhantom"));
                }
                if let Some(program_files) = env_dir("ProgramFiles(x86)") {
                    out.push(program_files.join("VPhantom"));
                }
            }
            _ => {}
        }
        if let Some(install) = install_dir {
            out.push(install.to_path_buf());
        }
        out
    }

    /// Every `%ProgramData%` folder a BlueStacks-family install may use.
    pub(crate) fn programdata_flavours(&self) -> &'static [&'static str] {
        match self.id {
            "bluestacks" => &["BlueStacks_nxt", "BlueStacks_nxt_cn", "BlueStacks_bgp64", "BlueStacks"],
            "msi_app_player" => &["BlueStacks_msi5", "BlueStacks_msi5_cn", "BlueStacks_nxt"],
            _ => &[],
        }
    }
}

static EMULATORS: &[EmulatorSpec] = &[
    EmulatorSpec {
        id: "bluestacks",
        label: "BlueStacks 5",
        reg_key: Some(r"SOFTWARE\BlueStacks_nxt"),
        install_env: "ProgramFiles",
        install_rel: "BlueStacks_nxt",
        data_env: "ProgramData",
        data_rel: "BlueStacks_nxt",
        exe_name: "HD-Player.exe",
        process_names: &["HD-Player.exe"],
    },
    EmulatorSpec {
        id: "msi_app_player",
        label: "MSI App Player",
        reg_key: Some(r"SOFTWARE\BlueStacks_msi5"),
        install_env: "ProgramFiles",
        install_rel: "BlueStacks_msi5",
        data_env: "ProgramData",
        data_rel: "BlueStacks_msi5",
        exe_name: "HD-Player.exe",
        process_names: &["HD-Player.exe"],
    },
    EmulatorSpec {
        id: "vphantom",
        label: "VPhantom",
        reg_key: None,
        install_env: "ProgramFiles",
        install_rel: "VPhantom",
        data_env: "LOCALAPPDATA",
        data_rel: "VPhantom",
        exe_name: "VP-Launcher.exe",
        process_names: &["VP-Launcher.exe", "VPhantom.exe"],
    },
];

fn find_spec(emulator: &str) -> Result<&'static EmulatorSpec, String> {
    let id = emulator.trim().to_ascii_lowercase();
    EMULATORS
        .iter()
        .find(|s| s.id == id)
        .ok_or_else(|| format!("Emulator tidak dikenal: {emulator}"))
}

pub(crate) struct ProcEntry {
    pub(crate) pid: u32,
    pub(crate) parent: u32,
    pub(crate) name: String,
    pub(crate) path: Option<String>,
}

unsafe fn process_image_path(pid: u32) -> Option<String> {
    let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
    let mut buf = vec![0u16; 1024];
    let mut len = buf.len() as u32;
    let ok = QueryFullProcessImageNameW(
        handle,
        PROCESS_NAME_WIN32,
        PWSTR(buf.as_mut_ptr()),
        &mut len,
    )
    .is_ok();
    let _ = CloseHandle(handle);
    if ok && len > 0 {
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    } else {
        None
    }
}

pub(crate) fn snapshot_processes() -> Vec<ProcEntry> {
    let mut out = Vec::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return out;
        };
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                let end = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
                let lower = name.to_ascii_lowercase();
                let path = if matches!(
                    lower.as_str(),
                    "hd-player.exe" | "vp-launcher.exe" | "vphantom.exe"
                ) {
                    process_image_path(entry.th32ProcessID)
                } else {
                    None
                };
                out.push(ProcEntry {
                    pid: entry.th32ProcessID,
                    parent: entry.th32ParentProcessID,
                    name,
                    path,
                });
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
    }
    out
}

pub(crate) fn process_matches(spec: &EmulatorSpec, proc: &ProcEntry) -> bool {
    let name_match = spec
        .process_names
        .iter()
        .any(|n| proc.name.eq_ignore_ascii_case(n));
    if !name_match {
        return false;
    }
    let path = proc
        .path
        .as_deref()
        .map(|p| p.to_ascii_lowercase().replace('/', "\\"));
    match (spec.id, path.as_deref()) {
        // BlueStacks and MSI App Player share `HD-Player.exe`; the install folder
        // is the only reliable discriminator.
        ("bluestacks", Some(p)) => p.contains("bluestacks") && !p.contains("msi"),
        ("msi_app_player", Some(p)) => p.contains("msi"),
        ("vphantom", Some(p)) => spec.path_hints().iter().any(|hint| p.contains(hint)),
        // No readable image path: the name alone is all we have.
        (_, _) => true,
    }
}

/// Picks the *best* process for an emulator: a candidate that owns a visible
/// top-level window wins, because the message-hook injector needs a GUI thread.
fn pick_candidate(candidates: Vec<&ProcEntry>) -> Option<&ProcEntry> {
    candidates
        .iter()
        .copied()
        .find(|p| pid_has_window(p.pid))
        .or_else(|| candidates.first().copied())
}

/// Does this PID own at least one visible, unowned top-level window?
pub(crate) fn pid_has_window(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    struct Search {
        pid: u32,
        found: bool,
    }
    unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
        let search = &mut *(lparam.0 as *mut Search);
        let mut owner_pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut owner_pid));
        let is_primary = GetWindow(hwnd, GW_OWNER)
            .map(|h| h.0.is_null())
            .unwrap_or(true);
        if owner_pid == search.pid
            && IsWindowVisible(hwnd).as_bool()
            && is_primary
            && GetWindowTextLengthW(hwnd) > 0
        {
            search.found = true;
            return windows::core::BOOL(0);
        }
        windows::core::BOOL(1)
    }
    let mut search = Search { pid, found: false };
    let _ = unsafe { EnumWindows(Some(visit), LPARAM(&mut search as *mut Search as isize)) };
    search.found
}

/// A resolved emulator target: which emulator, which PID, and how it was found.
pub(crate) struct EmulatorTarget {
    pub(crate) emulator: String,
    pub(crate) label: String,
    pub(crate) pid: u32,
    pub(crate) exe: String,
    pub(crate) path: Option<String>,
    pub(crate) via_child: bool,
}

/// VPhantom first, then BlueStacks 5, then MSI App Player.
const TARGET_PRIORITY: [&str; 3] = ["vphantom", "bluestacks", "msi_app_player"];

/// Find the running emulator VERR GEAR should act on.
///
/// `preferred` (an emulator id) is tried first, then the fixed priority list.
/// VPhantom keeps a launcher process that spawns the real renderer, so when no
/// `VP-Launcher.exe` window exists the launcher's children are scanned for the
/// PID that actually owns a window.
pub(crate) fn find_emulator_target(preferred: Option<&str>) -> Option<EmulatorTarget> {
    let procs = snapshot_processes();
    let mut order: Vec<&str> = Vec::with_capacity(TARGET_PRIORITY.len() + 1);
    if let Some(id) = preferred.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(spec) = find_spec(id) {
            order.push(spec.id);
        }
    }
    for id in TARGET_PRIORITY {
        if !order.contains(&id) {
            order.push(id);
        }
    }

    for id in order {
        let Ok(spec) = find_spec(id) else { continue };
        let direct: Vec<&ProcEntry> = procs.iter().filter(|p| process_matches(spec, p)).collect();
        if let Some(proc) = pick_candidate(direct) {
            return Some(EmulatorTarget {
                emulator: spec.id.to_string(),
                label: spec.label.to_string(),
                pid: proc.pid,
                exe: proc.name.clone(),
                path: proc.path.clone(),
                via_child: false,
            });
        }

        // VPhantom: the launcher has no window of its own, the renderer is a child.
        if spec.id == "vphantom" {
            let launchers: Vec<u32> = procs
                .iter()
                .filter(|p| process_matches(spec, p))
                .map(|p| p.pid)
                .collect();
            if launchers.is_empty() {
                continue;
            }
            let children: Vec<&ProcEntry> = procs
                .iter()
                .filter(|p| launchers.contains(&p.parent) && p.pid != 0)
                .collect();
            if let Some(child) = pick_candidate(children) {
                return Some(EmulatorTarget {
                    emulator: spec.id.to_string(),
                    label: format!("{} (child process)", spec.label),
                    pid: child.pid,
                    exe: child.name.clone(),
                    path: child.path.clone(),
                    via_child: true,
                });
            }
        }
    }
    None
}

fn read_hklm_string(subkey: &str, value: &str) -> Option<String> {
    let key = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(subkey, KEY_READ | KEY_WOW64_64KEY)
        .ok()?;
    let raw: String = key.get_value(value).ok()?;
    let trimmed = raw.trim().trim_matches('"').trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn paths_file(config_dir: &Path) -> PathBuf {
    config_dir.join("emulator_paths.json")
}

fn load_custom_paths(config_dir: &Path) -> CustomPaths {
    fs::read_to_string(paths_file(config_dir))
        .ok()
        .and_then(|s| serde_json::from_str::<CustomPaths>(&s).ok())
        .unwrap_or_default()
}

fn save_custom_paths(config_dir: &Path, paths: &CustomPaths) -> Result<(), String> {
    fs::create_dir_all(config_dir).map_err(|e| format!("Gagal membuat folder konfigurasi: {e}"))?;
    let body = serde_json::to_string_pretty(paths).map_err(|e| e.to_string())?;
    fs::write(paths_file(config_dir), body)
        .map_err(|e| format!("Gagal menyimpan path emulator: {e}"))
}

fn custom_for<'a>(paths: &'a CustomPaths, id: &str) -> Option<&'a str> {
    let value = match id {
        "bluestacks" => paths.bluestacks.as_deref(),
        "msi_app_player" => paths.msi_app_player.as_deref(),
        "vphantom" => paths.vphantom.as_deref(),
        _ => None,
    };
    value.map(str::trim).filter(|s| !s.is_empty())
}

/// Is this path the config file this emulator actually writes?
fn is_spec_conf(spec: &EmulatorSpec, path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    let Some(name) = path.file_name() else {
        return false;
    };
    let name = name.to_string_lossy();
    spec.conf_names()
        .iter()
        .any(|candidate| name.eq_ignore_ascii_case(candidate))
}

/// First known config file for `spec` inside `dir`.
fn find_spec_conf(spec: &EmulatorSpec, dir: &Path) -> Option<PathBuf> {
    spec.conf_names()
        .iter()
        .map(|name| dir.join(name))
        .find(|path| path.is_file())
}

/// Backup name VERR GEAR writes next to a config file.
fn backup_path_for(conf: &Path) -> PathBuf {
    let mut raw = conf.as_os_str().to_os_string();
    raw.push(".bak");
    PathBuf::from(raw)
}

fn detect_one(spec: &EmulatorSpec, custom: Option<&str>, procs: &[ProcEntry]) -> EmulatorInfo {
    let running = procs.iter().any(|p| process_matches(spec, p));
    let mut install_dir: Option<PathBuf> = None;
    let mut exe_path: Option<PathBuf> = None;
    let mut data_dir: Option<PathBuf> = None;
    let mut source = "none";

    // 1) Manual override (custom path): exe, folder install, folder data, or this
    //    emulator's own config file. VPhantom has no `bluestacks.conf`, so the
    //    check is per-spec instead of hard-coded to the BlueStacks filename.
    if let Some(raw) = custom {
        source = "custom";
        let p = PathBuf::from(raw);
        if p.exists() {
            if p.is_file() {
                if is_spec_conf(spec, &p) {
                    data_dir = p.parent().map(Path::to_path_buf);
                } else {
                    exe_path = Some(p.clone());
                    install_dir = p.parent().map(Path::to_path_buf);
                }
            } else if find_spec_conf(spec, &p).is_some() {
                data_dir = Some(p.clone());
            } else if let Some(exe) = find_exe(&p, spec.exe_name, 2) {
                exe_path = Some(exe);
                install_dir = Some(p.clone());
            } else if p.join("Engine").is_dir() || p.join("Logs").is_dir() {
                data_dir = Some(p.clone());
            } else {
                install_dir = Some(p.clone());
            }
        }
    }

    // 2) Registry (HKLM\SOFTWARE\BlueStacks_nxt atau BlueStacks_msi5)
    if let Some(reg) = spec.reg_key {
        let reg_install = read_hklm_string(reg, "InstallDir");
        let reg_data = read_hklm_string(reg, "UserDefinedDir");
        if exe_path.is_none() {
            if let Some(dir) = reg_install.as_deref() {
                let dir_path = PathBuf::from(dir);
                if let Some(exe) = find_exe(&dir_path, spec.exe_name, 1) {
                    exe_path = Some(exe);
                    install_dir = Some(dir_path);
                    if source == "none" {
                        source = "registry";
                    }
                }
            }
        }
        if data_dir.is_none() {
            if let Some(dir) = reg_data.as_deref() {
                let dir_path = PathBuf::from(dir);
                if dir_path.is_dir() {
                    data_dir = Some(dir_path);
                    if source == "none" {
                        source = "registry";
                    }
                }
            }
        }
    }

    // 3) Running process path (terutama VPhantom / VP-Launcher.exe)
    if exe_path.is_none() {
        for proc in procs.iter().filter(|p| process_matches(spec, p)) {
            if let Some(path) = proc.path.as_deref() {
                let exe = PathBuf::from(path);
                if exe.is_file() {
                    exe_path = Some(exe.clone());
                    install_dir = exe.parent().map(Path::to_path_buf);
                    if source == "none" {
                        source = "process";
                    }
                    break;
                }
            }
        }
    }

    // 4) Fallback lokasi instalasi umum
    if exe_path.is_none() {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(base) = env_dir(spec.install_env) {
            candidates.push(base.join(spec.install_rel));
        }
        if spec.id == "bluestacks" {
            candidates.push(PathBuf::from(r"C:\Program Files\BlueStacks_nxt"));
        } else if spec.id == "msi_app_player" {
            candidates.push(PathBuf::from(r"C:\Program Files\BlueStacks_msi5"));
        } else if spec.id == "vphantom" {
            if let Some(pf86) = env_dir("ProgramFiles(x86)") {
                candidates.push(pf86.join("VPhantom"));
            }
            if let Some(local) = env_dir("LOCALAPPDATA") {
                candidates.push(local.join("Programs").join("VPhantom"));
                candidates.push(local.join("VPhantom"));
            }
        }
        for cand in candidates {
            if let Some(exe) = exe_in_dir(&cand, spec.exe_name) {
                exe_path = Some(exe);
                install_dir = Some(cand);
                if source == "none" {
                    source = "fallback";
                }
                break;
            }
        }
    }

    // 5) Fallback folder data — per emulator, never the BlueStacks layout for
    //    VPhantom. `data_dir_candidates` owns that split so the two emulators can
    //    never be probed with each other's folder names.
    if data_dir.is_none() {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(base) = env_dir(spec.data_env) {
            candidates.push(base.join(spec.data_rel));
        }
        candidates.extend(spec.data_dir_candidates(install_dir.as_deref()));
        for cand in candidates {
            if cand.is_dir() {
                data_dir = Some(cand);
                if source == "none" {
                    source = "fallback";
                }
                break;
            }
        }
    }

    // Config lookup is per-emulator. BlueStacks keeps `bluestacks.conf` in its
    // `ProgramData` folder; VPhantom has no such file at all and is looked up
    // for its own config names inside its own data/install folders. This is the
    // separation that stops VPhantom from being reported as "bluestacks.conf
    // missing" inside `%LOCALAPPDATA%\VPhantom`.
    let mut conf_path: Option<PathBuf> = None;
    let mut conf_search_dirs: Vec<PathBuf> = Vec::new();
    if let Some(dir) = data_dir.as_deref() {
        conf_search_dirs.push(dir.to_path_buf());
    }
    if let Some(dir) = install_dir.as_deref() {
        if !conf_search_dirs.iter().any(|d| d == dir) {
            conf_search_dirs.push(dir.to_path_buf());
        }
    }
    for dir in &conf_search_dirs {
        if let Some(found) = find_spec_conf(spec, dir) {
            conf_path = Some(found);
            break;
        }
    }
    let conf_exists = conf_path.as_ref().map(|p| p.is_file()).unwrap_or(false);
    let conf_backup_exists = conf_path
        .as_ref()
        .map(|p| backup_path_for(p).is_file())
        .unwrap_or(false);
    // The first candidate directory is where this emulator is *expected* to keep
    // its config, so a missing file yields an actionable path instead of a
    // generic "not found".
    let conf_expected = conf_search_dirs
        .first()
        .map(|dir| {
            spec.conf_names()
                .first()
                .map(|name| dir.join(name).to_string_lossy().to_string())
                .unwrap_or_else(|| dir.to_string_lossy().to_string())
        })
        .unwrap_or_else(|| spec.conf_label().to_string());
    let detected = exe_path.is_some() || data_dir.is_some() || running;

    EmulatorInfo {
        id: spec.id.to_string(),
        label: spec.label.to_string(),
        detected,
        running,
        install_dir: install_dir.map(|p| p.to_string_lossy().to_string()),
        exe_path: exe_path.map(|p| p.to_string_lossy().to_string()),
        data_dir: data_dir.map(|p| p.to_string_lossy().to_string()),
        conf_path: conf_path.map(|p| p.to_string_lossy().to_string()),
        conf_exists,
        conf_backup_exists,
        source: source.to_string(),
        custom: custom.is_some(),
        conf_kind: spec.conf_label().to_string(),
        conf_expected,
    }
}

pub(crate) fn detect_emulators_blocking(config_dir: &Path) -> DetectionResult {
    let custom = load_custom_paths(config_dir);
    let procs = snapshot_processes();
    let bluestacks = detect_one(&EMULATORS[0], custom_for(&custom, "bluestacks"), &procs);
    let msi = detect_one(
        &EMULATORS[1],
        custom_for(&custom, "msi_app_player"),
        &procs,
    );
    let vphantom = detect_one(&EMULATORS[2], custom_for(&custom, "vphantom"), &procs);

    let mut running_processes: Vec<String> = Vec::new();
    for proc in &procs {
        let lower = proc.name.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "hd-player.exe" | "vp-launcher.exe" | "vphantom.exe"
        ) {
            let label = match proc.path.as_deref() {
                Some(p) => format!("{} ({})", proc.name, p),
                None => proc.name.clone(),
            };
            if !running_processes.contains(&label) {
                running_processes.push(label);
            }
        }
    }

    DetectionResult {
        bluestacks,
        msi_app_player: msi,
        vphantom,
        running_processes,
    }
}

fn resolve_data_dir(
    config_dir: &Path,
    spec: &EmulatorSpec,
    custom_data_dir: Option<&str>,
) -> Option<PathBuf> {
    if let Some(raw) = custom_data_dir.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(p) = validate_user_path(raw) {
            if is_spec_conf(spec, &p) {
                return p.parent().map(Path::to_path_buf);
            }
            if p.is_dir() {
                return Some(p);
            }
        }
    }
    let custom = load_custom_paths(config_dir);
    let procs = snapshot_processes();
    let info = detect_one(spec, custom_for(&custom, spec.id), &procs);
    info.data_dir.map(PathBuf::from)
}

// ---------------------------------------------------------------------------
// Safe High FPS unlocker (bluestacks.conf + .bak backup, no DLL injection)
// ---------------------------------------------------------------------------

fn strip_conf_prefix(key: &str) -> &str {
    key.strip_prefix("bst.feature.")
        .or_else(|| key.strip_prefix("bst."))
        .unwrap_or(key)
}

/// Pure rewrite of `bluestacks.conf`: enables high FPS, sets `max_fps`, disables vsync.
/// Supports bare keys as well as `bst.` / `bst.feature.` prefixes (including per-instance keys).
pub(crate) fn rewrite_fps_conf(content: &str, target_fps: u32) -> (String, Vec<String>, Vec<String>) {
    let newline = if content.contains("\r\n") { "\r\n" } else { "\n" };
    let targets: [(&str, String); 3] = [
        ("enable_high_fps", "1".to_string()),
        ("max_fps", target_fps.to_string()),
        ("enable_vsync", "0".to_string()),
    ];

    let mut updated_bases: HashSet<&'static str> = HashSet::new();
    let mut updated_keys: Vec<String> = Vec::new();
    let mut lines_out: Vec<String> = Vec::new();

    for raw_line in content.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let trimmed = line.trim_start();
        let indent = &line[..line.len() - trimmed.len()];
        if trimmed.starts_with('#') || trimmed.is_empty() {
            lines_out.push(line.to_string());
            continue;
        }
        let Some(eq_idx) = trimmed.find('=') else {
            lines_out.push(line.to_string());
            continue;
        };
        let raw_key = trimmed[..eq_idx].trim();
        let value_part = trimmed[eq_idx + 1..].trim();
        let base_lower = strip_conf_prefix(raw_key).to_ascii_lowercase();
        let matched = targets.iter().find(|(k, _)| {
            base_lower == *k || base_lower.ends_with(&format!(".{}", k.to_ascii_lowercase()))
        });

        let Some((base_key, new_value)) = matched else {
            lines_out.push(line.to_string());
            continue;
        };

        let quoted = value_part.starts_with('"') || value_part.ends_with('"');
        let formatted = if quoted {
            format!("\"{new_value}\"")
        } else {
            new_value.clone()
        };
        lines_out.push(format!("{indent}{raw_key}={formatted}"));
        if updated_bases.insert(*base_key) {
            updated_keys.push(format!("{base_key}=\"{new_value}\""));
        }
    }

    // Drop the empty tail produced by a trailing newline so appended keys stay clean.
    if lines_out.last().map(|s| s.is_empty()).unwrap_or(false) {
        lines_out.pop();
    }

    let prefix = if content.contains("bst.") {
        "bst."
    } else {
        ""
    };
    let mut added_keys: Vec<String> = Vec::new();
    for (key, value) in &targets {
        if !updated_bases.contains(*key) {
            lines_out.push(format!("{prefix}{key}=\"{value}\""));
            added_keys.push(format!("{key}=\"{value}\""));
        }
    }

    let mut out = lines_out.join(newline);
    if !out.is_empty() {
        out.push_str(newline);
    }
    (out, updated_keys, added_keys)
}

fn unlock_blocking(
    config_dir: &Path,
    emulator: &str,
    target_fps: u32,
    custom_data_dir: Option<&str>,
) -> Result<UnlockResult, String> {
    if !TARGET_FPSS.contains(&target_fps) {
        return Err("Target FPS harus 90, 120, atau 240.".to_string());
    }
    let spec = find_spec(emulator)?;
    if !spec.supports_fps_conf() {
        return Err(format!(
            "{} memakai format config sendiri ({}), bukan bluestacks.conf, jadi Unlock FPS lewat file belum didukung. \
             Set FPS langsung di Settings emulator. Deteksi path & preset emulator tetap berjalan normal.",
            spec.label,
            spec.conf_label()
        ));
    }
    let procs = snapshot_processes();
    if procs.iter().any(|p| process_matches(spec, p)) {
        return Err(format!(
            "{} masih berjalan. Tutup emulator terlebih dahulu agar {} tidak tertimpa.",
            spec.label,
            spec.conf_label()
        ));
    }

    let data_dir = resolve_data_dir(config_dir, spec, custom_data_dir).ok_or_else(|| {
        "Folder data emulator tidak ditemukan. Pilih folder data secara manual lewat tombol Browse."
            .to_string()
    })?;
    let conf = find_spec_conf(spec, &data_dir).ok_or_else(|| {
        format!(
            "{} tidak ditemukan di {}. Jalankan emulator sekali agar file config dibuat, \
             atau arahkan path manual ke folder yang berisi {}.",
            spec.conf_label(),
            data_dir.display(),
            spec.conf_label()
        )
    })?;
    if let Ok(meta) = fs::symlink_metadata(&conf) {
        if is_reparse_point(&meta) {
            return Err(format!(
                "{} tidak boleh berupa symlink atau junction.",
                spec.conf_label()
            ));
        }
    }

    let backup = backup_path_for(&conf);
    if let Ok(meta) = fs::symlink_metadata(&backup) {
        if is_reparse_point(&meta) {
            return Err(format!(
                "{} tidak boleh berupa symlink atau junction.",
                backup
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "backup".to_string())
            ));
        }
    }
    let backup_created = if backup.exists() {
        false
    } else {
        fs::copy(&conf, &backup).map_err(|e| {
            format!(
                "Gagal membuat backup {}: {e}",
                backup
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default()
            )
        })?;
        true
    };

    let bytes = fs::read(&conf)
        .map_err(|e| format!("Gagal membaca {}: {e}", spec.conf_label()))?;
    let content = String::from_utf8_lossy(&bytes);
    let (new_content, updated_keys, added_keys) = rewrite_fps_conf(&content, target_fps);
    fs::write(&conf, new_content.as_bytes())
        .map_err(|e| format!("Gagal menulis {}: {e}", spec.conf_label()))?;

    let message = format!(
        "{target_fps} FPS di-unlock untuk {}. Backup {} tersedia dan bisa di-restore kapan saja.",
        spec.label,
        if backup_created {
            "asli berhasil dibuat"
        } else {
            "asli yang lama dipertahankan"
        }
    );

    Ok(UnlockResult {
        ok: true,
        message,
        emulator: spec.id.to_string(),
        target_fps,
        conf_path: conf.to_string_lossy().to_string(),
        backup_path: backup.to_string_lossy().to_string(),
        backup_created,
        updated_keys,
        added_keys,
    })
}

fn restore_blocking(
    config_dir: &Path,
    emulator: &str,
    custom_data_dir: Option<&str>,
) -> Result<RestoreResult, String> {
    let spec = find_spec(emulator)?;
    if !spec.supports_fps_conf() {
        return Err(format!(
            "{} tidak memakai bluestacks.conf, jadi tidak ada backup FPS VERR GEAR untuk di-restore.",
            spec.label
        ));
    }
    let procs = snapshot_processes();
    if procs.iter().any(|p| process_matches(spec, p)) {
        return Err(format!(
            "{} masih berjalan. Tutup emulator terlebih dahulu sebelum restore backup.",
            spec.label
        ));
    }
    let data_dir = resolve_data_dir(config_dir, spec, custom_data_dir)
        .ok_or_else(|| "Folder data emulator tidak ditemukan.".to_string())?;
    let conf = find_spec_conf(spec, &data_dir).unwrap_or_else(|| {
        data_dir.join(
            spec.conf_names()
                .first()
                .copied()
                .unwrap_or("bluestacks.conf"),
        )
    });
    let backup = backup_path_for(&conf);
    if !backup.is_file() {
        return Err(format!(
            "Backup {} tidak ditemukan. Belum ada perubahan yang perlu di-restore.",
            backup
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "config.bak".to_string())
        ));
    }
    if let Ok(meta) = fs::symlink_metadata(&backup) {
        if is_reparse_point(&meta) {
            return Err("Backup config tidak boleh berupa symlink atau junction.".to_string());
        }
    }
    if let Ok(meta) = fs::symlink_metadata(&conf) {
        if is_reparse_point(&meta) {
            return Err(format!(
                "{} tidak boleh berupa symlink atau junction.",
                spec.conf_label()
            ));
        }
    }
    fs::copy(&backup, &conf)
        .map_err(|e| format!("Gagal restore {} dari backup: {e}", spec.conf_label()))?;
    let _ = fs::remove_file(&backup);

    Ok(RestoreResult {
        ok: true,
        message: format!(
            "Konfigurasi {} dikembalikan dari backup VERR GEAR.",
            spec.label
        ),
        conf_path: conf.to_string_lossy().to_string(),
        restored_from: backup.to_string_lossy().to_string(),
    })
}

fn preset_tips(id: &str) -> Vec<String> {
    let tips: &[&str] = match id {
        "bluestacks" => &[
            "Alokasi 4 CPU core & RAM 4 GB untuk gameplay 60 FPS stabil (Settings → Performance).",
            "Pilih GPU utama (dedicated) dan renderer OpenGL/DirectX sesuai driver terbaru.",
            "Aktifkan High FPS lewat panel Unlock FPS (90/120/240 FPS) saat emulator sudah ditutup.",
            "Tutup instance yang tidak dipakai sebelum mulai streaming agar RAM lega.",
        ],
        "msi_app_player" => &[
            "Set 4 CPU core & RAM 4 GB di Engine settings agar tidak throttle.",
            "Pakai GPU discrete (High performance) lewat Windows Graphics Settings untuk HD-Player.exe.",
            "Gunakan Unlock FPS (90/120/240) hanya saat emulator tidak berjalan.",
            "Matikan sinkronisasi cloud/iklan bawaan bila tidak dipakai untuk mengurangi beban.",
        ],
        _ => &[
            "Pastikan virtualisasi (VT-x / AMD-V) aktif di BIOS untuk performa penuh.",
            "Alokasikan minimal 4 GB RAM dan 4 core CPU untuk emulator.",
            "Tutup emulator sebelum mengubah bluestacks.conf lewat Unlock FPS.",
            "Bersihkan cache/log berkala agar loading game lebih konsisten.",
        ],
    };
    tips.iter().map(|tip| (*tip).to_string()).collect()
}

fn apply_emulator_preset_blocking(
    config_dir: &Path,
    emulator: &str,
) -> Result<PresetResult, String> {
    let spec = find_spec(emulator)?;
    let custom = load_custom_paths(config_dir);
    let procs = snapshot_processes();
    let info = detect_one(spec, custom_for(&custom, spec.id), &procs);

    let mut cache_dirs: Vec<PathBuf> = Vec::new();
    let mut log_dirs: Vec<PathBuf> = Vec::new();

    if let Some(data) = info.data_dir.as_deref() {
        let d = Path::new(data);
        log_dirs.push(d.join("Logs"));
        log_dirs.push(d.join("Engine").join("Logs"));
    }
    if let Some(local) = env_dir("LOCALAPPDATA") {
        cache_dirs.push(local.join(spec.data_rel).join("Cache"));
        log_dirs.push(local.join(spec.data_rel).join("Logs"));
        if spec.id == "bluestacks" {
            cache_dirs.push(local.join("BlueStacks").join("Cache"));
        }
    }
    if let Some(temp) = env_dir("TEMP") {
        cache_dirs.push(temp.join(spec.data_rel));
    }

    let mut seen: HashSet<String> = HashSet::new();
    let mut deleted = 0u64;
    let mut bytes = 0u64;
    let mut skipped = 0u64;

    for dir in cache_dirs {
        if !dir.is_dir() {
            continue;
        }
        if !seen.insert(dir.to_string_lossy().to_ascii_lowercase()) {
            continue;
        }
        clean_dir_recursive(&dir, &mut deleted, &mut bytes, &mut skipped);
    }
    for dir in log_dirs {
        if !dir.is_dir() {
            continue;
        }
        if !seen.insert(dir.to_string_lossy().to_ascii_lowercase()) {
            continue;
        }
        clean_logs_recursive(&dir, &mut deleted, &mut bytes, &mut skipped, 0);
    }

    let message = if deleted > 0 {
        format!(
            "{} file cache/log {} dibersihkan ({} MB).",
            deleted,
            spec.label,
            round2(bytes as f64 / MB)
        )
    } else {
        format!(
            "Tidak ada cache/log {} yang perlu dibersihkan (atau emulator belum terpasang).",
            spec.label
        )
    };

    Ok(PresetResult {
        ok: true,
        emulator: spec.id.to_string(),
        label: spec.label.to_string(),
        files_cleaned: deleted,
        bytes_cleaned: bytes,
        cleaned_mb: round2(bytes as f64 / MB),
        tips: preset_tips(spec.id),
        message,
    })
}

// ---------------------------------------------------------------------------
// Stream health checker (async TCP ping/jitter + rekomendasi bitrate)
// ---------------------------------------------------------------------------

const STREAM_ENDPOINTS: &[(&str, &str, u16)] = &[
    ("Cloudflare Speed", "speed.cloudflare.com", 443),
    ("Twitch Ingest", "ingest.global-contribute.live-video.net", 443),
    ("YouTube RTMPS", "a.rtmps.youtube.com", 443),
    ("TikTok Live", "www.tiktok.com", 443),
];

fn probe_endpoint(name: &str, host: &str, port: u16) -> EndpointProbe {
    let addrs: Vec<_> = match (host, port).to_socket_addrs() {
        Ok(iter) => iter.collect(),
        Err(_) => Vec::new(),
    };
    if addrs.is_empty() {
        return EndpointProbe {
            name: name.to_string(),
            host: host.to_string(),
            port,
            reachable: false,
            avg_ms: None,
            min_ms: None,
            jitter_ms: None,
        };
    }

    let mut samples: Vec<f64> = Vec::new();
    for attempt in 0..3usize {
        let addr = addrs[attempt % addrs.len()];
        let started = Instant::now();
        if TcpStream::connect_timeout(&addr, Duration::from_millis(1200)).is_ok() {
            samples.push(started.elapsed().as_secs_f64() * 1000.0);
        }
    }
    if samples.is_empty() {
        return EndpointProbe {
            name: name.to_string(),
            host: host.to_string(),
            port,
            reachable: false,
            avg_ms: None,
            min_ms: None,
            jitter_ms: None,
        };
    }

    let min = samples.iter().cloned().fold(f64::INFINITY, f64::min);
    let max = samples.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let avg = samples.iter().sum::<f64>() / samples.len() as f64;
    EndpointProbe {
        name: name.to_string(),
        host: host.to_string(),
        port,
        reachable: true,
        avg_ms: Some(round1(avg)),
        min_ms: Some(round1(min)),
        jitter_ms: Some(round1((max - min).max(0.0))),
    }
}

fn build_recommendations(upload_mbps: Option<f64>) -> Vec<BitrateRecommendation> {
    const ROWS: [(&str, &str, u32, u32); 4] = [
        ("1080p · 60 fps", "1920×1080", 60, 6000),
        ("1080p · 30 fps", "1920×1080", 30, 4500),
        ("720p · 60 fps", "1280×720", 60, 3500),
        ("720p · 30 fps", "1280×720", 30, 2500),
    ];
    ROWS.iter()
        .map(|(label, resolution, fps, kbps)| {
            let need = round2(*kbps as f64 * 1.5 / 1000.0);
            BitrateRecommendation {
                label: (*label).to_string(),
                resolution: (*resolution).to_string(),
                fps: *fps,
                bitrate_kbps: *kbps,
                min_upload_mbps: need,
                fits_upload: upload_mbps.map(|u| u >= need),
            }
        })
        .collect()
}

fn suggest_for_upload(upload_mbps: Option<f64>, ping: f64, jitter: f64) -> (u32, &'static str) {
    if let Some(u) = upload_mbps {
        if u >= 10.0 {
            (6000, "1080p · 60 fps")
        } else if u >= 7.5 {
            (4500, "1080p · 30 fps")
        } else if u >= 5.5 {
            (3500, "720p · 60 fps")
        } else if u >= 3.5 {
            (2500, "720p · 30 fps")
        } else {
            (1500, "720p · 30 fps (hemat)")
        }
    } else if ping <= 45.0 && jitter <= 8.0 {
        (6000, "1080p · 60 fps")
    } else if ping <= 90.0 && jitter <= 18.0 {
        (4500, "1080p · 30 fps")
    } else if ping <= 150.0 {
        (3500, "720p · 60 fps")
    } else {
        (2500, "720p · 30 fps")
    }
}

fn check_stream_health_blocking(upload_mbps: Option<f64>) -> Result<StreamHealthReport, String> {
    let handles: Vec<_> = STREAM_ENDPOINTS
        .iter()
        .map(|(name, host, port)| {
            let n = (*name).to_string();
            let h = (*host).to_string();
            let p = *port;
            thread::spawn(move || probe_endpoint(&n, &h, p))
        })
        .collect();
    let endpoints: Vec<EndpointProbe> = handles
        .into_iter()
        .filter_map(|h| h.join().ok())
        .collect();

    let upload = upload_mbps.filter(|u| u.is_finite() && *u > 0.0);
    let recommendations = build_recommendations(upload);
    let reachable: Vec<&EndpointProbe> = endpoints.iter().filter(|e| e.reachable).collect();

    if reachable.is_empty() {
        let (suggested_kbps, suggested_label) = suggest_for_upload(upload, 999.0, 999.0);
        return Ok(StreamHealthReport {
            status: "poor".to_string(),
            summary: "Tidak ada endpoint streaming yang bisa dijangkau. Periksa koneksi internet atau firewall.".to_string(),
            avg_ping_ms: None,
            jitter_ms: None,
            upload_mbps: upload,
            suggested_kbps,
            suggested_label: suggested_label.to_string(),
            endpoints,
            recommendations,
            checked_at_ms: now_ms(),
        });
    }

    let avg_ping = reachable.iter().filter_map(|e| e.avg_ms).sum::<f64>() / reachable.len() as f64;
    let avg_jitter =
        reachable.iter().filter_map(|e| e.jitter_ms).sum::<f64>() / reachable.len() as f64;
    let (suggested_kbps, suggested_label) = suggest_for_upload(upload, avg_ping, avg_jitter);

    let net_good = avg_ping <= 45.0 && avg_jitter <= 8.0;
    let net_ok = avg_ping <= 90.0 && avg_jitter <= 18.0;
    let upload_state = match upload {
        Some(u) if u >= 7.5 => 2,
        Some(u) if u >= 3.5 => 1,
        Some(_) => 0,
        None => 1,
    };

    let status = if net_good && upload_state == 2 {
        "excellent"
    } else if net_ok && upload_state >= 1 {
        "good"
    } else if avg_ping <= 160.0 && upload_state >= 1 {
        "fair"
    } else if avg_ping <= 160.0 {
        "fair"
    } else {
        "poor"
    };

    let upload_text = match upload {
        Some(u) => format!("Upload {:.1} Mbps.", u),
        None => "Isi upload speed dari speedtest untuk rekomendasi yang lebih presisi.".to_string(),
    };
    let summary = format!(
        "Ping rata-rata {:.0} ms, jitter {:.0} ms. {} Rekomendasi {} kbps untuk {}.",
        avg_ping, avg_jitter, upload_text, suggested_kbps, suggested_label
    );

    Ok(StreamHealthReport {
        status: status.to_string(),
        summary,
        avg_ping_ms: Some(round1(avg_ping)),
        jitter_ms: Some(round1(avg_jitter)),
        upload_mbps: upload,
        suggested_kbps,
        suggested_label: suggested_label.to_string(),
        endpoints,
        recommendations,
        checked_at_ms: now_ms(),
    })
}

pub(crate) fn quick_clean_blocking() -> QuickCleanResult {
    let temp = clean_temp_files_blocking().unwrap_or(CleanResult {
        deleted_files: 0,
        freed_bytes: 0,
        freed_mb: 0.0,
        skipped_locked: 0,
        locations: Vec::new(),
    });
    let ram = clear_ram_standby_blocking().unwrap_or(RamClearResult {
        ok: false,
        method: "none".to_string(),
        freed_mb: 0.0,
        before_avail_mb: 0.0,
        after_avail_mb: 0.0,
        requires_admin: false,
        message: "Clear RAM gagal.".to_string(),
    });
    let message = format!(
        "Quick Clean selesai: {} file sementara dihapus ({} MB), RAM dirapikan ({} MB).",
        temp.deleted_files, temp.freed_mb, ram.freed_mb
    );
    QuickCleanResult {
        ok: true,
        deleted_files: temp.deleted_files,
        freed_mb: temp.freed_mb,
        ram_freed_mb: ram.freed_mb,
        requires_admin: ram.requires_admin,
        message,
        completed_at_ms: now_ms(),
    }
}

// ---------------------------------------------------------------------------
// Tauri command wrappers
// ---------------------------------------------------------------------------

pub(crate) fn config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_config_dir()
        .map_err(|e| format!("Folder konfigurasi aplikasi tidak tersedia: {e}"))
}

async fn run_blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("Operasi background gagal: {e}"))?
}

#[tauri::command]
pub async fn clean_temp_files() -> Result<CleanResult, String> {
    run_blocking(clean_temp_files_blocking).await
}

#[tauri::command]
pub async fn clear_ram_standby() -> Result<RamClearResult, String> {
    run_blocking(clear_ram_standby_blocking).await
}

#[tauri::command]
pub async fn flush_dns() -> Result<BasicResult, String> {
    run_blocking(flush_dns_blocking).await
}

#[tauri::command]
pub async fn get_game_mode_status() -> Result<GameModeStatus, String> {
    run_blocking(game_mode_status_blocking).await
}

#[tauri::command]
pub async fn set_game_mode(enabled: bool) -> Result<GameModeStatus, String> {
    run_blocking(move || set_game_mode_blocking(enabled)).await
}

#[tauri::command]
pub async fn list_startup_apps() -> Result<Vec<StartupApp>, String> {
    run_blocking(list_startup_apps_blocking).await
}

#[tauri::command]
pub async fn detect_emulators(app: tauri::AppHandle) -> Result<DetectionResult, String> {
    let dir = config_dir(&app)?;
    run_blocking(move || Ok(detect_emulators_blocking(&dir))).await
}

#[tauri::command]
pub async fn set_custom_emulator_path(
    app: tauri::AppHandle,
    emulator: String,
    path: Option<String>,
) -> Result<DetectionResult, String> {
    let dir = config_dir(&app)?;
    let emulator_id = emulator.trim().to_ascii_lowercase();
    if !EMULATORS.iter().any(|s| s.id == emulator_id) {
        return Err(format!("Emulator tidak dikenal: {emulator}"));
    }
    let mut cleaned: Option<String> = None;
    if let Some(raw) = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
        let pb = validate_user_path(&raw)?;
        let spec = find_spec(&emulator_id)?;
        let resolved = if is_spec_conf(spec, &pb) {
            pb.parent().map(Path::to_path_buf).unwrap_or(pb)
        } else {
            pb
        };
        if !resolved.exists() {
            return Err(format!("Path tidak ditemukan: {}", resolved.display()));
        }
        cleaned = Some(resolved.to_string_lossy().to_string());
    }
    run_blocking(move || -> Result<DetectionResult, String> {
        let mut custom = load_custom_paths(&dir);
        match emulator_id.as_str() {
            "bluestacks" => custom.bluestacks = cleaned,
            "msi_app_player" => custom.msi_app_player = cleaned,
            "vphantom" => custom.vphantom = cleaned,
            _ => {}
        }
        save_custom_paths(&dir, &custom)?;
        Ok(detect_emulators_blocking(&dir))
    })
    .await
}

#[tauri::command]
pub async fn is_emulator_running(emulator: String) -> Result<bool, String> {
    let spec = find_spec(&emulator)?;
    run_blocking(move || {
        let procs = snapshot_processes();
        let direct: Vec<&ProcEntry> = procs.iter().filter(|p| process_matches(spec, p)).collect();
        Ok(pick_candidate(direct).is_some())
    })
    .await
}

#[tauri::command]
pub async fn unlock_emulator_fps(
    app: tauri::AppHandle,
    emulator: String,
    target_fps: u32,
    custom_data_dir: Option<String>,
) -> Result<UnlockResult, String> {
    let dir = config_dir(&app)?;
    run_blocking(move || {
        unlock_blocking(&dir, &emulator, target_fps, custom_data_dir.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn restore_emulator_backup(
    app: tauri::AppHandle,
    emulator: String,
    custom_data_dir: Option<String>,
) -> Result<RestoreResult, String> {
    let dir = config_dir(&app)?;
    run_blocking(move || restore_blocking(&dir, &emulator, custom_data_dir.as_deref())).await
}

#[tauri::command]
pub async fn apply_emulator_preset(
    app: tauri::AppHandle,
    emulator: String,
) -> Result<PresetResult, String> {
    let dir = config_dir(&app)?;
    run_blocking(move || apply_emulator_preset_blocking(&dir, &emulator)).await
}

#[tauri::command]
pub async fn check_stream_health(upload_mbps: Option<f64>) -> Result<StreamHealthReport, String> {
    run_blocking(move || check_stream_health_blocking(upload_mbps)).await
}

/// Quick Clean on demand (Command Palette / LAN stream deck / UI button).
/// Same engine the tray and global shortcut use, exposed as a command so the
/// frontend never has to guess the result.
#[tauri::command]
pub async fn quick_clean() -> Result<QuickCleanResult, String> {
    run_blocking(|| Ok(quick_clean_blocking())).await
}

// ---------------------------------------------------------------------------
// ClientAppSettings.json — out-of-process Unreal Engine frame cap override
// ---------------------------------------------------------------------------
//
// This is the *safe* alternative to injection: it only writes a file that some
// Unreal Engine builds read at startup. It changes nothing in a running process,
// never touches memory, and is fully reversible via `.bak`.
//
// Honesty rules for the UI:
// * Only affects games that actually read `ClientAppSettings.json`.
// * Requires a game restart.
// * Do NOT use on kernel anti-cheat games — writing into a game folder can be
//   flagged as tampering even though no memory is touched.

#[derive(Serialize, Clone)]
pub struct ClientAppSettingsResult {
    pub ok: bool,
    pub message: String,
    pub file_path: String,
    pub backup_path: String,
    pub backup_created: bool,
    pub changed_keys: Vec<String>,
}

const CLIENT_APP_SETTINGS_FILE: &str = "ClientAppSettings.json";

fn validate_fps_target(target_fps: u32) -> Result<u32, String> {
    if !(30..=1000).contains(&target_fps) {
        return Err("Target FPS harus antara 30 dan 1000.".to_string());
    }
    Ok(target_fps)
}

/// Pure merge: keeps every existing key, overrides only the frame-cap keys.
/// Returns the formatted JSON plus the list of keys that actually changed.
fn merge_client_app_settings(
    existing: Option<&str>,
    target_fps: u32,
    disable_vsync: bool,
) -> Result<(String, Vec<String>), String> {
    let mut map: serde_json::Map<String, serde_json::Value> = match existing {
        Some(raw) if !raw.trim().is_empty() => serde_json::from_str::<serde_json::Value>(raw)
            .map_err(|e| format!("ClientAppSettings.json yang ada bukan JSON valid: {e}"))?
            .as_object()
            .cloned()
            .ok_or_else(|| {
                "ClientAppSettings.json harus berupa objek JSON (bukan array/angka).".to_string()
            })?,
        _ => serde_json::Map::new(),
    };

    let mut changed = Vec::new();

    // Unreal reads FrameRateLimit as a float-formatted string.
    let fps_value = serde_json::Value::String(format!("{target_fps}.000000"));
    if map.get("FrameRateLimit") != Some(&fps_value) {
        map.insert("FrameRateLimit".to_string(), fps_value);
        changed.push(format!("FrameRateLimit=\"{target_fps}.000000\""));
    }

    if disable_vsync {
        let vsync = serde_json::Value::Bool(false);
        if map.get("bUseVSync") != Some(&vsync) {
            map.insert("bUseVSync".to_string(), vsync);
            changed.push("bUseVSync=false".to_string());
        }
    }

    // Dynamic resolution fights a fixed frame cap; leave it alone when it is absent
    // so we never invent settings the game did not already have.
    if map.contains_key("bUseDynamicResolution") && map.get("bUseDynamicResolution") != Some(&serde_json::Value::Bool(false)) {
        map.insert(
            "bUseDynamicResolution".to_string(),
            serde_json::Value::Bool(false),
        );
        changed.push("bUseDynamicResolution=false".to_string());
    }

    let body = serde_json::to_string_pretty(&serde_json::Value::Object(map))
        .map_err(|e| format!("Gagal menyusun JSON: {e}"))?;
    Ok((body, changed))
}

pub(crate) fn apply_client_app_settings_blocking(
    target_dir: &Path,
    target_fps: u32,
    disable_vsync: bool,
) -> Result<ClientAppSettingsResult, String> {
    let target_fps = validate_fps_target(target_fps)?;
    if !target_dir.is_dir() {
        return Err(format!(
            "Folder tidak ditemukan: {}. Pilih folder config game yang berisi ClientAppSettings.json.",
            target_dir.display()
        ));
    }
    if let Ok(meta) = fs::symlink_metadata(target_dir) {
        if is_reparse_point(&meta) {
            return Err("Folder target tidak boleh berupa symlink atau junction.".to_string());
        }
    }

    let file = target_dir.join(CLIENT_APP_SETTINGS_FILE);
    let backup = target_dir.join(format!("{CLIENT_APP_SETTINGS_FILE}.bak"));
    if let Ok(meta) = fs::symlink_metadata(&file) {
        if is_reparse_point(&meta) {
            return Err("ClientAppSettings.json tidak boleh berupa symlink.".to_string());
        }
    }

    let existing = if file.is_file() {
        Some(fs::read_to_string(&file).map_err(|e| format!("Gagal membaca ClientAppSettings.json: {e}"))?)
    } else {
        None
    };

    let backup_created = if existing.is_some() && !backup.exists() {
        fs::copy(&file, &backup)
            .map_err(|e| format!("Gagal membuat backup ClientAppSettings.json.bak: {e}"))?;
        true
    } else {
        false
    };

    let (body, changed) = merge_client_app_settings(existing.as_deref(), target_fps, disable_vsync)?;
    fs::write(&file, body.as_bytes())
        .map_err(|e| format!("Gagal menulis ClientAppSettings.json: {e}"))?;

    let message = format!(
        "Frame cap {target_fps} FPS ditulis ke {}. {} Restart game agar terbaca.",
        file.display(),
        if backup_created {
            "Backup asli dibuat."
        } else if existing.is_some() {
            "Backup asli yang lama dipertahankan."
        } else {
            "File dibuat baru (belum ada sebelumnya)."
        }
    );

    Ok(ClientAppSettingsResult {
        ok: true,
        message,
        file_path: file.to_string_lossy().to_string(),
        backup_path: backup.to_string_lossy().to_string(),
        backup_created,
        changed_keys: changed,
    })
}

pub(crate) fn restore_client_app_settings_blocking(target_dir: &Path) -> Result<ClientAppSettingsResult, String> {
    if !target_dir.is_dir() {
        return Err(format!("Folder tidak ditemukan: {}", target_dir.display()));
    }
    let file = target_dir.join(CLIENT_APP_SETTINGS_FILE);
    let backup = target_dir.join(format!("{CLIENT_APP_SETTINGS_FILE}.bak"));

    let (message, changed) = if backup.is_file() {
        if let Ok(meta) = fs::symlink_metadata(&backup) {
            if is_reparse_point(&meta) {
                return Err("Backup ClientAppSettings.json.bak tidak boleh symlink.".to_string());
            }
        }
        fs::copy(&backup, &file)
            .map_err(|e| format!("Gagal restore ClientAppSettings.json dari backup: {e}"))?;
        let _ = fs::remove_file(&backup);
        (
            "ClientAppSettings.json dikembalikan dari backup .bak.".to_string(),
            vec!["restored-from-bak".to_string()],
        )
    } else if file.is_file() {
        fs::remove_file(&file)
            .map_err(|e| format!("Gagal menghapus ClientAppSettings.json: {e}"))?;
        (
            "Tidak ada backup; file ClientAppSettings.json buatan VERR GEAR dihapus.".to_string(),
            vec!["removed".to_string()],
        )
    } else {
        return Err(
            "Tidak ada ClientAppSettings.json maupun backup di folder itu — tidak ada yang perlu di-restore."
                .to_string(),
        );
    };

    Ok(ClientAppSettingsResult {
        ok: true,
        message,
        file_path: file.to_string_lossy().to_string(),
        backup_path: backup.to_string_lossy().to_string(),
        backup_created: false,
        changed_keys: changed,
    })
}

#[tauri::command]
pub async fn apply_client_app_settings(
    path: String,
    target_fps: u32,
    disable_vsync: Option<bool>,
) -> Result<ClientAppSettingsResult, String> {
    let dir = validate_user_path(&path)?;
    run_blocking(move || apply_client_app_settings_blocking(&dir, target_fps, disable_vsync.unwrap_or(true))).await
}

#[tauri::command]
pub async fn restore_client_app_settings(
    path: String,
) -> Result<ClientAppSettingsResult, String> {
    let dir = validate_user_path(&path)?;
    run_blocking(move || restore_client_app_settings_blocking(&dir)).await
}

// ---------------------------------------------------------------------------
// Unit tests (pure logic + temp folder cleanup)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// PC Gaming & Latency Tweaks (Registry & Power Plan, 100% Reversible)
// ---------------------------------------------------------------------------

const HIGH_PERF_GUID: &str = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";
const BALANCED_GUID: &str = "381b4222-f694-41f0-9685-ff5bb260df2e";

#[derive(Serialize, Clone)]
pub struct GamingTweaksStatus {
    pub power_plan: bool,
    pub mouse_accel: bool,
    pub game_dvr: bool,
    pub visual_fx: bool,
    pub active_power_scheme: String,
}

fn read_active_power_scheme() -> String {
    let out = Command::new("powercfg")
        .arg("/getactivescheme")
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    match out {
        Ok(o) => String::from_utf8_lossy(&o.stdout).trim().to_string(),
        Err(_) => String::new(),
    }
}

fn read_hkcu_string(subkey: &str, value: &str) -> Option<String> {
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(subkey, KEY_READ)
        .ok()?;
    key.get_value::<String, _>(value).ok()
}

fn read_hkcu_u32(subkey: &str, value: &str) -> Option<u32> {
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(subkey, KEY_READ)
        .ok()?;
    key.get_value::<u32, _>(value).ok()
}

fn write_hkcu_string(subkey: &str, name: &str, val: &str) -> Result<(), String> {
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(subkey)
        .map_err(|e| format!("Gagal membuka registry {subkey}: {e}"))?;
    key.set_value(name, &val)
        .map_err(|e| format!("Gagal menulis {subkey}\\{name}: {e}"))
}

fn write_hkcu_u32(subkey: &str, name: &str, val: u32) -> Result<(), String> {
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(subkey)
        .map_err(|e| format!("Gagal membuka registry {subkey}: {e}"))?;
    key.set_value(name, &val)
        .map_err(|e| format!("Gagal menulis {subkey}\\{name}: {e}"))
}

fn read_gaming_tweaks_status() -> GamingTweaksStatus {
    let scheme = read_active_power_scheme();
    let power_plan = scheme.to_ascii_lowercase().contains(HIGH_PERF_GUID);

    let mouse_speed = read_hkcu_string("Control Panel\\Mouse", "MouseSpeed").unwrap_or_default();
    let mouse_t1 = read_hkcu_string("Control Panel\\Mouse", "MouseThreshold1").unwrap_or_default();
    let mouse_t2 = read_hkcu_string("Control Panel\\Mouse", "MouseThreshold2").unwrap_or_default();
    let mouse_accel = mouse_speed == "0" && mouse_t1 == "0" && mouse_t2 == "0";

    let app_cap = read_hkcu_u32(
        "Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR",
        "AppCaptureEnabled",
    );
    let dvr_en = read_hkcu_u32("System\\GameConfigStore", "GameDVR_Enabled");
    let game_dvr = app_cap == Some(0) && dvr_en == Some(0);

    let vfx = read_hkcu_u32(
        "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects",
        "VisualFXSetting",
    );
    let visual_fx = vfx == Some(2);

    GamingTweaksStatus {
        power_plan,
        mouse_accel,
        game_dvr,
        visual_fx,
        active_power_scheme: scheme,
    }
}

fn apply_single_tweak(tweak_id: &str, enabled: bool) -> Result<(), String> {
    match tweak_id {
        "power_plan" => {
            let guid = if enabled { HIGH_PERF_GUID } else { BALANCED_GUID };
            let out = Command::new("powercfg")
                .args(["/setactive", guid])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| format!("Gagal menjalankan powercfg: {e}"))?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                return Err(format!("powercfg gagal mengubah power plan: {err}"));
            }
            Ok(())
        }
        "mouse_accel" => {
            if enabled {
                write_hkcu_string("Control Panel\\Mouse", "MouseSpeed", "0")?;
                write_hkcu_string("Control Panel\\Mouse", "MouseThreshold1", "0")?;
                write_hkcu_string("Control Panel\\Mouse", "MouseThreshold2", "0")?;
            } else {
                write_hkcu_string("Control Panel\\Mouse", "MouseSpeed", "1")?;
                write_hkcu_string("Control Panel\\Mouse", "MouseThreshold1", "6")?;
                write_hkcu_string("Control Panel\\Mouse", "MouseThreshold2", "10")?;
            }
            Ok(())
        }
        "game_dvr" => {
            let val: u32 = if enabled { 0 } else { 1 };
            write_hkcu_u32(
                "Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR",
                "AppCaptureEnabled",
                val,
            )?;
            write_hkcu_u32("System\\GameConfigStore", "GameDVR_Enabled", val)?;
            Ok(())
        }
        "visual_fx" => {
            let val: u32 = if enabled { 2 } else { 0 };
            write_hkcu_u32(
                "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects",
                "VisualFXSetting",
                val,
            )?;
            Ok(())
        }
        _ => Err(format!("Tweak tidak dikenal: {tweak_id}")),
    }
}

#[tauri::command]
pub async fn get_gaming_tweaks_status() -> Result<GamingTweaksStatus, String> {
    tauri::async_runtime::spawn_blocking(read_gaming_tweaks_status)
        .await
        .map_err(|e| format!("Task gagal: {e}"))
}

#[tauri::command]
pub async fn apply_gaming_tweak(tweak_id: String, enabled: bool) -> Result<GamingTweaksStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        apply_single_tweak(&tweak_id, enabled)?;
        Ok(read_gaming_tweaks_status())
    })
    .await
    .map_err(|e| format!("Task gagal: {e}"))?
}

#[tauri::command]
pub async fn restore_all_gaming_tweaks() -> Result<GamingTweaksStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut errors = Vec::new();
        for id in ["power_plan", "mouse_accel", "game_dvr", "visual_fx"] {
            if let Err(e) = apply_single_tweak(id, false) {
                errors.push(e);
            }
        }
        if !errors.is_empty() {
            return Err(errors.join(" | "));
        }
        Ok(read_gaming_tweaks_status())
    })
    .await
    .map_err(|e| format!("Task gagal: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrite_conf_without_prefixes() {
        let input = "enable_high_fps=\"0\"\nmax_fps=\"30\"\nenable_vsync=\"1\"\nother=\"keep\"\n";
        let (out, updated, added) = rewrite_fps_conf(input, 120);
        assert!(out.contains("enable_high_fps=\"1\""));
        assert!(out.contains("max_fps=\"120\""));
        assert!(out.contains("enable_vsync=\"0\""));
        assert!(out.contains("other=\"keep\""));
        assert!(added.is_empty());
        assert_eq!(updated.len(), 3);
    }

    #[test]
    fn rewrite_conf_prefixed_and_appends_missing() {
        let input = "bst.enable_high_fps=\"0\"\r\nbst.feature.enable_vsync=\"1\"\r\nbst.other=\"x\"\r\n";
        let (out, updated, added) = rewrite_fps_conf(input, 240);
        assert!(out.contains("bst.enable_high_fps=\"1\""));
        assert!(out.contains("bst.feature.enable_vsync=\"0\""));
        assert!(out.contains("bst.max_fps=\"240\""));
        assert!(out.contains("\r\n"));
        assert_eq!(updated.len(), 2);
        assert_eq!(added, vec!["max_fps=\"240\"".to_string()]);
    }

    #[test]
    fn rewrite_conf_handles_instance_keys() {
        let input = "bst.instance.Pie64.enable_high_fps=\"0\"\nbst.instance.Pie64.max_fps=\"60\"\nbst.instance.Pie64.enable_vsync=\"1\"\n";
        let (out, updated, added) = rewrite_fps_conf(input, 90);
        assert!(out.contains("bst.instance.Pie64.max_fps=\"90\""));
        assert!(out.contains("bst.instance.Pie64.enable_high_fps=\"1\""));
        assert!(out.contains("bst.instance.Pie64.enable_vsync=\"0\""));
        assert_eq!(updated.len(), 3);
        assert!(added.is_empty());
    }

    #[test]
    fn strip_conf_prefix_works() {
        assert_eq!(strip_conf_prefix("bst.feature.max_fps"), "max_fps");
        assert_eq!(strip_conf_prefix("bst.max_fps"), "max_fps");
        assert_eq!(strip_conf_prefix("max_fps"), "max_fps");
    }

    #[test]
    fn cleanup_counts_and_removes_files() {
        let root = std::env::temp_dir().join(format!("verrgear_clean_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("nested")).unwrap();
        fs::write(root.join("a.tmp"), vec![0u8; 1024]).unwrap();
        fs::write(root.join("nested").join("b.log"), vec![0u8; 2048]).unwrap();

        let mut deleted = 0;
        let mut bytes = 0;
        let mut skipped = 0;
        clean_dir_recursive(&root, &mut deleted, &mut bytes, &mut skipped);
        assert_eq!(deleted, 2);
        assert_eq!(bytes, 3072);
        assert!(!root.join("a.tmp").exists());
        assert!(!root.join("nested").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn log_cleanup_only_removes_log_like_files() {
        let root = std::env::temp_dir().join(format!("verrgear_logs_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("engine.log"), b"log").unwrap();
        fs::write(root.join("config.conf"), b"keep").unwrap();

        let mut deleted = 0;
        let mut bytes = 0;
        let mut skipped = 0;
        clean_logs_recursive(&root, &mut deleted, &mut bytes, &mut skipped, 0);
        assert_eq!(deleted, 1);
        assert!(!root.join("engine.log").exists());
        assert!(root.join("config.conf").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn recommendations_follow_upload_speed() {
        let recs = build_recommendations(Some(8.0));
        let r1080p60 = recs.iter().find(|r| r.label == "1080p · 60 fps").unwrap();
        assert_eq!(r1080p60.bitrate_kbps, 6000);
        assert_eq!(r1080p60.fits_upload, Some(false));
        let r720p60 = recs.iter().find(|r| r.label == "720p · 60 fps").unwrap();
        assert_eq!(r720p60.fits_upload, Some(true));

        let no_upload = build_recommendations(None);
        assert!(no_upload.iter().all(|r| r.fits_upload.is_none()));
    }

    #[test]
    fn suggestion_prefers_higher_bitrate_on_good_upload() {
        assert_eq!(suggest_for_upload(Some(12.0), 80.0, 20.0).0, 6000);
        assert_eq!(suggest_for_upload(Some(4.0), 20.0, 2.0).0, 2500);
        assert_eq!(suggest_for_upload(None, 30.0, 4.0).0, 6000);
    }

    #[test]
    fn fps_validation_rejects_unsupported_targets() {
        assert!(!TARGET_FPSS.contains(&60));
        assert!(TARGET_FPSS.contains(&90));
        assert!(TARGET_FPSS.contains(&120));
        assert!(TARGET_FPSS.contains(&240));
    }

    #[test]
    fn client_app_settings_created_when_absent() {
        let (body, changed) = merge_client_app_settings(None, 144, true).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["FrameRateLimit"], "144.000000");
        assert_eq!(parsed["bUseVSync"], false);
        assert!(changed.iter().any(|k| k.starts_with("FrameRateLimit")));
    }

    #[test]
    fn client_app_settings_preserves_unrelated_keys() {
        let existing = r#"{"sg.TextureQuality":"3","sg.ShadowQuality":"2","FrameRateLimit":"60.000000"}"#;
        let (body, changed) = merge_client_app_settings(Some(existing), 240, true).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["sg.TextureQuality"], "3");
        assert_eq!(parsed["sg.ShadowQuality"], "2");
        assert_eq!(parsed["FrameRateLimit"], "240.000000");
        // FrameRateLimit changed, bUseVSync added.
        assert_eq!(changed.len(), 2);
    }

    #[test]
    fn client_app_settings_rejects_invalid_json_and_arrays() {
        assert!(merge_client_app_settings(Some("{not json"), 120, true).is_err());
        assert!(merge_client_app_settings(Some("[1,2,3]"), 120, true).is_err());
    }

    #[test]
    fn client_app_settings_is_idempotent() {
        let (first, changed_first) = merge_client_app_settings(None, 90, true).unwrap();
        let (_, changed_second) = merge_client_app_settings(Some(&first), 90, true).unwrap();
        assert!(!changed_first.is_empty());
        assert!(changed_second.is_empty(), "re-applying must be a no-op");
    }

    #[test]
    fn client_app_settings_validates_fps_range() {
        assert!(validate_fps_target(29).is_err());
        assert!(validate_fps_target(1001).is_err());
        assert_eq!(validate_fps_target(30).unwrap(), 30);
        assert_eq!(validate_fps_target(144).unwrap(), 144);
    }

    #[test]
    fn client_app_settings_round_trip_on_disk() {
        let dir = std::env::temp_dir().join(format!("verrgear_cas_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join(CLIENT_APP_SETTINGS_FILE);
        fs::write(&file, r#"{"sg.ShadowQuality":"1"}"#).unwrap();

        let applied = apply_client_app_settings_blocking(&dir, 144, true).unwrap();
        assert!(applied.backup_created);
        let written: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(written["FrameRateLimit"], "144.000000");
        assert_eq!(written["sg.ShadowQuality"], "1");

        let restored = restore_client_app_settings_blocking(&dir).unwrap();
        assert!(restored.ok);
        let back: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert!(back.get("FrameRateLimit").is_none(), "restore removes our key");
        assert!(!dir.join(format!("{CLIENT_APP_SETTINGS_FILE}.bak")).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn client_app_settings_restore_deletes_our_own_file() {
        let dir = std::env::temp_dir().join(format!("verrgear_cas2_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        apply_client_app_settings_blocking(&dir, 120, true).unwrap();
        assert!(dir.join(CLIENT_APP_SETTINGS_FILE).is_file());
        restore_client_app_settings_blocking(&dir).unwrap();
        assert!(!dir.join(CLIENT_APP_SETTINGS_FILE).exists());
        assert!(restore_client_app_settings_blocking(&dir).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
