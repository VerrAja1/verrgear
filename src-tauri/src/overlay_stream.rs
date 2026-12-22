//! VERR GEAR — local Browser Source endpoint for the Input Overlay.
//!
//! OBS can capture a window, but a window capture of a transparent click-through
//! overlay is fiddly: the user has to line it up with the game, exclude the
//! cursor, and the capture goes blank the moment the window hides. A Browser
//! Source is the shape streamers actually expect, so this module serves the
//! BongoCat overlay over `http://127.0.0.1:<port>/` and pushes the same input
//! events the desktop window uses down a WebSocket on the same port.
//!
//! The endpoint binds to loopback only and every route requires the random token
//! [`start_overlay_stream`] generated, so another local process cannot read the
//! stream by guessing the port and nothing is exposed to the LAN.
//!
//! HTTP is hand-rolled: the only methods served are `GET` with no body and no
//! pipelining, which is all a Browser Source does, and it keeps the dependency
//! list at the WebSocket crate the app already had.

use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::Message;

use crate::overlay_sprites;

const PAGE_TEMPLATE: &str = include_str!("../templates/bongocat-overlay.html");
const DEFAULT_PORT: u16 = 9471;
/// How many ports past the preferred one to try before giving up.
const PORT_ATTEMPTS: u16 = 10;
/// Cap on a request head. Only `GET` is served, so nothing legitimate is longer.
const MAX_HEAD: usize = 8 * 1024;
const ACCENT_FALLBACK: &str = "#2dd4bf";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

pub struct OverlayStreamState {
    server: std::sync::Mutex<Option<Server>>,
}

struct Server {
    port: u16,
    token: String,
    task: tauri::async_runtime::JoinHandle<()>,
}

