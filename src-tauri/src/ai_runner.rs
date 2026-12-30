use crate::prefs::PrefsStore;
use crate::storage::Storage;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{broadcast, oneshot, Mutex};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderProbe {
    pub id: String,
    pub label: String,
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// Backward-compatible AI engine status returned by `ai_check_cli` and `/api/bootstrap`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyStatus {
    pub available: bool,
    pub active_provider: String,
    pub configured_provider: String,
    pub active_label: String,
    pub has_api_key: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub providers: Vec<AiProviderProbe>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyModelInfo {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTestResult {
    pub ok: bool,
    pub provider: String,
    pub message: String,
    pub latency_ms: u64,
    #[serde(default)]
    pub discovered_models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiAskRequest {
    pub message_id: String,
    pub episode_key: String,
    pub prompt: String,
    pub frame_path: Option<String>,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChunkEvent {
    pub message_id: String,
    pub step_index: u64,
    pub delta: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiToolEvent {
    pub message_id: String,
    pub step_index: u64,
    /// "tool" | "subagent" | "checkpoint" | "system"
    pub step_kind: String,
    /// "active" | "done" | "error"
    pub state: String,
    pub tool_name: String,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDoneEvent {
    pub message_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub full_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiErrorEvent {
    pub message_id: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum AiStreamEvent {
    Chunk(AiChunkEvent),
    Tool(AiToolEvent),
    Done(AiDoneEvent),
    Error(AiErrorEvent),
}

#[derive(Debug, Clone)]
struct AiPrefsConfig {
    provider: String,
    api_base_url: String,
    api_key: String,
    api_model: String,
}

impl AiPrefsConfig {
    fn from_prefs(prefs: &PrefsStore) -> Self {
        let val = prefs.load().unwrap_or_else(|_| json!({}));
        let provider = val
            .get("aiProvider")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| {
                matches!(
                    *s,
                    "auto" | "agy" | "codex" | "claude" | "openai-compat"
                )
            })
            .unwrap_or("auto")
            .to_string();
        let api_base_url = val
            .get("aiApiBaseUrl")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let api_key = val
            .get("aiApiKey")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let api_model = val
            .get("aiApiModel")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        Self {
            provider,
            api_base_url,
            api_key,
            api_model,
        }
    }

    fn is_api_ready(&self) -> bool {
        !self.api_base_url.is_empty()
            && !self.api_model.is_empty()
            && (!self.api_key.is_empty() || is_local_api_url(&self.api_base_url))
    }
}

pub fn normalize_openai_base_url(raw: &str) -> String {
    let mut s = raw.trim().trim_end_matches('/').to_string();
    for suffix in ["/chat/completions", "/completions", "/models"] {
        if let Some(stripped) = s.strip_suffix(suffix) {
            s = stripped.trim_end_matches('/').to_string();
            break;
        }
    }
    s
}

pub fn is_local_api_url(url: &str) -> bool {
    let low = url.trim().to_ascii_lowercase();
    let without_scheme = low
        .strip_prefix("http://")
        .or_else(|| low.strip_prefix("https://"))
        .unwrap_or(&low);
    let host = without_scheme
        .split('/')
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("");
    matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]")
        || host.starts_with("192.168.")
        || host.starts_with("10.")
}

fn provider_display_label(id: &str) -> &'static str {
    match id {
        "agy" => "Antigravity CLI (Google)",
        "codex" => "Codex CLI (ChatGPT)",
        "claude" => "Claude Code CLI",
        "openai-compat" => "通用 API (OpenAI 兼容)",
        _ => "未连接 AI 引擎",
    }
}

fn build_cli_command(bin: &Path) -> Command {
    #[cfg(target_os = "windows")]
    {
        let ext = bin
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "cmd" || ext == "bat" {
            let mut cmd = Command::new("cmd.exe");
            cmd.arg("/C").arg(bin);
            cmd.creation_flags(CREATE_NO_WINDOW);
            return cmd;
        }
        let mut cmd = Command::new(bin);
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    }
    #[cfg(not(target_os = "windows"))]
    {
        Command::new(bin)
    }
}

fn find_in_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var("PATH").ok()?;
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            let p = dir.join(name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

pub struct AiRunner {
    active_child: Arc<Mutex<Option<Child>>>,
    active_cancel: Arc<Mutex<Option<oneshot::Sender<()>>>>,
    events_tx: broadcast::Sender<AiStreamEvent>,
    http_client: reqwest::Client,
}

impl AiRunner {
    pub fn new() -> Self {
        let (events_tx, _) = broadcast::channel(256);
        let http_client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            active_child: Arc::new(Mutex::new(None)),
            active_cancel: Arc::new(Mutex::new(None)),
            events_tx,
            http_client,
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AiStreamEvent> {
        self.events_tx.subscribe()
    }

    pub fn resolve_agy_path() -> Option<PathBuf> {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let p = PathBuf::from(local_app_data)
                .join("agy")
                .join("bin")
                .join("agy.exe");
            if p.is_file() {
                return Some(p);
            }
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let p = PathBuf::from(profile)
                .join(".local")
                .join("bin")
                .join("agy.exe");
            if p.is_file() {
                return Some(p);
            }
        }
        find_in_path(&["agy.exe", "agy.cmd", "agy"])
    }

    pub fn resolve_codex_path() -> Option<PathBuf> {
        if let Some(p) = find_in_path(&["codex.exe", "codex.cmd", "codex"]) {
            return Some(p);
        }
        // Official OpenAI Codex / ChatGPT Windows Desktop App bundled CLI:
        // %LOCALAPPDATA%\OpenAI\Codex\bin\<build-hash>\codex.exe
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let bin_root = PathBuf::from(&local_app_data)
                .join("OpenAI")
                .join("Codex")
                .join("bin");
            if let Ok(entries) = std::fs::read_dir(&bin_root) {
                let mut candidates: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
                for entry in entries.flatten() {
                    let exe = entry.path().join("codex.exe");
                    if exe.is_file() {
                        let mtime = std::fs::metadata(&exe)
                            .and_then(|m| m.modified())
                            .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                        candidates.push((mtime, exe));
                    }
                }
                candidates.sort_by(|a, b| b.0.cmp(&a.0));
                if let Some((_, best)) = candidates.into_iter().next() {
                    return Some(best);
                }
            }
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let candidates = [
                PathBuf::from(&profile)
                    .join(".codex")
                    .join(".sandbox-bin")
                    .join("codex.exe"),
                PathBuf::from(&profile)
                    .join(".local")
                    .join("bin")
                    .join("codex.exe"),
                PathBuf::from(&profile)
                    .join(".cargo")
                    .join("bin")
                    .join("codex.exe"),
            ];
            for c in candidates {
                if c.is_file() {
                    return Some(c);
                }
            }
        }
        if let Ok(app_data) = std::env::var("APPDATA") {
            for name in ["codex.cmd", "codex.exe"] {
                let p = PathBuf::from(&app_data).join("npm").join(name);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        None
    }

    pub fn resolve_claude_path() -> Option<PathBuf> {
        if let Some(p) = find_in_path(&["claude.exe", "claude.cmd", "claude"]) {
            return Some(p);
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let p = PathBuf::from(&profile)
                .join(".local")
                .join("bin")
                .join("claude.exe");
            if p.is_file() {
                return Some(p);
            }
        }
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let p = PathBuf::from(&local_app_data)
                .join("Programs")
                .join("claude")
                .join("claude.exe");
            if p.is_file() {
                return Some(p);
            }
        }
        if let Ok(app_data) = std::env::var("APPDATA") {
            for name in ["claude.cmd", "claude.exe"] {
                let p = PathBuf::from(&app_data).join("npm").join(name);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        None
    }

    async fn probe_cli(id: &str, path: Option<PathBuf>) -> AiProviderProbe {
        let label = provider_display_label(id).to_string();
        let Some(bin) = path else {
            return AiProviderProbe {
                id: id.to_string(),
                label,
                available: false,
                path: None,
                version: None,
                detail: Some("未在本机检测到可执行文件".to_string()),
            };
        };

        let mut cmd = build_cli_command(&bin);
        cmd.arg("--version");
        let output = tokio::time::timeout(std::time::Duration::from_secs(4), cmd.output()).await;
        match output {
            Ok(Ok(out)) if out.status.success() => {
                let ver = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let ver = if ver.is_empty() {
                    String::from_utf8_lossy(&out.stderr)
                        .lines()
                        .next()
                        .unwrap_or("")
                        .trim()
                        .to_string()
                } else {
                    ver
                };
                AiProviderProbe {
                    id: id.to_string(),
                    label,
                    available: true,
                    path: Some(bin.to_string_lossy().into_owned()),
                    version: if ver.is_empty() { None } else { Some(ver) },
                    detail: None,
                }
            }
            _ => AiProviderProbe {
                id: id.to_string(),
                label,
                available: false,
                path: Some(bin.to_string_lossy().into_owned()),
                version: None,
                detail: Some("检测到程序但启动检查失败".to_string()),
            },
        }
    }

    pub async fn check_status(&self, prefs: &PrefsStore) -> AgyStatus {
        let cfg = AiPrefsConfig::from_prefs(prefs);
        let (agy, codex, claude) = tokio::join!(
            Self::probe_cli("agy", Self::resolve_agy_path()),
            Self::probe_cli("codex", Self::resolve_codex_path()),
            Self::probe_cli("claude", Self::resolve_claude_path()),
        );

        let api_ready = cfg.is_api_ready();
        let api_probe = AiProviderProbe {
            id: "openai-compat".to_string(),
            label: provider_display_label("openai-compat").to_string(),
            available: api_ready,
            path: if cfg.api_base_url.is_empty() {
                None
            } else {
                Some(cfg.api_base_url.clone())
            },
            version: if cfg.api_model.is_empty() {
                None
            } else {
                Some(cfg.api_model.clone())
            },
            detail: if api_ready {
                Some(format!("{} · {}", cfg.api_model, cfg.api_base_url))
            } else {
                Some("填写 Base URL / 模型与 API Key（Ollama 本地免 Key）".to_string())
            },
        };

        let providers = vec![agy, codex, claude, api_probe];

        let active_probe: Option<&AiProviderProbe> = if cfg.provider == "auto" {
            providers.iter().find(|p| p.available)
        } else {
            providers
                .iter()
                .find(|p| p.id == cfg.provider && p.available)
        };

        let (available, active_provider, active_label, path, version) =
            if let Some(p) = active_probe {
                (
                    true,
                    p.id.clone(),
                    p.label.clone(),
                    p.path.clone(),
                    p.version.clone(),
                )
            } else {
                let fallback_id = if cfg.provider == "auto" {
                    "none".to_string()
                } else {
                    cfg.provider.clone()
                };
                (
                    false,
                    fallback_id.clone(),
                    provider_display_label(&fallback_id).to_string(),
                    None,
                    None,
                )
            };

        AgyStatus {
            available,
            active_provider,
            configured_provider: cfg.provider,
            active_label,
            has_api_key: !cfg.api_key.is_empty(),
            path,
            version,
            providers,
        }
    }

    pub async fn list_models(&self, prefs: &PrefsStore) -> Result<Vec<AgyModelInfo>, String> {
        let status = self.check_status(prefs).await;
        let cfg = AiPrefsConfig::from_prefs(prefs);
        match status.active_provider.as_str() {
            "agy" => self.list_agy_models().await,
            "codex" => Ok(Self::list_codex_models()),
            "claude" => Ok(vec![
                AgyModelInfo {
                    id: "default".to_string(),
                    label: "Claude Code 默认".to_string(),
                },
                AgyModelInfo {
                    id: "sonnet".to_string(),
                    label: "Claude Sonnet".to_string(),
                },
                AgyModelInfo {
                    id: "opus".to_string(),
                    label: "Claude Opus".to_string(),
                },
                AgyModelInfo {
                    id: "haiku".to_string(),
                    label: "Claude Haiku (快速)".to_string(),
                },
            ]),
            "openai-compat" => {
                if cfg.api_model.is_empty() {
                    Ok(Vec::new())
                } else {
                    Ok(vec![AgyModelInfo {
                        id: cfg.api_model.clone(),
                        label: cfg.api_model,
                    }])
                }
            }
            _ => Ok(Vec::new()),
        }
    }

    fn list_codex_models() -> Vec<AgyModelInfo> {
        let mut out = Vec::new();
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let cache_path = PathBuf::from(profile)
                .join(".codex")
                .join("models_cache.json");
            if let Ok(raw) = std::fs::read_to_string(&cache_path) {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    if let Some(arr) = val.get("models").and_then(|v| v.as_array()) {
                        for m in arr {
                            let vis = m.get("visibility").and_then(|v| v.as_str()).unwrap_or("");
                            if vis != "list" {
                                continue;
                            }
                            let Some(slug) = m.get("slug").and_then(|v| v.as_str()) else {
                                continue;
                            };
                            let label = m
                                .get("display_name")
                                .and_then(|v| v.as_str())
                                .filter(|s| !s.trim().is_empty())
                                .unwrap_or(slug);
                            out.push(AgyModelInfo {
                                id: slug.to_string(),
                                label: label.to_string(),
                            });
                        }
                    }
                }
            }
        }
        out.push(AgyModelInfo {
            id: "default".to_string(),
            label: "Codex 默认配置".to_string(),
        });
        out
    }

    async fn list_agy_models(&self) -> Result<Vec<AgyModelInfo>, String> {
        let Some(path) = Self::resolve_agy_path() else {
            return Ok(Vec::new());
        };
        let mut cmd = build_cli_command(&path);
        cmd.arg("models");

        let out = tokio::time::timeout(std::time::Duration::from_secs(15), cmd.output())
            .await
            .map_err(|_| "agy models 查询超时 (15s)".to_string())?
            .map_err(|e| format!("failed to run agy models: {e}"))?;
        if !out.status.success() {
            return Ok(Vec::new());
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        let mut models = Vec::new();
        for line in stdout.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with("Fetching") {
                continue;
            }
            if let Some((id, label)) = trimmed.split_once('\t') {
                models.push(AgyModelInfo {
                    id: id.trim().to_string(),
                    label: label.trim().to_string(),
                });
            }
        }
        Ok(models)
    }

    pub async fn test_connection(&self, prefs: &PrefsStore) -> AiTestResult {
        let started = std::time::Instant::now();
        let status = self.check_status(prefs).await;
        let cfg = AiPrefsConfig::from_prefs(prefs);

        if status.active_provider == "openai-compat" || cfg.provider == "openai-compat" {
            if cfg.api_base_url.is_empty() {
                return AiTestResult {
                    ok: false,
                    provider: "openai-compat".to_string(),
                    message: "请先填写 API Base URL".to_string(),
                    latency_ms: started.elapsed().as_millis() as u64,
                    discovered_models: Vec::new(),
                };
            }
            if cfg.api_key.is_empty() && !is_local_api_url(&cfg.api_base_url) {
                return AiTestResult {
                    ok: false,
                    provider: "openai-compat".to_string(),
                    message: "非本地服务需要填写 API Key".to_string(),
                    latency_ms: started.elapsed().as_millis() as u64,
                    discovered_models: Vec::new(),
                };
            }
            let base = normalize_openai_base_url(&cfg.api_base_url);
            let models_url = format!("{base}/models");
            let mut req = self.http_client.get(&models_url);
            if !cfg.api_key.is_empty() {
                req = req.bearer_auth(&cfg.api_key);
            }
            match tokio::time::timeout(std::time::Duration::from_secs(10), req.send()).await {
                Ok(Ok(resp)) => {
                    let code = resp.status();
                    let body = resp.text().await.unwrap_or_default();
                    let latency = started.elapsed().as_millis() as u64;
                    if code.is_success() {
                        let discovered: Vec<String> = serde_json::from_str::<Value>(&body)
                            .ok()
                            .and_then(|v| {
                                v.get("data").and_then(|d| d.as_array()).map(|arr| {
                                    arr.iter()
                                        .filter_map(|item| {
                                            item.get("id")
                                                .and_then(|id| id.as_str())
                                                .map(|s| s.to_string())
                                        })
                                        .take(12)
                                        .collect()
                                })
                            })
                            .unwrap_or_default();
                        AiTestResult {
                            ok: true,
                            provider: "openai-compat".to_string(),
                            message: if discovered.is_empty() {
                                format!("连接成功 ({latency}ms)")
                            } else {
                                format!("连接成功 ({latency}ms)，发现 {}+ 个可用模型", discovered.len())
                            },
                            latency_ms: latency,
                            discovered_models: discovered,
                        }
                    } else if code.as_u16() == 401 || code.as_u16() == 403 {
                        AiTestResult {
                            ok: false,
                            provider: "openai-compat".to_string(),
                            message: format!("鉴权失败 (HTTP {})：请检查 API Key", code.as_u16()),
                            latency_ms: latency,
                            discovered_models: Vec::new(),
                        }
                    } else {
                        AiTestResult {
                            ok: false,
                            provider: "openai-compat".to_string(),
                            message: format!(
                                "接口返回 HTTP {}：{}",
                                code.as_u16(),
                                truncate_chars(&body, 120)
                            ),
                            latency_ms: latency,
                            discovered_models: Vec::new(),
                        }
                    }
                }
                Ok(Err(e)) => AiTestResult {
                    ok: false,
                    provider: "openai-compat".to_string(),
                    message: format!("网络请求失败：{e}"),
                    latency_ms: started.elapsed().as_millis() as u64,
                    discovered_models: Vec::new(),
                },
                Err(_) => AiTestResult {
                    ok: false,
                    provider: "openai-compat".to_string(),
                    message: "连接超时 (10s)，请检查地址或代理网络".to_string(),
                    latency_ms: started.elapsed().as_millis() as u64,
                    discovered_models: Vec::new(),
                },
            }
        } else if status.available {
            AiTestResult {
                ok: true,
                provider: status.active_provider.clone(),
                message: format!(
                    "{} 已就绪{}",
                    status.active_label,
                    status
                        .version
                        .as_deref()
                        .map(|v| format!(" ({v})"))
                        .unwrap_or_default()
                ),
                latency_ms: started.elapsed().as_millis() as u64,
                discovered_models: Vec::new(),
            }
        } else {
            AiTestResult {
                ok: false,
                provider: status.active_provider,
                message: "未检测到可用的 CLI 或有效 API 配置".to_string(),
                latency_ms: started.elapsed().as_millis() as u64,
                discovered_models: Vec::new(),
            }
        }
    }

    pub async fn abort(&self) -> Result<(), String> {
        if let Some(cancel) = self.active_cancel.lock().await.take() {
            let _ = cancel.send(());
        }
        let mut guard = self.active_child.lock().await;
        if let Some(mut child) = guard.take() {
            #[cfg(target_os = "windows")]
            if let Some(pid) = child.id() {
                // Kill entire process tree so `.cmd` shims never orphan underlying node.exe processes
                let mut tk = std::process::Command::new("taskkill");
                tk.args(["/T", "/F", "/PID", &pid.to_string()]);
                tk.creation_flags(CREATE_NO_WINDOW);
                let _ = tk.output();
            }
            let _ = child.kill().await;
        }
        Ok(())
    }

    fn resolve_fast_provider(cfg: &AiPrefsConfig) -> Option<&'static str> {
        match cfg.provider.as_str() {
            "agy" => Self::resolve_agy_path().map(|_| "agy"),
            "codex" => Self::resolve_codex_path().map(|_| "codex"),
            "claude" => Self::resolve_claude_path().map(|_| "claude"),
            "openai-compat" => cfg.is_api_ready().then_some("openai-compat"),
            _ => {
                if Self::resolve_agy_path().is_some() {
                    Some("agy")
                } else if Self::resolve_codex_path().is_some() {
                    Some("codex")
                } else if Self::resolve_claude_path().is_some() {
                    Some("claude")
                } else if cfg.is_api_ready() {
                    Some("openai-compat")
                } else {
                    None
                }
            }
        }
    }

    pub async fn ask_stream(
        &self,
        app: Option<AppHandle>,
        storage: Arc<Storage>,
        prefs: Arc<PrefsStore>,
        req: AiAskRequest,
    ) -> Result<(), String> {
        let cfg = AiPrefsConfig::from_prefs(&prefs);
        let Some(active_provider) = Self::resolve_fast_provider(&cfg) else {
            return Err(
                "尚未连接 AI 引擎：请在右侧伴读栏或「设置 → AI 伴读」中选择 Antigravity / Codex / Claude Code，或配置通用 API Key"
                    .to_string(),
            );
        };

        match active_provider {
            "agy" => self.ask_agy(app, storage, req).await,
            "codex" => self.ask_codex(app, storage, req).await,
            "claude" => self.ask_claude(app, storage, req).await,
            "openai-compat" => self.ask_openai_compat(app, storage, cfg, req).await,
            other => Err(format!("不支持的 AI 引擎：{other}")),
        }
    }

    // ==================== 1. Antigravity CLI (`agy`) ====================

    async fn ask_agy(
        &self,
        app: Option<AppHandle>,
        storage: Arc<Storage>,
        req: AiAskRequest,
    ) -> Result<(), String> {
        let agy_path = Self::resolve_agy_path()
            .ok_or_else(|| "未找到 agy CLI，请先安装 Antigravity CLI".to_string())?;

        self.abort().await?;

        let raw_conv_id = storage.get_episode_session(&req.episode_key)?;
        // Only resume unprefixed agy sessions (ignore codex:/claude: session IDs)
        let existing_conv_id = raw_conv_id.filter(|id| !id.contains(':'));
        let data_dir = storage.data_dir();
        let frames_dir = storage.frames_dir();
        let _ = std::fs::create_dir_all(&data_dir);

        let mut cmd = build_cli_command(&agy_path);
        cmd.current_dir(&data_dir)
            .arg("-p")
            .arg(&req.prompt)
            .arg("--mode")
            .arg("auto")
            .arg("--sandbox")
            .arg("--print-timeout")
            .arg("120s")
            .arg("--output-format")
            .arg("stream-json")
            .arg("--disable-slash-commands")
            .arg("--add-dir")
            .arg(&frames_dir);

        if let Some(ref model_id) = req.model {
            let trimmed = model_id.trim();
            if !trimmed.is_empty() && trimmed != "default" {
                cmd.arg("--model").arg(trimmed);
            }
        }

        if let Some(ref conv_id) = existing_conv_id {
            cmd.arg("--conversation").arg(conv_id);
        }

        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

        let model_label = req.model.as_deref().unwrap_or("default");
        crate::diag_log::info(
            "ai",
            &format!(
                "start provider=agy episode={} model={} resume={} frame={}",
                req.episode_key,
                model_label,
                existing_conv_id.is_some(),
                req.frame_path.is_some()
            ),
        );

        let turn_started = std::time::Instant::now();
        let is_resumed_turn = existing_conv_id.is_some();

        let mut child = cmd.spawn().map_err(|e| {
            crate::diag_log::error("ai", &format!("failed to spawn agy CLI: {e}"));
            format!("failed to launch agy CLI: {e}")
        })?;

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "failed to capture agy stdout".to_string())?;
        let stderr = child.stderr.take();

        {
            let mut guard = self.active_child.lock().await;
            *guard = Some(child);
        }

        let active_child = self.active_child.clone();
        let events_tx = self.events_tx.clone();
        let message_id = req.message_id.clone();
        let episode_key = req.episode_key.clone();
        let requested_model = req.model.clone();

        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout).lines();
            let mut latest_conv_id: Option<String> = existing_conv_id;
            let mut active_model: Option<String> = requested_model;
            let mut streamed_any = false;
            let mut final_response: Option<String> = None;
            let mut result_error: Option<String> = None;
            let mut step_thinking_tokens: u64 = 0;
            let mut step_output_tokens: u64 = 0;
            let mut result_thinking_tokens: u64 = 0;
            let mut result_output_tokens: u64 = 0;

            while let Ok(Some(line)) = reader.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };

                let event_type = val.get("event").and_then(|v| v.as_str()).unwrap_or("");
                match event_type {
                    "init" => {
                        if let Some(cid) = val.get("conversation_id").and_then(|v| v.as_str()) {
                            latest_conv_id = Some(cid.to_string());
                            let _ = storage.set_episode_session(&episode_key, cid, now_millis());
                        }
                        if let Some(m) = val
                            .get("init")
                            .and_then(|i| i.get("model"))
                            .and_then(|v| v.as_str())
                        {
                            active_model = Some(m.to_string());
                        }
                    }
                    "step_update" => {
                        if let Some(su) = val.get("step_update") {
                            if let Some(cid) = su.get("conversation_id").and_then(|v| v.as_str()) {
                                if latest_conv_id.is_none() {
                                    latest_conv_id = Some(cid.to_string());
                                    let _ = storage.set_episode_session(
                                        &episode_key,
                                        cid,
                                        now_millis(),
                                    );
                                }
                            }
                            let step_type =
                                su.get("step_type").and_then(|v| v.as_str()).unwrap_or("");
                            let state_str =
                                su.get("state").and_then(|v| v.as_str()).unwrap_or("");
                            let step_index =
                                su.get("step_index").and_then(|v| v.as_u64()).unwrap_or(0);
                            let duration_sec =
                                su.get("duration_seconds").and_then(|v| v.as_f64());
                            let normalized_state = normalize_step_state(state_str, su);

                            match step_type {
                                "agent_response" => {
                                    if let Some(delta) =
                                        su.get("text_delta").and_then(|v| v.as_str())
                                    {
                                        if !delta.is_empty() {
                                            streamed_any = true;
                                            let ev = AiChunkEvent {
                                                message_id: message_id.clone(),
                                                step_index,
                                                delta: delta.to_string(),
                                                conversation_id: latest_conv_id.clone(),
                                                model: active_model.clone(),
                                            };
                                            emit_chunk(&app, &events_tx, ev);
                                        }
                                    }
                                    if normalized_state == "done" {
                                        if let Some(usage) = su.get("usage") {
                                            if let Some(tt) = usage
                                                .get("thinking_tokens")
                                                .and_then(|v| v.as_u64())
                                            {
                                                step_thinking_tokens += tt;
                                            }
                                            if let Some(ot) = usage
                                                .get("output_tokens")
                                                .and_then(|v| v.as_u64())
                                            {
                                                step_output_tokens += ot;
                                            }
                                        }
                                    }
                                }
                                "tool" => {
                                    let tool_name = su
                                        .get("tool_name")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("tool")
                                        .to_string();
                                    let (summary, detail) = format_tool_info(
                                        &tool_name,
                                        su.get("tool_info"),
                                        extract_step_error(su),
                                    );
                                    let ev = AiToolEvent {
                                        message_id: message_id.clone(),
                                        step_index,
                                        step_kind: "tool".to_string(),
                                        state: normalized_state,
                                        tool_name,
                                        summary,
                                        detail,
                                        duration_sec,
                                    };
                                    emit_tool(&app, &events_tx, ev);
                                }
                                "subagent" => {
                                    let tool_name = su
                                        .get("tool_name")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("subagent")
                                        .to_string();
                                    let role = su
                                        .get("tool_info")
                                        .and_then(|ti| ti.get("parameters"))
                                        .and_then(|p| p.get("Role").or_else(|| p.get("TypeName")))
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("");
                                    let summary = if role.is_empty() {
                                        "委派子代理协同处理".to_string()
                                    } else {
                                        format!("子代理 · {role}")
                                    };
                                    let detail = extract_step_error(su).or_else(|| {
                                        su.get("tool_info")
                                            .and_then(|ti| ti.get("parameters"))
                                            .and_then(|p| p.get("Prompt"))
                                            .and_then(|v| v.as_str())
                                            .map(|s| truncate_chars(s, 220))
                                    });
                                    let ev = AiToolEvent {
                                        message_id: message_id.clone(),
                                        step_index,
                                        step_kind: "subagent".to_string(),
                                        state: normalized_state,
                                        tool_name,
                                        summary,
                                        detail,
                                        duration_sec,
                                    };
                                    emit_tool(&app, &events_tx, ev);
                                }
                                "checkpoint" => {
                                    let ev = AiToolEvent {
                                        message_id: message_id.clone(),
                                        step_index,
                                        step_kind: "checkpoint".to_string(),
                                        state: normalized_state,
                                        tool_name: "checkpoint".to_string(),
                                        summary: "已自动压缩长对话上下文".to_string(),
                                        detail: None,
                                        duration_sec,
                                    };
                                    emit_tool(&app, &events_tx, ev);
                                }
                                _ => {}
                            }
                        }
                    }
                    "result" => {
                        if let Some(res) = val.get("result") {
                            if let Some(cid) = res.get("conversation_id").and_then(|v| v.as_str()) {
                                latest_conv_id = Some(cid.to_string());
                                let _ = storage.set_episode_session(&episode_key, cid, now_millis());
                            }
                            if let Some(resp) = res.get("response").and_then(|v| v.as_str()) {
                                if !resp.is_empty() {
                                    final_response = Some(resp.to_string());
                                }
                            }
                            if let Some(err) = res.get("error").and_then(|v| v.as_str()) {
                                if !err.is_empty() {
                                    result_error = Some(err.to_string());
                                }
                            }
                            if let Some(usage) = res.get("usage") {
                                if let Some(tt) =
                                    usage.get("thinking_tokens").and_then(|v| v.as_u64())
                                {
                                    result_thinking_tokens = tt;
                                }
                                if let Some(ot) =
                                    usage.get("output_tokens").and_then(|v| v.as_u64())
                                {
                                    result_output_tokens = ot;
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }

            let exit_ok = wait_child_exit(&active_child).await;

            if let Some(err) = result_error {
                crate::diag_log::error("ai", &format!("agy result error ({episode_key}): {err}"));
                emit_error(&app, &events_tx, message_id, err);
            } else if !exit_ok && final_response.is_none() && !streamed_any {
                let err_msg = read_stderr_or_default(stderr, "Antigravity CLI 执行失败或未登录，请确认已完成 Google 账号登录").await;
                crate::diag_log::error("ai", &format!("agy failed ({episode_key}): {err_msg}"));
                emit_error(&app, &events_tx, message_id, err_msg);
            } else {
                let turn_duration_sec = round_tenths(turn_started.elapsed().as_secs_f64());
                let final_thinking_tokens = if step_thinking_tokens > 0 {
                    step_thinking_tokens
                } else if !is_resumed_turn {
                    result_thinking_tokens
                } else {
                    0
                };
                let final_output_tokens = if step_output_tokens > 0 {
                    step_output_tokens
                } else if !is_resumed_turn {
                    result_output_tokens
                } else {
                    0
                };
                crate::diag_log::info(
                    "ai",
                    &format!(
                        "done provider=agy episode={} dur={:.1}s thinking_tok={}",
                        episode_key, turn_duration_sec, final_thinking_tokens
                    ),
                );
                emit_done(
                    &app,
                    &events_tx,
                    AiDoneEvent {
                        message_id,
                        conversation_id: latest_conv_id,
                        full_text: if streamed_any { None } else { final_response },
                        model: active_model,
                        duration_sec: Some(turn_duration_sec),
                        thinking_tokens: (final_thinking_tokens > 0)
                            .then_some(final_thinking_tokens),
                        output_tokens: (final_output_tokens > 0).then_some(final_output_tokens),
                    },
                );
            }
        });

        Ok(())
    }

    // ==================== 2. OpenAI Codex CLI (`codex`) ====================

    async fn ask_codex(
        &self,
        app: Option<AppHandle>,
        storage: Arc<Storage>,
        req: AiAskRequest,
    ) -> Result<(), String> {
        let codex_path = Self::resolve_codex_path()
            .ok_or_else(|| "未找到 Codex CLI，请先安装 ChatGPT / Codex 桌面端或 @openai/codex".to_string())?;

        self.abort().await?;

        let existing_thread_id = storage
            .get_episode_session(&req.episode_key)?
            .and_then(|s| s.strip_prefix("codex:").map(|id| id.to_string()));

        let data_dir = storage.data_dir();
        let _ = std::fs::create_dir_all(&data_dir);

        let mut cmd = build_cli_command(&codex_path);
        cmd.current_dir(&data_dir).arg("exec");

        let is_resume = existing_thread_id.is_some();
        if is_resume {
            cmd.arg("resume")
                .arg("-c")
                .arg("sandbox_mode=\"read-only\"");
        } else {
            cmd.arg("-s").arg("read-only");
        }

        cmd.arg("--skip-git-repo-check").arg("--json");

        let requested_model = req
            .model
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty() && *m != "default")
            .map(|s| s.to_string());
        if let Some(ref m) = requested_model {
            cmd.arg("-m").arg(m);
        }

        if let Some(ref frame) = req.frame_path {
            if Path::new(frame).is_file() {
                cmd.arg("-i").arg(frame);
            }
        }

        if let Some(ref tid) = existing_thread_id {
            cmd.arg(tid);
        }
        // Read full prompt via stdin (`-`) to avoid Windows command-line escaping & length limits
        cmd.arg("-");

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        crate::diag_log::info(
            "ai",
            &format!(
                "start provider=codex episode={} model={} resume={} frame={}",
                req.episode_key,
                requested_model.as_deref().unwrap_or("default"),
                is_resume,
                req.frame_path.is_some()
            ),
        );

        let turn_started = std::time::Instant::now();
        let mut child = cmd.spawn().map_err(|e| {
            crate::diag_log::error("ai", &format!("failed to spawn codex CLI: {e}"));
            format!("启动 Codex CLI 失败：{e}")
        })?;

        if let Some(mut stdin) = child.stdin.take() {
            let prompt_bytes = req.prompt.as_bytes().to_vec();
            tokio::spawn(async move {
                let _ = stdin.write_all(&prompt_bytes).await;
                let _ = stdin.shutdown().await;
            });
        }

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "failed to capture codex stdout".to_string())?;
        let stderr = child.stderr.take();

        {
            let mut guard = self.active_child.lock().await;
            *guard = Some(child);
        }

        let active_child = self.active_child.clone();
        let events_tx = self.events_tx.clone();
        let message_id = req.message_id.clone();
        let episode_key = req.episode_key.clone();
        let active_model = requested_model.or_else(|| Some("Codex".to_string()));

        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout).lines();
            let mut latest_thread_id: Option<String> = existing_thread_id.map(|t| format!("codex:{t}"));
            let mut streamed_any = false;
            let mut final_text = String::new();
            let mut seen_item_text: HashMap<String, String> = HashMap::new();
            let mut step_counter: u64 = 1;
            let mut item_step_idx: HashMap<String, u64> = HashMap::new();
            let mut err_msg_from_stream: Option<String> = None;
            let mut output_tokens: u64 = 0;
            let mut thinking_tokens: u64 = 0;

            while let Ok(Some(line)) = reader.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };

                let ev_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
                match ev_type {
                    "thread.started" => {
                        if let Some(tid) = val.get("thread_id").and_then(|v| v.as_str()) {
                            let stored = format!("codex:{tid}");
                            latest_thread_id = Some(stored.clone());
                            let _ = storage.set_episode_session(&episode_key, &stored, now_millis());
                        }
                    }
                    "item.started" | "item.updated" | "item.completed" => {
                        let Some(item) = val.get("item") else {
                            continue;
                        };
                        let item_id = item
                            .get("id")
                            .and_then(|v| v.as_str())
                            .unwrap_or("item")
                            .to_string();
                        let item_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                        let step_idx = *item_step_idx.entry(item_id.clone()).or_insert_with(|| {
                            let idx = step_counter;
                            step_counter += 1;
                            idx
                        });

                        match item_type {
                            "agent_message" => {
                                if let Some(text) = item.get("text").and_then(|v| v.as_str()) {
                                    let prev = seen_item_text.get(&item_id).cloned().unwrap_or_default();
                                    let delta = if text.starts_with(&prev) {
                                        &text[prev.len()..]
                                    } else {
                                        text
                                    };
                                    if !delta.is_empty() {
                                        streamed_any = true;
                                        final_text.push_str(delta);
                                        emit_chunk(
                                            &app,
                                            &events_tx,
                                            AiChunkEvent {
                                                message_id: message_id.clone(),
                                                step_index: step_idx,
                                                delta: delta.to_string(),
                                                conversation_id: latest_thread_id.clone(),
                                                model: active_model.clone(),
                                            },
                                        );
                                    }
                                    seen_item_text.insert(item_id, text.to_string());
                                }
                            }
                            "reasoning" => {
                                let text = item.get("text").and_then(|v| v.as_str()).unwrap_or("");
                                let state = if ev_type == "item.completed" { "done" } else { "active" };
                                emit_tool(
                                    &app,
                                    &events_tx,
                                    AiToolEvent {
                                        message_id: message_id.clone(),
                                        step_index: step_idx,
                                        step_kind: "checkpoint".to_string(),
                                        state: state.to_string(),
                                        tool_name: "reasoning".to_string(),
                                        summary: if state == "done" {
                                            "已完成语境推理".to_string()
                                        } else {
                                            "正在思考语境细节…".to_string()
                                        },
                                        detail: (!text.is_empty())
                                            .then(|| truncate_chars(text, 240)),
                                        duration_sec: None,
                                    },
                                );
                            }
                            "command_execution" | "web_search" | "mcp_tool_call" | "file_change" => {
                                let state = if ev_type == "item.completed" {
                                    if item.get("exit_code").and_then(|v| v.as_i64()).unwrap_or(0) != 0 {
                                        "error"
                                    } else {
                                        "done"
                                    }
                                } else {
                                    "active"
                                };
                                let detail = item
                                    .get("command")
                                    .or_else(|| item.get("query"))
                                    .or_else(|| item.get("name"))
                                    .and_then(|v| v.as_str())
                                    .map(|s| truncate_chars(s, 180));
                                let summary = match item_type {
                                    "web_search" => "联网检索资料".to_string(),
                                    "command_execution" => "执行只读检查".to_string(),
                                    _ => format!("Codex 工具 · {item_type}"),
                                };
                                emit_tool(
                                    &app,
                                    &events_tx,
                                    AiToolEvent {
                                        message_id: message_id.clone(),
                                        step_index: step_idx,
                                        step_kind: "tool".to_string(),
                                        state: state.to_string(),
                                        tool_name: item_type.to_string(),
                                        summary,
                                        detail,
                                        duration_sec: None,
                                    },
                                );
                            }
                            _ => {}
                        }
                    }
                    "turn.completed" => {
                        if let Some(usage) = val.get("usage") {
                            if let Some(ot) = usage.get("output_tokens").and_then(|v| v.as_u64()) {
                                output_tokens = ot;
                            }
                            if let Some(rt) = usage
                                .get("reasoning_output_tokens")
                                .or_else(|| usage.get("reasoning_tokens"))
                                .or_else(|| {
                                    usage
                                        .get("output_tokens_details")
                                        .and_then(|d| d.get("reasoning_tokens"))
                                })
                                .and_then(|v| v.as_u64())
                            {
                                thinking_tokens = rt;
                            }
                        }
                    }
                    "turn.failed" | "error" => {
                        let msg = val
                            .get("error")
                            .and_then(|e| e.get("message").or(Some(e)))
                            .and_then(|v| v.as_str())
                            .or_else(|| val.get("message").and_then(|v| v.as_str()))
                            .unwrap_or("Codex 执行返回错误");
                        err_msg_from_stream = Some(msg.to_string());
                    }
                    _ => {}
                }
            }

            let exit_ok = wait_child_exit(&active_child).await;

            if let Some(err) = err_msg_from_stream {
                crate::diag_log::error("ai", &format!("codex error ({episode_key}): {err}"));
                emit_error(&app, &events_tx, message_id, err);
            } else if !exit_ok && !streamed_any {
                let err_msg = read_stderr_or_default(
                    stderr,
                    "Codex CLI 执行失败，请确认已在 ChatGPT / Codex 中完成登录",
                )
                .await;
                crate::diag_log::error("ai", &format!("codex failed ({episode_key}): {err_msg}"));
                emit_error(&app, &events_tx, message_id, err_msg);
            } else {
                let turn_duration_sec = round_tenths(turn_started.elapsed().as_secs_f64());
                crate::diag_log::info(
                    "ai",
                    &format!("done provider=codex episode={} dur={:.1}s", episode_key, turn_duration_sec),
                );
                emit_done(
                    &app,
                    &events_tx,
                    AiDoneEvent {
                        message_id,
                        conversation_id: latest_thread_id,
                        full_text: if streamed_any { None } else { Some(final_text) },
                        model: active_model,
                        duration_sec: Some(turn_duration_sec),
                        thinking_tokens: (thinking_tokens > 0).then_some(thinking_tokens),
                        output_tokens: (output_tokens > 0).then_some(output_tokens),
                    },
                );
            }
        });

        Ok(())
    }

    // ==================== 3. Claude Code CLI (`claude`) ====================

    async fn ask_claude(
        &self,
        app: Option<AppHandle>,
        storage: Arc<Storage>,
        req: AiAskRequest,
    ) -> Result<(), String> {
        let claude_path = Self::resolve_claude_path()
            .ok_or_else(|| "未找到 Claude Code CLI，请先安装 claude CLI 并完成登录".to_string())?;

        self.abort().await?;

        let existing_sid = storage
            .get_episode_session(&req.episode_key)?
            .and_then(|s| s.strip_prefix("claude:").map(|id| id.to_string()));

        let data_dir = storage.data_dir();
        let frames_dir = storage.frames_dir();
        let _ = std::fs::create_dir_all(&data_dir);

        let mut cmd = build_cli_command(&claude_path);
        cmd.current_dir(&data_dir)
            .arg("-p")
            .arg("--output-format")
            .arg("stream-json")
            .arg("--verbose")
            .arg("--include-partial-messages")
            .arg("--allowedTools")
            .arg("Read,WebSearch,WebFetch")
            .arg("--add-dir")
            .arg(&frames_dir);

        let requested_model = req
            .model
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty() && *m != "default")
            .map(|s| s.to_string());
        if let Some(ref m) = requested_model {
            cmd.arg("--model").arg(m);
        }

        if let Some(ref sid) = existing_sid {
            cmd.arg("--resume").arg(sid);
        }

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        crate::diag_log::info(
            "ai",
            &format!(
                "start provider=claude episode={} model={} resume={} frame={}",
                req.episode_key,
                requested_model.as_deref().unwrap_or("default"),
                existing_sid.is_some(),
                req.frame_path.is_some()
            ),
        );

        let turn_started = std::time::Instant::now();
        let mut child = cmd.spawn().map_err(|e| {
            crate::diag_log::error("ai", &format!("failed to spawn claude CLI: {e}"));
            format!("启动 Claude Code CLI 失败：{e}")
        })?;

        if let Some(mut stdin) = child.stdin.take() {
            let prompt_bytes = req.prompt.as_bytes().to_vec();
            tokio::spawn(async move {
                let _ = stdin.write_all(&prompt_bytes).await;
                let _ = stdin.shutdown().await;
            });
        }

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "failed to capture claude stdout".to_string())?;
        let stderr = child.stderr.take();

        {
            let mut guard = self.active_child.lock().await;
            *guard = Some(child);
        }

        let active_child = self.active_child.clone();
        let events_tx = self.events_tx.clone();
        let message_id = req.message_id.clone();
        let episode_key = req.episode_key.clone();
        let mut active_model = requested_model.or_else(|| Some("Claude Code".to_string()));

        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout).lines();
            let mut latest_sid: Option<String> = existing_sid.map(|s| format!("claude:{s}"));
            let mut streamed_any = false;
            let mut final_response: Option<String> = None;
            let mut result_error: Option<String> = None;
            let mut output_tokens: u64 = 0;
            let mut step_counter: u64 = 1;

            while let Ok(Some(line)) = reader.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };

                if let Some(sid) = val.get("session_id").and_then(|v| v.as_str()) {
                    if !sid.is_empty() {
                        let stored = format!("claude:{sid}");
                        if latest_sid.as_deref() != Some(stored.as_str()) {
                            latest_sid = Some(stored.clone());
                            let _ = storage.set_episode_session(&episode_key, &stored, now_millis());
                        }
                    }
                }

                let ev_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
                match ev_type {
                    "system" => {
                        if let Some(m) = val.get("model").and_then(|v| v.as_str()) {
                            active_model = Some(m.to_string());
                        }
                    }
                    "stream_event" => {
                        if let Some(inner) = val.get("event") {
                            let inner_type = inner.get("type").and_then(|v| v.as_str()).unwrap_or("");
                            if inner_type == "content_block_delta" {
                                if let Some(delta) = inner.get("delta") {
                                    if delta.get("type").and_then(|v| v.as_str()) == Some("text_delta") {
                                        if let Some(txt) = delta.get("text").and_then(|v| v.as_str()) {
                                            if !txt.is_empty() {
                                                streamed_any = true;
                                                emit_chunk(
                                                    &app,
                                                    &events_tx,
                                                    AiChunkEvent {
                                                        message_id: message_id.clone(),
                                                        step_index: 1,
                                                        delta: txt.to_string(),
                                                        conversation_id: latest_sid.clone(),
                                                        model: active_model.clone(),
                                                    },
                                                );
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    "assistant" => {
                        if let Some(blocks) = val
                            .get("message")
                            .and_then(|m| m.get("content"))
                            .and_then(|c| c.as_array())
                        {
                            for block in blocks {
                                let btype = block.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                if btype == "tool_use" {
                                    let name = block
                                        .get("name")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("tool");
                                    step_counter += 1;
                                    emit_tool(
                                        &app,
                                        &events_tx,
                                        AiToolEvent {
                                            message_id: message_id.clone(),
                                            step_index: step_counter,
                                            step_kind: "tool".to_string(),
                                            state: "done".to_string(),
                                            tool_name: name.to_string(),
                                            summary: if name.eq_ignore_ascii_case("Read") {
                                                "查看本地画面截图".to_string()
                                            } else {
                                                format!("Claude 工具 · {name}")
                                            },
                                            detail: None,
                                            duration_sec: None,
                                        },
                                    );
                                } else if btype == "text" && !streamed_any {
                                    if let Some(txt) = block.get("text").and_then(|v| v.as_str()) {
                                        if !txt.is_empty() {
                                            final_response = Some(txt.to_string());
                                        }
                                    }
                                }
                            }
                        }
                    }
                    "result" => {
                        let is_err = val.get("is_error").and_then(|v| v.as_bool()).unwrap_or(false);
                        if let Some(res_text) = val.get("result").and_then(|v| v.as_str()) {
                            if is_err {
                                result_error = Some(res_text.to_string());
                            } else if !res_text.is_empty() {
                                final_response = Some(res_text.to_string());
                            }
                        }
                        if let Some(ot) = val
                            .get("usage")
                            .and_then(|u| u.get("output_tokens"))
                            .and_then(|v| v.as_u64())
                        {
                            output_tokens = ot;
                        }
                    }
                    _ => {}
                }
            }

            let exit_ok = wait_child_exit(&active_child).await;

            if let Some(err) = result_error {
                crate::diag_log::error("ai", &format!("claude error ({episode_key}): {err}"));
                emit_error(&app, &events_tx, message_id, err);
            } else if !exit_ok && final_response.is_none() && !streamed_any {
                let err_msg = read_stderr_or_default(
                    stderr,
                    "Claude Code CLI 执行失败，请确认已在终端运行 claude 完成登录",
                )
                .await;
                crate::diag_log::error("ai", &format!("claude failed ({episode_key}): {err_msg}"));
                emit_error(&app, &events_tx, message_id, err_msg);
            } else {
                let turn_duration_sec = round_tenths(turn_started.elapsed().as_secs_f64());
                crate::diag_log::info(
                    "ai",
                    &format!("done provider=claude episode={} dur={:.1}s", episode_key, turn_duration_sec),
                );
                emit_done(
                    &app,
                    &events_tx,
                    AiDoneEvent {
                        message_id,
                        conversation_id: latest_sid,
                        full_text: if streamed_any { None } else { final_response },
                        model: active_model,
                        duration_sec: Some(turn_duration_sec),
                        thinking_tokens: None,
                        output_tokens: (output_tokens > 0).then_some(output_tokens),
                    },
                );
            }
        });

        Ok(())
    }

    // ==================== 4. OpenAI-Compatible HTTP SSE API ====================

    async fn ask_openai_compat(
        &self,
        app: Option<AppHandle>,
        storage: Arc<Storage>,
        cfg: AiPrefsConfig,
        req: AiAskRequest,
    ) -> Result<(), String> {
        if !cfg.is_api_ready() {
            return Err("通用 API 配置不完整，请先填写 Base URL、模型名与 API Key".to_string());
        }

        self.abort().await?;

        let model_id = req
            .model
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty() && *m != "default")
            .unwrap_or(&cfg.api_model)
            .to_string();

        // Build clean multi-turn memory directly from SQLite chat_messages (last 8 turns)
        let history = storage
            .list_chat_messages(&req.episode_key)
            .unwrap_or_default();
        let mut base_messages: Vec<Value> = vec![json!({
            "role": "system",
            "content": "你是 SubLens 影视语言学习伴读助手，擅长结合剧集上下文与画面精准解释日语/英语台词的语气、语法、俚语和文化背景。请用简洁、自然、有温度的中文作答（遇到日语可附假名读音）。"
        })];

        let recent_start = history.len().saturating_sub(8);
        for m in &history[recent_start..] {
            if m.id == req.message_id || m.content.trim().is_empty() {
                continue;
            }
            let role = if m.role == "user" { "user" } else { "assistant" };
            base_messages.push(json!({
                "role": role,
                "content": truncate_chars(&m.content, 2400),
            }));
        }

        // Optional base64 multimodal video frame attachment (< 4 MB)
        let frame_data_url: Option<String> = req.frame_path.as_deref().and_then(|fp| {
            let bytes = std::fs::read(fp).ok()?;
            if bytes.is_empty() || bytes.len() > 4 * 1024 * 1024 {
                return None;
            }
            let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            let mime = if fp.to_ascii_lowercase().ends_with(".png") {
                "image/png"
            } else {
                "image/jpeg"
            };
            Some(format!("data:{mime};base64,{b64}"))
        });

        let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
        {
            let mut guard = self.active_cancel.lock().await;
            *guard = Some(cancel_tx);
        }

        let client = self.http_client.clone();
        let events_tx = self.events_tx.clone();
        let active_cancel = self.active_cancel.clone();
        let message_id = req.message_id.clone();
        let episode_key = req.episode_key.clone();
        let prompt = req.prompt.clone();

        crate::diag_log::info(
            "ai",
            &format!(
                "start provider=openai-compat episode={} model={} frame={}",
                episode_key,
                model_id,
                frame_data_url.is_some()
            ),
        );

        let turn_started = std::time::Instant::now();

        tokio::spawn(async move {
            let endpoint = format!("{}/chat/completions", normalize_openai_base_url(&cfg.api_base_url));

            let build_body = |with_image: bool| -> Value {
                let mut msgs = base_messages.clone();
                if with_image {
                    if let Some(ref data_url) = frame_data_url {
                        msgs.push(json!({
                            "role": "user",
                            "content": [
                                { "type": "text", "text": prompt },
                                { "type": "image_url", "image_url": { "url": data_url } }
                            ]
                        }));
                    } else {
                        msgs.push(json!({ "role": "user", "content": prompt }));
                    }
                } else {
                    msgs.push(json!({ "role": "user", "content": prompt }));
                }
                json!({
                    "model": model_id,
                    "messages": msgs,
                    "stream": true
                })
            };

            let send_once = |with_image: bool| {
                let mut r = client.post(&endpoint).json(&build_body(with_image));
                if !cfg.api_key.is_empty() {
                    r = r.bearer_auth(&cfg.api_key);
                }
                r.send()
            };

            let had_image = frame_data_url.is_some();
            let first_resp = tokio::select! {
                _ = &mut cancel_rx => {
                    let _ = active_cancel.lock().await.take();
                    return;
                }
                res = send_once(had_image) => res,
            };

            let mut resp = match first_resp {
                Ok(r) => r,
                Err(e) => {
                    let _ = active_cancel.lock().await.take();
                    crate::diag_log::error("ai", &format!("openai-compat network error: {e}"));
                    emit_error(&app, &events_tx, message_id, format!("API 请求失败：{e}"));
                    return;
                }
            };

            // Graceful fallback: if a text-only model (e.g. deepseek-chat) rejects image_url with 400/415/422,
            // automatically retry once in pure-text mode instead of failing!
            if had_image
                && matches!(resp.status().as_u16(), 400 | 415 | 422)
            {
                emit_tool(
                    &app,
                    &events_tx,
                    AiToolEvent {
                        message_id: message_id.clone(),
                        step_index: 0,
                        step_kind: "checkpoint".to_string(),
                        state: "done".to_string(),
                        tool_name: "vision_fallback".to_string(),
                        summary: "当前模型不支持看图，已自动切换纯文本模式回答".to_string(),
                        detail: None,
                        duration_sec: None,
                    },
                );
                match send_once(false).await {
                    Ok(r2) => resp = r2,
                    Err(e) => {
                        let _ = active_cancel.lock().await.take();
                        emit_error(&app, &events_tx, message_id, format!("API 重试失败：{e}"));
                        return;
                    }
                }
            }

            if !resp.status().is_success() {
                let code = resp.status().as_u16();
                let err_body = resp.text().await.unwrap_or_default();
                let _ = active_cancel.lock().await.take();
                let err_msg = format!("API 返回错误 (HTTP {code})：{}", truncate_chars(&err_body, 220));
                crate::diag_log::error("ai", &err_msg);
                emit_error(&app, &events_tx, message_id, err_msg);
                return;
            }

            // Buffer raw bytes up to 0x0A (`\n`) before UTF-8 decoding so 3-byte CJK characters
            // split across arbitrary TCP chunk boundaries never turn into U+FFFD replacement chars!
            let mut raw_buf: Vec<u8> = Vec::new();
            let mut streamed_any = false;
            let mut reasoning_started = false;
            let mut reasoning_finished = false;
            let mut reasoning_buf = String::new();
            let mut output_tokens: u64 = 0;

            loop {
                let next_chunk = tokio::select! {
                    _ = &mut cancel_rx => {
                        let _ = active_cancel.lock().await.take();
                        return;
                    }
                    c = resp.chunk() => c,
                };

                let bytes = match next_chunk {
                    Ok(Some(b)) => b,
                    Ok(None) => break,
                    Err(e) => {
                        let _ = active_cancel.lock().await.take();
                        emit_error(&app, &events_tx, message_id, format!("流式读取中断：{e}"));
                        return;
                    }
                };

                raw_buf.extend_from_slice(&bytes);
                while let Some(nl_pos) = raw_buf.iter().position(|&b| b == b'\n') {
                    let line_bytes: Vec<u8> = raw_buf.drain(..=nl_pos).collect();
                    let line = String::from_utf8_lossy(&line_bytes).trim().to_string();

                    let Some(payload) = line.strip_prefix("data:") else {
                        continue;
                    };
                    let data = payload.trim();
                    if data.is_empty() || data == "[DONE]" {
                        continue;
                    }
                    let Ok(val) = serde_json::from_str::<Value>(data) else {
                        continue;
                    };

                    if let Some(ot) = val
                        .get("usage")
                        .and_then(|u| u.get("completion_tokens"))
                        .and_then(|v| v.as_u64())
                    {
                        output_tokens = ot;
                    }

                    if let Some(delta) = val
                        .get("choices")
                        .and_then(|c| c.get(0))
                        .and_then(|c0| c0.get("delta"))
                    {
                        if let Some(rc) = delta
                            .get("reasoning_content")
                            .or_else(|| delta.get("reasoning"))
                            .and_then(|v| v.as_str())
                        {
                            if !rc.is_empty() {
                                reasoning_buf.push_str(rc);
                                if !reasoning_started {
                                    reasoning_started = true;
                                    emit_tool(
                                        &app,
                                        &events_tx,
                                        AiToolEvent {
                                            message_id: message_id.clone(),
                                            step_index: 1,
                                            step_kind: "checkpoint".to_string(),
                                            state: "active".to_string(),
                                            tool_name: "reasoning".to_string(),
                                            summary: "模型正在深度思考…".to_string(),
                                            detail: None,
                                            duration_sec: None,
                                        },
                                    );
                                }
                            }
                        }

                        if let Some(content) = delta.get("content").and_then(|v| v.as_str()) {
                            if !content.is_empty() {
                                if reasoning_started && !reasoning_finished {
                                    reasoning_finished = true;
                                    emit_tool(
                                        &app,
                                        &events_tx,
                                        AiToolEvent {
                                            message_id: message_id.clone(),
                                            step_index: 1,
                                            step_kind: "checkpoint".to_string(),
                                            state: "done".to_string(),
                                            tool_name: "reasoning".to_string(),
                                            summary: "已完成深度思考".to_string(),
                                            detail: Some(truncate_chars(&reasoning_buf, 280)),
                                            duration_sec: Some(round_tenths(
                                                turn_started.elapsed().as_secs_f64(),
                                            )),
                                        },
                                    );
                                }
                                streamed_any = true;
                                emit_chunk(
                                    &app,
                                    &events_tx,
                                    AiChunkEvent {
                                        message_id: message_id.clone(),
                                        step_index: 2,
                                        delta: content.to_string(),
                                        conversation_id: None,
                                        model: Some(model_id.clone()),
                                    },
                                );
                            }
                        }
                    }
                }
            }

            let _ = active_cancel.lock().await.take();
            if reasoning_started && !reasoning_finished {
                emit_tool(
                    &app,
                    &events_tx,
                    AiToolEvent {
                        message_id: message_id.clone(),
                        step_index: 1,
                        step_kind: "checkpoint".to_string(),
                        state: "done".to_string(),
                        tool_name: "reasoning".to_string(),
                        summary: "已完成深度思考".to_string(),
                        detail: Some(truncate_chars(&reasoning_buf, 280)),
                        duration_sec: None,
                    },
                );
            }

            let turn_duration_sec = round_tenths(turn_started.elapsed().as_secs_f64());
            crate::diag_log::info(
                "ai",
                &format!(
                    "done provider=openai-compat episode={} model={} dur={:.1}s",
                    episode_key, model_id, turn_duration_sec
                ),
            );
            emit_done(
                &app,
                &events_tx,
                AiDoneEvent {
                    message_id,
                    conversation_id: None,
                    full_text: if streamed_any { None } else { Some(String::new()) },
                    model: Some(model_id),
                    duration_sec: Some(turn_duration_sec),
                    thinking_tokens: None,
                    output_tokens: (output_tokens > 0).then_some(output_tokens),
                },
            );
        });

        Ok(())
    }
}

fn emit_chunk(app: &Option<AppHandle>, tx: &broadcast::Sender<AiStreamEvent>, ev: AiChunkEvent) {
    if let Some(ref a) = app {
        let _ = a.emit("ai:chunk", ev.clone());
    }
    let _ = tx.send(AiStreamEvent::Chunk(ev));
}

fn emit_tool(app: &Option<AppHandle>, tx: &broadcast::Sender<AiStreamEvent>, ev: AiToolEvent) {
    if let Some(ref a) = app {
        let _ = a.emit("ai:tool", ev.clone());
    }
    let _ = tx.send(AiStreamEvent::Tool(ev));
}

fn emit_done(app: &Option<AppHandle>, tx: &broadcast::Sender<AiStreamEvent>, ev: AiDoneEvent) {
    if let Some(ref a) = app {
        let _ = a.emit("ai:done", ev.clone());
    }
    let _ = tx.send(AiStreamEvent::Done(ev));
}

fn emit_error(
    app: &Option<AppHandle>,
    tx: &broadcast::Sender<AiStreamEvent>,
    message_id: String,
    error: String,
) {
    let ev = AiErrorEvent { message_id, error };
    if let Some(ref a) = app {
        let _ = a.emit("ai:error", ev.clone());
    }
    let _ = tx.send(AiStreamEvent::Error(ev));
}

async fn wait_child_exit(active_child: &Arc<Mutex<Option<Child>>>) -> bool {
    let mut guard = active_child.lock().await;
    if let Some(mut child) = guard.take() {
        child.wait().await.map(|s| s.success()).unwrap_or(false)
    } else {
        false
    }
}

async fn read_stderr_or_default(
    stderr: Option<tokio::process::ChildStderr>,
    fallback: &str,
) -> String {
    let mut err_msg = String::new();
    if let Some(err_stream) = stderr {
        let mut err_reader = BufReader::new(err_stream).lines();
        while let Ok(Some(l)) = err_reader.next_line().await {
            if !err_msg.is_empty() {
                err_msg.push('\n');
            }
            err_msg.push_str(&l);
        }
    }
    let trimmed = err_msg.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        truncate_chars(trimmed, 420)
    }
}

