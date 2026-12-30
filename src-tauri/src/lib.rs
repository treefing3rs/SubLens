mod ai_runner;
mod diag_log;
mod dict;
mod fs_ops;
mod hls_stream;
mod ja_ruby;
mod lan_server;
mod media_hash;
mod mkv_subs;
mod overlay;
mod player;
mod power_ops;
mod prefs;
mod storage;
mod sub_sync;

use ai_runner::{AgyModelInfo, AgyStatus, AiAskRequest, AiRunner, AiTestResult};
use dict::{DictEngine, DictEntry};
use hls_stream::HlsStreamManager;
use ja_ruby::{DirEntryItem, RawToken, SubtitleCandidate};
use lan_server::{LanServer, LanServerInfo};
use mkv_subs::{EmbeddedSubTrack, ExtractedSubtitle};
use overlay::OverlayManager;
use player::PlayerManager;
use power_ops::{PowerManager, PowerStatus};
use prefs::PrefsStore;
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use storage::{HistoryEntry, SavedNote, Storage, StoredChatMessage};
use tauri::{AppHandle, Manager, State, WebviewWindow, WindowEvent};

struct AppState {
    player: Arc<PlayerManager>,
    overlay: Arc<OverlayManager>,
    storage: Arc<Storage>,
    prefs: Arc<PrefsStore>,
    ai: Arc<AiRunner>,
    dict: Arc<DictEngine>,
    power: Arc<PowerManager>,
    hls: Arc<HlsStreamManager>,
    lan: Arc<LanServer>,
}

#[tauri::command]
async fn player_open(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    file_path: String,
    start_pos_sec: Option<f64>,
    show_native_subs: bool,
) -> Result<Option<f64>, String> {
    diag_log::info("player", &format!("open_file path={file_path}"));
    let resume_pos = if start_pos_sec.is_some() {
        start_pos_sec
    } else {
        state.storage.get_progress(&file_path)?
    };
    state
        .player
        .open_file(&app, &window, &file_path, resume_pos, show_native_subs)
        .await?;
    Ok(resume_pos)
}

#[tauri::command]
async fn player_cmd(state: State<'_, AppState>, command: Value) -> Result<(), String> {
    state.player.send_command(command).await
}

#[tauri::command]
async fn player_set_bounds(
    app: AppHandle,
    state: State<'_, AppState>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    visible: bool,
    clip_top: Option<i32>,
    clip_bottom: Option<i32>,
) -> Result<(), String> {
    state
        .player
        .set_bounds(
            &app,
            x,
            y,
            width,
            height,
            visible,
            clip_top.unwrap_or(0),
            clip_bottom.unwrap_or(0),
        )
        .await
}

#[tauri::command]
async fn player_capture_frame(state: State<'_, AppState>) -> Result<String, String> {
    let frames_dir = state.storage.frames_dir();
    state.player.capture_frame(frames_dir).await
}

#[tauri::command]
fn media_scan_subtitles(video_path: String) -> Result<Vec<SubtitleCandidate>, String> {
    ja_ruby::scan_sibling_subtitles(&PathBuf::from(video_path))
}

#[tauri::command]
fn mkv_list_embedded_subs(video_path: String) -> Result<Vec<EmbeddedSubTrack>, String> {
    mkv_subs::list_embedded_text_subs(&PathBuf::from(video_path))
}

#[tauri::command]
async fn mkv_extract_embedded_sub(
    video_path: String,
    track_number: Option<u64>,
) -> Result<Option<ExtractedSubtitle>, String> {
    tokio::task::spawn_blocking(move || {
        mkv_subs::extract_embedded_text_sub(&PathBuf::from(video_path), track_number)
    })
    .await
    .map_err(|e| format!("mkv extract task failed: {e}"))?
}

#[tauri::command]
fn fs_list_dir(
    dir_path: String,
    include_hidden: Option<bool>,
) -> Result<Vec<DirEntryItem>, String> {
    ja_ruby::list_media_directory(&PathBuf::from(dir_path), include_hidden.unwrap_or(false))
}

#[tauri::command]
fn diag_log_write(level: String, scope: String, message: String) {
    let lvl = match level.to_uppercase().as_str() {
        "ERROR" => "ERROR",
        "WARN" => "WARN",
        _ => "INFO",
    };
    diag_log::write_entry(lvl, &scope, &message);
}

#[tauri::command]
fn diag_get_log_path() -> String {
    diag_log::log_file_path().to_string_lossy().into_owned()
}

#[tauri::command]
fn prefs_load(state: State<'_, AppState>) -> Result<Value, String> {
    state.prefs.load()
}

#[tauri::command]
fn prefs_save(state: State<'_, AppState>, prefs: Value) -> Result<(), String> {
    state.prefs.save_preserving_secrets(&prefs)
}

