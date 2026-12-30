use crate::ai_runner::{AiAskRequest, AiRunner, AiStreamEvent};
use crate::dict::DictEngine;
use crate::hls_stream::HlsStreamManager;
use crate::ja_ruby;
use crate::mkv_subs;
use crate::power_ops::{PowerManager, PowerStatus};
use crate::prefs::PrefsStore;
use crate::storage::{HistoryEntry, SavedNote, Storage, StoredChatMessage};
use crate::sub_sync::{self, SyncCueSpan};
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use qrcode::QrCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::convert::Infallible;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::AppHandle;
use tokio::sync::oneshot;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;
use uuid::Uuid;

pub const DEFAULT_LAN_PORT: u16 = 17420;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanServerInfo {
    pub running: bool,
    pub port: u16,
    pub lan_ip: String,
    pub hostname: String,
    pub ip_url: String,
    pub mdns_url: String,
    pub pair_url: String,
    pub pin: String,
    pub qr_svg: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub power_status: PowerStatus,
}

#[derive(Clone)]
struct ServerCredentials {
    pin: String,
    token: String,
    port: u16,
}

#[derive(Default)]
struct PinRateLimiter {
    consecutive_failures: u32,
    locked_until: Option<std::time::Instant>,
}

impl PinRateLimiter {
    fn check_locked(&mut self) -> Option<u64> {
        if let Some(until) = self.locked_until {
            let now = std::time::Instant::now();
            if now < until {
                return Some((until - now).as_secs().max(1));
            }
            self.locked_until = None;
            self.consecutive_failures = 0;
        }
        None
    }

    fn record_failure(&mut self) -> Option<u64> {
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        if self.consecutive_failures >= 5 {
            self.locked_until = Some(std::time::Instant::now() + std::time::Duration::from_secs(60));
            return Some(60);
        }
        None
    }

    fn record_success(&mut self) {
        self.consecutive_failures = 0;
        self.locked_until = None;
    }
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Clone)]
struct SharedApiState {
    app: AppHandle,
    storage: Arc<Storage>,
    prefs: Arc<PrefsStore>,
    ai: Arc<AiRunner>,
    dict: Arc<DictEngine>,
    hls: Arc<HlsStreamManager>,
    power: Arc<PowerManager>,
    creds: Arc<Mutex<ServerCredentials>>,
    pin_limiter: Arc<Mutex<PinRateLimiter>>,
}

