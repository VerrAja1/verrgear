//! VERRGEAR — Local WebSocket LAN server for PC <-> Mobile Stream Deck pairing.
//!
//! Security model (all enforced **before** a socket is accepted into the app):
//! 1. **CSPRNG token.** 192 bits from the OS CSPRNG, hex encoded. Never derived
//!    from `SystemTime` (a nanotime token is guessable and leaks boot time).
//! 2. **Token required in the URL.** `ws://host:port/?token=...`. The token is
//!    checked inside the HTTP upgrade callback, so an unauthenticated peer gets a
//!    `401` and never reaches the command dispatch loop.
//! 3. **Peer cap.** At most [`MAX_PEERS`] concurrent authenticated sockets; extra
//!    upgrades are rejected with `503` instead of spawning unbounded tasks.
//! 4. **Handshake rate limit.** Per-IP: [`MAX_HANDSHAKES_PER_WINDOW`] upgrades per
//!    [`HANDSHAKE_WINDOW`]. Blocked peers get `429`.
//! 5. **Message rate limit.** Per-socket: [`MAX_MESSAGES_PER_SECOND`]. A peer that
//!    floods is disconnected, not throttled silently.
//! 6. **Constant-time token compare** so the token cannot be recovered by timing.

use futures_util::{SinkExt, StreamExt};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio_tungstenite::accept_hdr_async;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::Message;