#[tauri::command]
fn lan_get_status(state: State<'_, AppState>) -> LanServerInfo {
    state.lan.status()
}

#[tauri::command]
async fn lan_start(state: State<'_, AppState>, port: Option<u16>) -> Result<LanServerInfo, String> {
    state.lan.start(port).await
}

#[tauri::command]
async fn lan_stop(state: State<'_, AppState>) -> Result<LanServerInfo, String> {
    state.lan.stop().await;
    Ok(state.lan.status())
}

#[tauri::command]
fn lan_regenerate_pin(state: State<'_, AppState>) -> LanServerInfo {
    state.lan.regenerate_pin()
}

#[tauri::command]
fn power_get_status(state: State<'_, AppState>) -> PowerStatus {
    state.power.status()
}

#[tauri::command]
fn power_cancel(state: State<'_, AppState>) -> PowerStatus {
    state.power.cancel()
}

#[tauri::command]
async fn media_resolve_path(
    state: State<'_, AppState>,
    file_path: String,
    root_dir: Option<String>,
    episode_key: Option<String>,
) -> Result<String, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || {
        storage.resolve_media_path(&file_path, root_dir.as_deref(), episode_key.as_deref())
    })
    .await
    .map_err(|e| format!("resolve media path task failed: {e}"))?
}

#[tauri::command]
fn fs_reveal_in_explorer(path: String) -> Result<(), String> {
    fs_ops::reveal_in_explorer(&PathBuf::from(path))
}

#[tauri::command]
fn fs_open_path(path: String) -> Result<(), String> {
    fs_ops::open_with_system(&PathBuf::from(path))
}

#[tauri::command]
fn fs_rename_entry(
    state: State<'_, AppState>,
    old_path: String,
    new_name: String,
) -> Result<String, String> {
    let new_buf = fs_ops::rename_entry(&PathBuf::from(&old_path), &new_name)?;
    let new_str = new_buf.to_string_lossy().into_owned();
    let _ = state.storage.update_renamed_paths(&old_path, &new_str);
    Ok(new_str)
}

#[tauri::command]
async fn fs_trash_entry(path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || fs_ops::move_to_recycle_bin(&PathBuf::from(path)))
        .await
        .map_err(|e| format!("trash task failed: {e}"))?
}

#[tauri::command]
fn fs_write_text_export(path: String, content: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "md" | "tsv" | "csv" | "txt") {
        return Err("仅允许导出 .md / .tsv / .csv / .txt 文本文件".to_string());
    }
    if let Some(parent) = target.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&target, content.as_bytes()).map_err(|e| format!("写入导出文件失败：{e}"))
}

#[tauri::command]
fn subtitle_read_file(file_path: String) -> Result<String, String> {
    ja_ruby::read_text_file_auto(&PathBuf::from(file_path))
}

#[tauri::command]
fn subtitle_tokenize_ja(lines: Vec<String>) -> Result<Vec<Vec<RawToken>>, String> {
    ja_ruby::tokenize_japanese_batch(&lines)
}

#[tauri::command]
async fn subtitle_auto_sync(
    video_path: String,
    anchor_sec: f64,
    cues: Vec<sub_sync::SyncCueSpan>,
    audio_stream_index: Option<usize>,
) -> Result<sub_sync::AutoSyncResult, String> {
    tokio::task::spawn_blocking(move || {
        sub_sync::auto_sync_subtitles(
            &PathBuf::from(video_path),
            anchor_sec,
            &cues,
            audio_stream_index,
        )
    })
    .await
    .map_err(|e| format!("subtitle auto-sync task failed: {e}"))?
}

#[tauri::command]
fn dict_lookup(
    state: State<'_, AppState>,
    word: String,
    lemma: Option<String>,
    lang: String,
) -> Result<Option<DictEntry>, String> {
    state.dict.lookup(&word, lemma.as_deref(), &lang)
}

#[tauri::command]
async fn ai_check_cli(state: State<'_, AppState>) -> Result<AgyStatus, String> {
    Ok(state.ai.check_status(&state.prefs).await)
}

#[tauri::command]
async fn ai_list_models(state: State<'_, AppState>) -> Result<Vec<AgyModelInfo>, String> {
    state.ai.list_models(&state.prefs).await
}

#[tauri::command]
async fn ai_test_connection(state: State<'_, AppState>) -> Result<AiTestResult, String> {
    Ok(state.ai.test_connection(&state.prefs).await)
}

#[tauri::command]
async fn ai_ask_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    request: AiAskRequest,
) -> Result<(), String> {
    state
        .ai
        .ask_stream(Some(app), state.storage.clone(), state.prefs.clone(), request)
        .await
}

#[tauri::command]
async fn ai_abort(state: State<'_, AppState>) -> Result<(), String> {
    state.ai.abort().await
}

