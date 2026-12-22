# PRD — All-in-One Streamer & Gaming Utility Hub

## 1. Visi & Prinsip Produk
Aplikasi desktop Windows native (`.exe` / NSIS installer) yang terhubung dengan aplikasi companion Android (Kotlin) sebagai ekosistem lengkap untuk kebutuhan PC, optimizer game/emulator, overlay live-streaming, komunitas chat, dan remote stream deck.

### Prinsip Utama
1. **Zero Watermark:** Seluruh fitur Free dan Premium 100% bebas watermark.
2. **Ultra-Lightweight (Rust Core):** Seluruh proses berat (optimizer, global keyboard/mouse listener, network tweak, monitoring, dan local WebSocket server) dieksekusi di *thread* Rust (Tauri v2) dengan penggunaan RAM dan CPU minimal.
3. **Single App Architecture (RBAC):** Satu aplikasi melayani User biasa dan Admin. Panel Admin hanya muncul dan dapat diakses jika `profiles.role === 'admin'`.
4. **Cross-Platform Ecosystem:** Aplikasi PC dan HP terhubung *real-time* melalui dua jalur: **Supabase Realtime** (Cloud Sync jarak jauh) dan **Local WebSocket LAN** (Stream Deck ultra-cepat via QR pairing).
5. **Native Desktop Experience:** Mendukung Windows NSIS installer (`Setup.exe`), `.msi`, dan *System Tray* (minimize to tray saat tombol close ditekan agar hotkey, optimizer, dan WebSocket HP tetap aktif di background).

---

## 2. Arsitektur & Tech Stack
- **Desktop PC App:** Tauri v2 (Rust backend) + React + TypeScript + Tailwind CSS (UI).
- **Mobile App (Companion):** Kotlin (Android Native) + Jetpack Compose + Shizuku API (opsional untuk deep mobile tweaks tanpa root).
- **Backend / Database / Auth / Realtime:** Supabase (PostgreSQL, Auth, Realtime Channels, Storage, Row Level Security).
- **UI/UX Style:** Dark minimalist, clean, high-contrast, modern (tanpa elemen ramai/cluttered).

---

## 3. Struktur Role & Monetisasi
### A. Role
- `user`: Pengguna standar (tier `free` atau `premium`).
- `admin`: Pengelola sistem dengan akses penuh ke tab tersembunyi **Admin Panel** di dalam aplikasi yang sama.

### B. Sistem Tier & License Key
- **FREE:** Zero watermark, fitur inti dasar, layout & tema standar, 1 profil aktif, local-only.
- **PREMIUM (License Key):** Unlock semua kebebasan kustomisasi, deep tweaks, cloud sync multi-profile, soundboard, custom profile/GIF, remote stream deck full.
- **Mekanisme License Key:**
  - Format: `VERR-{DURASI}-{RANDOM}` (7, 30, 90, 365 hari, atau Lifetime).
  - Aktivasi melalui input key di aplikasi dengan validasi server & optional HWID lock.
  - Saat `premium_until` melewati waktu sekarang, tier otomatis turun ke `free` tanpa menghapus data/konfigurasi user (terkunci sementara hingga perpanjang).

---

## 4. Spesifikasi Fitur Lengkap

### A. PC & Stream Optimizer (Rust Core — Aman Anti-Cheat)
*Tidak ada injeksi DLL ke file game. Semua tweak bersifat reversible (disertai opsi Undo/Restore Point).*
- **Free:**
  - Clear RAM standby & hapus temp/junk file Windows.
  - Startup App Manager & aktivasi Windows Game Mode.
  - Flush DNS manual.
  - Preset dasar emulator: BlueStacks, MSI App Player, dan VPhantom.
  - Stream Health Checker dasar (upload speed vs rekomendasi bitrate).
- **Premium:**
  - Extreme Optimizer: Debloat service sampah Windows, Power Plan ekstrem, dan deep registry tweak pengurang input delay.
  - Auto-Switch Profile: Deteksi otomatis proses game/emulator yang dibuka (Valorant, GTA RP, Roblox, Minecraft, FC, BlueStacks, MSI, VPhantom) dan terapkan profil optimasi otomatis.
  - OBS & TikTok Live Studio Auto-Tuner (rekomendasi bitrate, encoder NVENC/CPU, resolusi).
  - Audio Fixer & Anti-Echo + EQ Preset (footstep game & kejelasan mic).
  - Anti-Stutter Frame-Time & suhu CPU/GPU monitor (overlay ringan).
  - Auto-Clean Cache & Shader otomatis saat game/emulator ditutup.
  - Streamer Privacy Mode (1 tombol blur IP, email, notif Windows, stream key).

### B. Input Overlay (NohBoard-Style — No Watermark)
- **Engine:** Global keyboard & mouse hook berlatensi rendah di Rust, dirender via local transparent window / OBS browser source.
- **Free:**
  - Layout siap pakai: Full Keyboard + Mouse, WASD Minimalis.
  - 2 tema warna bawaan (Dark & Light minimalis).
  - Real-time keypress, klik, scroll, mouse trail opsional.
  - 1 profil aktif (local-only).
- **Premium:**
  - Drag-and-Drop Visual Layout Builder (tambah/hapus/resize/pindah tombol tanpa edit JSON).
  - Custom warna background, border, efek glow/neon, font, dan opacity.
  - Custom Sprite / Character Theme (upload gambar/GIF sendiri yang bereaksi saat tombol ditekan).
  - Keystroke Counter live (CPS / APM).
  - Multi-Profile & Cloud Sync per game.