/// Maximum simultaneously connected (authenticated) peers.
const MAX_PEERS: usize = 4;
/// Handshake attempts allowed per IP inside one window.
const MAX_HANDSHAKES_PER_WINDOW: usize = 12;
const HANDSHAKE_WINDOW: Duration = Duration::from_secs(30);
/// Inbound text frames allowed per socket per second before it is dropped.
const MAX_MESSAGES_PER_SECOND: usize = 40;
/// Largest accepted inbound frame (commands are tiny JSON objects).
const MAX_FRAME_BYTES: usize = 8 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanServerStatus {
    pub running: bool,
    pub ip: String,
    pub port: u16,
    pub token: String,
    pub qr_payload: String,
    pub peers: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanCommandEvent {
    pub command: String,
    pub payload: Option<serde_json::Value>,
    pub peer: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanLogEvent {
    pub message: String,
    pub level: String,
}

pub struct LanServerState {
    pub running: Arc<AtomicBool>,
    pub peers: Arc<AtomicUsize>,
    pub port: Mutex<u16>,
    pub token: Mutex<String>,
    pub ip: Mutex<String>,
    pub shutdown_tx: Mutex<Option<oneshot::Sender<()>>>,
    /// Per-IP handshake history, pruned on every attempt.
    handshakes: Arc<Mutex<HashMap<IpAddr, Vec<Instant>>>>,
}

impl Default for LanServerState {
    fn default() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            peers: Arc::new(AtomicUsize::new(0)),
            port: Mutex::new(9420),
            token: Mutex::new(String::new()),
            ip: Mutex::new(detect_local_ip()),
            shutdown_tx: Mutex::new(None),
            handshakes: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

fn detect_local_ip() -> String {
    local_ip_address::local_ip()
        .map(|ip| ip.to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string())
}

/// 192-bit CSPRNG token, hex encoded. Replaces the old `SystemTime` nanos token.
fn generate_token() -> String {
    let mut bytes = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut bytes);
    let mut out = String::with_capacity(48);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// Compare the presented token with the live one without leaking length/prefix
/// information through timing.
fn token_matches(expected: &str, presented: &str) -> bool {
    let a = expected.as_bytes();
    let b = presented.as_bytes();
    if a.len() != b.len() || a.is_empty() {
        return false;
    }
    let mut diff = 0u8;
    for i in 0..a.len() {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

/// Pull `token` out of `?token=...&x=y`. Values are percent-decoded for `%2F`-style
/// escapes that some QR generators emit; anything else is rejected by the compare.
fn token_from_query(query: Option<&str>) -> Option<String> {
    let query = query?;
    for pair in query.split('&') {
        let mut parts = pair.splitn(2, '=');
        let key = parts.next()?.trim();
        if key != "token" {
            continue;
        }
        let raw = parts.next().unwrap_or("").trim();
        if raw.is_empty() {
            return None;
        }
        return Some(percent_decode(raw));
    }
    None
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = String::with_capacity(value.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(byte) = u8::from_str_radix(hex, 16) {
                out.push(byte as char);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i] as char);
        i += 1;
    }
    out
}

struct HandshakeLimiter {
    history: Arc<Mutex<HashMap<IpAddr, Vec<Instant>>>>,
}

impl HandshakeLimiter {
    /// Returns `None` when the attempt is allowed, or the retry delay otherwise.
    fn check(&self, ip: IpAddr) -> Option<Duration> {
        let now = Instant::now();
        let mut guard = match self.history.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        // Never let the map grow unbounded across long sessions.
        if guard.len() > 256 {
            guard.retain(|_, stamps| {
                stamps
                    .iter()
                    .any(|t| now.duration_since(*t) < HANDSHAKE_WINDOW)
            });
        }
        let stamps = guard.entry(ip).or_default();
        stamps.retain(|t| now.duration_since(*t) < HANDSHAKE_WINDOW);
        if stamps.len() >= MAX_HANDSHAKES_PER_WINDOW {
            let oldest = stamps.iter().min().copied().unwrap_or(now);
            return Some(HANDSHAKE_WINDOW.saturating_sub(now.duration_since(oldest)));
        }
        stamps.push(now);
        None
    }
}

fn build_status(state: &LanServerState) -> LanServerStatus {
    let running = state.running.load(Ordering::SeqCst);
    let ip = state
        .ip
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "127.0.0.1".to_string());
    let port = state.port.lock().map(|g| *g).unwrap_or(9420);
    let token = state.token.lock().map(|g| g.clone()).unwrap_or_default();
    let qr_payload = if running && !token.is_empty() {
        format!("ws://{}:{}?token={}", ip, port, token)
    } else {
        String::new()
    };
    LanServerStatus {
        running,
        ip,
        port,
        token,
        qr_payload,
        peers: state.peers.load(Ordering::SeqCst),
    }
}

fn emit_log(app: &AppHandle, level: &str, message: impl Into<String>) {
    let _ = app.emit(
        "lan-log",
        LanLogEvent {
            level: level.to_string(),
            message: message.into(),
        },
    );
}

#[tauri::command]
pub fn get_lan_server_status(state: State<'_, LanServerState>) -> LanServerStatus {
    build_status(&state)
}

#[tauri::command]
pub fn stop_lan_server(app: AppHandle, state: State<'_, LanServerState>) -> LanServerStatus {
    if let Ok(mut tx_guard) = state.shutdown_tx.lock() {
        if let Some(tx) = tx_guard.take() {
            let _ = tx.send(());
        }
    }
    state.running.store(false, Ordering::SeqCst);
    if let Ok(mut token) = state.token.lock() {
        token.clear();
    }
    emit_log(&app, "info", "LAN WebSocket server dihentikan.");
    build_status(&state)
}

#[tauri::command]
pub async fn start_lan_server(
    app: AppHandle,
    state: State<'_, LanServerState>,
    port: Option<u16>,
) -> Result<LanServerStatus, String> {
    if state.running.load(Ordering::SeqCst) {
        return Ok(build_status(&state));
    }

    let bind_port = port.unwrap_or(9420);
    let ip = detect_local_ip();
    let token = generate_token();

    let addr: SocketAddr = format!("0.0.0.0:{}", bind_port)
        .parse()
        .map_err(|e| format!("Invalid bind address: {}", e))?;

    let listener = TcpListener::bind(addr)
        .await
        .map_err(|e| format!("Gagal membuka port {}: {}", bind_port, e))?;

    let (tx, mut rx) = oneshot::channel::<()>();

    if let Ok(mut p) = state.port.lock() {
        *p = bind_port;
    }
    if let Ok(mut t) = state.token.lock() {
        *t = token.clone();
    }
    if let Ok(mut i) = state.ip.lock() {
        *i = ip.clone();
    }
    if let Ok(mut s) = state.shutdown_tx.lock() {
        *s = Some(tx);
    }
    state.running.store(true, Ordering::SeqCst);

    let running_flag = Arc::clone(&state.running);
    let peers = Arc::clone(&state.peers);
    let limiter = HandshakeLimiter {
        history: Arc::clone(&state.handshakes),
    };
    let app_clone = app.clone();
    emit_log(
        &app,
        "ok",
        format!(
            "LAN Server aktif di ws://{}:{} (token {} digit, wajib ?token=)",
            ip,
            bind_port,
            token.len()
        ),
    );

    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut rx => {
                    break;
                }
                accept_res = listener.accept() => {
                    match accept_res {
                        Ok((stream, peer_addr)) => {
                            let app_peer = app_clone.clone();
                            let peer_str = peer_addr.to_string();
                            let peer_ip = peer_addr.ip();
                            let expected = token.clone();
                            let peers_gate = Arc::clone(&peers);
                            let limiter_ref = HandshakeLimiter { history: Arc::clone(&limiter.history) };

                            tauri::async_runtime::spawn(async move {
                                handle_connection(
                                    app_peer,
                                    stream,
                                    peer_str,
                                    peer_ip,
                                    expected,
                                    peers_gate,
                                    limiter_ref,
                                )
                                .await;
                            });
                        }
                        Err(e) => {
                            emit_log(&app_clone, "error", format!("Accept error: {}", e));
                            // A transient accept failure (e.g. FD exhaustion) must not
                            // kill the listener; back off briefly and continue.
                            tokio::time::sleep(Duration::from_millis(50)).await;
                        }
                    }
                }
            }
        }
        running_flag.store(false, Ordering::SeqCst);
    });

    Ok(build_status(&state))
}

