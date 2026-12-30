use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot, Mutex};
use uuid::Uuid;

#[cfg(target_os = "windows")]
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
#[cfg(target_os = "windows")]
use windows::core::w;
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
#[cfg(target_os = "windows")]
use windows::Win32::Graphics::Gdi::{GetStockObject, BLACK_BRUSH, HBRUSH};
#[cfg(target_os = "windows")]
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassW, SetWindowPos, ShowWindow,
    CS_HREDRAW, CS_VREDRAW, HWND_TOP, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, SW_SHOWNA,
    WNDCLASSW, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_DISABLED, WS_EX_NOACTIVATE,
    WS_VISIBLE,
};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaTrack {
    pub id: i64,
    #[serde(rename = "type")]
    pub track_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lang: Option<String>,
    pub external: bool,
    pub selected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MpvRuntimeState {
    pub is_playing: bool,
    pub current_time_sec: f64,
    pub duration_sec: f64,
    pub volume: f64,
    pub muted: bool,
    pub playback_rate: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_height: Option<u32>,
    pub audio_tracks: Vec<MediaTrack>,
    pub subtitle_tracks: Vec<MediaTrack>,
}

#[derive(Debug, Clone, Copy, Default)]
struct StageBounds {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    clip_top: i32,
    clip_bottom: i32,
    visible: bool,
}

struct MpvProcess {
    child: Child,
    tx: mpsc::UnboundedSender<String>,
    #[cfg(target_os = "windows")]
    clip_hwnd: isize,
    #[cfg(target_os = "windows")]
    host_hwnd: isize,
}

pub struct PlayerManager {
    inner: Arc<Mutex<Option<MpvProcess>>>,
    state: Arc<Mutex<MpvRuntimeState>>,
    last_bounds: Arc<Mutex<StageBounds>>,
}

impl PlayerManager {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(None)),
            state: Arc::new(Mutex::new(MpvRuntimeState {
                volume: 100.0,
                playback_rate: 1.0,
                ..Default::default()
            })),
            last_bounds: Arc::new(Mutex::new(StageBounds::default())),
        }
    }

    fn resolve_mpv_path(app: &AppHandle) -> Option<PathBuf> {
        if let Ok(res_dir) = app.path().resource_dir() {
            let p = res_dir.join("resources").join("mpv").join("mpv.exe");
            if p.is_file() {
                return Some(p);
            }
            let p2 = res_dir.join("mpv").join("mpv.exe");
            if p2.is_file() {
                return Some(p2);
            }
        }
        if let Ok(cwd) = std::env::current_dir() {
            let candidates = [
                cwd.join("resources").join("mpv").join("mpv.exe"),
                cwd.join("src-tauri").join("resources").join("mpv").join("mpv.exe"),
            ];
            for c in candidates {
                if c.is_file() {
                    return Some(c);
                }
            }
        }
        if let Ok(path_var) = std::env::var("PATH") {
            for dir in std::env::split_paths(&path_var) {
                let p = dir.join("mpv.exe");
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        None
    }

    pub async fn ensure_started(
        &self,
        app: &AppHandle,
        window: &WebviewWindow,
    ) -> Result<(), String> {
        {
            let mut guard = self.inner.lock().await;
            if let Some(ref mut proc_ref) = *guard {
                // Auto-recover if mpv crashed or was terminated externally
                if proc_ref.child.try_wait().ok().flatten().is_none() {
                    return Ok(());
                }
                crate::diag_log::warn("player", "mpv process exited unexpectedly, respawning");
                *guard = None;
            }
        }

        let mpv_exe = Self::resolve_mpv_path(app)
            .ok_or_else(|| "未找到 mpv.exe，请确认 src-tauri/resources/mpv/mpv.exe 存在".to_string())?;

        let initial_bounds = *self.last_bounds.lock().await;

        // CRITICAL: Create the Win32 child HWNDs (outer clip viewport + inner full-size mpv host)
        // strictly on the main UI thread so they share the parent message pump and keep video
        // 100% locked (zero scaling/squirm) when Cinema edge bars slide over top/bottom edges.
        #[cfg(target_os = "windows")]
        let (clip_hwnd, host_hwnd) =
            create_mpv_host_hwnd_on_main_thread(app, window, initial_bounds).await?;

        let pipe_name = format!(r"\\.\pipe\sublens-mpv-{}", Uuid::new_v4());

        let mut cmd = Command::new(&mpv_exe);
        cmd.arg(format!("--wid={host_hwnd}"))
            .arg("--idle=yes")
            .arg("--keep-open=yes")
            .arg("--force-window=yes")
            .arg("--no-osc")
            .arg("--no-osd-bar")
            .arg("--osd-level=0")
            .arg("--no-input-default-bindings")
            .arg("--input-vo-keyboard=no")
            .arg("--hwdec=auto-safe")
            .arg("--vo=gpu-next,gpu")
            .arg("--gpu-api=d3d11")
            .arg("--tone-mapping=bt.2446a")
            .arg("--target-colorspace-hint=auto")
            .arg("--hdr-compute-peak=yes")
            .arg("--screenshot-format=jpg")
            .arg("--screenshot-jpeg-quality=86")
            .arg("--sub-auto=fuzzy")
            .arg("--sub-visibility=no")
            .arg(format!("--input-ipc-server={pipe_name}"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn mpv: {e}"))?;

        let client = connect_pipe_with_retry(&pipe_name).await?;
        let (read_half, mut write_half) = tokio::io::split(client);
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();

        tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                if write_half.write_all(msg.as_bytes()).await.is_err() {
                    break;
                }
                if write_half.write_all(b"\n").await.is_err() {
                    break;
                }
                let _ = write_half.flush().await;
            }
        });

        let observed = [
            (1, "time-pos"),
            (2, "duration"),
            (3, "pause"),
            (4, "volume"),
            (5, "mute"),
            (6, "speed"),
            (7, "track-list"),
            (8, "video-params/w"),
            (9, "video-params/h"),
        ];
        for (id, prop) in observed {
            let line = json!({ "command": ["observe_property", id, prop] }).to_string();
            let _ = tx.send(line);
        }

        let state_arc = self.state.clone();
        let inner_arc = self.inner.clone();
        let app_clone = app.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(read_half).lines();
            let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);

            while let Ok(Some(line)) = reader.next_line().await {
                let Ok(val) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let ev = val.get("event").and_then(|v| v.as_str()).unwrap_or("");
                if ev == "end-file" {
                    let _ = app_clone.emit("player:eof", ());
                    continue;
                }
                if ev != "property-change" {
                    continue;
                }

                let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let data = val.get("data");
                let mut urgent = false;

                {
                    let mut st = state_arc.lock().await;
                    match name {
                        "time-pos" => {
                            if let Some(t) = data.and_then(|v| v.as_f64()) {
                                st.current_time_sec = t;
                            }
                        }
                        "duration" => {
                            if let Some(d) = data.and_then(|v| v.as_f64()) {
                                st.duration_sec = d;
                                urgent = true;
                            }
                        }
                        "pause" => {
                            if let Some(p) = data.and_then(|v| v.as_bool()) {
                                st.is_playing = !p;
                                urgent = true;
                            }
                        }
                        "volume" => {
                            if let Some(v) = data.and_then(|v| v.as_f64()) {
                                st.volume = v;
                                urgent = true;
                            }
                        }
                        "mute" => {
                            if let Some(m) = data.and_then(|v| v.as_bool()) {
                                st.muted = m;
                                urgent = true;
                            }
                        }
                        "speed" => {
                            if let Some(s) = data.and_then(|v| v.as_f64()) {
                                st.playback_rate = s;
                                urgent = true;
                            }
                        }
                        "video-params/w" => {
                            st.video_width = data.and_then(|v| v.as_u64()).map(|n| n as u32);
                            urgent = true;
                        }
                        "video-params/h" => {
                            st.video_height = data.and_then(|v| v.as_u64()).map(|n| n as u32);
                            urgent = true;
                        }
                        "track-list" => {
                            if let Some(arr) = data.and_then(|v| v.as_array()) {
                                let mut audio = Vec::new();
                                let mut subs = Vec::new();
                                for item in arr {
                                    let ttype = item
                                        .get("type")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("");
                                    let id = item.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                                    let title = item
                                        .get("title")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_string());
                                    let lang = item
                                        .get("lang")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_string());
                                    let external = item
                                        .get("external")
                                        .and_then(|v| v.as_bool())
                                        .unwrap_or(false);
                                    let selected = item
                                        .get("selected")
                                        .and_then(|v| v.as_bool())
                                        .unwrap_or(false);
                                    let track = MediaTrack {
                                        id,
                                        track_type: ttype.to_string(),
                                        title,
                                        lang,
                                        external,
                                        selected,
                                    };
                                    if ttype == "audio" {
                                        audio.push(track);
                                    } else if ttype == "sub" {
                                        subs.push(track);
                                    }
                                }
                                st.audio_tracks = audio;
                                st.subtitle_tracks = subs;
                                urgent = true;
                            }
                        }
                        _ => {}
                    }
                }

                let now = std::time::Instant::now();
                if urgent || now.duration_since(last_emit) >= std::time::Duration::from_millis(65) {
                    last_emit = now;
                    let snapshot = state_arc.lock().await.clone();
                    let _ = app_clone.emit("player:state", snapshot);
                }
            }
            // Pipe closed (mpv exited) — clear stale handle so next openFile respawns cleanly
            let mut guard = inner_arc.lock().await;
            if let Some(ref mut p) = *guard {
                if p.child.try_wait().ok().flatten().is_some() {
                    *guard = None;
                }
            }
        });

        {
            let mut guard = self.inner.lock().await;
            *guard = Some(MpvProcess {
                child,
                tx,
                #[cfg(target_os = "windows")]
                clip_hwnd,
                #[cfg(target_os = "windows")]
                host_hwnd,
            });
        }

        // Apply latest bounds in case frontend resized while mpv was spawning
        let latest = *self.last_bounds.lock().await;
        self.apply_bounds_on_main_thread(app, latest).await?;

        Ok(())
    }

    pub async fn send_command(&self, command: Value) -> Result<(), String> {
        let guard = self.inner.lock().await;
        let Some(proc) = guard.as_ref() else {
            return Err("mpv 尚未启动".to_string());
        };
        let payload = json!({ "command": command }).to_string();
        proc.tx
            .send(payload)
            .map_err(|e| format!("send mpv ipc command failed: {e}"))
    }

    pub async fn open_file(
        &self,
        app: &AppHandle,
        window: &WebviewWindow,
        file_path: &str,
        start_pos_sec: Option<f64>,
        show_native_subs: bool,
    ) -> Result<(), String> {
        self.ensure_started(app, window).await?;
        let options = if let Some(pos) = start_pos_sec {
            if pos > 2.0 {
                format!("start={pos:.2}")
            } else {
                String::new()
            }
        } else {
            String::new()
        };

        if options.is_empty() {
            self.send_command(json!(["loadfile", file_path, "replace"]))
                .await?;
        } else {
            self.send_command(json!(["loadfile", file_path, "replace", -1, options]))
                .await?;
        }
        self.send_command(json!(["set_property", "pause", false]))
            .await?;
        self.send_command(json!(["set_property", "sub-visibility", show_native_subs]))
            .await?;

        let latest = *self.last_bounds.lock().await;
        self.apply_bounds_on_main_thread(app, latest).await?;
        Ok(())
    }

    pub async fn set_bounds(
        &self,
        app: &AppHandle,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        visible: bool,
        clip_top: i32,
        clip_bottom: i32,
    ) -> Result<(), String> {
        let b = StageBounds {
            x,
            y,
            width,
            height,
            clip_top: clip_top.max(0),
            clip_bottom: clip_bottom.max(0),
            visible,
        };
        {
            let mut lb = self.last_bounds.lock().await;
            *lb = b;
        }
        self.apply_bounds_on_main_thread(app, b).await
    }

    async fn apply_bounds_on_main_thread(
        &self,
        app: &AppHandle,
        b: StageBounds,
    ) -> Result<(), String> {
        #[cfg(target_os = "windows")]
        {
            let hwnds_opt = {
                let guard = self.inner.lock().await;
                guard.as_ref().map(|p| (p.clip_hwnd, p.host_hwnd))
            };
            if let Some((clip_val, host_val)) = hwnds_opt {
                let _ = app.run_on_main_thread(move || {
                    let clip_hwnd = HWND(clip_val as *mut std::ffi::c_void);
                    let host_hwnd = HWND(host_val as *mut std::ffi::c_void);
                    let ct = b.clip_top.clamp(0, b.height.max(0));
                    let cb = b.clip_bottom.clamp(0, (b.height - ct).max(0));
                    let vis_h = (b.height - ct - cb).max(0);
                    unsafe {
                        if !b.visible || b.width <= 0 || vis_h <= 0 {
                            let _ = ShowWindow(clip_hwnd, SW_HIDE);
                        } else {
                            // Outer clip window shrinks to reveal top/bottom WebView2 edge bars;
                            // inner mpv host stays at full (b.width, b.height) offset by -ct so
                            // mpv NEVER rescales or squirms the video frame!
                            let _ = SetWindowPos(
                                clip_hwnd,
                                HWND_TOP,
                                b.x,
                                b.y + ct,
                                b.width,
                                vis_h,
                                SWP_NOACTIVATE | SWP_SHOWWINDOW,
                            );
                            let _ = SetWindowPos(
                                host_hwnd,
                                HWND_TOP,
                                0,
                                -ct,
                                b.width,
                                b.height,
                                SWP_NOACTIVATE | SWP_SHOWWINDOW,
                            );
                            let _ = ShowWindow(clip_hwnd, SW_SHOWNA);
                        }
                    }
                });
            }
        }
        Ok(())
    }

    pub async fn capture_frame(&self, frames_dir: PathBuf) -> Result<String, String> {
        let _ = std::fs::create_dir_all(&frames_dir);
        let file_name = format!("frame-{}.jpg", Uuid::new_v4());
        let out_path = frames_dir.join(file_name);
        let out_str = out_path.to_string_lossy().into_owned();

        self.send_command(json!(["screenshot-to-file", &out_str, "video"]))
            .await?;

        for _ in 0..30 {
            if let Ok(meta) = std::fs::metadata(&out_path) {
                if meta.len() > 0 {
                    crate::diag_log::info(
                        "player",
                        &format!("captured frame ({} KB)", meta.len() / 1024),
                    );
                    return Ok(out_str);
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        crate::diag_log::warn("player", "capture_frame timed out waiting for mpv screenshot");
        Err("等待 mpv 截图写入超时".to_string())
    }

    pub async fn shutdown(&self, app: &AppHandle) {
        let mut guard = self.inner.lock().await;
        if let Some(mut proc) = guard.take() {
            let _ = proc.tx.send(json!({ "command": ["quit"] }).to_string());
            let _ = proc.child.kill().await;
            #[cfg(target_os = "windows")]
            {
                let clip_val = proc.clip_hwnd;
                let _ = app.run_on_main_thread(move || unsafe {
                    // Destroying clip_hwnd automatically destroys its child host_hwnd
                    let hwnd = HWND(clip_val as *mut std::ffi::c_void);
                    let _ = DestroyWindow(hwnd);
                });
            }
        }
    }
}

async fn connect_pipe_with_retry(pipe_name: &str) -> Result<NamedPipeClient, String> {
    for _ in 0..80 {
        match ClientOptions::new().open(pipe_name) {
            Ok(client) => return Ok(client),
            Err(_) => tokio::time::sleep(std::time::Duration::from_millis(50)).await,
        }
    }
    Err(format!("连接 mpv IPC 管道超时: {pipe_name}"))
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn mpv_host_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

#[cfg(target_os = "windows")]
async fn create_mpv_host_hwnd_on_main_thread(
    app: &AppHandle,
    window: &WebviewWindow,
    b: StageBounds,
) -> Result<(isize, isize), String> {
    let raw = window
        .window_handle()
        .map_err(|e| format!("get window handle: {e}"))?
        .as_raw();
    let parent_val = match raw {
        RawWindowHandle::Win32(h) => h.hwnd.get(),
        _ => return Err("unsupported window handle on Windows".to_string()),
    };

    let (tx, rx) = oneshot::channel::<Result<(isize, isize), String>>();
    app.run_on_main_thread(move || {
        let parent_hwnd = HWND(parent_val as *mut std::ffi::c_void);
        let res = unsafe {
            let hinstance = match GetModuleHandleW(None) {
                Ok(h) => h,
                Err(e) => {
                    let _ = tx.send(Err(format!("GetModuleHandleW: {e}")));
                    return;
                }
            };
            let class_name = w!("SubLensMpvHostWindow");

            let wc = WNDCLASSW {
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(mpv_host_wnd_proc),
                hInstance: hinstance.into(),
                hbrBackground: HBRUSH(GetStockObject(BLACK_BRUSH).0),
                lpszClassName: class_name,
                ..Default::default()
            };
            let _ = RegisterClassW(&wc);

            let init_w = if b.width > 0 { b.width } else { 1 };
            let init_h = if b.height > 0 { b.height } else { 1 };
            let ct = b.clip_top.clamp(0, init_h);
            let cb = b.clip_bottom.clamp(0, (init_h - ct).max(0));
            let vis_h = (init_h - ct - cb).max(1);

            // Outer clip_hwnd clips mpv cleanly whenever top/bottom edge bars slide in;
            // WS_DISABLED passes mouse events straight through to WebView2.
            let clip_res = CreateWindowExW(
                WS_EX_NOACTIVATE,
                class_name,
                w!(""),
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN | WS_DISABLED,
                b.x,
                b.y + ct,
                init_w,
                vis_h,
                parent_hwnd,
                None,
                hinstance,
                None,
            );

            match clip_res {
                Ok(clip_hwnd) => {
                    let host_res = CreateWindowExW(
                        WS_EX_NOACTIVATE,
                        class_name,
                        w!(""),
                        WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN | WS_DISABLED,
                        0,
                        -ct,
                        init_w,
                        init_h,
                        clip_hwnd,
                        None,
                        hinstance,
                        None,
                    );
                    match host_res {
                        Ok(host_hwnd) => {
                            if b.visible && b.width > 0 && b.height > 0 {
                                let _ = SetWindowPos(
                                    clip_hwnd,
                                    HWND_TOP,
                                    b.x,
                                    b.y + ct,
                                    init_w,
                                    vis_h,
                                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                                );
                                let _ = ShowWindow(clip_hwnd, SW_SHOWNA);
                            } else {
                                let _ = ShowWindow(clip_hwnd, SW_HIDE);
                            }
                            Ok((clip_hwnd.0 as isize, host_hwnd.0 as isize))
                        }
                        Err(e) => {
                            let _ = DestroyWindow(clip_hwnd);
                            Err(format!("CreateWindowExW host failed: {e}"))
                        }
                    }
                }
                Err(e) => Err(format!("CreateWindowExW clip failed: {e}")),
            }
        };
        let _ = tx.send(res);
    })
    .map_err(|e| format!("run_on_main_thread failed: {e}"))?;

    rx.await
        .map_err(|e| format!("await mpv hwnd creation: {e}"))?
}
