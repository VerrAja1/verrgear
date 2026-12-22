# Project Rules: All-in-One Streamer & Gaming Utility Hub

## Stack
- Desktop: Tauri v2 (Rust backend) + React/Next.js + Tailwind CSS
- Mobile: Kotlin (Android Native) + Jetpack Compose
- Backend: Supabase (Auth, PostgreSQL, Realtime, Storage)

## Tauri v2 & Rust Rules
- WAJIB gunakan sintaks Tauri v2 (capabilities/permissions di `src-tauri/capabilities/default.json`, bukan `allowlist` v1).
- Pisahkan tugas berat ke Rust (`src-tauri/src/`): RAM/Temp cleaner, Flush DNS, global key/mouse listener, dan local WebSocket server (`tokio-tungstenite`).
- Pastikan kode Rust memory-safe, ringan, dan tanpa memblokir main thread.

## Supabase Rules
- WAJIB aktifkan Row Level Security (RLS) di setiap tabel baru (`profiles`, `license_keys`, `messages`, `overlays`).
- Role-Based Access Control (RBAC): Hanya `profiles.role === 'admin'` yang boleh mengakses dan mengubah `license_keys`.
- Gunakan Supabase Realtime secara efisien dan selalu lakukan cleanup/unsubscribe saat komponen unmount.

## UI & Product Rules
- Semua fitur Free & Premium BEBAS WATERMARK.
- Desain UI: Dark minimalist, clean, high-contrast, modern (bukan template generic).
- Jangan gunakan placeholder kosong; tulis kode yang langsung bisa dijalankan.
