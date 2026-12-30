use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const SAMPLE_RATE: usize = 8_000;
const FRAME_MS: usize = 20; // 50 Hz envelope resolution
const SAMPLES_PER_FRAME: usize = (SAMPLE_RATE * FRAME_MS) / 1000; // 160 samples
const MAX_LAG_SEC: f64 = 30.0;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncCueSpan {
    pub start_sec: f64,
    pub end_sec: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoSyncResult {
    pub offset_sec: f64,
    pub confidence: u8,
    pub applied: bool,
    pub window_sec: f64,
    pub message: String,
}

fn resolve_binary(exe_name: &str) -> Option<PathBuf> {
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(exe_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            let winget_link = PathBuf::from(&local_app)
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join(exe_name);
            if winget_link.is_file() {
                return Some(winget_link);
            }
            let pkg_root = PathBuf::from(&local_app)
                .join("Microsoft")
                .join("WinGet")
                .join("Packages");
            if let Ok(entries) = std::fs::read_dir(&pkg_root) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_lowercase();
                    if name.contains("ffmpeg") {
                        if let Some(found) = find_exe_recursive(&entry.path(), exe_name, 4) {
                            return Some(found);
                        }
                    }
                }
            }
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let local_bin = dir.join("resources").join("ffmpeg").join(exe_name);
            if local_bin.is_file() {
                return Some(local_bin);
            }
        }
    }

    None
}

pub fn resolve_ffmpeg_path() -> Option<PathBuf> {
    resolve_binary("ffmpeg.exe")
}

pub fn resolve_ffprobe_path(ffmpeg_path: &Path) -> Option<PathBuf> {
    if let Some(dir) = ffmpeg_path.parent() {
        let sibling = dir.join("ffprobe.exe");
        if sibling.is_file() {
            return Some(sibling);
        }
    }
    resolve_binary("ffprobe.exe")
}

fn find_exe_recursive(dir: &Path, target: &str, max_depth: usize) -> Option<PathBuf> {
    if max_depth == 0 {
        return None;
    }
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file()
            && p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.eq_ignore_ascii_case(target))
                .unwrap_or(false)
        {
            return Some(p);
        } else if p.is_dir() {
            if let Some(found) = find_exe_recursive(&p, target, max_depth - 1) {
                return Some(found);
            }
        }
    }
    None
}

/// Probes channel count of the selected audio stream so 5.1/7.1 surround tracks
/// can isolate the pure Center (`FC`) dialogue channel instead of downmixing loud L/R/Surround SFX.
fn probe_audio_channels(ffprobe: &Path, video_path: &Path, audio_idx: usize) -> u32 {
    let mut cmd = Command::new(ffprobe);
    cmd.args([
        "-v",
        "error",
        "-select_streams",
        &format!("a:{audio_idx}"),
        "-show_entries",
        "stream=channels",
        "-of",
        "csv=p=0",
    ])
    .arg(video_path);

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    cmd.output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|s| s.trim().lines().next()?.trim().parse::<u32>().ok())
        .unwrap_or(2)
}

