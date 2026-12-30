use matroska_demuxer::{Frame, MatroskaFile, TrackType};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::BufReader;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedSubTrack {
    pub track_number: u64,
    pub codec: String,
    pub lang: Option<String>,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedSubtitle {
    pub file_name: String,
    pub content: String,
}

pub fn list_embedded_text_subs(video_path: &Path) -> Result<Vec<EmbeddedSubTrack>, String> {
    let ext = video_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if ext != "mkv" && ext != "webm" {
        return Ok(Vec::new());
    }

    let file = File::open(video_path).map_err(|e| format!("open mkv: {e}"))?;
    let mkv = MatroskaFile::open(BufReader::new(file)).map_err(|e| format!("parse mkv: {e}"))?;

    let mut tracks = Vec::new();
    for track in mkv.tracks() {
        if track.track_type() != TrackType::Subtitle {
            continue;
        }
        let codec = track.codec_id().to_string();
        if !matches!(codec.as_str(), "S_TEXT/ASS" | "S_TEXT/SSA" | "S_TEXT/UTF8") {
            continue;
        }
        tracks.push(EmbeddedSubTrack {
            track_number: track.track_number().get(),
            codec,
            lang: track.language().map(|s| s.to_string()),
            name: track.name().map(|s| s.to_string()),
        });
    }
    Ok(tracks)
}

pub fn extract_embedded_text_sub(
    video_path: &Path,
    target_track_number: Option<u64>,
) -> Result<Option<ExtractedSubtitle>, String> {
    let ext = video_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if ext != "mkv" && ext != "webm" {
        return Ok(None);
    }

    let file = File::open(video_path).map_err(|e| format!("open mkv: {e}"))?;
    let mut mkv =
        MatroskaFile::open(BufReader::new(file)).map_err(|e| format!("parse mkv: {e}"))?;

    let scale_ns = mkv.info().timestamp_scale().get() as f64;

    // Pick requested track or best text subtitle track
    let chosen = mkv
        .tracks()
        .iter()
        .filter(|t| {
            t.track_type() == TrackType::Subtitle
                && matches!(t.codec_id(), "S_TEXT/ASS" | "S_TEXT/SSA" | "S_TEXT/UTF8")
        })
        .find(|t| match target_track_number {
            Some(num) => t.track_number().get() == num,
            None => true,
        })
        .map(|t| {
            (
                t.track_number().get(),
                t.codec_id().to_string(),
                t.codec_private().map(|b| b.to_vec()),
                t.language().map(|s| s.to_string()),
            )
        });

    let Some((track_num, codec, codec_private, lang)) = chosen else {
        return Ok(None);
    };

    let is_ass = codec == "S_TEXT/ASS" || codec == "S_TEXT/SSA";
    let mut out = String::new();
    if is_ass {
        if let Some(priv_bytes) = codec_private {
            out.push_str(&String::from_utf8_lossy(&priv_bytes));
            if !out.ends_with('\n') {
                out.push('\n');
            }
            if !out.to_lowercase().contains("[events]") {
                out.push_str("[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n");
            }
        } else {
            out.push_str("[Script Info]\nScriptType: v4.00+\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n");
        }
    }

    let mut frame = Frame::default();
    let mut srt_idx = 1u32;

    while mkv
        .next_frame(&mut frame)
        .map_err(|e| format!("read mkv frame: {e}"))?
    {
        if frame.track != track_num {
            continue;
        }
        let start_sec = (frame.timestamp as f64) * scale_ns / 1_000_000_000.0;
        let dur_sec = frame
            .duration
            .map(|d| (d as f64) * scale_ns / 1_000_000_000.0)
            .unwrap_or(2.5);
        let end_sec = start_sec + dur_sec.max(0.2);
        let payload = String::from_utf8_lossy(&frame.data).trim().to_string();
        if payload.is_empty() {
            continue;
        }

        if is_ass {
            // MKV S_TEXT/ASS packet format: ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text
            let parts: Vec<&str> = payload.splitn(9, ',').collect();
            if parts.len() == 9 {
                let layer = parts[1];
                let style = parts[2];
                let name = parts[3];
                let ml = parts[4];
                let mr = parts[5];
                let mv = parts[6];
                let eff = parts[7];
                let text = parts[8];
                out.push_str(&format!(
                    "Dialogue: {},{},{},{},{},{},{},{},{},{}\n",
                    layer,
                    fmt_ass_time(start_sec),
                    fmt_ass_time(end_sec),
                    style,
                    name,
                    ml,
                    mr,
                    mv,
                    eff,
                    text
                ));
            }
        } else {
            out.push_str(&format!(
                "{}\n{} --> {}\n{}\n\n",
                srt_idx,
                fmt_srt_time(start_sec),
                fmt_srt_time(end_sec),
                payload
            ));
            srt_idx += 1;
        }
    }

    let ext_out = if is_ass { "ass" } else { "srt" };
    let lang_tag = lang.unwrap_or_else(|| "embedded".to_string());
    Ok(Some(ExtractedSubtitle {
        file_name: format!("embedded.{lang_tag}.{ext_out}"),
        content: out,
    }))
}

fn fmt_ass_time(sec: f64) -> String {
    let total_cs = (sec.max(0.0) * 100.0).round() as u64;
    let cs = total_cs % 100;
    let total_s = total_cs / 100;
    let s = total_s % 60;
    let m = (total_s / 60) % 60;
    let h = total_s / 3600;
    format!("{h}:{m:02}:{s:02}.{cs:02}")
}

fn fmt_srt_time(sec: f64) -> String {
    let total_ms = (sec.max(0.0) * 1000.0).round() as u64;
    let ms = total_ms % 1000;
    let total_s = total_ms / 1000;
    let s = total_s % 60;
    let m = (total_s / 60) % 60;
    let h = total_s / 3600;
    format!("{h:02}:{m:02}:{s:02},{ms:03}")
}