impl Default for OverlayStreamState {
    fn default() -> Self {
        Self {
            server: std::sync::Mutex::new(None),
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OverlayStreamStatus {
    pub running: bool,
    pub port: u16,
    /// The URL to paste into an OBS Browser Source, token included.
    pub url: String,
    /// The WebSocket the page connects to, shown for debugging.
    pub ws_url: String,
    /// Shared secret in the URL; regenerated every time the server starts.
    pub token: String,
}

impl OverlayStreamStatus {
    fn stopped() -> Self {
        Self {
            running: false,
            port: 0,
            url: String::new(),
            ws_url: String::new(),
            token: String::new(),
        }
    }

    fn running(port: u16, token: &str) -> Self {
        Self {
            running: true,
            port,
            url: format!("http://127.0.0.1:{port}/?token={token}"),
            ws_url: format!("ws://127.0.0.1:{port}/ws?token={token}"),
            token: token.to_string(),
        }
    }
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
enum Route {
    /// The overlay page itself.
    Page,
    /// A vendored sprite, keyed by its path below `overlays/bongocat`.
    Sprite(String),
    Ws,
    Health,
    NotFound,
}

/// Split a request target into its path and its `token` query parameter.
///
/// Tokens are generated alphanumeric, so no percent-decoding is needed and a
/// value can be compared as it arrives.
fn split_target(target: &str) -> (&str, Option<&str>) {
    let (path, query) = match target.split_once('?') {
        Some((path, query)) => (path, query),
        None => (target, ""),
    };
    let token = query.split('&').find_map(|pair| {
        let (key, value) = pair.split_once('=')?;
        (key == "token").then_some(value)
    });
    (path, token)
}

fn route(target: &str, token: &str) -> Route {
    let (path, supplied) = split_target(target);
    if supplied != Some(token) {
        return Route::NotFound;
    }
    if let Some(name) = path.strip_prefix("/sprite/") {
        return Route::Sprite(name.to_string());
    }
    match path {
        "/" | "/index.html" => Route::Page,
        "/ws" => Route::Ws,
        "/health" => Route::Health,
        _ => Route::NotFound,
    }
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

/// Current overlay appearance, read from the live config so a mode or colour
/// change in the app reaches the browser source on its next reload.
///
/// The model id is passed through verbatim (`bongo_mver` / `bongo_desk` /
/// `bongo`) rather than collapsed to a bool, because the OBS page has to draw the
/// same artwork the in-app window is drawing. Silently rendering the classic cat
/// for an Mver selection is exactly the "no-op instead of an error" the overlay
/// contract forbids.
fn look(app: &AppHandle) -> crate::overlay::OverlayConfig {
    let state = app.state::<crate::overlay::OverlayState>();
    let guard = match state.config.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.clone()
}

/// W3C `KeyboardEvent.code` → Bongo Cat Mver frame index.
///
/// Generated by `tools/build_mver_assets.mjs` from `BONGOUMERUSOURCE/config.json`
/// `standard.hand`, the same table `src/lib/mverFrames.ts` is generated from, so
/// the OBS page and the in-app renderer can never disagree about which frame a
/// key paints.
///
/// The table is private to the full build (it indexes the third-party Mver
/// artwork, which is not published), so the open build embeds an empty pack
/// map — its page only ever renders the Apache-2.0 classic/desk models.
#[cfg(feature = "pro")]
const MVER_FRAMES: &str = include_str!("mver_frames.json");
#[cfg(not(feature = "pro"))]
const MVER_FRAMES: &str = r#"{"packs":{}}"#;

/// Render the overlay page for one request.
///
/// Takes the appearance values rather than the app so the template contract can
/// be asserted in a test.
fn build_page(
    port: u16,
    token: &str,
    config: &crate::overlay::OverlayConfig,
) -> String {
    let mode = config.mode.as_str();
    let accent = if config.glow_color.trim().is_empty() {
        ACCENT_FALLBACK
    } else {
        config.glow_color.trim()
    };
    let show_trail = config.show_trail;
    // Both packs share one rig (the same 612x354 canvas, the same frame-table
    // shape), so the OBS page is driven entirely by the pack object instead of
    // hard-coded paths. `mver` is Bongo Cat on his line-art desk, `umeru` is
    // Umeru on her photographed desk.
    let pack_id = match mode {
        "bongo_mver" => Some("mver"),
        "umeru" => Some("umeru"),
        _ => None,
    };
    let is_desk = mode == "bongo_desk";
    let packs: serde_json::Value =
        serde_json::from_str(MVER_FRAMES).unwrap_or(serde_json::Value::Null);
    let pack = pack_id
        .and_then(|id| packs.get("packs").and_then(|map| map.get(id)))
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let cover = match pack_id {
        Some("umeru") => "umeru/scene.png",
        Some(_) => "mver/scene.png",
        None if is_desk => "cover-desk.png",
        None => "cover-classic.png",
    };
    let model = pack_id.unwrap_or(if is_desk { "desk" } else { "classic" });
    let config = serde_json::json!({
        "sprites": overlay_sprites::names(),
        "token": token,
        "cover": cover,
        "model": model,
        // The active pack: scene, body, mouse box + glow overlays, the right
        // paw box and the frame tables. `null` for the layered models.
        "pack": pack,
        "accent": accent,
        "showTrail": show_trail,
        // User position/scale adjustments; the OBS page applies the exact same
        // transforms as the in-app preview.
        "offsetX": config.offset_x,
        "offsetY": config.offset_y,
        "scale": config.scale,
        "handOffsetX": config.hand_offset_x,
        "handOffsetY": config.hand_offset_y,
        "l2dOffsetX": config.l2d_offset_x,
        "l2dOffsetY": config.l2d_offset_y,
        "l2dScale": config.l2d_scale,
        "ws": format!("ws://127.0.0.1:{port}/ws?token={token}"),
    });
    PAGE_TEMPLATE.replace("__VERRGEAR_CONFIG__", &config.to_string())
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    cache: &str,
    body: &[u8],
) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {}\r\n\
         Cache-Control: {cache}\r\n\
         Connection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body).await?;
    stream.flush().await
}

/// Answer one already-routed request. `page` is the rendered HTML and is only
/// read for [`Route::Page`].
async fn answer_http(mut stream: TcpStream, route: Route, page: &str) {
    // Drain the request head so the socket closes cleanly instead of resetting.
    let mut sink = vec![0u8; MAX_HEAD];
    let _ = stream.read(&mut sink).await;

    match route {
        Route::Page => {
            let _ = write_response(
                &mut stream,
                "200 OK",
                "text/html; charset=utf-8",
                "no-store",
                page.as_bytes(),
            )
            .await;
        }
        Route::Sprite(name) => match overlay_sprites::find(&name) {
            Some(bytes) => {
                let _ = write_response(
                    &mut stream,
                    "200 OK",
                    "image/png",
                    "public, max-age=31536000, immutable",
                    bytes,
                )
                .await;
            }
            None => {
                let _ = write_response(
                    &mut stream,
                    "404 Not Found",
                    "text/plain; charset=utf-8",
                    "no-store",
                    b"no such sprite",
                )
                .await;
            }
        },
        Route::Health => {
            let _ = write_response(
                &mut stream,
                "200 OK",
                "text/plain; charset=utf-8",
                "no-store",
                b"ok",
            )
            .await;
        }
        Route::NotFound | Route::Ws => {
            let _ = write_response(
                &mut stream,
                "404 Not Found",
                "text/plain; charset=utf-8",
                "no-store",
                b"not found",
            )
            .await;
        }
    }
}

async fn serve(stream: TcpStream, app: AppHandle, port: u16, token: Arc<String>) {
    // Peek first: the WebSocket handshake has to see the untouched stream.
    let mut head = vec![0u8; MAX_HEAD];
    let peeked = match stream.peek(&mut head).await {
        Ok(n) if n > 0 => n,
        _ => return,
    };
    let target = String::from_utf8_lossy(&head[..peeked])
        .lines()
        .next()
        .unwrap_or_default()
        .split_whitespace()
        .nth(1)
        .unwrap_or("/")
        .to_string();

    match route(&target, &token) {
        Route::Ws => serve_ws(stream).await,
        other => {
            // Only the page needs the config, and it is the one route OBS calls
            // once per reload — the sprite routes must not pay for it.
            let page = if other == Route::Page {
                build_page(port, &token, &look(&app))
            } else {
                String::new()
            };
            answer_http(stream, other, &page).await;
        }
    }
}

// ---------------------------------------------------------------------------
// WebSocket
// ---------------------------------------------------------------------------

async fn serve_ws(stream: TcpStream) {
    use futures_util::{SinkExt, StreamExt};

    let socket = match tokio_tungstenite::accept_async(stream).await {
        Ok(socket) => socket,
        Err(_) => return,
    };
    let mut events = crate::input_hook::subscribe_events();
    let (mut sink, mut source) = socket.split();

    loop {
        tokio::select! {
            event = events.recv() => {
                let payload = match event {
                    Ok(payload) => payload,
                    // A slow consumer skipped frames; the next press re-syncs it.
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                };
                let text = match serde_json::to_string(&payload) {
                    Ok(text) => text,
                    Err(_) => continue,
                };
                if sink.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
            incoming = source.next() => match incoming {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => break,
                Some(Ok(_)) => {}
            },
        }
    }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

fn new_token() -> String {
    use rand::distributions::Alphanumeric;
    use rand::Rng;

    rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(24)
        .map(char::from)
        .collect()
}

fn status_of(server: &Option<Server>) -> OverlayStreamStatus {
    match server {
        Some(server) => OverlayStreamStatus::running(server.port, &server.token),
        None => OverlayStreamStatus::stopped(),
    }
}

fn lock(state: &OverlayStreamState) -> std::sync::MutexGuard<'_, Option<Server>> {
    match state.server.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

#[tauri::command]
pub fn get_overlay_stream_status(state: State<'_, OverlayStreamState>) -> OverlayStreamStatus {
    status_of(&lock(&state))
}

#[tauri::command]
pub fn stop_overlay_stream(state: State<'_, OverlayStreamState>) -> OverlayStreamStatus {
    let mut guard = lock(&state);
    if let Some(server) = guard.take() {
        server.task.abort();
    }
    OverlayStreamStatus::stopped()
}

#[tauri::command]
pub async fn start_overlay_stream(
    app: AppHandle,
    state: State<'_, OverlayStreamState>,
    port: Option<u16>,
) -> Result<OverlayStreamStatus, String> {
    let preferred = port.unwrap_or(DEFAULT_PORT);
    if preferred == 0 {
        return Err("Port overlay harus antara 1 dan 65535.".to_string());
    }

    {
        let mut guard = lock(&state);
        if let Some(server) = guard.as_ref() {
            // Already listening: asking again on the same port is a no-op, and a
            // different port replaces the listener below.
            if port.is_none() || port == Some(server.port) {
                return Ok(status_of(&guard));
            }
        }
        if let Some(server) = guard.take() {
            server.task.abort();
        }
    }

    let mut bound = None;
    let mut last_error = String::new();
    for offset in 0..PORT_ATTEMPTS {
        let Some(candidate) = preferred.checked_add(offset) else {
            break;
        };
        match TcpListener::bind(("127.0.0.1", candidate)).await {
            Ok(listener) => {
                bound = Some((listener, candidate));
                break;
            }
            Err(error) => last_error = error.to_string(),
        }
    }
    let Some((listener, bound_port)) = bound else {
        return Err(format!(
            "Tidak ada port bebas di rentang {preferred}-{} untuk browser source: {last_error}",
            preferred.saturating_add(PORT_ATTEMPTS - 1)
        ));
    };

    let token = new_token();
    let shared_token = Arc::new(token.clone());
    let handle = app.clone();

    let task = tauri::async_runtime::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((stream, _peer)) => {
                    let app = handle.clone();
                    let token = Arc::clone(&shared_token);
                    tauri::async_runtime::spawn(async move {
                        serve(stream, app, bound_port, token).await;
                    });
                }
                Err(_) => {
                    // A refused connection is not a reason to stop serving, but
                    // backing off keeps a persistent error from spinning.
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
            }
        }
    });

    let mut guard = lock(&state);
    *guard = Some(Server {
        port: bound_port,
        token,
        task,
    });
    Ok(status_of(&guard))
}

/// Stops the listener when the app quits. Safe to call when nothing is running.
pub fn shutdown(state: &OverlayStreamState) {
    let mut guard = lock(state);
    if let Some(server) = guard.take() {
        server.task.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "abc123";

    #[test]
    fn a_token_matches_only_itself() {
        assert_eq!(route("/?token=abc123", TOKEN), Route::Page);
        assert_eq!(route("/?token=nope", TOKEN), Route::NotFound);
        assert_eq!(route("/", TOKEN), Route::NotFound);
        assert_eq!(route("/sprite/keys/KeyA.png", TOKEN), Route::NotFound);
        assert_eq!(
            route("/sprite/keys/KeyA.png?token=abc123", TOKEN),
            Route::Sprite("keys/KeyA.png".to_string())
        );
    }

    #[test]
    fn the_page_health_and_socket_routes_are_distinct() {
        assert_eq!(route("/?token=abc123", TOKEN), Route::Page);
        assert_eq!(route("/index.html?token=abc123", TOKEN), Route::Page);
        assert_eq!(route("/health?token=abc123", TOKEN), Route::Health);
        assert_eq!(route("/ws?token=abc123", TOKEN), Route::Ws);
        assert_eq!(route("/etc/passwd", TOKEN), Route::NotFound);
    }

    #[test]
    fn the_token_is_found_anywhere_in_the_query() {
        let (path, token) = split_target("/sprite/keys/KeyA.png?x=1&token=abc123&y=2");
        assert_eq!(path, "/sprite/keys/KeyA.png");
        assert_eq!(token, Some("abc123"));
    }

    #[test]
    fn generated_tokens_are_short_alphanumeric_and_unique() {
        let first = new_token();
        let second = new_token();
        assert_eq!(first.len(), 24);
        assert!(first.chars().all(|c| c.is_ascii_alphanumeric()));
        assert_ne!(first, second);
    }

    #[test]
    fn the_default_url_points_at_loopback() {
        let status = OverlayStreamStatus::running(9471, "abc123");
        assert_eq!(status.url, "http://127.0.0.1:9471/?token=abc123");
        assert!(status.ws_url.starts_with("ws://127.0.0.1:9471/ws?token="));
        assert!(!OverlayStreamStatus::stopped().running);
    }

    #[test]
    fn a_traversal_sprite_request_reaches_the_table_lookup_not_the_filesystem() {
        // `overlay_sprites::find` is an exact match, so this is a 404 and never
        // a path join.
        assert_eq!(
            route("/sprite/../../secret?token=abc123", TOKEN),
            Route::Sprite("../../secret".to_string())
        );
        assert!(overlay_sprites::find("../../secret").is_none());
    }

    fn page_config(mode: &str, accent: &str, show_trail: bool) -> crate::overlay::OverlayConfig {
        crate::overlay::OverlayConfig {
            mode: mode.to_string(),
            glow_color: accent.to_string(),
            show_trail,
            ..Default::default()
        }
    }

    #[test]
    fn the_page_substitutes_its_config_and_names_every_sprite() {
        let page = build_page(9471, TOKEN, &page_config("bongo", "#ff0000", true));
        assert!(!page.contains("__VERRGEAR_CONFIG__"));
        assert!(page.contains("cover-classic.png"));
        assert!(page.contains("ws://127.0.0.1:9471/ws?token=abc123"));
        assert!(page.contains("#ff0000"));
        assert!(page.contains("keys/KeyA.png"));
        assert!(page.contains("arrows/UpArrow.png"));

        let desk = build_page(
            9471,
            TOKEN,
            &page_config("bongo_desk", ACCENT_FALLBACK, false),
        );
        assert!(desk.contains("cover-desk.png"));
        assert!(desk.contains("\"model\":\"desk\""));
        assert!(desk.contains("\"showTrail\":false"));

        // The Mver model is the default, so the OBS page must draw the Bongo Cat
        // pack (line-art desk with the arrows erased, cat paws, right paw on the
        // mouse) and carry the generated frame table — otherwise OBS would keep
        // showing the classic cat while the in-app window shows Bongo Cat.
        let mver = build_page(
            9471,
            TOKEN,
            &page_config("bongo_mver", ACCENT_FALLBACK, true),
        );
        assert!(mver.contains("\"model\":\"mver\""));
        assert!(mver.contains("mver/scene.png"));
        assert!(mver.contains("mver/left-up.png"));
        assert!(mver.contains("mver/right/0.png"));
        assert!(mver.contains("mver/right/1.png"));
        assert!(mver.contains("mver/mouse_left.png"));
        assert!(mver.contains("\"KeyA\":33"));
        assert!(mver.contains("\"showTrail\":true"));
        assert!(mver.contains("\"bodyBehindScene\":false"));
        assert!(mver.contains("\"raise\":null"));
        assert!(mver.contains("\"armMouse\":null"));
        // The pad and the hovering right paw are retired with the arrow cluster.
        assert!(!mver.contains("mver/pad.png"));
        assert!(!mver.contains("mver/right-up.png"));
        assert!(!mver.contains("mver/right/2.png"));

        // Umeru is its own mode with its own pack: her photo desk, her bust and
        // raised hand behind the desk photo, her mouse arm riding the mouse,
        // and her human hand frames, never the cat's frames.
        let umeru = build_page(9471, TOKEN, &page_config("umeru", ACCENT_FALLBACK, true));
        assert!(umeru.contains("\"model\":\"umeru\""));
        assert!(umeru.contains("umeru/scene.png"));
        assert!(umeru.contains("umeru/body.png"));
        assert!(umeru.contains("umeru/raise.png"));
        assert!(umeru.contains("umeru/arm_mouse.png"));
        assert!(umeru.contains("umeru/left/"));
        assert!(umeru.contains("umeru/mouse_left.png"));
        assert!(umeru.contains("\"KeyA\":33"));
        assert!(umeru.contains("\"bodyBehindScene\":true"));
        assert!(umeru.contains("\"armMouse\":{"));
        // The sprite inventory lists every file in the binary, so check the active
        // pack's own fields rather than the whole page.
        assert!(umeru.contains("\"right\":null"));
        assert!(umeru.contains("\"leftIdle\":null"));
        assert!(umeru.contains("\"raise\":{"));
        assert!(umeru.contains("\"sprite\":\"umeru/raise.png\""));
        assert!(umeru.contains("\"sprite\":\"umeru/arm_mouse.png\""));
        assert!(umeru.contains("\"scene\":\"umeru/scene.png\""));
        assert!(!umeru.contains("\"scene\":\"mver/scene.png\""));
    }

    #[test]
    fn the_page_carries_user_position_adjustments() {
        let config = crate::overlay::OverlayConfig {
            mode: "umeru".to_string(),
            offset_x: 12.5,
            offset_y: -4.0,
            scale: 1.25,
            hand_offset_x: -3.0,
            hand_offset_y: 2.5,
            l2d_offset_x: 6.0,
            l2d_offset_y: -1.5,
            l2d_scale: 0.95,
            ..Default::default()
        };
        let page = build_page(9471, TOKEN, &config);
        assert!(page.contains("\"offsetX\":12.5"));
        assert!(page.contains("\"offsetY\":-4.0"));
        assert!(page.contains("\"scale\":1.25"));
        assert!(page.contains("\"handOffsetX\":-3.0"));
        assert!(page.contains("\"handOffsetY\":2.5"));
        assert!(page.contains("\"l2dOffsetX\":6.0"));
        assert!(page.contains("\"l2dOffsetY\":-1.5"));
        assert!(page.contains("\"l2dScale\":0.95"));
    }

    /// Reads one full HTTP response off a socket pair.
    async fn round_trip(route: Route, page: &str) -> (u16, String, Vec<u8>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();

        let held = page.to_string();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            answer_http(stream, route, &held).await;
        });

        let mut client = TcpStream::connect(addr).await.unwrap();
        client
            .write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .await
            .unwrap();
        let mut response = Vec::new();
        client.read_to_end(&mut response).await.unwrap();
        server.await.unwrap();

        let split = response
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .expect("response head");
        let head = String::from_utf8_lossy(&response[..split]).to_string();
        let status = head
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse::<u16>().ok())
            .expect("status code");
        (status, head, response[split + 4..].to_vec())
    }