fn round_tenths(sec: f64) -> f64 {
    (sec * 10.0).round() / 10.0
}

fn normalize_step_state(state_str: &str, su: &Value) -> String {
    let upper = state_str.trim().to_uppercase();
    if upper == "DONE" || upper == "COMPLETED" || upper == "SUCCESS" {
        return "done".to_string();
    }
    if upper == "ERROR"
        || upper == "FAILED"
        || upper == "CANCELED"
        || upper == "CANCELLED"
        || upper == "TIMEOUT"
        || upper == "REJECTED"
        || extract_step_error(su).is_some()
    {
        return "error".to_string();
    }
    "active".to_string()
}

fn extract_step_error(su: &Value) -> Option<String> {
    let direct = su
        .get("error")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(e) = direct {
        return Some(e.to_string());
    }
    su.get("tool_info")
        .and_then(|ti| ti.get("error"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let trimmed = s.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let prefix: String = trimmed.chars().take(max_chars).collect();
    format!("{prefix}…")
}

fn format_tool_info(
    tool_name: &str,
    tool_info: Option<&Value>,
    step_error: Option<String>,
) -> (String, Option<String>) {
    let params = tool_info.and_then(|ti| ti.get("parameters"));

    let (summary, param_detail) = match tool_name {
        "search_web" => {
            let q = params
                .and_then(|p| p.get("query"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if q.is_empty() {
                ("联网搜索资料".to_string(), None)
            } else {
                (format!("联网搜索「{}」", truncate_chars(q, 38)), Some(q.to_string()))
            }
        }
        "view_file" | "read_file" => {
            let p = params
                .and_then(|p| p.get("AbsolutePath").or_else(|| p.get("Path")))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let file_name = p
                .replace('\\', "/")
                .rsplit('/')
                .next()
                .unwrap_or("")
                .to_string();
            let low = p.to_lowercase();
            if low.ends_with(".png")
                || low.ends_with(".jpg")
                || low.ends_with(".jpeg")
                || low.ends_with(".webp")
            {
                (
                    "查看当前视频帧截图".to_string(),
                    if p.is_empty() { None } else { Some(p.to_string()) },
                )
            } else if !file_name.is_empty() {
                (format!("读取文件 {file_name}"), Some(p.to_string()))
            } else {
                ("读取本地文件".to_string(), None)
            }
        }
        "run_command" => {
            let tool_sum = params
                .and_then(|p| p.get("toolSummary"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let cmd = params
                .and_then(|p| p.get("CommandLine"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let label = if !tool_sum.is_empty() {
                format!("执行命令 · {}", truncate_chars(tool_sum, 36))
            } else if !cmd.is_empty() {
                format!("执行命令 · {}", truncate_chars(cmd, 36))
            } else {
                "执行本地命令".to_string()
            };
            (
                label,
                if cmd.is_empty() {
                    None
                } else {
                    Some(truncate_chars(cmd, 240))
                },
            )
        }
        "invoke_subagent" => {
            let role = params
                .and_then(|p| p.get("Role").or_else(|| p.get("TypeName")))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let prompt = params
                .and_then(|p| p.get("Prompt"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let label = if role.is_empty() {
                "调用子代理".to_string()
            } else {
                format!("调用子代理 · {role}")
            };
            (
                label,
                if prompt.is_empty() {
                    None
                } else {
                    Some(truncate_chars(prompt, 220))
                },
            )
        }
        "read_url_content" => {
            let url = params
                .and_then(|p| p.get("Url").or_else(|| p.get("url")))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            (
                if url.is_empty() {
                    "读取网页内容".to_string()
                } else {
                    format!("读取网页 {}", truncate_chars(url, 36))
                },
                if url.is_empty() { None } else { Some(url.to_string()) },
            )
        }
        other => {
            let compact = params
                .filter(|p| !p.is_null())
                .and_then(|p| serde_json::to_string(p).ok())
                .map(|s| truncate_chars(&s, 200));
            (format!("调用工具 {other}"), compact)
        }
    };

    let detail = match (step_error, param_detail) {
        (Some(err), Some(pd)) => Some(format!("错误：{err}\n参数：{pd}")),
        (Some(err), None) => Some(format!("错误：{err}")),
        (None, Some(pd)) => Some(pd),
        (None, None) => None,
    };

    (summary, detail)
}

fn now_millis() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn active_tool_event_omits_null_optionals() {
        let ev = AiToolEvent {
            message_id: "a-1".to_string(),
            step_index: 2,
            step_kind: "tool".to_string(),
            state: "active".to_string(),
            tool_name: "read_file".to_string(),
            summary: "查看当前视频帧截图".to_string(),
            detail: None,
            duration_sec: None,
        };
        let json = serde_json::to_string(&ev).expect("serialize AiToolEvent");
        assert!(!json.contains("durationSec"), "None durationSec must not serialize as null");
        assert!(!json.contains("detail"), "None detail must not serialize as null");
    }

    #[test]
    fn normalize_step_state_handles_error_and_done() {
        let empty = serde_json::json!({});
        assert_eq!(normalize_step_state("DONE", &empty), "done");
        assert_eq!(normalize_step_state("ERROR", &empty), "error");
        assert_eq!(normalize_step_state("FAILED", &empty), "error");
        assert_eq!(normalize_step_state("RUNNING", &empty), "active");
        let with_err = serde_json::json!({ "error": "file not found" });
        assert_eq!(normalize_step_state("RUNNING", &with_err), "error");
    }

    #[test]
    fn local_api_url_detection_allows_keyless_ollama() {
        assert!(is_local_api_url("http://localhost:11434/v1"));
        assert!(is_local_api_url("http://127.0.0.1:1234/v1"));
        assert!(is_local_api_url("http://192.168.1.20:11434/v1"));
        assert!(!is_local_api_url("https://api.deepseek.com/v1"));
        assert!(!is_local_api_url("https://openrouter.ai/api/v1"));
    }

    #[test]
    fn normalize_openai_base_url_strips_endpoint_suffixes() {
        assert_eq!(
            normalize_openai_base_url("https://api.deepseek.com/v1/chat/completions"),
            "https://api.deepseek.com/v1"
        );
        assert_eq!(
            normalize_openai_base_url("https://api.deepseek.com/v1/"),
            "https://api.deepseek.com/v1"
        );
        assert_eq!(
            normalize_openai_base_url("http://localhost:11434/v1/models"),
            "http://localhost:11434/v1"
        );
    }

    #[tokio::test]
    async fn openai_compat_end_to_end_sse_reasoning_vision_fallback_and_test_conn() {
        use axum::{
            extract::State as AxState,
            http::{HeaderMap, StatusCode},
            response::{IntoResponse, Response},
            routing::{get, post},
            Json, Router,
        };
        use std::sync::atomic::{AtomicUsize, Ordering};

        let vision_rejects = Arc::new(AtomicUsize::new(0));
        let vr_clone = vision_rejects.clone();

        let app = Router::new()
            .route(
                "/v1/models",
                get(|headers: HeaderMap| async move {
                    let auth = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if auth == "Bearer bad-key" {
                        return (StatusCode::UNAUTHORIZED, "invalid key").into_response();
                    }
                    Json(json!({
                        "data": [
                            { "id": "deepseek-chat" },
                            { "id": "deepseek-reasoner" }
                        ]
                    }))
                    .into_response()
                }),
            )
            .route(
                "/v1/chat/completions",
                post(move |AxState(counter): AxState<Arc<AtomicUsize>>, Json(body): Json<Value>| async move {
                    // Reject multimodal image_url on purpose to exercise automatic text fallback
                    let has_image = body
                        .get("messages")
                        .and_then(|m| m.as_array())
                        .map(|arr| {
                            arr.iter().any(|msg| {
                                msg.get("content")
                                    .and_then(|c| c.as_array())
                                    .map(|parts| {
                                        parts.iter().any(|p| {
                                            p.get("type").and_then(|t| t.as_str())
                                                == Some("image_url")
                                        })
                                    })
                                    .unwrap_or(false)
                            })
                        })
                        .unwrap_or(false);
                    if has_image {
                        counter.fetch_add(1, Ordering::SeqCst);
                        return (
                            StatusCode::BAD_REQUEST,
                            "This model does not support image_url inputs",
                        )
                            .into_response();
                    }
                    let sse = concat!(
                        "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"分析语气\"}}]}\n\n",
                        "data: {\"choices\":[{\"delta\":{\"content\":\"这是\"}}]}\n\n",
                        "data: {\"choices\":[{\"delta\":{\"content\":\"测试回复\"}}]}\n\n",
                        "data: {\"choices\":[],\"usage\":{\"completion_tokens\":12}}\n\n",
                        "data: [DONE]\n\n"
                    );
                    Response::builder()
                        .status(StatusCode::OK)
                        .header("content-type", "text/event-stream")
                        .body(axum::body::Body::from(sse))
                        .unwrap()
                }),
            )
            .with_state(vr_clone);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind loopback");
        let addr = listener.local_addr().unwrap();
        let server_task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let tmp_dir = std::env::temp_dir().join(format!(
            "sublens-ai-test-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let prefs = Arc::new(PrefsStore::open(tmp_dir.clone()));
        let storage = Arc::new(Storage::open(tmp_dir.join("db")).unwrap());
        let runner = AiRunner::new();

        // 1. Test 401 bad-key detection (also exercises `/chat/completions` URL suffix auto-cleaning!)
        prefs
            .save(&json!({
                "aiProvider": "openai-compat",
                "aiApiBaseUrl": format!("http://{addr}/v1/chat/completions"),
                "aiApiKey": "bad-key",
                "aiApiModel": "deepseek-reasoner"
            }))
            .unwrap();
        let bad = runner.test_connection(&prefs).await;
        assert!(!bad.ok);
        assert!(bad.message.contains("401"));

        // 2. Test 200 model discovery
        prefs
            .save(&json!({
                "aiProvider": "openai-compat",
                "aiApiBaseUrl": format!("http://{addr}/v1"),
                "aiApiKey": "good-key",
                "aiApiModel": "deepseek-reasoner"
            }))
            .unwrap();
        let ok_res = runner.test_connection(&prefs).await;
        assert!(ok_res.ok, "expected ok: {:?}", ok_res);
        assert!(ok_res.discovered_models.contains(&"deepseek-reasoner".to_string()));

        // 3. Test real SSE streaming with dummy JPEG frame -> verifies 400 auto-fallback + reasoning + chunks + done!
        let dummy_jpg = tmp_dir.join("frame.jpg");
        std::fs::write(&dummy_jpg, b"\xFF\xD8\xFF\xE0dummyjpeg").unwrap();

        let mut rx = runner.subscribe();
        runner
            .ask_stream(
                None,
                storage.clone(),
                prefs.clone(),
                AiAskRequest {
                    message_id: "msg-test-1".to_string(),
                    episode_key: "ep-test".to_string(),
                    prompt: "解释一下这句".to_string(),
                    frame_path: Some(dummy_jpg.to_string_lossy().into_owned()),
                    model: Some("deepseek-reasoner".to_string()),
                },
            )
            .await
            .expect("start openai-compat stream");

        let mut got_text = String::new();
        let mut saw_fallback = false;
        let mut saw_reasoning_done = false;
        let mut saw_done = false;

        let collect = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while let Ok(ev) = rx.recv().await {
                match ev {
                    AiStreamEvent::Chunk(c) => got_text.push_str(&c.delta),
                    AiStreamEvent::Tool(t) => {
                        if t.tool_name == "vision_fallback" {
                            saw_fallback = true;
                        }
                        if t.tool_name == "reasoning" && t.state == "done" {
                            saw_reasoning_done = true;
                        }
                    }
                    AiStreamEvent::Done(_) => {
                        saw_done = true;
                        break;
                    }
                    AiStreamEvent::Error(e) => panic!("unexpected stream error: {}", e.error),
                }
            }
        })
        .await;

        server_task.abort();
        let _ = std::fs::remove_dir_all(&tmp_dir);

        assert!(collect.is_ok(), "timed out waiting for SSE stream");
        assert_eq!(vision_rejects.load(Ordering::SeqCst), 1);
        assert!(saw_fallback, "expected automatic vision fallback checkpoint");
        assert!(saw_reasoning_done, "expected reasoning completion checkpoint");
        assert_eq!(got_text, "这是测试回复");
        assert!(saw_done, "expected AiDoneEvent");
    }
}