struct RunningServer {
    port: u16,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

pub struct LanServer {
    app: AppHandle,
    storage: Arc<Storage>,
    prefs: Arc<PrefsStore>,
    ai: Arc<AiRunner>,
    dict: Arc<DictEngine>,
    hls: Arc<HlsStreamManager>,
    power: Arc<PowerManager>,
    creds: Arc<Mutex<ServerCredentials>>,
    running: Arc<Mutex<Option<RunningServer>>>,
    last_error: Arc<Mutex<Option<String>>>,
}

impl LanServer {
    pub fn new(
        app: AppHandle,
        storage: Arc<Storage>,
        prefs: Arc<PrefsStore>,
        ai: Arc<AiRunner>,
        dict: Arc<DictEngine>,
        hls: Arc<HlsStreamManager>,
        power: Arc<PowerManager>,
    ) -> Self {
        let creds = load_or_init_credentials(&prefs);
        Self {
            app,
            storage,
            prefs,
            ai,
            dict,
            hls,
            power,
            creds: Arc::new(Mutex::new(creds)),
            running: Arc::new(Mutex::new(None)),
            last_error: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn start(&self, requested_port: Option<u16>) -> Result<LanServerInfo, String> {
        let port = requested_port.unwrap_or_else(|| {
            self.creds
                .lock()
                .map(|c| c.port)
                .unwrap_or(DEFAULT_LAN_PORT)
        });

        // Already running on requested port?
        {
            let guard = self.running.lock().map_err(|e| e.to_string())?;
            if let Some(ref r) = *guard {
                if r.port == port {
                    return Ok(self.status());
                }
            }
        }

        // Stop previous instance if switching ports
        self.stop().await;

        let bind_addr = SocketAddr::from(([0, 0, 0, 0], port));
        let listener = tokio::net::TcpListener::bind(bind_addr).await.map_err(|e| {
            let msg = format!("无法监听端口 {port}: {e}");
            if let Ok(mut le) = self.last_error.lock() {
                *le = Some(msg.clone());
            }
            crate::diag_log::error("lan", &msg);
            msg
        })?;

        // Persist port in credentials & prefs.json
        if let Ok(mut c) = self.creds.lock() {
            c.port = port;
        }
        persist_lan_creds(&self.prefs, &self.creds);

        let api_state = SharedApiState {
            app: self.app.clone(),
            storage: self.storage.clone(),
            prefs: self.prefs.clone(),
            ai: self.ai.clone(),
            dict: self.dict.clone(),
            hls: self.hls.clone(),
            power: self.power.clone(),
            creds: self.creds.clone(),
            pin_limiter: Arc::new(Mutex::new(PinRateLimiter::default())),
        };

        let router = build_router(api_state);
        let (tx, rx) = oneshot::channel::<()>();

        let running_ref = self.running.clone();
        let last_err_ref = self.last_error.clone();
        tokio::spawn(async move {
            let server = axum::serve(listener, router).with_graceful_shutdown(async {
                let _ = rx.await;
            });
            if let Err(e) = server.await {
                let msg = format!("局域网服务异常停止: {e}");
                crate::diag_log::error("lan", &msg);
                if let Ok(mut le) = last_err_ref.lock() {
                    *le = Some(msg);
                }
            }
            if let Ok(mut r) = running_ref.lock() {
                *r = None;
            }
        });

        {
            let mut guard = self.running.lock().map_err(|e| e.to_string())?;
            *guard = Some(RunningServer {
                port,
                shutdown_tx: Some(tx),
            });
        }
        if let Ok(mut le) = self.last_error.lock() {
            *le = None;
        }

        let info = self.status();
        crate::diag_log::info(
            "lan",
            &format!("LAN companion server started at {}", info.ip_url),
        );
        Ok(info)
    }

    pub async fn stop(&self) {
        let tx = {
            if let Ok(mut guard) = self.running.lock() {
                guard.take().and_then(|mut r| r.shutdown_tx.take())
            } else {
                None
            }
        };
        if let Some(tx) = tx {
            let _ = tx.send(());
            crate::diag_log::info("lan", "LAN companion server stopped");
        }
        self.hls.stop_all().await;
    }

    pub fn regenerate_pin(&self) -> LanServerInfo {
        let new_pin = generate_4_digit_pin();
        let new_token = Uuid::new_v4().simple().to_string();
        if let Ok(mut c) = self.creds.lock() {
            c.pin = new_pin;
            c.token = new_token;
        }
        persist_lan_creds(&self.prefs, &self.creds);
        crate::diag_log::info("lan", "regenerated LAN pairing PIN and token");
        self.status()
    }

    pub fn status(&self) -> LanServerInfo {
        let is_running = self
            .running
            .lock()
            .map(|r| r.is_some())
            .unwrap_or(false);
        let creds = self
            .creds
            .lock()
            .map(|c| c.clone())
            .unwrap_or(ServerCredentials {
                pin: "0000".to_string(),
                token: String::new(),
                port: DEFAULT_LAN_PORT,
            });
        let lan_ip = detect_lan_ipv4().unwrap_or_else(|| "127.0.0.1".to_string());
        let hostname = detect_hostname();
        let ip_url = format!("http://{lan_ip}:{}", creds.port);
        let mdns_url = format!("http://{hostname}.local:{}", creds.port);
        let pair_url = format!("{ip_url}/?token={}&mobile=1", creds.token);
        let qr_svg = render_qr_svg(&pair_url);
        let error = self.last_error.lock().ok().and_then(|g| g.clone());

        LanServerInfo {
            running: is_running,
            port: creds.port,
            lan_ip,
            hostname,
            ip_url,
            mdns_url,
            pair_url,
            pin: creds.pin,
            qr_svg,
            error,
            power_status: self.power.status(),
        }
    }
}

fn build_router(state: SharedApiState) -> Router {
    Router::new()
        .route("/api/health", get(api_health))
        .route("/api/auth/verify", post(api_auth_verify))
        .route("/api/bootstrap", get(api_bootstrap))
        .route("/api/prefs", post(api_prefs_update))
        .route("/api/fs/list", get(api_fs_list))
        .route("/api/media/resolve", post(api_media_resolve))
        .route("/api/stream/start", post(api_stream_start))
        .route("/api/stream/stop", post(api_stream_stop))
        .route("/api/stream/direct/:session_id", get(api_stream_direct_file).head(api_stream_direct_head))
        .route("/api/stream/hls/:session_id/:file_name", get(api_stream_hls_file))
        .route("/api/stream/capture-frame", post(api_stream_capture_frame))
        .route("/api/frames/:file_name", get(api_frame_file))
        .route("/api/sub/scan", post(api_sub_scan))
        .route("/api/sub/read", post(api_sub_read))
        .route("/api/sub/mkv-list", post(api_sub_mkv_list))
        .route("/api/sub/mkv-extract", post(api_sub_mkv_extract))
        .route("/api/sub/tokenize-ja", post(api_sub_tokenize_ja))
        .route("/api/sub/auto-sync", post(api_sub_auto_sync))
        .route("/api/dict/lookup", post(api_dict_lookup))
        .route("/api/storage/history", get(api_storage_history))
        .route("/api/storage/progress", post(api_storage_progress))
        .route("/api/storage/sub-offset", post(api_storage_sub_offset))
        .route("/api/storage/chat", get(api_storage_chat_list).post(api_storage_chat_save))
        .route("/api/storage/chat/truncate", post(api_storage_chat_truncate))
        .route("/api/storage/notes", get(api_storage_notes_list).post(api_storage_notes_save))
        .route("/api/storage/notes/:note_id", delete(api_storage_notes_delete))
        .route("/api/ai/session", get(api_ai_session_get).delete(api_ai_session_reset))
        .route("/api/ai/ask", post(api_ai_ask))
        .route("/api/ai/abort", post(api_ai_abort))
        .route("/api/ai/events", get(api_ai_events_sse))
        .route("/api/power/status", get(api_power_status))
        .route("/api/power/action", post(api_power_action))
        .route("/api/diag/log", post(api_diag_log))
        .route("/", get(serve_index))
        .fallback(get(serve_static_asset))
        .with_state(state)
}

// ---------------------------------------------------------------------------
// Auth & Path Sandbox Helpers
// ---------------------------------------------------------------------------

fn check_auth(
    state: &SharedApiState,
    headers: &HeaderMap,
    query_token: Option<&str>,
) -> Result<(), (StatusCode, Json<Value>)> {
    let creds = state
        .creds
        .lock()
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "lock" }))))?;

    let header_token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(|s| s.trim())
        .or_else(|| {
            headers
                .get("x-sublens-token")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.trim())
        });

    let provided = header_token.or(query_token).unwrap_or("");
    if !provided.is_empty() && (provided == creds.token || provided == creds.pin) {
        state.power.touch_activity();
        return Ok(());
    }

    Err((
        StatusCode::UNAUTHORIZED,
        Json(json!({ "error": "配对凭证无效或已过期，请输入 4 位 PIN 码重新配对" })),
    ))
}

fn check_hidden_unlock(state: &SharedApiState, headers: &HeaderMap) -> bool {
    let Ok(creds) = state.creds.lock() else {
        return false;
    };
    headers
        .get("x-sublens-hidden-pin")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim() == creds.pin)
        .unwrap_or(false)
}