/// Auto-aligns loaded subtitle spans against the video's voice-band audio around `anchor_sec`.
/// Automatically isolates the Center (`FC`) dialogue channel on 5.1/7.1 surround tracks.
pub fn auto_sync_subtitles(
    video_path: &Path,
    anchor_sec: f64,
    cues: &[SyncCueSpan],
    audio_stream_index: Option<usize>,
) -> Result<AutoSyncResult, String> {
    if cues.len() < 3 {
        return Err("字幕条数过少，无法进行自动对齐".to_string());
    }
    if !video_path.is_file() {
        return Err("视频文件不存在".to_string());
    }
    let ffmpeg = resolve_ffmpeg_path()
        .ok_or_else(|| "未检测到 ffmpeg，请先安装 FFmpeg 后再使用自动对齐".to_string())?;

    let audio_idx = audio_stream_index.unwrap_or(0);
    let channels = resolve_ffprobe_path(&ffmpeg)
        .map(|fp| probe_audio_channels(&fp, video_path, audio_idx))
        .unwrap_or(2);

    // 5.1 / 7.1 surround: isolate Center channel (FC) where 95% of dialogue lives, excluding loud SFX/BGM!
    // Stereo/mono: center-sum with voice-band filter (280-3400 Hz).
    let af_filter = if channels >= 5 {
        "pan=mono|c0=FC,highpass=f=280,lowpass=f=3400"
    } else if channels == 2 {
        "pan=mono|c0=0.5*c0+0.5*c1,highpass=f=280,lowpass=f=3400"
    } else {
        "highpass=f=280,lowpass=f=3400"
    };

    // Extract a generous ~9-minute window around current playback position (~1.2s in ffmpeg)
    // so action/music scenes are averaged out by surrounding dialogue scenes.
    let win_start = (anchor_sec - 240.0).max(0.0);
    let win_dur = 540.0;

    let map_spec = format!("0:a:{audio_idx}?");
    let mut cmd = Command::new(&ffmpeg);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        &format!("{win_start:.2}"),
        "-t",
        &format!("{win_dur:.2}"),
        "-i",
    ])
    .arg(video_path)
    .args([
        "-map",
        &map_spec,
        "-vn",
        "-sn",
        "-dn",
        "-af",
        af_filter,
        "-ar",
        &SAMPLE_RATE.to_string(),
        "-f",
        "s16le",
        "pipe:1",
    ]);

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("启动 ffmpeg 抽取音频失败：{e}"))?;

    if !output.status.success() && output.stdout.is_empty() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "音频轨道抽取失败".to_string()
        } else {
            format!("音频轨道抽取失败：{err}")
        });
    }

    let pcm = &output.stdout;
    let total_samples = pcm.len() / 2;
    let total_frames = total_samples / SAMPLES_PER_FRAME;
    if total_frames < 250 {
        return Err("可分析的音频片段过短（不足 5 秒），请跳到对话较多的位置再试".to_string());
    }

    let audio_vad = build_audio_vad(pcm, total_frames);
    let actual_win_sec = (total_frames as f64) * (FRAME_MS as f64 / 1000.0);

    let (best_offset, z_score, confidence) =
        correlate_audio_and_subtitles(&audio_vad, win_start, cues, MAX_LAG_SEC)?;

    // Round cleanly to 0.1s precision
    let rounded = (best_offset * 10.0).round() / 10.0;
    let clean_offset = if rounded.abs() < 0.05 { 0.0 } else { rounded };

    // Safety guardrail: refuse to apply noisy garbage if correlation peak is not statistically distinct
    let applied = z_score >= 2.0 && confidence >= 40;

    crate::diag_log::info(
        "sub_sync",
        &format!(
            "aligned ch={channels} anchor={anchor_sec:.1}s window={actual_win_sec:.1}s -> offset={clean_offset:+.1}s z={z_score:.2} conf={confidence}% applied={applied}"
        ),
    );

    let msg = if !applied {
        format!(
            "当前片段人声特征偏弱（置信度 {confidence}%），已保持原轴不变；建议切到对话段重试或在剧本页点「对齐到此」"
        )
    } else if clean_offset == 0.0 {
        format!("当前字幕已精准对齐（置信度 {confidence}%）")
    } else {
        format!("已自动对齐 {clean_offset:+.1}s（置信度 {confidence}%）")
    };

    Ok(AutoSyncResult {
        offset_sec: clean_offset,
        confidence,
        applied,
        window_sec: actual_win_sec,
        message: msg,
    })
}