#[tauri::command]
fn ai_get_session(
    state: State<'_, AppState>,
    episode_key: String,
) -> Result<Option<String>, String> {
    state.storage.get_episode_session(&episode_key)
}

#[tauri::command]
fn ai_reset_session(state: State<'_, AppState>, episode_key: String) -> Result<(), String> {
    state.storage.clear_episode_session(&episode_key)
}

#[tauri::command]
fn storage_switch_root(state: State<'_, AppState>, media_root: String) -> Result<String, String> {
    let res = state.storage.switch_root(PathBuf::from(media_root))?;
    diag_log::set_data_dir(state.storage.data_dir());
    state.hls.cleanup_stale_caches();
    let st = state.storage.clone();
    std::thread::spawn(move || {
        st.backfill_missing_hashes();
    });
    Ok(res)
}

#[tauri::command]
fn storage_get_data_dir(state: State<'_, AppState>) -> String {
    state.storage.data_dir().to_string_lossy().into_owned()
}

#[tauri::command]
fn storage_get_history(
    state: State<'_, AppState>,
    limit: Option<usize>,
    include_hidden: Option<bool>,
) -> Result<Vec<HistoryEntry>, String> {
    let mut list = state.storage.get_history(limit.unwrap_or(200))?;
    if !include_hidden.unwrap_or(false) {
        list.retain(|h| !ja_ruby::is_path_or_ancestor_hidden(std::path::Path::new(&h.media_path)));
    }
    Ok(list)
}

#[tauri::command]
fn storage_save_progress(state: State<'_, AppState>, entry: HistoryEntry) -> Result<(), String> {
    state.storage.save_progress(&entry)
}

#[tauri::command]
fn storage_save_sub_offset(
    state: State<'_, AppState>,
    media_path: String,
    title: String,
    season: Option<u32>,
    episode: Option<u32>,
    offset_sec: f64,
) -> Result<(), String> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    state
        .storage
        .save_sub_offset(&media_path, &title, season, episode, offset_sec, now_ms)
}

#[tauri::command]
fn storage_list_chat(
    state: State<'_, AppState>,
    episode_key: String,
) -> Result<Vec<StoredChatMessage>, String> {
    state.storage.list_chat_messages(&episode_key)
}

#[tauri::command]
fn storage_save_chat(state: State<'_, AppState>, message: StoredChatMessage) -> Result<(), String> {
    state.storage.save_chat_message(&message)
}

#[tauri::command]
fn storage_truncate_chat(
    state: State<'_, AppState>,
    episode_key: String,
    from_created_at: i64,
) -> Result<(), String> {
    state
        .storage
        .truncate_chat_from(&episode_key, from_created_at)
}

#[tauri::command]
fn storage_list_notes(
    state: State<'_, AppState>,
    media_path: Option<String>,
    include_hidden: Option<bool>,
) -> Result<Vec<SavedNote>, String> {
    let mut list = state.storage.list_notes(media_path.as_deref())?;
    if !include_hidden.unwrap_or(false) {
        list.retain(|n| !ja_ruby::is_path_or_ancestor_hidden(std::path::Path::new(&n.media_path)));
    }
    Ok(list)
}

#[tauri::command]
fn storage_save_note(state: State<'_, AppState>, note: SavedNote) -> Result<(), String> {
    state.storage.save_note(&note)
}

#[tauri::command]
async fn overlay_sync_bounds(
    app: AppHandle,
    state: State<'_, AppState>,
    visible: bool,
    bottom_offset_css: f64,
    expanded: bool,
) -> Result<(), String> {
    state
        .overlay
        .sync_bounds(&app, visible, bottom_offset_css, expanded)
        .await
}

#[tauri::command]
async fn overlay_sync_state(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: Value,
) -> Result<(), String> {
    state.overlay.sync_state(&app, payload).await
}

#[tauri::command]
async fn overlay_request_state(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.overlay.request_latest_state(&app).await
}

#[tauri::command]
fn overlay_emit_action(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: Value,
) -> Result<(), String> {
    state.overlay.emit_action_to_main(&app, payload)
}