fn get_media_root(state: &SharedApiState) -> Option<PathBuf> {
    let prefs = state.prefs.load().ok()?;
    let root = prefs.get("explorerRoot").and_then(|v| v.as_str())?.trim();
    if root.is_empty() {
        return None;
    }
    let pb = PathBuf::from(root);
    if pb.is_dir() {
        Some(pb)
    } else {
        None
    }
}

/// Strictly enforces that any path requested over LAN resides inside `explorerRoot`,
/// blocks dot-folders (`.sublens`, `.agent`, `.git`), and blocks Windows hidden folders
/// unless the request carries a valid temporary hidden-unlock PIN.
fn validate_sandboxed_path(
    state: &SharedApiState,
    raw_path: &str,
    allow_hidden: bool,
) -> Result<PathBuf, (StatusCode, Json<Value>)> {
    let Some(root) = get_media_root(state) else {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "电脑端尚未选择影视库目录，请先在桌面端打开一个片库文件夹" })),
        ));
    };

    let canon_root = std::fs::canonicalize(&root).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("影视库目录不可用: {e}") })),
        )
    })?;

    let target = PathBuf::from(raw_path);
    let canon_target = std::fs::canonicalize(&target).map_err(|_| {
        (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "目标文件或目录不存在" })),
        )
    })?;

    if !canon_target.starts_with(&canon_root) {
        return Err((
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "安全限制：仅允许访问片库目录内的文件" })),
        ));
    }

    // Check every relative segment under root
    if let Ok(rel) = canon_target.strip_prefix(&canon_root) {
        let mut cursor = canon_root.clone();
        for comp in rel.components() {
            if let Component::Normal(seg) = comp {
                let name = seg.to_string_lossy();
                if name.starts_with('.') || name.starts_with('$') {
                    return Err((
                        StatusCode::FORBIDDEN,
                        Json(json!({ "error": "系统与元数据目录不允许远程访问" })),
                    ));
                }
                cursor.push(seg);
                if !allow_hidden && is_path_hidden(&cursor) {
                    return Err((
                        StatusCode::FORBIDDEN,
                        Json(json!({ "error": "该目录处于隐藏保护状态，请先输入 PIN 临时解锁" })),
                    ));
                }
            }
        }
    }

    Ok(strip_verbatim_prefix(&canon_target))
}

/// Strips Windows `\\?\` extended-length verbatim path prefix produced by `std::fs::canonicalize`
/// so LAN API paths stay 100% consistent with desktop paths (`E:\...`) in SQLite and frontend lookups.
fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let s = path.to_string_lossy();
        if let Some(unc) = s.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

#[cfg(target_os = "windows")]
fn is_path_hidden(path: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
    const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
    std::fs::metadata(path)
        .map(|m| (m.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)) != 0)
        .unwrap_or(false)
}

#[cfg(not(target_os = "windows"))]
fn is_path_hidden(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.starts_with('.'))
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// API Handlers
// ---------------------------------------------------------------------------

async fn api_health() -> impl IntoResponse {
    Json(json!({
        "ok": true,
        "app": "SubLens",
        "version": env!("CARGO_PKG_VERSION"),
        "hostname": detect_hostname(),
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VerifyAuthReq {
    pin: Option<String>,
    token: Option<String>,
}

async fn api_auth_verify(
    State(state): State<SharedApiState>,
    Json(req): Json<VerifyAuthReq>,
) -> Response {
    let using_pin = req.token.as_deref().map(|t| t.trim().is_empty()).unwrap_or(true);
    if using_pin {
        if let Ok(mut lim) = state.pin_limiter.lock() {
            if let Some(wait_sec) = lim.check_locked() {
                return (
                    StatusCode::TOO_MANY_REQUESTS,
                    Json(json!({
                        "ok": false,
                        "error": format!("错误次数过多，请 {wait_sec} 秒后再试")
                    })),
                )
                    .into_response();
            }
        }
    }

    let creds = match state.creds.lock() {
        Ok(c) => c.clone(),
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "lock" }))).into_response(),
    };
    let ok = req
        .token
        .as_deref()
        .map(|t| constant_time_eq(t.trim(), &creds.token))
        .unwrap_or(false)
        || req
            .pin
            .as_deref()
            .map(|p| constant_time_eq(p.trim(), &creds.pin))
            .unwrap_or(false);
    if !ok {
        if using_pin {
            if let Ok(mut lim) = state.pin_limiter.lock() {
                if let Some(wait_sec) = lim.record_failure() {
                    return (
                        StatusCode::TOO_MANY_REQUESTS,
                        Json(json!({
                            "ok": false,
                            "error": format!("连续输错 5 次，已临时锁定 {wait_sec} 秒")
                        })),
                    )
                        .into_response();
                }
            }
        }
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "ok": false, "error": "PIN 码或配对令牌不正确" })),
        )
            .into_response();
    }
    if let Ok(mut lim) = state.pin_limiter.lock() {
        lim.record_success();
    }
    state.power.touch_activity();
    let media_root = get_media_root(&state).map(|p| p.to_string_lossy().into_owned());
    Json(json!({
        "ok": true,
        "token": creds.token,
        "mediaRoot": media_root,
        "hostname": detect_hostname(),
    }))
    .into_response()
}