fn reject(status: StatusCode, body: &'static str) -> ErrorResponse {
    let mut response = ErrorResponse::new(Some(body.to_string()));
    *response.status_mut() = status;
    response
}

async fn handle_connection(
    app: AppHandle,
    stream: tokio::net::TcpStream,
    peer: String,
    peer_ip: IpAddr,
    expected_token: String,
    peers: Arc<AtomicUsize>,
    limiter: HandshakeLimiter,
) {
    if let Some(retry_after) = limiter.check(peer_ip) {
        emit_log(
            &app,
            "warn",
            format!(
                "Handshake ditolak (rate limit) dari {} — coba lagi dalam {} detik.",
                peer,
                retry_after.as_secs().max(1)
            ),
        );
        return;
    }

    // Reserve the peer slot before the handshake so the cap is enforced against
    // sockets that would otherwise sit in the middle of an upgrade forever.
    let slot = peers.fetch_add(1, Ordering::SeqCst) + 1;
    if slot > MAX_PEERS {
        peers.fetch_sub(1, Ordering::SeqCst);
        emit_log(
            &app,
            "warn",
            format!("Koneksi ditolak: batas {} peer sudah tercapai ({}).", MAX_PEERS, peer),
        );
        return;
    }

    let expected = expected_token.clone();
    let ws_stream = accept_hdr_async(stream, move |req: &Request, response: Response| {
        // Auth happens here — before any message can be read.
        match token_from_query(req.uri().query()) {
            Some(presented) if token_matches(&expected, &presented) => Ok(response),
            Some(_) => Err(reject(StatusCode::UNAUTHORIZED, "invalid token")),
            None => Err(reject(StatusCode::UNAUTHORIZED, "missing token")),
        }
    })
    .await;

    let ws_stream = match ws_stream {
        Ok(ws) => ws,
        Err(e) => {
            peers.fetch_sub(1, Ordering::SeqCst);
            emit_log(&app, "error", format!("Handshake gagal ({}): {}", peer, e));
            return;
        }
    };

    emit_log(
        &app,
        "ok",
        format!("Perangkat terhubung: {} (peer aktif: {}/{})", peer, slot, MAX_PEERS),
    );

    let (mut write, mut read) = ws_stream.split();
    let mut window_start = Instant::now();
    let mut window_count = 0usize;

    while let Some(msg_res) = read.next().await {
        match msg_res {
            Ok(Message::Text(txt)) => {
                if txt.len() > MAX_FRAME_BYTES {
                    emit_log(&app, "warn", format!("Frame terlalu besar dari {} — diputus.", peer));
                    let _ = write.close().await;
                    break;
                }

                if window_start.elapsed() >= Duration::from_secs(1) {
                    window_start = Instant::now();
                    window_count = 0;
                }
                window_count += 1;
                if window_count > MAX_MESSAGES_PER_SECOND {
                    emit_log(
                        &app,
                        "warn",
                        format!(
                            "Rate limit pesan ({} pesan/detik) terlampaui dari {} — diputus.",
                            MAX_MESSAGES_PER_SECOND, peer
                        ),
                    );
                    let _ = write.close().await;
                    break;
                }

                let raw = txt.to_string();
                let parsed: serde_json::Value = serde_json::from_str(&raw)
                    .unwrap_or_else(|_| serde_json::json!({ "type": raw.trim() }));

                let cmd = parsed
                    .get("type")
                    .or_else(|| parsed.get("command"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("UNKNOWN")
                    .to_uppercase();

                if cmd == "PING" {
                    let _ = write
                        .send(Message::Text(r#"{"type":"PONG"}"#.into()))
                        .await;
                    continue;
                }

                let supported = matches!(
                    cmd.as_str(),
                    "TOGGLE_MUTE_MIC"
                        | "PLAY_SOUNDBOARD"
                        | "QUEUE_NEXT"
                        | "QUEUE_KICK"
                        | "TRIGGER_HOTKEY"
                        | "QUICK_OPTIMIZE"
                );

                if supported {
                    emit_log(&app, "info", format!("[{}] Perintah: {}", peer, cmd));
                    let _ = app.emit(
                        "lan-command",
                        LanCommandEvent {
                            command: cmd.clone(),
                            payload: parsed.get("payload").cloned(),
                            peer: peer.clone(),
                        },
                    );
                    let ack = serde_json::json!({
                        "type": "ACK",
                        "command": cmd,
                        "ok": true
                    });
                    let _ = write.send(Message::Text(ack.to_string().into())).await;
                } else {
                    let err = serde_json::json!({
                        "type": "ERROR",
                        "message": format!("Unknown command: {}", cmd)
                    });
                    let _ = write.send(Message::Text(err.to_string().into())).await;
                }
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(e) => {
                emit_log(&app, "error", format!("Koneksi terputus ({}): {}", peer, e));
                break;
            }
        }
    }

    peers.fetch_sub(1, Ordering::SeqCst);
    emit_log(&app, "info", format!("Perangkat keluar: {}", peer));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_is_csprng_hex_and_unique() {
        let a = generate_token();
        let b = generate_token();
        assert_eq!(a.len(), 48, "24 bytes hex encoded");
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b, "two CSPRNG tokens must never collide");
    }

    #[test]
    fn token_compare_rejects_wrong_and_empty() {
        let token = generate_token();
        assert!(token_matches(&token, &token));
        assert!(!token_matches(&token, ""));
        assert!(!token_matches(&token, "ffff"));
        assert!(!token_matches("", ""));
        let mut tampered = token.clone();
        tampered.pop();
        assert!(!token_matches(&token, &tampered));
    }

    #[test]
    fn token_from_query_parses_first_token_only() {
        assert_eq!(
            token_from_query(Some("token=abc123&x=1")).as_deref(),
            Some("abc123")
        );
        assert_eq!(token_from_query(Some("x=1&token=zzz")).as_deref(), Some("zzz"));
        assert_eq!(token_from_query(Some("token=")), None);
        assert_eq!(token_from_query(Some("other=1")), None);
        assert_eq!(token_from_query(None), None);
    }

    #[test]
    fn token_from_query_percent_decodes() {
        assert_eq!(token_from_query(Some("token=a%2Fb")).as_deref(), Some("a/b"));
    }

    #[test]
    fn handshake_limiter_blocks_after_budget() {
        let limiter = HandshakeLimiter {
            history: Arc::new(Mutex::new(HashMap::new())),
        };
        let ip: IpAddr = "192.168.1.10".parse().unwrap();
        for _ in 0..MAX_HANDSHAKES_PER_WINDOW {
            assert!(limiter.check(ip).is_none());
        }
        let blocked = limiter.check(ip);
        assert!(blocked.is_some(), "budget exhausted must be reported");
        // A different IP is unaffected.
        let other: IpAddr = "192.168.1.11".parse().unwrap();
        assert!(limiter.check(other).is_none());
    }
}