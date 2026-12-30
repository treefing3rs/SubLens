use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_LOG_BYTES: u64 = 1_500_000; // ~1.5 MB per file (x2 with .prev.log)

static LOG_DIR: OnceLock<Mutex<PathBuf>> = OnceLock::new();
static WRITE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn dir_cell() -> &'static Mutex<PathBuf> {
    LOG_DIR.get_or_init(|| Mutex::new(std::env::temp_dir().join("sublens").join("logs")))
}

fn write_lock() -> &'static Mutex<()> {
    WRITE_LOCK.get_or_init(|| Mutex::new(()))
}

/// Redirects diagnostic logs to `<data_dir>/logs/sublens.log`.
pub fn set_data_dir(data_dir: PathBuf) {
    let logs_dir = data_dir.join("logs");
    let _ = fs::create_dir_all(&logs_dir);
    if let Ok(mut guard) = dir_cell().lock() {
        *guard = logs_dir;
    }
}

pub fn log_file_path() -> PathBuf {
    dir_cell()
        .lock()
        .map(|g| g.join("sublens.log"))
        .unwrap_or_else(|_| std::env::temp_dir().join("sublens.log"))
}

pub fn write_entry(level: &str, scope: &str, message: &str) {
    let _guard = match write_lock().lock() {
        Ok(g) => g,
        Err(_) => return,
    };

    let path = log_file_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    // Rotate if current log exceeds size cap
    if let Ok(meta) = fs::metadata(&path) {
        if meta.len() >= MAX_LOG_BYTES {
            let prev = path.with_file_name("sublens.prev.log");
            let _ = fs::remove_file(&prev);
            let _ = fs::rename(&path, &prev);
        }
    }

    let ts = format_utc_now();
    let clean_msg = message.replace('\r', " ").replace('\n', " | ");
    let line = format!("[{ts}] [{level}] [{scope}] {clean_msg}\n");

    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = file.write_all(line.as_bytes());
    }
}

pub fn info(scope: &str, message: &str) {
    write_entry("INFO", scope, message);
}

pub fn warn(scope: &str, message: &str) {
    write_entry("WARN", scope, message);
}

pub fn error(scope: &str, message: &str) {
    write_entry("ERROR", scope, message);
}

pub fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic_info| {
        let loc = panic_info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".to_string());
        let payload = if let Some(s) = panic_info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = panic_info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "non-string panic payload".to_string()
        };
        error("rust:panic", &format!("PANIC at {loc}: {payload}"));
        prev(panic_info);
    }));
}

fn format_utc_now() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let h = rem / 3_600;
    let m = (rem % 3_600) / 60;
    let s = rem % 60;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{h:02}:{m:02}:{s:02}Z")
}

/// Howard Hinnant's civil-from-days algorithm (zero external deps).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m as u32, d as u32)
}