### C. Studio Overlay, Konten & Interaksi (No Watermark)
- **Free:**
  - Queue / Waiting List Overlay standar (1 template FF, hitam/putih).
  - Donate Alert standar (teks & suara bawaan).
  - Crosshair Overlay (3 pilihan dasar).
- **Premium:**
  - Universal Queue Builder (mabar FF, Valorant, MLBB, Roblox, request lagu, antrian joki/top-up) — custom warna, font, gambar.
  - Custom Donate & Alert Studio (upload GIF/Video/MP3 custom, atur animasi, test live).
  - Soundboard / Meme SFX Deck (hotkey keyboard, upload audio sendiri).
  - Auto-Clip Marker (hotkey penanda timestamp / replay).
  - Chat Overlay & TTS (Text-to-Speech) untuk single-monitor streamer.
  - VIP Theme Pack & live preview OBS/TikTok Live Studio auto-link.

### D. Komunitas Chat, Profil & Kustomisasi UI
- **Auth:** Login/Register via Email & Password atau Google Login (Supabase Auth).
- **Realtime Chat (Supabase Realtime):**
  - Channel: `#general`, `#mabar-ff`, `#mabar-non-ff`, `#share-preset`, `#lapor-bug`.
  - Fitur share kartu preset di chat dengan tombol **"Apply Preset"**.
- **Custom Profile & Theme:**
  - Avatar (GIF untuk Premium), banner, bio, badge (`Free`, `Premium`, `Admin`, `Early Supporter`).
  - Kustomisasi aksen warna UI aplikasi (untuk Premium).

### E. Cross-Device Ecosystem (PC <-> HP)
- **Cloud Sync (Supabase Realtime):** Sinkronisasi akun, profil, tema, preset overlay, dan antrian mabar secara real-time di semua device.
- **Local Stream Deck (LAN WebSocket):** Aplikasi PC menampilkan QR Code (IP lokal + token). HP melakukan scan untuk pairing dan mengontrol PC dengan latensi ~0ms (mute mic, ganti scene OBS, putar soundboard, next/kick antrian FF).
- **Fitur Mobile (Android):**
  - Free: Mobile Touch Visualizer (no watermark), Game Booster basic, Stream Deck Lite, Antrian/Donate standar.
  - Premium: Custom Touch & Character Overlay, Deep Mobile Tweaks (Shizuku/ADB mode), Full Remote Stream Deck, Cloud Sync tanpa batas.

### F. Built-in Admin Panel (RBAC — Dalam 1 App)
- Menu **Admin Panel** hanya dirender jika `profiles.role === 'admin'`.
- Dilindungi oleh **Row Level Security (RLS)** Supabase di sisi server.
- Fitur:
  - Batch Generate License Key (pilih durasi: 7, 30, 90, 365 hari, Lifetime).
  - Monitoring daftar key (`unused`, `active`, `expired`) + user pemakai & HWID.
  - Revoke key / Ban user.

---

## 5. Skema Database (Supabase PostgreSQL)
- `profiles`:
  - `id` (uuid, PK, references `auth.users`)
  - `username` (text, unique)
  - `role` (text: `'user' | 'admin'`, default `'user'`)
  - `tier` (text: `'free' | 'premium'`, default `'free'`)
  - `premium_until` (timestamptz, nullable)
  - `avatar_url` (text, nullable)
  - `banner_url` (text, nullable)
  - `bio` (text, nullable)
  - `theme_config` (jsonb, default `'{}'`)
  - `created_at` (timestamptz)
- `license_keys`:
  - `id` (uuid, PK)
  - `key_code` (text, unique)
  - `duration_days` (int, nullable untuk Lifetime)
  - `is_used` (boolean, default false)
  - `used_by` (uuid, nullable, references `profiles`)
  - `hwid` (text, nullable)
  - `expires_at` (timestamptz, nullable)
  - `created_at` (timestamptz)
- `messages`:
  - `id` (uuid, PK)
  - `channel` (text)
  - `user_id` (uuid, references `profiles`)
  - `content` (text)
  - `preset_payload` (jsonb, nullable)
  - `created_at` (timestamptz)
- `overlays`:
  - `id` (uuid, PK)
  - `user_id` (uuid, references `profiles`)
  - `type` (text: `'input' | 'queue' | 'donate' | 'crosshair'`)
  - `name` (text)
  - `config_json` (jsonb)
  - `is_active` (boolean, default false)
  - `updated_at` (timestamptz)

---

## 6. Roadmap Eksekusi
1. **Fase 1 (Fondasi & Keamanan):** Setup Supabase schema, trigger register, RLS, Auth UI, Redeem License Key, dan Built-in Admin Panel.
2. **Fase 2 (Rust Core & Packaging):** Konfigurasi `tauri.conf.json` (NSIS `.exe`, `.msi`, System Tray), Optimizer basic (RAM/Temp/DNS), dan Global Input Hook.
3. **Fase 3 (Overlay Studio & Komunitas):** Input Overlay NohBoard-style (No Watermark), Queue & Donate Builder, Realtime Chat & Custom Profile.
4. **Fase 4 (Cross-Device PC <-> HP):** WebSocket server Rust + QR Code Pairing di PC, dilanjutkan pembangunan Android Companion App (Kotlin).