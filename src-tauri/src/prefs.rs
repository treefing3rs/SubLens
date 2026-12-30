use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Mutex;

pub struct PrefsStore {
    path: PathBuf,
    lock: Mutex<()>,
}

impl PrefsStore {
    pub fn open(app_local_data_dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&app_local_data_dir);
        let path = app_local_data_dir.join("prefs.json");
        Self {
            path,
            lock: Mutex::new(()),
        }
    }

    pub fn load(&self) -> Result<Value, String> {
        let _g = self.lock.lock().map_err(|e| e.to_string())?;
        if !self.path.is_file() {
            return Ok(json!({}));
        }
        let raw = std::fs::read_to_string(&self.path)
            .map_err(|e| format!("read prefs.json: {e}"))?;
        match serde_json::from_str::<Value>(&raw) {
            Ok(v) if v.is_object() => Ok(v),
            Ok(_) => Ok(json!({})),
            Err(e) => {
                crate::diag_log::warn("prefs", &format!("corrupted prefs.json, using defaults: {e}"));
                Ok(json!({}))
            }
        }
    }

    pub fn save(&self, value: &Value) -> Result<(), String> {
        let _g = self.lock.lock().map_err(|e| e.to_string())?;
        self.write_atomic(value)
    }

    /// Atomically reads, mutates, and writes `prefs.json` under the store mutex so
    /// concurrent desktop/LAN updates never clobber each other or lose secrets.
    pub fn update_atomic<F>(&self, mutator: F) -> Result<Value, String>
    where
        F: FnOnce(&mut Value),
    {
        let _g = self.lock.lock().map_err(|e| e.to_string())?;
        let mut current = if self.path.is_file() {
            std::fs::read_to_string(&self.path)
                .ok()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .filter(|v| v.is_object())
                .unwrap_or_else(|| json!({}))
        } else {
            json!({})
        };
        mutator(&mut current);
        self.write_atomic(&current)?;
        Ok(current)
    }

    /// Saves frontend-managed preferences while preserving backend-only secrets (`lanPin`, `lanToken`)
    /// so desktop prefs updates never reset the iPhone pairing token.
    pub fn save_preserving_secrets(&self, incoming: &Value) -> Result<(), String> {
        let _g = self.lock.lock().map_err(|e| e.to_string())?;
        let existing = if self.path.is_file() {
            std::fs::read_to_string(&self.path)
                .ok()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .unwrap_or_else(|| json!({}))
        } else {
            json!({})
        };

        let mut merged = incoming.clone();
        if let (Some(dst), Some(src)) = (merged.as_object_mut(), existing.as_object()) {
            for secret_key in ["lanPin", "lanToken"] {
                if !dst.contains_key(secret_key) {
                    if let Some(v) = src.get(secret_key) {
                        dst.insert(secret_key.to_string(), v.clone());
                    }
                }
            }
        }
        self.write_atomic(&merged)
    }

    fn write_atomic(&self, value: &Value) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let serialized = serde_json::to_string_pretty(value)
            .map_err(|e| format!("serialize prefs: {e}"))?;
        // Atomic temp-file write + replace so abrupt shutdown never corrupts prefs.json
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, serialized.as_bytes())
            .map_err(|e| format!("write prefs tmp: {e}"))?;
        if std::fs::rename(&tmp, &self.path).is_err() {
            std::fs::copy(&tmp, &self.path)
                .map_err(|e| format!("copy prefs tmp: {e}"))?;
            let _ = std::fs::remove_file(&tmp);
        }
        Ok(())
    }
}
