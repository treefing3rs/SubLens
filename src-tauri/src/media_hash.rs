use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

const CHUNK_BYTES: usize = 65_536; // 64 KB head + 64 KB tail = 128 KB total (~0.3ms on SSD)

/// Computes a fast, content-addressed fingerprint from exact file size + head 64KB + tail 64KB.
/// Independent of filename or folder location so Windows / Agent reorganization never breaks links.
pub fn compute_fast_hash(path: &Path) -> Result<(u64, String), String> {
    let mut file = File::open(path).map_err(|e| format!("open for hash {}: {e}", path.display()))?;
    let meta = file.metadata().map_err(|e| format!("stat {}: {e}", path.display()))?;
    let size = meta.len();

    let mut h1: u64 = 0xcbf2_9ce4_8422_2325 ^ size;
    let mut h2: u64 = 0x1000_0000_01b3_cafe ^ size.rotate_left(17);

    let mut buf = vec![0u8; CHUNK_BYTES];
    let head_len = read_up_to(&mut file, &mut buf)?;
    mix_bytes(&mut h1, &mut h2, &buf[..head_len]);

    if size > CHUNK_BYTES as u64 {
        let tail_start = size.saturating_sub(CHUNK_BYTES as u64);
        file.seek(SeekFrom::Start(tail_start))
            .map_err(|e| format!("seek tail {}: {e}", path.display()))?;
        let tail_len = read_up_to(&mut file, &mut buf)?;
        mix_bytes(&mut h1, &mut h2, &buf[..tail_len]);
    }

    let digest = format!("{size:x}-{h1:016x}{h2:016x}");
    Ok((size, digest))
}

fn read_up_to(file: &mut File, buf: &mut [u8]) -> Result<usize, String> {
    let mut total = 0usize;
    while total < buf.len() {
        match file.read(&mut buf[total..]) {
            Ok(0) => break,
            Ok(n) => total += n,
            Err(e) => return Err(format!("read hash chunk: {e}")),
        }
    }
    Ok(total)
}

#[inline]
fn mix_bytes(h1: &mut u64, h2: &mut u64, bytes: &[u8]) {
    const FNV_PRIME_1: u64 = 0x0000_0100_0000_01b3;
    const FNV_PRIME_2: u64 = 0x9e37_79b9_7f4a_7c15;
    for &b in bytes {
        *h1 ^= b as u64;
        *h1 = h1.wrapping_mul(FNV_PRIME_1);
        *h2 = h2.rotate_left(5) ^ (b as u64);
        *h2 = h2.wrapping_mul(FNV_PRIME_2);
    }
}

fn is_video_file(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    matches!(
        ext.as_str(),
        "mkv" | "mp4" | "mov" | "webm" | "avi" | "m4v" | "ts" | "wmv"
    )
}

/// Scans `root_dir` for a moved/renamed video matching `(expected_size, expected_hash)`.
/// Filters by exact byte size first (pure metadata, ~15ms for thousands of files),
/// then verifies the 128KB content hash only on size-matched candidates.
pub fn locate_moved_video(
    root_dir: &Path,
    expected_size: u64,
    expected_hash: &str,
) -> Option<PathBuf> {
    if expected_size == 0 || expected_hash.is_empty() || !root_dir.is_dir() {
        return None;
    }

    let mut stack = vec![root_dir.to_path_buf()];
    let mut visited_dirs = 0usize;
    const MAX_DIRS: usize = 4_000;

    while let Some(dir) = stack.pop() {
        visited_dirs += 1;
        if visited_dirs > MAX_DIRS {
            break;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.')
                || name.starts_with('$')
                || name.eq_ignore_ascii_case("System Volume Information")
            {
                continue;
            }
            let path = entry.path();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() {
                stack.push(path);
            } else if meta.is_file() && meta.len() == expected_size && is_video_file(&path) {
                if let Ok((_, h)) = compute_fast_hash(&path) {
                    if h == expected_hash {
                        return Some(path);
                    }
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fast_hash_survives_rename_and_move() {
        let base = std::env::temp_dir().join(format!("sublens_hash_test_{}", uuid::Uuid::new_v4()));
        let sub_a = base.join("Season 1");
        let sub_b = base.join("Archive").join("Renamed");
        std::fs::create_dir_all(&sub_a).unwrap();
        std::fs::create_dir_all(&sub_b).unwrap();

        let file_a = sub_a.join("[VCB] Test 01.mkv");
        let mut payload = vec![0u8; 200_000];
        for (i, b) in payload.iter_mut().enumerate() {
            *b = ((i * 31 + 7) % 251) as u8;
        }
        std::fs::write(&file_a, &payload).unwrap();

        let (size1, hash1) = compute_fast_hash(&file_a).unwrap();
        let file_b = sub_b.join("Test S01E01.mkv");
        std::fs::rename(&file_a, &file_b).unwrap();

        let (size2, hash2) = compute_fast_hash(&file_b).unwrap();
        assert_eq!(size1, size2);
        assert_eq!(hash1, hash2);

        let found = locate_moved_video(&base, size1, &hash1);
        assert_eq!(found.as_deref(), Some(file_b.as_path()));

        let _ = std::fs::remove_dir_all(&base);
    }
}
