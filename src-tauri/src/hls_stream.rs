use crate::power_ops::PowerManager;
use crate::storage::Storage;
use crate::sub_sync::{resolve_ffmpeg_path, resolve_ffprobe_path};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use uuid::Uuid;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const SESSION_IDLE_TIMEOUT_SECS: u64 = 300; // 5 minutes idle -> kill ffmpeg & clean cache

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HlsAudioTrack {
    pub audio_idx: usize,
    pub stream_index: usize,
    pub lang: String,
    pub title: String,
    pub codec: String,
    pub channels: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaProbeInfo {
    pub duration_sec: f64,
    pub video_codec: String,
    pub pix_fmt: String,
    pub width: u32,
    pub height: u32,
    pub transcode_mode: String, // "direct" | "remux" | "nvenc" | "x264"
    pub audio_tracks: Vec<HlsAudioTrack>,
    #[serde(default)]
    pub video_tag: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamStartResponse {
    pub session_id: String,
    pub playlist_url: String,
    pub start_sec: f64,
    pub probe: MediaProbeInfo,
}

struct ActiveHlsSession {
    session_id: String,
    cache_dir: Option<PathBuf>,
    direct_file: Option<PathBuf>,
    child: Option<Child>,
    last_access: Instant,
}

pub struct HlsStreamManager {
    active: Arc<Mutex<Option<ActiveHlsSession>>>,
    probe_cache: Arc<std::sync::Mutex<HashMap<PathBuf, (u64, MediaProbeInfo)>>>,
    storage: Arc<Storage>,
    power: Arc<PowerManager>,
}

static HAS_NVENC: OnceLock<bool> = OnceLock::new();

impl HlsStreamManager {
    pub fn new(storage: Arc<Storage>, power: Arc<PowerManager>) -> Self {
        let mgr = Self {
            active: Arc::new(Mutex::new(None)),
            probe_cache: Arc::new(std::sync::Mutex::new(HashMap::new())),
            storage,
            power,
        };
        mgr.cleanup_stale_caches();

        // Background idle reaper so stale ffmpeg processes or HLS cache dirs never linger
        let active_bg = mgr.active.clone();
        let power_bg = mgr.power.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                let mut guard = active_bg.lock().await;
                let expired = guard
                    .as_ref()
                    .map(|s| s.last_access.elapsed().as_secs() > SESSION_IDLE_TIMEOUT_SECS)
                    .unwrap_or(false);
                if expired {
                    if let Some(mut sess) = guard.take() {
                        crate::diag_log::info(
                            "hls",
                            &format!("reaping idle HLS session {}", sess.session_id),
                        );
                        kill_and_clean(&mut sess).await;
                        power_bg.set_active_stream(false);
                    }
                }
            }
        });

        mgr
    }

    pub fn hls_root_dir(&self) -> PathBuf {
        self.storage.data_dir().join("hls_cache")
    }

    pub fn cleanup_stale_caches(&self) {
        let root = self.hls_root_dir();
        if root.is_dir() {
            let _ = std::fs::remove_dir_all(&root);
        }
    }

    pub async fn stop_all(&self) {
        let mut guard = self.active.lock().await;
        if let Some(mut sess) = guard.take() {
            kill_and_clean(&mut sess).await;
        }
        self.power.set_active_stream(false);
        self.cleanup_stale_caches();
    }

    pub async fn stop_session(&self, session_id: Option<&str>) {
        let mut guard = self.active.lock().await;
        let matches = match (guard.as_ref(), session_id) {
            (Some(s), Some(id)) => s.session_id == id,
            (Some(_), None) => true,
            _ => false,
        };
        if matches {
            if let Some(mut sess) = guard.take() {
                kill_and_clean(&mut sess).await;
                self.power.set_active_stream(false);
            }
        }
    }

    pub async fn resolve_segment_path(&self, session_id: &str, file_name: &str) -> Option<PathBuf> {
        // Strict filename validation: no path separators or parent traversal
        if file_name.is_empty()
            || file_name.contains('/')
            || file_name.contains('\\')
            || file_name.contains("..")
        {
            return None;
        }
        let mut guard = self.active.lock().await;
        let sess = guard.as_mut()?;
        if sess.session_id != session_id {
            return None;
        }
        sess.last_access = Instant::now();
        self.power.touch_activity();
        let target = sess.cache_dir.as_ref()?.join(file_name);
        if target.is_file() {
            Some(target)
        } else {
            None
        }
    }

    pub async fn resolve_direct_file(&self, session_id: &str) -> Option<PathBuf> {
        let mut guard = self.active.lock().await;
        let sess = guard.as_mut()?;
        if sess.session_id != session_id {
            return None;
        }
        sess.last_access = Instant::now();
        self.power.touch_activity();
        let target = sess.direct_file.clone()?;
        if target.is_file() {
            Some(target)
        } else {
            None
        }
    }

    pub async fn start_stream(
        &self,
        video_path: &Path,
        start_sec: f64,
        audio_idx: usize,
    ) -> Result<StreamStartResponse, String> {
        let ffmpeg = resolve_ffmpeg_path()
            .ok_or_else(|| "未找到 ffmpeg.exe，无法转流播放".to_string())?;
        let ffprobe = resolve_ffprobe_path(&ffmpeg)
            .ok_or_else(|| "未找到 ffprobe.exe，无法探测视频编码".to_string())?;

        // 0ms cached probe lookup keyed by (path, file_size) — eliminates 0.5–1.5s ffprobe delay on seeks!
        let file_size = std::fs::metadata(video_path).map(|m| m.len()).unwrap_or(0);
        let cached_probe = self
            .probe_cache
            .lock()
            .ok()
            .and_then(|map| map.get(video_path).and_then(|(sz, info)| (*sz == file_size).then(|| info.clone())));

        let mut probe = if let Some(p) = cached_probe {
            p
        } else {
            let video_clone = video_path.to_path_buf();
            let ffmpeg_clone = ffmpeg.clone();
            let ffprobe_clone = ffprobe.clone();
            let fresh = tokio::task::spawn_blocking(move || {
                probe_media(&video_clone, &ffprobe_clone, &ffmpeg_clone)
            })
            .await
            .map_err(|e| format!("ffprobe task failed: {e}"))??;
            if let Ok(mut map) = self.probe_cache.lock() {
                if map.len() >= 64 {
                    map.clear();
                }
                map.insert(video_path.to_path_buf(), (file_size, fresh.clone()));
            }
            fresh
        };

        let clamped_start = start_sec.max(0.0).min((probe.duration_sec - 1.0).max(0.0));
        let chosen_audio = if probe.audio_tracks.is_empty() {
            None
        } else {
            Some(audio_idx.min(probe.audio_tracks.len() - 1))
        };

        // Fast-path: iOS-native MP4/MOV/M4V -> HTTP 206 Byte-Range Direct Play (0ms seek, ZERO FFmpeg, ZERO A/V desync!)
        if can_direct_play_ios(video_path, &probe, chosen_audio.unwrap_or(0)) {
            {
                let mut guard = self.active.lock().await;
                if let Some(mut prev) = guard.take() {
                    kill_and_clean(&mut prev).await;
                }
            }

            let session_id = Uuid::new_v4().simple().to_string()[..12].to_string();
            probe.transcode_mode = "direct".to_string();

            crate::diag_log::info(
                "hls",
                &format!(
                    "start session={} mode=direct codec={}({}) start={:.2}s file={}",
                    session_id,
                    probe.video_codec,
                    probe.pix_fmt,
                    clamped_start,
                    video_path.display()
                ),
            );

            {
                let mut guard = self.active.lock().await;
                *guard = Some(ActiveHlsSession {
                    session_id: session_id.clone(),
                    cache_dir: None,
                    direct_file: Some(video_path.to_path_buf()),
                    child: None,
                    last_access: Instant::now(),
                });
            }
            self.power.set_active_stream(true);

            return Ok(StreamStartResponse {
                playlist_url: format!("/api/stream/direct/{session_id}"),
                session_id,
                start_sec: clamped_start,
                probe,
            });
        }

        // Stop previous active session cleanly before spawning a new one
        {
            let mut guard = self.active.lock().await;
            if let Some(mut prev) = guard.take() {
                kill_and_clean(&mut prev).await;
            }
        }

        // For MKV/remux seeks, locate the exact preceding video keyframe PTS (~15ms) and pair
        // with `-noaccurate_seek` so BOTH video (-c:v copy) AND audio start at the EXACT same
        // keyframe boundary — eliminating 0.5–4s A/V drift while keeping subtitle timestamps exact!
        let actual_start = if clamped_start > 0.25 && probe.transcode_mode == "remux" {
            let v_clone = video_path.to_path_buf();
            let fp_clone = ffprobe.clone();
            tokio::task::spawn_blocking(move || {
                find_preceding_keyframe_pts(&v_clone, &fp_clone, clamped_start)
            })
            .await
            .ok()
            .flatten()
            .unwrap_or(clamped_start)
        } else {
            clamped_start
        };

        let session_id = Uuid::new_v4().simple().to_string()[..12].to_string();
        let cache_dir = self.hls_root_dir().join(&session_id);
        std::fs::create_dir_all(&cache_dir)
            .map_err(|e| format!("无法创建 HLS 缓存目录: {e}"))?;

        let playlist_path = cache_dir.join("index.m3u8");

        let mut cmd = Command::new(&ffmpeg);
        // Run FFmpeg inside cache_dir so `-hls_fmp4_init_filename init.mp4` and segment URIs
        // always land inside cache_dir cleanly with relative paths in index.m3u8.
        cmd.current_dir(&cache_dir);
        cmd.arg("-hide_banner")
            .arg("-loglevel")
            .arg("warning")
            .arg("-y");

        if actual_start > 0.25 {
            if probe.transcode_mode == "remux" {
                cmd.arg("-noaccurate_seek");
            }
            cmd.arg("-ss").arg(format!("{:.3}", actual_start));
        }

        cmd.arg("-i").arg(video_path);

        // Video & Audio mapping
        cmd.arg("-map").arg("0:v:0");
        if let Some(a_idx) = chosen_audio {
            cmd.arg("-map").arg(format!("0:a:{a_idx}"));
        } else {
            cmd.arg("-map").arg("0:a:0?");
        }
        cmd.arg("-sn").arg("-dn");

        // Video codec strategy: lossless remux for iOS-native H.264 8-bit & HEVC 8/10-bit,
        // NVENC hardware transcode (or x264 fallback) for Hi10P/VP9/AV1/etc.
        match probe.transcode_mode.as_str() {
            "remux" => {
                cmd.arg("-c:v").arg("copy");
                if probe.video_codec.eq_ignore_ascii_case("hevc")
                    || probe.video_codec.eq_ignore_ascii_case("h265")
                {
                    cmd.arg("-tag:v").arg("hvc1");
                }
            }
            "nvenc" => {
                cmd.arg("-c:v")
                    .arg("h264_nvenc")
                    .arg("-preset")
                    .arg("p4")
                    .arg("-rc")
                    .arg("vbr")
                    .arg("-cq")
                    .arg("22")
                    .arg("-pix_fmt")
                    .arg("yuv420p")
                    .arg("-g")
                    .arg("48")
                    .arg("-force_key_frames")
                    .arg("expr:gte(t,n_forced*2)");
            }
            _ => {
                cmd.arg("-c:v")
                    .arg("libx264")
                    .arg("-preset")
                    .arg("veryfast")
                    .arg("-crf")
                    .arg("22")
                    .arg("-pix_fmt")
                    .arg("yuv420p")
                    .arg("-g")
                    .arg("48");
            }
        }

        // Copy stereo AAC directly when already iOS-native; otherwise transcode to stereo 192k AAC
        // with async timestamp alignment so A/V never drifts after seeking or long playback.
        let copy_audio = chosen_audio
            .and_then(|idx| probe.audio_tracks.get(idx))
            .map(|t| t.codec.eq_ignore_ascii_case("aac") && t.channels <= 2)
            .unwrap_or(false);
        if copy_audio {
            cmd.arg("-c:a").arg("copy");
        } else {
            cmd.arg("-c:a")
                .arg("aac")
                .arg("-ac")
                .arg("2")
                .arg("-b:a")
                .arg("192k")
                .arg("-ar")
                .arg("48000")
                .arg("-af")
                .arg("aresample=async=1:min_hard_comp=0.100");
        }

        // Reset timestamps to 0 cleanly; 1s initial segment + 2s regular segments for 3x faster startup!
        cmd.arg("-avoid_negative_ts")
            .arg("make_zero")
            .arg("-muxpreload")
            .arg("0")
            .arg("-muxdelay")
            .arg("0")
            .arg("-f")
            .arg("hls")
            .arg("-hls_init_time")
            .arg("1")
            .arg("-hls_time")
            .arg("2")
            .arg("-hls_list_size")
            .arg("0")
            .arg("-hls_playlist_type")
            .arg("event")
            .arg("-hls_segment_type")
            .arg("fmp4")
            .arg("-hls_fmp4_init_filename")
            .arg("init.mp4")
            .arg("-hls_flags")
            .arg("independent_segments")
            .arg("-hls_segment_filename")
            .arg("seg_%05d.m4s")
            .arg("index.m3u8");

        cmd.stdout(Stdio::null()).stderr(Stdio::piped());

        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        crate::diag_log::info(
            "hls",
            &format!(
                "start session={} mode={} codec={}({}) req={:.2}s start={:.2}s audio={} copy_a={} file={}",
                session_id,
                probe.transcode_mode,
                probe.video_codec,
                probe.pix_fmt,
                clamped_start,
                actual_start,
                chosen_audio.unwrap_or(0),
                copy_audio,
                video_path.display()
            ),
        );

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动 ffmpeg HLS 转流失败: {e}"))?;

        // Drain stderr asynchronously into diagnostic log if errors occur
        if let Some(stderr) = child.stderr.take() {
            let sid = session_id.clone();
            tokio::spawn(async move {
                use tokio::io::{AsyncBufReadExt, BufReader};
                let mut reader = BufReader::new(stderr).lines();
                let mut err_lines = Vec::new();
                while let Ok(Some(line)) = reader.next_line().await {
                    if err_lines.len() < 8 {
                        err_lines.push(line);
                    }
                }
                if !err_lines.is_empty() {
                    crate::diag_log::warn(
                        "hls",
                        &format!("ffmpeg[{sid}]: {}", err_lines.join(" | ")),
                    );
                }
            });
        }

        // Wait up to 12s for init.mp4 + index.m3u8 with at least one segment ready
        let wait_deadline = Instant::now() + Duration::from_secs(12);
        let init_path = cache_dir.join("init.mp4");
        let mut ready = false;
        while Instant::now() < wait_deadline {
            if init_path.is_file() && playlist_path.is_file() {
                if let Ok(content) = std::fs::read_to_string(&playlist_path) {
                    if content.contains(".m4s") {
                        ready = true;
                        break;
                    }
                }
            }
            if let Ok(Some(status)) = child.try_wait() {
                if !status.success() {
                    let _ = std::fs::remove_dir_all(&cache_dir);
                    return Err(format!(
                        "FFmpeg 转流进程异常退出 (code={:?})，请检查视频文件或查看日志",
                        status.code()
                    ));
                }
                // Completed super fast (short clip)! Check once more
                if playlist_path.is_file() {
                    ready = true;
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }

        if !ready {
            let _ = child.kill().await;
            let _ = std::fs::remove_dir_all(&cache_dir);
            return Err("HLS 起播超时（超过 12 秒未生成首段切片）".to_string());
        }

        {
            let mut guard = self.active.lock().await;
            *guard = Some(ActiveHlsSession {
                session_id: session_id.clone(),
                cache_dir: Some(cache_dir),
                direct_file: None,
                child: Some(child),
                last_access: Instant::now(),
            });
        }
        self.power.set_active_stream(true);

        Ok(StreamStartResponse {
            playlist_url: format!("/api/stream/hls/{session_id}/index.m3u8"),
            session_id,
            start_sec: actual_start,
            probe,
        })
    }

    pub async fn capture_frame_at(
        &self,
        video_path: &Path,
        time_sec: f64,
    ) -> Result<(String, String), String> {
        let ffmpeg = resolve_ffmpeg_path()
            .ok_or_else(|| "未找到 ffmpeg.exe，无法截帧".to_string())?;
        let frames_dir = self.storage.frames_dir();
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let file_name = format!("frame_mobile_{ts}.jpg");
        let out_path = frames_dir.join(&file_name);
        let video_buf = video_path.to_path_buf();
        let out_buf = out_path.clone();

        tokio::task::spawn_blocking(move || {
            let mut cmd = std::process::Command::new(&ffmpeg);
            cmd.arg("-hide_banner")
                .arg("-loglevel")
                .arg("error")
                .arg("-y")
                .arg("-ss")
                .arg(format!("{:.3}", time_sec.max(0.0)))
                .arg("-i")
                .arg(&video_buf)
                .arg("-frames:v")
                .arg("1")
                .arg("-q:v")
                .arg("4")
                .arg(&out_buf);
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW);
            let out = cmd.output().map_err(|e| format!("ffmpeg 截帧失败: {e}"))?;
            if !out.status.success() || !out_buf.is_file() {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                return Err(if err.is_empty() {
                    "未能截取视频画面".to_string()
                } else {
                    err
                });
            }
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| format!("frame capture task failed: {e}"))??;

        let local_path = out_path.to_string_lossy().into_owned();
        let url = format!("/api/frames/{file_name}");
        Ok((local_path, url))
    }
}

async fn kill_and_clean(sess: &mut ActiveHlsSession) {
    if let Some(mut child) = sess.child.take() {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    if let Some(dir) = sess.cache_dir.take() {
        let _ = tokio::task::spawn_blocking(move || {
            // Retry briefly on Windows in case ffmpeg releases file handles slowly
            for _ in 0..4 {
                if !dir.exists() || std::fs::remove_dir_all(&dir).is_ok() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(80));
            }
        })
        .await;
    }
}

fn can_direct_play_ios(video_path: &Path, probe: &MediaProbeInfo, audio_idx: usize) -> bool {
    let ext = video_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if ext != "mp4" && ext != "m4v" && ext != "mov" {
        return false;
    }
    // Only Direct Play single-audio-track MP4s at track 0 so multi-audio switching still works via HLS
    if audio_idx != 0 || probe.audio_tracks.len() > 1 {
        return false;
    }
    let vc = probe.video_codec.to_ascii_lowercase();
    let pf = probe.pix_fmt.to_ascii_lowercase();
    let tag = probe.video_tag.to_ascii_lowercase();
    let video_ok = (vc == "h264" && (pf == "yuv420p" || pf == "yuvj420p" || pf.is_empty()))
        || ((vc == "hevc" || vc == "h265")
            && tag == "hvc1"
            && (pf == "yuv420p" || pf == "yuv420p10le" || pf == "p010le" || pf.is_empty()));
    if !video_ok {
        return false;
    }
    if let Some(track) = probe.audio_tracks.first() {
        let ac = track.codec.to_ascii_lowercase();
        if ac != "aac" && ac != "mp3" {
            return false;
        }
    }
    true
}

/// Quickly queries the exact PTS of the nearest video keyframe at or before `target_sec`
/// so `-noaccurate_seek` remuxing aligns video, audio, and subtitle timelines to the millisecond.
fn find_preceding_keyframe_pts(video_path: &Path, ffprobe: &Path, target_sec: f64) -> Option<f64> {
    let win_start = (target_sec - 12.0).max(0.0);
    let interval = format!("{:.3}%{:.3}", win_start, target_sec + 0.2);
    let mut cmd = std::process::Command::new(ffprobe);
    cmd.args([
        "-v",
        "quiet",
        "-select_streams",
        "v:0",
        "-skip_frame",
        "nokey",
        "-read_intervals",
        &interval,
        "-show_entries",
        "packet=pts_time",
        "-of",
        "csv=p=0",
    ])
    .arg(video_path);

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut best: Option<f64> = None;
    for line in stdout.lines() {
        if let Ok(pts) = line.trim().trim_end_matches(',').parse::<f64>() {
            if pts <= target_sec + 0.05 {
                best = Some(best.map_or(pts, |prev| prev.max(pts)));
            }
        }
    }
    best
}

fn check_nvenc_available(ffmpeg: &Path) -> bool {
    *HAS_NVENC.get_or_init(|| {
        // Real 1-frame hardware probe: `-encoders` lists h264_nvenc on EVERY Windows FFmpeg build
        // even without an NVIDIA GPU, which would crash transcoding on AMD/Intel machines.
        let mut cmd = std::process::Command::new(ffmpeg);
        cmd.args([
            "-hide_banner",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=256x256:d=0.04",
            "-frames:v",
            "1",
            "-c:v",
            "h264_nvenc",
            "-f",
            "null",
            "-",
        ]);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let ok = cmd
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false);
        crate::diag_log::info("hls", &format!("nvenc hardware probe available={ok}"));
        ok
    })
}