/// Converts raw 8kHz mono s16le voice-band PCM into a normalized [0, 1] 20ms speech activity envelope.
fn build_audio_vad(pcm_bytes: &[u8], total_frames: usize) -> Vec<f32> {
    let mut energies = Vec::with_capacity(total_frames);
    for f in 0..total_frames {
        let base = f * SAMPLES_PER_FRAME * 2;
        let mut sum_sq = 0.0f64;
        for s in 0..SAMPLES_PER_FRAME {
            let idx = base + s * 2;
            let sample = i16::from_le_bytes([pcm_bytes[idx], pcm_bytes[idx + 1]]) as f64 / 32768.0;
            sum_sq += sample * sample;
        }
        let rms = (sum_sq / SAMPLES_PER_FRAME as f64).sqrt();
        energies.push((1.0 + rms * 80.0).ln() as f32);
    }

    let mut sorted = energies.clone();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let p25 = sorted[(sorted.len() * 25) / 100];
    let p85 = sorted[(sorted.len() * 85) / 100];
    let span = (p85 - p25).max(0.05);

    let raw_vad: Vec<f32> = energies
        .iter()
        .map(|&e| ((e - p25) / span).clamp(0.0, 1.0))
        .collect();

    let mut smooth = vec![0.0f32; total_frames];
    for i in 0..total_frames {
        let lo = i.saturating_sub(2);
        let hi = (i + 2).min(total_frames - 1);
        let mut acc = 0.0f32;
        for v in &raw_vad[lo..=hi] {
            acc += *v;
        }
        smooth[i] = acc / ((hi - lo + 1) as f32);
    }
    smooth
}