#[tauri::command]
fn storage_delete_note(state: State<'_, AppState>, note_id: String) -> Result<(), String> {
    state.storage.delete_note(&note_id)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    diag_log::install_panic_hook();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let fallback_dir = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("sublens"));

            let prefs = Arc::new(PrefsStore::open(fallback_dir.clone()));
            let initial_prefs = prefs.load().unwrap_or_else(|_| serde_json::json!({}));

            // Immediately bind Storage & diagnostic logs to `<explorerRoot>/.sublens`
            // from millisecond 0 so LAN mobile clients never hit the fallback DB.
            let initial_data_dir = initial_prefs
                .get("explorerRoot")
                .and_then(|v| v.as_str())
                .map(PathBuf::from)
                .filter(|p| p.is_dir())
                .map(|root| root.join(".sublens"))
                .unwrap_or_else(|| fallback_dir.clone());

            diag_log::set_data_dir(initial_data_dir.clone());
            let storage = Arc::new(match Storage::open(initial_data_dir.clone()) {
                Ok(s) => s,
                Err(e) => {
                    diag_log::warn(
                        "storage",
                        &format!(
                            "failed to open storage at {}, falling back to local app data: {e}",
                            initial_data_dir.display()
                        ),
                    );
                    diag_log::set_data_dir(fallback_dir.clone());
                    Storage::open(fallback_dir)
                        .expect("failed to initialize fallback SubLens SQLite storage")
                }
            });
            let st_backfill = storage.clone();
            let prefs_for_migration = initial_prefs.clone();
            std::thread::spawn(move || {
                st_backfill.migrate_legacy_sub_offsets(&prefs_for_migration);
                st_backfill.backfill_missing_hashes();
            });
            diag_log::info("app", "SubLens desktop runtime started");
            let player = Arc::new(PlayerManager::new());
            let overlay = Arc::new(OverlayManager::new());
            let ai = Arc::new(AiRunner::new());
            let dict = Arc::new(DictEngine::open(app.handle()));
            let power = Arc::new(PowerManager::new());
            let hls = Arc::new(HlsStreamManager::new(storage.clone(), power.clone()));
            let lan = Arc::new(LanServer::new(
                app.handle().clone(),
                storage.clone(),
                prefs.clone(),
                ai.clone(),
                dict.clone(),
                hls.clone(),
                power.clone(),
            ));

            // Respect user's `lanAutoStart` setting (defaults to true, toggleable in Settings/Modal)
            let auto_start_lan = initial_prefs
                .get("lanAutoStart")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            if auto_start_lan {
                let lan_bg = lan.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = lan_bg.start(None).await {
                        diag_log::warn("lan", &format!("auto-start LAN server skipped: {e}"));
                    }
                });
            }

            app.manage(AppState {
                player,
                overlay,
                storage,
                prefs,
                ai,
                dict,
                power,
                hls,
                lan,
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    use std::sync::atomic::{AtomicBool, Ordering};
                    static CLOSING: AtomicBool = AtomicBool::new(false);
                    if CLOSING.swap(true, Ordering::SeqCst) {
                        return;
                    }
                    api.prevent_close();
                    let state = window.state::<AppState>();
                    let player = state.player.clone();
                    let overlay = state.overlay.clone();
                    let ai = state.ai.clone();
                    let lan = state.lan.clone();
                    let app_handle = window.app_handle().clone();
                    let win_clone = window.clone();
                    overlay.close(&app_handle);
                    tauri::async_runtime::spawn(async move {
                        let _ = tokio::time::timeout(
                            std::time::Duration::from_millis(1500),
                            async {
                                lan.stop().await;
                                let _ = ai.abort().await;
                                player.shutdown(&app_handle).await;
                            },
                        )
                        .await;
                        let _ = win_clone.destroy();
                    });
                }
                WindowEvent::Moved(_)
                | WindowEvent::Resized(_)
                | WindowEvent::ScaleFactorChanged { .. } => {
                    let state = window.state::<AppState>();
                    let overlay = state.overlay.clone();
                    let app_handle = window.app_handle().clone();
                    tauri::async_runtime::spawn(async move {
                        overlay.resync(&app_handle).await;
                    });
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            player_open,
            player_cmd,
            player_set_bounds,
            player_capture_frame,
            overlay_sync_bounds,
            overlay_sync_state,
            overlay_request_state,
            overlay_emit_action,
            media_scan_subtitles,
            mkv_list_embedded_subs,
            mkv_extract_embedded_sub,
            fs_list_dir,
            fs_reveal_in_explorer,
            fs_open_path,
            fs_rename_entry,
            fs_trash_entry,
            fs_write_text_export,
            prefs_load,
            prefs_save,
            lan_get_status,
            lan_start,
            lan_stop,
            lan_regenerate_pin,
            power_get_status,
            power_cancel,
            media_resolve_path,
            diag_log_write,
            diag_get_log_path,
            subtitle_read_file,
            subtitle_tokenize_ja,
            subtitle_auto_sync,
            dict_lookup,
            ai_check_cli,
            ai_list_models,
            ai_test_connection,
            ai_ask_stream,
            ai_abort,
            ai_get_session,
            ai_reset_session,
            storage_switch_root,
            storage_get_data_dir,
            storage_get_history,
            storage_save_progress,
            storage_save_sub_offset,
            storage_list_chat,
            storage_save_chat,
            storage_truncate_chat,
            storage_list_notes,
            storage_save_note,
            storage_delete_note,
        ])
        .run(tauri::generate_context!())
        .expect("error while running SubLens");
}
