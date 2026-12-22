# VERR GEAR

All-in-one streamer & gaming utility hub for Windows — a fast Rust/Tauri v2
desktop core with a React frontend, backed by Supabase (auth, PostgreSQL with
row-level security, realtime, edge functions).

One app, no watermarks on any tier:

- **Optimizer** — temp/RAM cleaner, DNS flush, Game Mode, startup apps,
  emulator auto-detect, safe high-FPS unlocker (config override with `.bak`
  backups, no DLL injection) and a stream health checker.
- **Input Overlay** — a global keyboard & mouse hook drawn by a reactive BongoCat
  overlay: transparent click-through window or a token-protected
  `http://127.0.0.1` Browser Source for OBS, with live telemetry and custom
  sprites.
- **Studio Overlay** — donation alerts & overlay data for SociaBuzz/Saweria
  streamers, stored in your own Supabase project.
- **Mobile Connect** — a LAN WebSocket stream deck (phone → PC) with a CSPRNG
  pairing token and rate limiting: mute mic, quick clean, hotkeys and more.
- **Accounts** — email auth with profiles, an optional license-key tier
  (`Free` / `Premium`) and an admin panel. All authorization is enforced by
  PostgreSQL RLS, never by the client.

## Open-core boundary

This repository is the **open edition** of VERR GEAR and builds cleanly on its
own. A few modules are closed-core and live only in the private tree:

| Module | Public replacement |
| --- | --- |
| One-click tweak engine (`tweaks`) | `src-tauri/src/stubs/tweaks_stub.rs` — same command surface, answers honestly that the engine is absent |
| 2x FPS injector (`injection` + payload) | `src-tauri/src/stubs/injection_stub.rs` — same command surface, honest absence |
| Full overlay sprite table | `src-tauri/src/stubs/overlay_sprites_open.rs` — Apache-2.0 artwork only |
| Mver character bundles (`mver/`, `umeru/`) | Not bundled; the overlay registers only the Apache-2.0 classic/desk models |

Everything else — optimizer, input hook, overlay windows & Browser Source,
LAN server, audio, HWID, auth/license UI, Supabase schema and the donation
webhook — is right here in the open.

The closed-core modules are compiled in with the `pro` cargo feature
(`tauri build --features pro`) from the private tree; the open build never
references them. Public GitHub Releases are built from this open tree.

## Requirements

- Windows 10/11
- [Node.js](https://nodejs.org) 20+ and npm
- [Rust](https://rustup.rs) 1.77.2+ (stable)
- [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (pre-installed on Windows 11)
- A [Supabase](https://supabase.com) project (free tier works)

## Getting started

```bash
npm install
copy .env.example .env    # then fill in your Supabase URL + publishable key
```

Desktop app (recommended):

```bash
npm run desktop:dev
```

Frontend only (limited to browser capabilities):

```bash
npm run dev
```

### Supabase setup

1. Create a project, then apply the SQL migrations in order from
   `supabase/migrations/` (SQL editor or `supabase db push`).
2. Every table ships with RLS policies — do not disable them.
3. Optional: deploy the donation webhook edge function
   (`supabase/functions/donation-webhook`) and set its secrets
   (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, …) via
   `supabase secrets set`. The service-role key is only ever read from the
   edge function environment — never from the client, never committed.

## Building

```bash
npm run build          # type-check + frontend bundle
npm run desktop:build  # Windows installer (NSIS + MSI) from the open tree
```

Optional, to bake the Supabase publishable values into the binary for the
Studio Overlay token bootstrap (the frontend `.env` alone is enough for
everything else):

```powershell
$env:VERRGEAR_SUPABASE_URL = "https://<ref>.supabase.co"
$env:VERRGEAR_SUPABASE_ANON_KEY = "<publishable key>"
npm run desktop:build
```

## Overlay artwork & attribution

The bundled BongoCat sprites are the artwork of
[BongoCat](https://github.com/ayangweb/BongoCat) by ayangweb, licensed under
Apache-2.0 — see `public/overlays/bongocat/NOTICE.md` for the full provenance
record. The additional character bundles in the full build are derived from a
third-party distribution whose licence does not allow redistribution, which is
why they are not part of this repository. Asset pipeline scripts live in
`tools/` and only operate on local, untracked source folders.

## Download

Prebuilt Windows installers are on the
[GitHub Releases](https://github.com/VerrAja1/verrgear/releases) page. Every
release lists SHA-256 checksums for all assets.

## License

[MIT](LICENSE) © 2026 VERR GEAR. Third-party notices: BongoCat artwork
(Apache-2.0) in `public/overlays/bongocat/NOTICE.md`.