pub fn probe_media(
    video_path: &Path,
    ffprobe: &Path,
    ffmpeg: &Path,
) -> Result<MediaProbeInfo, String> {
    let mut cmd = std::process::Command::new(ffprobe);
    cmd.args([
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
    ])
    .arg(video_path);

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd
        .output()
        .map_err(|e| format!("ffprobe 执行失败: {e}"))?;
    if !out.status.success() {
        return Err("ffprobe 无法解析该视频文件".to_string());
    }
    let val: Value = serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("解析 ffprobe 输出失败: {e}"))?;

    let duration_sec = val
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);

    let mut video_codec = String::new();
    let mut video_tag = String::new();
    let mut pix_fmt = String::new();
    let mut width = 0u32;
    let mut height = 0u32;
    let mut audio_tracks = Vec::new();
    let mut audio_counter = 0usize;

    if let Some(streams) = val.get("streams").and_then(|s| s.as_array()) {
        for s in streams {
            let codec_type = s.get("codec_type").and_then(|v| v.as_str()).unwrap_or("");
            if codec_type == "video" && video_codec.is_empty() {
                video_codec = s
                    .get("codec_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                video_tag = s
                    .get("codec_tag_string")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                pix_fmt = s
                    .get("pix_fmt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                width = s.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                height = s.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            } else if codec_type == "audio" {
                let stream_index = s.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                let codec = s
                    .get("codec_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let channels = s.get("channels").and_then(|v| v.as_u64()).unwrap_or(2) as u32;
                let tags = s.get("tags");
                let lang = tags
                    .and_then(|t| t.get("language").or_else(|| t.get("LANGUAGE")))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let title = tags
                    .and_then(|t| t.get("title").or_else(|| t.get("TITLE")))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                audio_tracks.push(HlsAudioTrack {
                    audio_idx: audio_counter,
                    stream_index,
                    lang,
                    title,
                    codec,
                    channels,
                });
                audio_counter += 1;
            }
        }
    }

    let vc = video_codec.to_lowercase();
    let pf = pix_fmt.to_lowercase();
    let ios_native_remux = (vc == "h264" && (pf == "yuv420p" || pf == "yuvj420p" || pf.is_empty()))
        || ((vc == "hevc" || vc == "h265")
            && (pf == "yuv420p" || pf == "yuv420p10le" || pf == "p010le" || pf.is_empty()));

    let transcode_mode = if ios_native_remux {
        "remux".to_string()
    } else if check_nvenc_available(ffmpeg) {
        "nvenc".to_string()
    } else {
        "x264".to_string()
    };

    Ok(MediaProbeInfo {
        duration_sec,
        video_codec,
        pix_fmt,
        width,
        height,
        transcode_mode,
        audio_tracks,
        video_tag,
    })
}