async fn api_bootstrap(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, q.get("token").map(|s| s.as_str())) {
        return e.into_response();
    }
    let allow_hidden = check_hidden_unlock(&state, &headers);
    let prefs = state.prefs.load().unwrap_or_else(|_| json!({}));
    let media_root = get_media_root(&state).map(|p| p.to_string_lossy().into_owned());
    let mut history = state.storage.get_history(200).unwrap_or_default();
    let mut notes = state.storage.list_notes(None).unwrap_or_default();
    if !allow_hidden {
        history.retain(|h| !ja_ruby::is_path_or_ancestor_hidden(Path::new(&h.media_path)));
        notes.retain(|n| !ja_ruby::is_path_or_ancestor_hidden(Path::new(&n.media_path)));
    }
    let agy_status = state.ai.check_status(&state.prefs).await;
    let models = if agy_status.available {
        state.ai.list_models(&state.prefs).await.unwrap_or_default()
    } else {
        Vec::new()
    };

    // Never expose secret LAN token or PC AI API keys back in bootstrap prefs object
    let mut safe_prefs = prefs;
    if let Some(obj) = safe_prefs.as_object_mut() {
        obj.remove("lanToken");
        obj.remove("lanPin");
        obj.remove("aiApiKey");
    }

    Json(json!({
        "mediaRoot": media_root,
        "hostname": detect_hostname(),
        "prefs": safe_prefs,
        "history": history,
        "notes": notes,
        "agyStatus": agy_status,
        "models": models,
        "powerStatus": state.power.status(),
    }))
    .into_response()
}

async fn api_prefs_update(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(patch): Json<Value>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    let res = state.prefs.update_atomic(|current| {
        if let (Some(dst), Some(src)) = (current.as_object_mut(), patch.as_object()) {
            // Allowlist of safe user preferences mobile can sync back
            for key in [
                "darkMode",
                "selectedModel",
                "includeFrameByDefault",
                "subOffsets",
                "seekStepSec",
                "holdSpeedRate",
                "subOffsetStepSec",
                "autoPauseOnSelect",
                "explorerSortMode",
                "explorerSortDir",
            ] {
                if let Some(v) = src.get(key) {
                    dst.insert(key.to_string(), v.clone());
                }
            }
        }
    });
    if let Err(e) = res {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response();
    }
    Json(json!({ "ok": true })).into_response()
}

async fn api_fs_list(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, q.get("token").map(|s| s.as_str())) {
        return e.into_response();
    }
    let allow_hidden = check_hidden_unlock(&state, &headers);
    let raw_dir = match q.get("dir").map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(d) => d.to_string(),
        None => match get_media_root(&state) {
            Some(r) => r.to_string_lossy().into_owned(),
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "电脑端尚未设置片库目录" })),
                )
                    .into_response()
            }
        },
    };

    let safe_dir = match validate_sandboxed_path(&state, &raw_dir, allow_hidden) {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };

    match ja_ruby::list_media_directory(&safe_dir, allow_hidden) {
        Ok(items) => Json(json!({ "items": items, "hiddenUnlocked": allow_hidden })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MediaResolveReq {
    file_path: String,
    #[allow(dead_code)]
    root_dir: Option<String>,
    episode_key: Option<String>,
}

async fn api_media_resolve(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<MediaResolveReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    // Always enforce the PC's configured media root (never trust caller-supplied rootDir)
    let Some(media_root) = get_media_root(&state) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "电脑端尚未设置片库目录" }))).into_response();
    };
    let allow_hidden = check_hidden_unlock(&state, &headers);
    let safe_root = media_root.to_string_lossy().into_owned();
    let storage = state.storage.clone();
    let fp = req.file_path;
    let ep_key = req.episode_key;
    match tokio::task::spawn_blocking(move || {
        storage.resolve_media_path(&fp, Some(&safe_root), ep_key.as_deref())
    })
    .await
    {
        Ok(Ok(resolved)) => {
            // Verify resolved path stays inside sandbox & respects hidden-folder gate
            match validate_sandboxed_path(&state, &resolved, allow_hidden) {
                Ok(safe) => Json(json!({ "path": safe.to_string_lossy() })).into_response(),
                Err(e) => e.into_response(),
            }
        }
        Ok(Err(e)) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("{e}") })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StreamStartReq {
    file_path: String,
    #[serde(default)]
    start_sec: f64,
    #[serde(default)]
    audio_idx: usize,
}

async fn api_stream_start(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<StreamStartReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    let allow_hidden = check_hidden_unlock(&state, &headers);
    let safe_path = match validate_sandboxed_path(&state, &req.file_path, allow_hidden) {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };
    match state
        .hls
        .start_stream(&safe_path, req.start_sec, req.audio_idx)
        .await
    {
        Ok(resp) => Json(resp).into_response(),
        Err(e) => {
            crate::diag_log::error("hls", &format!("start_stream error: {e}"));
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response()
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StreamStopReq {
    session_id: Option<String>,
}

async fn api_stream_stop(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<StreamStopReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    state.hls.stop_session(req.session_id.as_deref()).await;
    Json(json!({ "ok": true })).into_response()
}

const DIRECT_RANGE_MAX_CHUNK: u64 = 4 * 1024 * 1024; // 4 MB per 206 response -> 0ms seek & low RAM on multi-GB MP4s

fn parse_byte_range(range_header: &str, total_len: u64) -> Result<(u64, u64), ()> {
    if total_len == 0 {
        return Err(());
    }
    let spec = range_header.trim().strip_prefix("bytes=").ok_or(())?;
    // Only handle single range (ignore comma-separated multi-range by taking first)
    let first = spec.split(',').next().ok_or(())?.trim();
    let (start_s, end_s) = first.split_once('-').ok_or(())?;

    if start_s.is_empty() {
        // Suffix range: bytes=-N
        let suffix: u64 = end_s.trim().parse().map_err(|_| ())?;
        if suffix == 0 {
            return Err(());
        }
        let start = total_len.saturating_sub(suffix);
        return Ok((start, total_len - 1));
    }

    let start: u64 = start_s.trim().parse().map_err(|_| ())?;
    if start >= total_len {
        return Err(());
    }

    let requested_end = if end_s.trim().is_empty() {
        start
            .saturating_add(DIRECT_RANGE_MAX_CHUNK - 1)
            .min(total_len - 1)
    } else {
        let parsed: u64 = end_s.trim().parse().map_err(|_| ())?;
        if parsed < start {
            return Err(());
        }
        parsed
            .min(total_len - 1)
            .min(start.saturating_add(DIRECT_RANGE_MAX_CHUNK - 1))
    };

    Ok((start, requested_end))
}

fn direct_video_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("mov") => "video/quicktime",
        Some("m4v") => "video/x-m4v",
        _ => "video/mp4",
    }
}

async fn api_stream_direct_head(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    AxumPath(session_id): AxumPath<String>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, q.get("token").map(|s| s.as_str())) {
        return e.into_response();
    }
    let Some(path) = state.hls.resolve_direct_file(&session_id).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(meta) = tokio::fs::metadata(&path).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let total = meta.len();
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, direct_video_mime(&path).to_string()),
            (header::ACCEPT_RANGES, "bytes".to_string()),
            (header::CONTENT_LENGTH, total.to_string()),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
    )
        .into_response()
}