    #[tokio::test]
    async fn the_page_sprite_health_and_404_answers_are_served_over_a_socket() {
        let (status, head, body) = round_trip(Route::Page, "<html>page</html>").await;
        assert_eq!(status, 200);
        assert!(head.contains("text/html"));
        assert_eq!(body, b"<html>page</html>");

        let (status, head, body) = round_trip(Route::Sprite("keys/KeyA.png".into()), "").await;
        assert_eq!(status, 200);
        assert!(head.contains("image/png"));
        assert!(body.starts_with(&[0x89, 0x50, 0x4E, 0x47]));

        let (status, _, body) = round_trip(Route::Sprite("keys/Nope.png".into()), "").await;
        assert_eq!(status, 404);
        assert_eq!(body, b"no such sprite");

        let (status, _, body) = round_trip(Route::Health, "").await;
        assert_eq!(status, 200);
        assert_eq!(body, b"ok");

        let (status, _, _) = round_trip(Route::NotFound, "").await;
        assert_eq!(status, 404);
    }

    #[tokio::test]
    async fn a_websocket_client_receives_a_published_input_event() {
        use futures_util::StreamExt;

        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            serve_ws(stream).await;
        });

        let (mut client, _) =
            tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/ws?token=t"))
                .await
                .expect("websocket handshake");

        // The server subscribes immediately after the handshake completes, so
        // publish until the subscription is in place rather than racing it.
        let mut received = None;
        for _ in 0..40 {
            crate::input_hook::publish_for_test(crate::input_hook::test_event("KeyA"));
            if let Ok(Some(Ok(Message::Text(text)))) =
                tokio::time::timeout(Duration::from_millis(100), client.next()).await
            {
                received = Some(text);
                break;
            }
        }
        server.abort();

        let text = received.expect("no input event arrived over the websocket");
        assert!(text.contains("\"code\":\"KeyA\""), "unexpected frame: {text}");
        assert!(text.contains("\"kind\":\"key_down\""), "unexpected frame: {text}");
    }
}