/// Coarse-to-fine normalized cross-correlation between `audio_vad` (starting at `win_start`)
/// and subtitle cue spans. Returns `(offset_sec, z_score, confidence_pct)`.
fn correlate_audio_and_subtitles(
    audio_vad: &[f32],
    win_start: f64,
    cues: &[SyncCueSpan],
    max_lag_sec: f64,
) -> Result<(f64, f64, u8), String> {
    let fps = 1000.0 / FRAME_MS as f64; // 50.0
    let n_audio = audio_vad.len();
    let max_lag_frames = (max_lag_sec * fps).round() as isize;
    let pad_frames = max_lag_frames as usize + 5;

    let sub_len = n_audio + pad_frames * 2;
    let sub_origin_sec = win_start - (pad_frames as f64 / fps);
    let mut sub_vad = vec![0.0f32; sub_len];

    let mut active_sub_frames = 0usize;
    for c in cues {
        // Ignore abnormally long ASS title banners / signs (>18s) so they don't blur dialogue timing
        if c.end_sec <= sub_origin_sec || c.end_sec - c.start_sec > 18.0 {
            continue;
        }
        let s_idx = ((c.start_sec - sub_origin_sec) * fps).floor() as isize;
        let e_idx = ((c.end_sec - sub_origin_sec) * fps).ceil() as isize;
        if s_idx >= sub_len as isize || e_idx <= 0 {
            continue;
        }
        let lo = s_idx.max(0) as usize;
        let hi = (e_idx.min(sub_len as isize)) as usize;
        for v in &mut sub_vad[lo..hi] {
            if *v == 0.0 {
                active_sub_frames += 1;
            }
            *v = 1.0;
        }
    }

    if active_sub_frames < 20 {
        return Err("当前时间段附近几乎没有字幕对白，请跳到对话密集处再试".to_string());
    }

    let a_mean: f32 = audio_vad.iter().sum::<f32>() / (n_audio as f32);
    let a_norm: Vec<f32> = audio_vad.iter().map(|&v| v - a_mean).collect();
    let a_energy: f64 = a_norm.iter().map(|&v| (v as f64) * (v as f64)).sum();
    if a_energy < 1e-3 {
        return Err("当前片段几乎无声或人声动态不足，请跳到对话处再试".to_string());
    }

    let s_mean: f32 = sub_vad.iter().sum::<f32>() / (sub_len as f32);
    let s_norm: Vec<f32> = sub_vad.iter().map(|&v| v - s_mean).collect();

    let score_at_lag = |lag: isize, stride: usize| -> f64 {
        let base_s = pad_frames as isize - lag;
        let mut dot = 0.0f64;
        let mut s_en = 0.0f64;
        let mut i = 0usize;
        while i < n_audio {
            let si = (base_s + i as isize) as usize;
            let a = a_norm[i] as f64;
            let s = s_norm[si] as f64;
            dot += a * s;
            s_en += s * s;
            i += stride;
        }
        let denom = ((a_energy / stride as f64) * s_en).sqrt();
        if denom > 1e-9 {
            dot / denom
        } else {
            0.0
        }
    };

    // Stage 1: Coarse scan every 100ms (5 frames) across [-max_lag, +max_lag]
    let coarse_step = 5isize;
    let mut coarse_scores: Vec<(isize, f64)> = Vec::new();
    let mut lag = -max_lag_frames;
    while lag <= max_lag_frames {
        coarse_scores.push((lag, score_at_lag(lag, 3)));
        lag += coarse_step;
    }

    let n_c = coarse_scores.len() as f64;
    let mean_c = coarse_scores.iter().map(|x| x.1).sum::<f64>() / n_c;
    let var_c = coarse_scores
        .iter()
        .map(|x| {
            let d = x.1 - mean_c;
            d * d
        })
        .sum::<f64>()
        / n_c;
    let std_c = var_c.sqrt().max(1e-6);

    let mut sorted_coarse = coarse_scores.clone();
    sorted_coarse.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut top_peaks: Vec<isize> = Vec::new();
    for (cand_lag, _) in sorted_coarse {
        if top_peaks.iter().all(|&p| (p - cand_lag).abs() >= 25) {
            top_peaks.push(cand_lag);
            if top_peaks.len() >= 3 {
                break;
            }
        }
    }

    // Stage 2: Fine 20ms scan (±0.5s) around top 3 coarse peaks
    let mut best_lag = 0isize;
    let mut best_score = f64::NEG_INFINITY;
    for center in top_peaks {
        let lo = (center - 25).max(-max_lag_frames);
        let hi = (center + 25).min(max_lag_frames);
        for fl in lo..=hi {
            let sc = score_at_lag(fl, 1);
            if sc > best_score {
                best_score = sc;
                best_lag = fl;
            }
        }
    }

    let z_score = (best_score - mean_c) / std_c;
    let raw_conf = if best_score <= 0.04 {
        12.0
    } else {
        ((z_score - 1.0) / 3.2 * 78.0 + best_score * 48.0).clamp(15.0, 99.0)
    };

    Ok((best_lag as f64 / fps, z_score, raw_conf.round() as u8))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synthesize_audio_vad(win_start: f64, win_dur: f64, speech_spans: &[(f64, f64)]) -> Vec<f32> {
        let fps = 1000.0 / FRAME_MS as f64;
        let n = (win_dur * fps) as usize;
        let mut out = vec![0.05f32; n];
        for &(s, e) in speech_spans {
            let lo = (((s - win_start) * fps).floor() as isize).max(0) as usize;
            let hi = (((e - win_start) * fps).ceil() as isize).clamp(0, n as isize) as usize;
            for v in &mut out[lo..hi] {
                *v = 0.92;
            }
        }
        out
    }

    #[test]
    fn cross_correlation_detects_positive_and_negative_offsets() {
        let true_speech = vec![
            (10.0, 13.2),
            (16.5, 19.8),
            (25.0, 28.4),
            (34.2, 39.0),
            (46.0, 49.5),
            (58.0, 62.1),
            (72.0, 76.4),
            (88.0, 93.0),
        ];
        let audio = synthesize_audio_vad(0.0, 110.0, &true_speech);

        let early_cues: Vec<SyncCueSpan> = true_speech
            .iter()
            .map(|&(s, e)| SyncCueSpan {
                start_sec: s - 2.4,
                end_sec: e - 2.4,
            })
            .collect();
        let (off1, z1, conf1) =
            correlate_audio_and_subtitles(&audio, 0.0, &early_cues, 20.0).unwrap();
        assert!((off1 - 2.4).abs() <= 0.05, "expected +2.4s, got {off1}");
        assert!(z1 >= 2.5 && conf1 >= 80, "expected high confidence, got z={z1} conf={conf1}");

        let late_cues: Vec<SyncCueSpan> = true_speech
            .iter()
            .map(|&(s, e)| SyncCueSpan {
                start_sec: s + 3.2,
                end_sec: e + 3.2,
            })
            .collect();
        let (off2, z2, conf2) =
            correlate_audio_and_subtitles(&audio, 0.0, &late_cues, 20.0).unwrap();
        assert!((off2 - (-3.2)).abs() <= 0.05, "expected -3.2s, got {off2}");
        assert!(z2 >= 2.5 && conf2 >= 80, "expected high confidence, got z={z2} conf={conf2}");
    }
}