async fn api_stream_direct_file(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    AxumPath(session_id): AxumPath<String>,
) -> Response {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};

    if let Err(e) = check_auth(&state, &headers, q.get("token").map(|s| s.as_str())) {
        return e.into_response();
    }
    let Some(path) = state.hls.resolve_direct_file(&session_id).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut file = match tokio::fs::File::open(&path).await {
        Ok(f) => f,
        Err(_) => return StatusCode::NOT_FOUND.into_response(),
    };
    let total = match file.metadata().await {
        Ok(m) => m.len(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let mime = direct_video_mime(&path);

    let (start, end) = match headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        Some(range_str) => match parse_byte_range(range_str, total) {
            Ok(bounds) => bounds,
            Err(()) => {
                return (
                    StatusCode::RANGE_NOT_SATISFIABLE,
                    [(header::CONTENT_RANGE, format!("bytes */{total}"))],
                )
                    .into_response();
            }
        },
        None => {
            if total == 0 {
                return (StatusCode::OK, [(header::CONTENT_TYPE, mime)], Vec::<u8>::new())
                    .into_response();
            }
            (0, (DIRECT_RANGE_MAX_CHUNK - 1).min(total - 1))
        }
    };

    let len = (end - start + 1) as usize;
    if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    let mut buf = vec![0u8; len];
    let mut read_total = 0usize;
    while read_total < len {
        match file.read(&mut buf[read_total..]).await {
            Ok(0) => break,
            Ok(n) => read_total += n,
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        }
    }
    buf.truncate(read_total);
    let actual_end = if read_total > 0 {
        start + (read_total as u64) - 1
    } else {
        start
    };

    (
        StatusCode::PARTIAL_CONTENT,
        [
            (header::CONTENT_TYPE, mime.to_string()),
            (header::ACCEPT_RANGES, "bytes".to_string()),
            (header::CONTENT_LENGTH, buf.len().to_string()),
            (
                header::CONTENT_RANGE,
                format!("bytes {start}-{actual_end}/{total}"),
            ),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        buf,
    )
        .into_response()
}

async fn api_stream_hls_file(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    AxumPath((session_id, file_name)): AxumPath<(String, String)>,
) -> Response {
    // Allow token via query string so native iOS Safari <video src="...?token=..."> works seamlessly!
    // For relative segment URIs (init.mp4 / seg_00000.m4s) requested by AVPlayer without query params,
    // the unguessable 12-char active session_id serves as the ephemeral capability token.
    if file_name.ends_with(".m3u8") {
        if let Err(e) = check_auth(&state, &headers, q.get("token").map(|s| s.as_str())) {
            return e.into_response();
        }
    }

    let Some(path) = state.hls.resolve_segment_path(&session_id, &file_name).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let bytes = match tokio::fs::read(&path).await {
        Ok(b) => b,
        Err(_) => return StatusCode::NOT_FOUND.into_response(),
    };

    let (content_type, cache_control) = if file_name.ends_with(".m3u8") {
        ("application/vnd.apple.mpegurl", "no-cache, no-store")
    } else if file_name.ends_with(".mp4") {
        ("video/mp4", "public, max-age=3600")
    } else if file_name.ends_with(".m4s") {
        ("video/iso.segment", "public, max-age=3600")
    } else if file_name.ends_with(".ts") {
        ("video/mp2t", "public, max-age=3600")
    } else {
        ("application/octet-stream", "no-cache")
    };

    (
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, cache_control),
        ],
        bytes,
    )
        .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptureFrameReq {
    file_path: String,
    time_sec: f64,
}

