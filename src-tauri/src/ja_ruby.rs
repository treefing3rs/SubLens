use lindera::dictionary::load_dictionary;
use lindera::mode::Mode;
use lindera::segmenter::Segmenter;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RubySegment {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reading: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawToken {
    pub surface: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lemma: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pos: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ruby: Option<Vec<RubySegment>>,
    pub selectable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleCandidate {
    pub file_path: String,
    pub file_name: String,
    pub score: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryItem {
    pub path: String,
    pub name: String,
    pub kind: String, // "dir" | "video" | "subtitle"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<i64>,
}

static JA_SEGMENTER: OnceLock<Result<Segmenter, String>> = OnceLock::new();

fn get_segmenter() -> Result<&'static Segmenter, String> {
    let res = JA_SEGMENTER.get_or_init(|| {
        let dict = load_dictionary("embedded://ipadic")
            .map_err(|e| format!("failed to load embedded ipadic: {e}"))?;
        Ok(Segmenter::new(Mode::Normal, dict, None))
    });
    res.as_ref().map_err(|e| e.clone())
}

fn is_kanji(c: char) -> bool {
    matches!(c as u32, 0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0xF900..=0xFAFF | 0x3005 | 0x3006)
}

fn is_hiragana(c: char) -> bool {
    matches!(c as u32, 0x3041..=0x3096)
}

fn is_katakana(c: char) -> bool {
    matches!(c as u32, 0x30A1..=0x30F6)
}

fn katakana_to_hiragana(s: &str) -> String {
    s.chars()
        .map(|c| {
            let code = c as u32;
            if (0x30A1..=0x30F6).contains(&code) {
                char::from_u32(code - 0x60).unwrap_or(c)
            } else {
                c
            }
        })
        .collect()
}

fn is_punctuation_or_space(s: &str) -> bool {
    s.chars().all(|c| {
        c.is_whitespace()
            || c.is_ascii_punctuation()
            || matches!(
                c,
                '、' | '。' | '！' | '？' | '「' | '」' | '『' | '』' | '（' | '）' | '【'
                    | '】' | '・' | '…' | '―' | '—' | '～' | '〜' | '　' | '♪' | '♫'
            )
    })
}

/// Aligns kanji runs in `surface` with their hiragana `reading` so okurigana are not annotated.
fn build_ruby_segments(surface: &str, reading_hira: &str) -> Option<Vec<RubySegment>> {
    if !surface.chars().any(is_kanji) || reading_hira.is_empty() || reading_hira == "*" {
        return None;
    }

    let surf_chars: Vec<char> = surface.chars().collect();
    let read_chars: Vec<char> = reading_hira.chars().collect();

    // Trim matching leading kana
    let mut s_start = 0usize;
    let mut r_start = 0usize;
    while s_start < surf_chars.len() && r_start < read_chars.len() {
        let sc = surf_chars[s_start];
        if !is_kanji(sc) && (is_hiragana(sc) || is_katakana(sc)) {
            let sh = katakana_to_hiragana(&sc.to_string());
            if sh.chars().next() == Some(read_chars[r_start]) {
                s_start += 1;
                r_start += 1;
                continue;
            }
        }
        break;
    }

    // Trim matching trailing kana (okurigana)
    let mut s_end = surf_chars.len();
    let mut r_end = read_chars.len();
    while s_end > s_start && r_end > r_start {
        let sc = surf_chars[s_end - 1];
        if !is_kanji(sc) && (is_hiragana(sc) || is_katakana(sc)) {
            let sh = katakana_to_hiragana(&sc.to_string());
            if sh.chars().next() == Some(read_chars[r_end - 1]) {
                s_end -= 1;
                r_end -= 1;
                continue;
            }
        }
        break;
    }

    let mut segments = Vec::new();
    if s_start > 0 {
        segments.push(RubySegment {
            text: surf_chars[..s_start].iter().collect(),
            reading: None,
        });
    }
    if s_end > s_start {
        let mid_text: String = surf_chars[s_start..s_end].iter().collect();
        let mid_read: String = read_chars[r_start..r_end].iter().collect();
        segments.push(RubySegment {
            text: mid_text,
            reading: if mid_read.is_empty() {
                None
            } else {
                Some(mid_read)
            },
        });
    }
    if s_end < surf_chars.len() {
        segments.push(RubySegment {
            text: surf_chars[s_end..].iter().collect(),
            reading: None,
        });
    }

    if segments.iter().any(|seg| seg.reading.is_some()) {
        Some(segments)
    } else {
        None
    }
}

pub fn tokenize_japanese_batch(lines: &[String]) -> Result<Vec<Vec<RawToken>>, String> {
    let segmenter = get_segmenter()?;
    let mut out = Vec::with_capacity(lines.len());

    for line in lines {
        if line.trim().is_empty() {
            out.push(Vec::new());
            continue;
        }
        let mut tokens = segmenter
            .segment(Cow::Borrowed(line.as_str()))
            .map_err(|e| format!("lindera segment error: {e}"))?;

        let mut line_tokens = Vec::with_capacity(tokens.len());
        for tok in tokens.iter_mut() {
            let surface = tok.surface.as_ref().to_string();
            let details: Vec<String> = tok
                .details()
                .iter()
                .map(|d| d.to_string())
                .collect();

            let pos = details.first().cloned().filter(|s| s != "*" && !s.is_empty());
            let lemma = details
                .get(6)
                .cloned()
                .filter(|s| s != "*" && !s.is_empty());
            let reading_raw = details.get(7).map(|s| s.as_str()).unwrap_or("");
            let reading_hira = katakana_to_hiragana(reading_raw);
            let ruby = build_ruby_segments(&surface, &reading_hira);
            let selectable = !is_punctuation_or_space(&surface);

            line_tokens.push(RawToken {
                surface,
                lemma,
                pos,
                ruby,
                selectable,
            });
        }
        out.push(line_tokens);
    }

    Ok(out)
}

/// Auto-detects UTF-8 / UTF-16 / GB18030 / Shift-JIS and decodes a subtitle file cleanly.
pub fn read_text_file_auto(path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("read file {}: {e}", path.display()))?;

    // BOM checks
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Ok(String::from_utf8_lossy(&bytes[3..]).into_owned());
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (cow, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return Ok(cow.into_owned());
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (cow, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return Ok(cow.into_owned());
    }

    // Strict UTF-8 first
    if let Ok(s) = std::str::from_utf8(&bytes) {
        return Ok(s.to_string());
    }

    // Try Shift-JIS vs GB18030 by minimal replacement errors
    let (sjis, _, sjis_err) = encoding_rs::SHIFT_JIS.decode(&bytes);
    let (gb, _, gb_err) = encoding_rs::GB18030.decode(&bytes);
    if !gb_err && sjis_err {
        return Ok(gb.into_owned());
    }
    if !sjis_err && gb_err {
        return Ok(sjis.into_owned());
    }
    // Prefer GB18030 for bilingual Chinese/English/Japanese packs when ambiguous
    Ok(gb.into_owned())
}

fn extract_episode_number(s: &str) -> Option<u32> {
    let lower = s.to_lowercase();
    let bytes = lower.as_bytes();
    // Look for SxxEyy or Eyy
    for i in 0..bytes.len() {
        if bytes[i] == b'e' && i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit() {
            let prev_ok = i == 0
                || !bytes[i - 1].is_ascii_alphabetic()
                || (i >= 2 && bytes[i - 1].is_ascii_digit());
            if prev_ok {
                let mut end = i + 1;
                while end < bytes.len() && bytes[end].is_ascii_digit() {
                    end += 1;
                }
                if let Ok(n) = lower[i + 1..end].parse::<u32>() {
                    if n > 0 && n < 2000 {
                        return Some(n);
                    }
                }
            }
        }
    }
    // Look for " - 01 " or "[01]"
    let chars: Vec<char> = lower.chars().collect();
    for i in 0..chars.len() {
        if chars[i] == '[' || (chars[i] == '-' && i > 0 && chars[i - 1] == ' ') {
            let mut j = i + 1;
            while j < chars.len() && chars[j] == ' ' {
                j += 1;
            }
            let start = j;
            while j < chars.len() && chars[j].is_ascii_digit() {
                j += 1;
            }
            if j > start && j - start <= 3 {
                let next_ok = j == chars.len()
                    || matches!(chars[j], ']' | ' ' | '.' | '_' | 'v');
                if next_ok {
                    let digits: String = chars[start..j].iter().collect();
                    if let Ok(n) = digits.parse::<u32>() {
                        if n > 0 && n < 1000 {
                            return Some(n);
                        }
                    }
                }
            }
        }
    }
    None
}

pub fn scan_sibling_subtitles(video_path: &Path) -> Result<Vec<SubtitleCandidate>, String> {
    let parent = video_path
        .parent()
        .ok_or_else(|| "video path has no parent directory".to_string())?;
    let video_stem = video_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    let video_ep = extract_episode_number(&video_stem);

    // Scan parent directory + immediate subdirectories (e.g. Subs/, Subtitles/)
    let mut search_dirs: Vec<PathBuf> = vec![parent.to_path_buf()];
    if let Ok(entries) = std::fs::read_dir(parent) {
        for e in entries.flatten() {
            let p = e.path();
            if p.is_dir() {
                let dname = e.file_name().to_string_lossy().to_lowercase();
                if dname.starts_with('.') || dname == "_subs_raw" {
                    continue;
                }
                search_dirs.push(p.clone());
                // If it's a Subs folder, also peek one level deeper for per-episode folders
                if dname == "subs" || dname == "subtitles" {
                    if let Ok(sub_entries) = std::fs::read_dir(&p) {
                        for se in sub_entries.flatten() {
                            let sp = se.path();
                            if sp.is_dir() {
                                let sname = se.file_name().to_string_lossy().to_lowercase();
                                if !video_stem.is_empty() && sname.contains(&video_stem) {
                                    search_dirs.push(sp);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let mut candidates = Vec::new();
    for dir in search_dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if !matches!(ext.as_str(), "ass" | "ssa" | "srt" | "vtt") {
                continue;
            }
            let file_name = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();
            let lower_name = file_name.to_lowercase();
            let sub_ep = extract_episode_number(&lower_name);

            let mut score = 0i32;
            if !video_stem.is_empty() && lower_name.starts_with(&video_stem) {
                score += 120;
            } else if !video_stem.is_empty() && lower_name.contains(&video_stem) {
                score += 80;
            }
            if let (Some(ve), Some(se)) = (video_ep, sub_ep) {
                if ve == se {
                    score += 90;
                } else {
                    score -= 60;
                }
            }
            if lower_name.contains("en-zh")
                || lower_name.contains("scjp")
                || lower_name.contains("jpsc")
                || lower_name.contains("bilingual")
            {
                score += 25;
            }
            if ext == "ass" {
                score += 10;
            }
            candidates.push(SubtitleCandidate {
                file_path: path.to_string_lossy().into_owned(),
                file_name,
                score,
            });
        }
    }

    candidates.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.file_name.cmp(&b.file_name)));
    Ok(candidates)
}

fn is_windows_hidden_or_system(meta: &std::fs::Metadata) -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
        let attrs = meta.file_attributes();
        (attrs & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)) != 0
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = meta;
        false
    }
}

pub fn is_path_or_ancestor_hidden(path: &Path) -> bool {
    let mut cur = Some(path);
    while let Some(p) = cur {
        // Stop before drive/volume root (e.g. `C:\`), because NTFS volume roots often carry SYSTEM+HIDDEN bits
        if p.parent().is_none() {
            break;
        }
        if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
            if name.starts_with('.')
                || name.starts_with('$')
                || name.eq_ignore_ascii_case("System Volume Information")
            {
                return true;
            }
        }
        if let Ok(meta) = std::fs::metadata(p) {
            if is_windows_hidden_or_system(&meta) {
                return true;
            }
        }
        cur = p.parent();
    }
    false
}

pub fn list_media_directory(
    dir_path: &Path,
    include_hidden: bool,
) -> Result<Vec<DirEntryItem>, String> {
    let entries = std::fs::read_dir(dir_path)
        .map_err(|e| format!("无法读取目录 {}: {e}", dir_path.display()))?;
    let mut dirs = Vec::new();
    let mut videos = Vec::new();
    let mut subs = Vec::new();

    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        // Always hide dot-folders (.sublens, .agent, .git) and Windows system folders
        if name.starts_with('.')
            || name.starts_with('$')
            || name.eq_ignore_ascii_case("System Volume Information")
        {
            continue;
        }
        let meta_opt = entry.metadata().ok();
        if !include_hidden {
            if let Some(ref meta) = meta_opt {
                if is_windows_hidden_or_system(meta) {
                    continue;
                }
            }
        }
        let modified_ms = meta_opt
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64);
        let path_str = path.to_string_lossy().into_owned();
        if path.is_dir() {
            dirs.push(DirEntryItem {
                path: path_str,
                name,
                kind: "dir".to_string(),
                modified_ms,
            });
        } else if path.is_file() {
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if matches!(
                ext.as_str(),
                "mkv" | "mp4" | "mov" | "webm" | "avi" | "m4v" | "ts" | "wmv"
            ) {
                videos.push(DirEntryItem {
                    path: path_str,
                    name,
                    kind: "video".to_string(),
                    modified_ms,
                });
            } else if matches!(ext.as_str(), "ass" | "srt" | "ssa" | "vtt") {
                subs.push(DirEntryItem {
                    path: path_str,
                    name,
                    kind: "subtitle".to_string(),
                    modified_ms,
                });
            }
        }
    }

    dirs.sort_by(|a, b| natord::compare_ignore_case(&a.name, &b.name));
    videos.sort_by(|a, b| natord::compare_ignore_case(&a.name, &b.name));
    subs.sort_by(|a, b| natord::compare_ignore_case(&a.name, &b.name));

    let mut result = Vec::with_capacity(dirs.len() + videos.len() + subs.len());
    result.extend(dirs);
    result.extend(videos);
    result.extend(subs);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_japanese_furigana_and_lemma() {
        let lines = vec!["図書館でご飯を食べた。".to_string()];
        let result = tokenize_japanese_batch(&lines).expect("tokenize ja");
        let tokens = &result[0];
        let toshokan = tokens.iter().find(|t| t.surface == "図書館").expect("図書館 token");
        let ruby = toshokan.ruby.as_ref().expect("図書館 ruby");
        assert_eq!(ruby.len(), 1);
        assert_eq!(ruby[0].text, "図書館");
        assert_eq!(ruby[0].reading.as_deref(), Some("としょかん"));

        let tabe = tokens.iter().find(|t| t.surface == "食べ").expect("食べ token");
        assert_eq!(tabe.lemma.as_deref(), Some("食べる"));
        let tabe_ruby = tabe.ruby.as_ref().expect("食べ ruby");
        assert_eq!(tabe_ruby[0].text, "食");
        assert_eq!(tabe_ruby[0].reading.as_deref(), Some("た"));
        assert_eq!(tabe_ruby[1].text, "べ");
        assert_eq!(tabe_ruby[1].reading, None);
    }
}