async fn api_stream_capture_frame(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<CaptureFrameReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    let allow_hidden = check_hidden_unlock(&state, &headers);
    let safe_path = match validate_sandboxed_path(&state, &req.file_path, allow_hidden) {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };
    match state.hls.capture_frame_at(&safe_path, req.time_sec).await {
        Ok((frame_path, frame_url)) => {
            Json(json!({ "framePath": frame_path, "frameUrl": frame_url })).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_frame_file(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    AxumPath(file_name): AxumPath<String>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, q.get("token").map(|s| s.as_str())) {
        return e.into_response();
    }
    if file_name.contains('/') || file_name.contains('\\') || file_name.contains("..") {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let target = state.storage.frames_dir().join(&file_name);
    match tokio::fs::read(&target).await {
        Ok(bytes) => {
            let ct = if file_name.ends_with(".png") {
                "image/png"
            } else {
                "image/jpeg"
            };
            ([(header::CONTENT_TYPE, ct)], bytes).into_response()
        }
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VideoPathReq {
    video_path: String,
}

async fn api_sub_scan(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<VideoPathReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    let allow_hidden = check_hidden_unlock(&state, &headers);
    let safe_path = match validate_sandboxed_path(&state, &req.video_path, allow_hidden) {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };
    match ja_ruby::scan_sibling_subtitles(&safe_path) {
        Ok(list) => Json(list).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FilePathReq {
    file_path: String,
}

async fn api_sub_read(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<FilePathReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    let allow_hidden = check_hidden_unlock(&state, &headers);
    let safe_path = match validate_sandboxed_path(&state, &req.file_path, allow_hidden) {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };
    match ja_ruby::read_text_file_auto(&safe_path) {
        Ok(content) => Json(json!({ "content": content })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_sub_mkv_list(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<VideoPathReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    let allow_hidden = check_hidden_unlock(&state, &headers);
    let safe_path = match validate_sandboxed_path(&state, &req.video_path, allow_hidden) {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };
    match mkv_subs::list_embedded_text_subs(&safe_path) {
        Ok(tracks) => Json(tracks).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MkvExtractReq {
    video_path: String,
    track_number: Option<u64>,
}

async fn api_sub_mkv_extract(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<MkvExtractReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    let allow_hidden = check_hidden_unlock(&state, &headers);
    let safe_path = match validate_sandboxed_path(&state, &req.video_path, allow_hidden) {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };
    let track = req.track_number;
    match tokio::task::spawn_blocking(move || mkv_subs::extract_embedded_text_sub(&safe_path, track))
        .await
    {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("{e}") })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct TokenizeJaReq {
    lines: Vec<String>,
}

async fn api_sub_tokenize_ja(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<TokenizeJaReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    match tokio::task::spawn_blocking(move || ja_ruby::tokenize_japanese_batch(&req.lines)).await {
        Ok(Ok(tokens)) => Json(tokens).into_response(),
        Ok(Err(e)) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("{e}") })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AutoSyncReq {
    video_path: String,
    anchor_sec: f64,
    cues: Vec<SyncCueSpan>,
    audio_stream_index: Option<usize>,
}

async fn api_sub_auto_sync(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<AutoSyncReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    let allow_hidden = check_hidden_unlock(&state, &headers);
    let safe_path = match validate_sandboxed_path(&state, &req.video_path, allow_hidden) {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };
    let anchor = req.anchor_sec;
    let cues = req.cues;
    let aidx = req.audio_stream_index;
    match tokio::task::spawn_blocking(move || {
        sub_sync::auto_sync_subtitles(&safe_path, anchor, &cues, aidx)
    })
    .await
    {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("{e}") })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct DictLookupReq {
    word: String,
    lemma: Option<String>,
    lang: String,
}

async fn api_dict_lookup(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<DictLookupReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    match state
        .dict
        .lookup(&req.word, req.lemma.as_deref(), &req.lang)
    {
        Ok(entry) => Json(entry).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_storage_history(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, q.get("token").map(|s| s.as_str())) {
        return e.into_response();
    }
    let allow_hidden = check_hidden_unlock(&state, &headers);
    let limit = q
        .get("limit")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(200);
    match state.storage.get_history(limit) {
        Ok(mut list) => {
            if !allow_hidden {
                list.retain(|h| !ja_ruby::is_path_or_ancestor_hidden(Path::new(&h.media_path)));
            }
            Json(list).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_storage_progress(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(entry): Json<HistoryEntry>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    match state.storage.save_progress(&entry) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveSubOffsetReq {
    media_path: String,
    title: String,
    season: Option<u32>,
    episode: Option<u32>,
    offset_sec: f64,
}

async fn api_storage_sub_offset(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<SaveSubOffsetReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    match state.storage.save_sub_offset(
        &req.media_path,
        &req.title,
        req.season,
        req.episode,
        req.offset_sec,
        now_ms,
    ) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_storage_chat_list(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, q.get("token").map(|s| s.as_str())) {
        return e.into_response();
    }
    let episode_key = q.get("episodeKey").cloned().unwrap_or_default();
    match state.storage.list_chat_messages(&episode_key) {
        Ok(list) => Json(list).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_storage_chat_save(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(msg): Json<StoredChatMessage>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    match state.storage.save_chat_message(&msg) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TruncateChatReq {
    episode_key: String,
    from_created_at: i64,
}

async fn api_storage_chat_truncate(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<TruncateChatReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    match state
        .storage
        .truncate_chat_from(&req.episode_key, req.from_created_at)
    {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_storage_notes_list(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, q.get("token").map(|s| s.as_str())) {
        return e.into_response();
    }
    let allow_hidden = check_hidden_unlock(&state, &headers);
    let media_path = q.get("mediaPath").map(|s| s.as_str()).filter(|s| !s.is_empty());
    match state.storage.list_notes(media_path) {
        Ok(mut list) => {
            if !allow_hidden {
                list.retain(|n| !ja_ruby::is_path_or_ancestor_hidden(Path::new(&n.media_path)));
            }
            Json(list).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_storage_notes_save(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(note): Json<SavedNote>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    match state.storage.save_note(&note) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_storage_notes_delete(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    AxumPath(note_id): AxumPath<String>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    match state.storage.delete_note(&note_id) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_ai_session_get(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, q.get("token").map(|s| s.as_str())) {
        return e.into_response();
    }
    let key = q.get("episodeKey").cloned().unwrap_or_default();
    match state.storage.get_episode_session(&key) {
        Ok(sid) => Json(json!({ "sessionId": sid })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_ai_session_reset(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, q.get("token").map(|s| s.as_str())) {
        return e.into_response();
    }
    let key = q.get("episodeKey").cloned().unwrap_or_default();
    match state.storage.clear_episode_session(&key) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_ai_ask(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(mut req): Json<AiAskRequest>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    // Strictly confine any LAN-provided frame_path inside `<data_dir>/frames/` to prevent arbitrary file read
    if let Some(ref fp) = req.frame_path {
        let frames_root = state.storage.frames_dir();
        let valid = match (
            std::fs::canonicalize(&frames_root),
            std::fs::canonicalize(fp),
        ) {
            (Ok(canon_root), Ok(canon_file)) => {
                canon_file.is_file() && canon_file.starts_with(&canon_root)
            }
            _ => false,
        };
        if !valid {
            req.frame_path = None;
        }
    }
    match state
        .ai
        .ask_stream(None, state.storage.clone(), state.prefs.clone(), req)
        .await
    {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_ai_abort(State(state): State<SharedApiState>, headers: HeaderMap) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    let _ = state.ai.abort().await;
    Json(json!({ "ok": true })).into_response()
}

async fn api_ai_events_sse(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, q.get("token").map(|s| s.as_str())) {
        return e.into_response();
    }
    let rx = state.ai.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|item| match item {
        Ok(ev) => {
            let (event_name, json_data) = match ev {
                AiStreamEvent::Chunk(p) => ("ai:chunk", serde_json::to_string(&p).ok()?),
                AiStreamEvent::Tool(p) => ("ai:tool", serde_json::to_string(&p).ok()?),
                AiStreamEvent::Done(p) => ("ai:done", serde_json::to_string(&p).ok()?),
                AiStreamEvent::Error(p) => ("ai:error", serde_json::to_string(&p).ok()?),
            };
            Some(Ok::<Event, Infallible>(
                Event::default().event(event_name).data(json_data),
            ))
        }
        Err(_) => None,
    });

    Sse::new(stream)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("ping"))
        .into_response()
}

async fn api_power_status(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, q.get("token").map(|s| s.as_str())) {
        return e.into_response();
    }
    Json(state.power.status()).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PowerActionReq {
    action: String, // "shutdown" | "sleep" | "cancel" | "after_episode" | "episode_ended"
    delay_sec: Option<u64>,
    enabled: Option<bool>,
}

async fn api_power_action(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<PowerActionReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    match req.action.as_str() {
        "shutdown" => match state.power.schedule_shutdown(req.delay_sec.unwrap_or(45)) {
            Ok(st) => Json(st).into_response(),
            Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
        },
        "sleep" => match state.power.sleep_now() {
            Ok(st) => Json(st).into_response(),
            Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
        },
        "cancel" => Json(state.power.cancel()).into_response(),
        "after_episode" => {
            Json(state.power.set_after_episode(req.enabled.unwrap_or(false))).into_response()
        }
        "episode_ended" => match state.power.trigger_episode_ended() {
            Ok(st) => Json(st).into_response(),
            Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
        },
        _ => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "未知电源指令" })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct MobileDiagReq {
    level: String,
    scope: String,
    message: String,
}

async fn api_diag_log(
    State(state): State<SharedApiState>,
    headers: HeaderMap,
    Json(req): Json<MobileDiagReq>,
) -> Response {
    if let Err(e) = check_auth(&state, &headers, None) {
        return e.into_response();
    }
    let lvl = match req.level.to_uppercase().as_str() {
        "ERROR" => "ERROR",
        "WARN" => "WARN",
        _ => "INFO",
    };
    crate::diag_log::write_entry(lvl, &format!("mobile:{}", req.scope), &req.message);
    Json(json!({ "ok": true })).into_response()
}

// ---------------------------------------------------------------------------
// Static Asset Hosting (Release: embedded in sublens.exe via Tauri asset_resolver;
// Dev: fallback to local ../dist/)
// ---------------------------------------------------------------------------

async fn serve_index(State(state): State<SharedApiState>) -> Response {
    serve_asset_inner(&state, "index.html")
}

async fn serve_static_asset(
    State(state): State<SharedApiState>,
    uri: axum::http::Uri,
) -> Response {
    let raw = uri.path().trim_start_matches('/');
    if raw.starts_with("api/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let path = if raw.is_empty() { "index.html" } else { raw };
    let resp = serve_asset_inner(&state, path);
    if resp.status() == StatusCode::NOT_FOUND && !path.contains('.') {
        // SPA fallback
        return serve_asset_inner(&state, "index.html");
    }
    resp
}

fn is_safe_static_rel_path(rel_path: &str) -> bool {
    if rel_path.is_empty()
        || rel_path.contains("..")
        || rel_path.contains('\\')
        || rel_path.contains(':')
        || rel_path.starts_with('/')
    {
        return false;
    }
    Path::new(rel_path)
        .components()
        .all(|c| matches!(c, std::path::Component::Normal(_)))
}

fn serve_asset_inner(state: &SharedApiState, rel_path: &str) -> Response {
    if !is_safe_static_rel_path(rel_path) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let mime = guess_mime(rel_path);

    // 1. Primary (Release single-binary): Tauri compiled-in frontend assets!
    if let Some(asset) = state.app.asset_resolver().get(rel_path.to_string()) {
        return (
            [
                (header::CONTENT_TYPE, mime),
                (
                    header::CACHE_CONTROL,
                    if rel_path == "index.html" || rel_path == "manifest.json" {
                        "no-store, no-cache, must-revalidate"
                    } else {
                        "public, max-age=86400"
                    },
                ),
            ],
            asset.bytes,
        )
            .into_response();
    }

    // 2. Dev-only fallback: strictly canonicalized within ./dist or ../dist (NEVER active in Release builds)
    #[cfg(debug_assertions)]
    for base in [PathBuf::from("dist"), PathBuf::from("../dist")] {
        let Ok(canon_base) = std::fs::canonicalize(&base) else {
            continue;
        };
        let candidate = canon_base.join(rel_path);
        if let Ok(canon_candidate) = std::fs::canonicalize(&candidate) {
            if canon_candidate.starts_with(&canon_base) && canon_candidate.is_file() {
                if let Ok(bytes) = std::fs::read(&canon_candidate) {
                    return ([(header::CONTENT_TYPE, mime)], bytes).into_response();
                }
            }
        }
    }

    (
        StatusCode::NOT_FOUND,
        "SubLens frontend bundle not found (run `npm run build` in dev mode)",
    )
        .into_response()
}

fn guess_mime(path: &str) -> &'static str {
    let lower = path.to_lowercase();
    if lower.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else if lower.ends_with(".json") || lower.ends_with(".webmanifest") {
        "application/manifest+json; charset=utf-8"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else {
        "application/octet-stream"
    }
}

// ---------------------------------------------------------------------------
// Credentials, Network Detection & Pure-Rust SVG QR Generator
// ---------------------------------------------------------------------------

fn load_or_init_credentials(prefs: &PrefsStore) -> ServerCredentials {
    let mut val = prefs.load().unwrap_or_else(|_| json!({}));
    let mut dirty = false;

    let port = val
        .get("lanPort")
        .and_then(|v| v.as_u64())
        .and_then(|p| u16::try_from(p).ok())
        .filter(|&p| p >= 1024)
        .unwrap_or_else(|| {
            dirty = true;
            DEFAULT_LAN_PORT
        });

    let pin = val
        .get("lanPin")
        .and_then(|v| v.as_str())
        .filter(|s| s.len() == 4 && s.chars().all(|c| c.is_ascii_digit()))
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            dirty = true;
            generate_4_digit_pin()
        });

    let token = val
        .get("lanToken")
        .and_then(|v| v.as_str())
        .filter(|s| s.len() >= 16)
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            dirty = true;
            Uuid::new_v4().simple().to_string()
        });

    if dirty {
        if let Some(obj) = val.as_object_mut() {
            obj.insert("lanPort".to_string(), json!(port));
            obj.insert("lanPin".to_string(), json!(pin));
            obj.insert("lanToken".to_string(), json!(token));
            if !obj.contains_key("lanAutoStart") {
                obj.insert("lanAutoStart".to_string(), json!(true));
            }
        }
        let _ = prefs.save(&val);
    }

    ServerCredentials { pin, token, port }
}

fn persist_lan_creds(prefs: &PrefsStore, creds: &Arc<Mutex<ServerCredentials>>) {
    let Ok(c) = creds.lock() else { return };
    let port = c.port;
    let pin = c.pin.clone();
    let token = c.token.clone();
    drop(c);
    let _ = prefs.update_atomic(|val| {
        if let Some(obj) = val.as_object_mut() {
            obj.insert("lanPort".to_string(), json!(port));
            obj.insert("lanPin".to_string(), json!(pin));
            obj.insert("lanToken".to_string(), json!(token));
        }
    });
}

fn generate_4_digit_pin() -> String {
    let bytes = Uuid::new_v4().into_bytes();
    let num = u16::from_le_bytes([bytes[0], bytes[1]]) % 9000 + 1000;
    format!("{num:04}")
}

fn detect_lan_ipv4() -> Option<String> {
    // Non-sending UDP connect trick asks the OS routing table for our primary outbound LAN IP
    for target in ["192.168.1.1:80", "10.0.0.1:80", "8.8.8.8:80"] {
        if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
            if sock.connect(target).is_ok() {
                if let Ok(addr) = sock.local_addr() {
                    if let IpAddr::V4(ip) = addr.ip() {
                        if !ip.is_loopback() && ip != Ipv4Addr::UNSPECIFIED {
                            return Some(ip.to_string());
                        }
                    }
                }
            }
        }
    }
    None
}

fn detect_hostname() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "sublens-pc".to_string())
        .to_lowercase()
}

fn render_qr_svg(data: &str) -> String {
    let Ok(code) = QrCode::new(data.as_bytes()) else {
        return String::new();
    };
    let width = code.width();
    let quiet = 3usize;
    let total = width + quiet * 2;
    let mut path_d = String::with_capacity(width * width * 8);
    for y in 0..width {
        for x in 0..width {
            if code[(x, y)] == qrcode::Color::Dark {
                let px = x + quiet;
                let py = y + quiet;
                path_d.push_str(&format!("M{px} {py}h1v1h-1z"));
            }
        }
    }
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {total} {total}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#FAF9F5" rx="2"/><path fill="#141413" d="{path_d}"/></svg>"##
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn static_asset_path_rejects_traversal_and_drive_paths() {
        assert!(is_safe_static_rel_path("index.html"));
        assert!(is_safe_static_rel_path("assets/index-abc.js"));
        assert!(!is_safe_static_rel_path(""));
        assert!(!is_safe_static_rel_path("../secret.txt"));
        assert!(!is_safe_static_rel_path("C:/Users/test/prefs.json"));
        assert!(!is_safe_static_rel_path("\\Windows\\win.ini"));
        assert!(!is_safe_static_rel_path("/etc/passwd"));
    }

    #[test]
    fn pin_rate_limiter_locks_after_five_failures_and_resets_on_success() {
        let mut lim = PinRateLimiter::default();
        for _ in 0..4 {
            assert!(lim.record_failure().is_none());
            assert!(lim.check_locked().is_none());
        }
        assert_eq!(lim.record_failure(), Some(60));
        assert!(lim.check_locked().is_some());
        lim.record_success();
        assert!(lim.check_locked().is_none());
    }

    #[test]
    fn qr_svg_renders_valid_svg() {
        let svg = render_qr_svg("http://192.168.1.10:17420/?token=abc&mobile=1");
        assert!(svg.starts_with("<svg"));
        assert!(svg.contains("<path"));
        assert!(svg.ends_with("</svg>"));
    }

    #[test]
    fn pin_is_four_digits() {
        for _ in 0..20 {
            let p = generate_4_digit_pin();
            assert_eq!(p.len(), 4);
            assert!(p.chars().all(|c| c.is_ascii_digit()));
        }
    }

    #[test]
    fn parse_byte_range_handles_safari_probes_and_caps_chunks() {
        assert_eq!(parse_byte_range("bytes=0-1", 10_000_000), Ok((0, 1)));
        assert_eq!(parse_byte_range("bytes=100-500", 10_000_000), Ok((100, 500)));
        assert_eq!(
            parse_byte_range("bytes=0-", 100_000_000),
            Ok((0, DIRECT_RANGE_MAX_CHUNK - 1))
        );
        assert_eq!(parse_byte_range("bytes=-500", 10_000), Ok((9_500, 9_999)));
        assert_eq!(parse_byte_range("bytes=10000-", 10_000), Err(()));
        assert_eq!(parse_byte_range("bytes=500-100", 10_000), Err(()));
    }
}
