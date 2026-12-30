use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub media_path: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub season: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub episode: Option<u32>,
    pub last_position_sec: f64,
    pub duration_sec: f64,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sub_offset_sec: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedNote {
    pub id: String,
    pub media_path: String,
    pub media_title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub season: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub episode: Option<u32>,
    pub timestamp_sec: f64,
    pub selected_text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lemma: Option<String>,
    pub sentence_primary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sentence_secondary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ai_summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_image_path: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredChatMessage {
    pub id: String,
    pub episode_key: String,
    pub role: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_steps_json: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attached_frame_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cue_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timestamp_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected_text: Option<String>,
    pub created_at: i64,
}

struct StorageInner {
    conn: Connection,
    data_dir: PathBuf,
}

pub struct Storage {
    inner: Mutex<StorageInner>,
}

impl Storage {
    pub fn open(data_dir: PathBuf) -> Result<Self, String> {
        let conn = open_and_init(&data_dir)?;
        Ok(Self {
            inner: Mutex::new(StorageInner { conn, data_dir }),
        })
    }

    /// Switches storage root to `<media_root>\.sublens` so progress, notes, chats,
    /// and frame screenshots live alongside the user's media library instead of C: drive.
    pub fn switch_root(&self, media_root: PathBuf) -> Result<String, String> {
        let target_dir = media_root.join(".sublens");
        let conn = open_and_init(&target_dir)?;
        let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
        guard.conn = conn;
        guard.data_dir = target_dir.clone();
        Ok(target_dir.to_string_lossy().into_owned())
    }

    pub fn data_dir(&self) -> PathBuf {
        self.inner
            .lock()
            .map(|g| g.data_dir.clone())
            .unwrap_or_else(|_| std::env::temp_dir().join("sublens"))
    }

    pub fn frames_dir(&self) -> PathBuf {
        let d = self.data_dir().join("frames");
        let _ = std::fs::create_dir_all(&d);
        d
    }

    pub fn save_progress(&self, entry: &HistoryEntry) -> Result<(), String> {
        // Fast-path: avoid re-reading 128KB from disk every 5s if this path already has a stored media_hash
        let already_hashed = {
            let guard = self.inner.lock().map_err(|e| e.to_string())?;
            guard
                .conn
                .query_row(
                    "SELECT media_hash FROM history WHERE media_path = ?1 AND media_hash IS NOT NULL AND media_hash != ''",
                    params![entry.media_path],
                    |row| row.get::<_, String>(0),
                )
                .ok()
                .is_some()
        };
        let (media_size, media_hash) = if already_hashed {
            (None, None)
        } else {
            crate::media_hash::compute_fast_hash(std::path::Path::new(&entry.media_path))
                .map(|(sz, h)| (Some(sz as i64), Some(h)))
                .unwrap_or((None, None))
        };
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        guard
            .conn
            .execute(
                r#"
            INSERT INTO history (media_path, title, season, episode, last_position_sec, duration_sec, updated_at, media_hash, media_size, sub_offset_sec)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, COALESCE(?10, 0))
            ON CONFLICT(media_path) DO UPDATE SET
                title = excluded.title,
                season = excluded.season,
                episode = excluded.episode,
                last_position_sec = excluded.last_position_sec,
                duration_sec = excluded.duration_sec,
                updated_at = excluded.updated_at,
                media_hash = COALESCE(excluded.media_hash, history.media_hash),
                media_size = COALESCE(excluded.media_size, history.media_size),
                sub_offset_sec = COALESCE(?10, history.sub_offset_sec)
            "#,
                params![
                    entry.media_path,
                    entry.title,
                    entry.season,
                    entry.episode,
                    entry.last_position_sec,
                    entry.duration_sec,
                    entry.updated_at,
                    media_hash,
                    media_size,
                    entry.sub_offset_sec
                ],
            )
            .map_err(|e| format!("save progress: {e}"))?;
        Ok(())
    }

    /// Saves a video's subtitle timing offset directly onto its content-hashed `history` row
    /// so renaming or moving the video (by Windows or an external Agent) NEVER resets the offset.
    pub fn save_sub_offset(
        &self,
        media_path: &str,
        title: &str,
        season: Option<u32>,
        episode: Option<u32>,
        offset_sec: f64,
        updated_at: i64,
    ) -> Result<(), String> {
        let (media_size, media_hash) = crate::media_hash::compute_fast_hash(
            std::path::Path::new(media_path),
        )
        .map(|(sz, h)| (Some(sz as i64), Some(h)))
        .unwrap_or((None, None));
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        guard
            .conn
            .execute(
                r#"
            INSERT INTO history (media_path, title, season, episode, last_position_sec, duration_sec, updated_at, media_hash, media_size, sub_offset_sec)
            VALUES (?1, ?2, ?3, ?4, 0, 0, ?5, ?6, ?7, ?8)
            ON CONFLICT(media_path) DO UPDATE SET
                sub_offset_sec = excluded.sub_offset_sec,
                media_hash = COALESCE(excluded.media_hash, history.media_hash),
                media_size = COALESCE(excluded.media_size, history.media_size)
            "#,
                params![
                    media_path,
                    title,
                    season,
                    episode,
                    updated_at,
                    media_hash,
                    media_size,
                    offset_sec
                ],
            )
            .map_err(|e| format!("save sub offset: {e}"))?;
        Ok(())
    }

    pub fn get_history(&self, limit: usize) -> Result<Vec<HistoryEntry>, String> {
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        let mut stmt = guard
            .conn
            .prepare(
                "SELECT media_path, title, season, episode, last_position_sec, duration_sec, updated_at, COALESCE(sub_offset_sec, 0)
                 FROM history ORDER BY updated_at DESC LIMIT ?1",
            )
            .map_err(|e| format!("prepare history: {e}"))?;
        let rows = stmt
            .query_map(params![limit as i64], |row| {
                let off: f64 = row.get(7)?;
                Ok(HistoryEntry {
                    media_path: row.get(0)?,
                    title: row.get(1)?,
                    season: row.get(2)?,
                    episode: row.get(3)?,
                    last_position_sec: row.get(4)?,
                    duration_sec: row.get(5)?,
                    updated_at: row.get(6)?,
                    sub_offset_sec: if off.abs() >= 0.01 { Some(off) } else { None },
                })
            })
            .map_err(|e| format!("query history: {e}"))?;

        let mut items = Vec::new();
        for r in rows {
            items.push(r.map_err(|e| e.to_string())?);
        }
        Ok(items)
    }

    pub fn get_progress(&self, media_path: &str) -> Result<Option<f64>, String> {
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        let mut stmt = guard
            .conn
            .prepare("SELECT last_position_sec FROM history WHERE media_path = ?1")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![media_path]).map_err(|e| e.to_string())?;
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let pos: f64 = row.get(0).map_err(|e| e.to_string())?;
            Ok(Some(pos))
        } else {
            Ok(None)
        }
    }

    pub fn get_episode_session(&self, episode_key: &str) -> Result<Option<String>, String> {
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        let mut stmt = guard
            .conn
            .prepare("SELECT conversation_id FROM episode_sessions WHERE episode_key = ?1")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![episode_key]).map_err(|e| e.to_string())?;
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            Ok(Some(row.get(0).map_err(|e| e.to_string())?))
        } else {
            Ok(None)
        }
    }

    pub fn set_episode_session(
        &self,
        episode_key: &str,
        conversation_id: &str,
        updated_at: i64,
    ) -> Result<(), String> {
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        let existing_hash = lookup_hash_for_episode_key(&guard.conn, episode_key);
        guard
            .conn
            .execute(
                r#"
            INSERT INTO episode_sessions (episode_key, conversation_id, updated_at, media_hash)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(episode_key) DO UPDATE SET
                conversation_id = excluded.conversation_id,
                updated_at = excluded.updated_at,
                media_hash = COALESCE(excluded.media_hash, episode_sessions.media_hash)
            "#,
                params![episode_key, conversation_id, updated_at, existing_hash],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_episode_session(&self, episode_key: &str) -> Result<(), String> {
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        guard
            .conn
            .execute(
                "DELETE FROM episode_sessions WHERE episode_key = ?1",
                params![episode_key],
            )
            .map_err(|e| e.to_string())?;
        guard
            .conn
            .execute(
                "DELETE FROM chat_messages WHERE episode_key = ?1",
                params![episode_key],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Lightweight recall/edit support: deletes messages at or after `from_created_at`
    /// and unbinds the stale `conversation_id` so the next turn starts cleanly without
    /// the recalled message polluting AI memory (zero extra tables or orphan records).
    pub fn truncate_chat_from(&self, episode_key: &str, from_created_at: i64) -> Result<(), String> {
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        guard
            .conn
            .execute(
                "DELETE FROM chat_messages WHERE episode_key = ?1 AND created_at >= ?2",
                params![episode_key, from_created_at],
            )
            .map_err(|e| e.to_string())?;
        guard
            .conn
            .execute(
                "DELETE FROM episode_sessions WHERE episode_key = ?1",
                params![episode_key],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn save_chat_message(&self, msg: &StoredChatMessage) -> Result<(), String> {
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        let existing_hash = lookup_hash_for_episode_key(&guard.conn, &msg.episode_key);
        guard
            .conn
            .execute(
                r#"
            INSERT INTO chat_messages (
                id, episode_key, role, content, model, duration_sec, thinking_tokens,
                tool_steps_json, attached_frame_path, cue_id, timestamp_sec, selected_text, created_at, media_hash
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
            ON CONFLICT(id) DO UPDATE SET
                content = excluded.content,
                model = excluded.model,
                duration_sec = excluded.duration_sec,
                thinking_tokens = excluded.thinking_tokens,
                tool_steps_json = excluded.tool_steps_json,
                media_hash = COALESCE(excluded.media_hash, chat_messages.media_hash)
            "#,
                params![
                    msg.id,
                    msg.episode_key,
                    msg.role,
                    msg.content,
                    msg.model,
                    msg.duration_sec,
                    msg.thinking_tokens,
                    msg.tool_steps_json,
                    msg.attached_frame_path,
                    msg.cue_id,
                    msg.timestamp_sec,
                    msg.selected_text,
                    msg.created_at,
                    existing_hash
                ],
            )
            .map_err(|e| format!("save chat message: {e}"))?;
        Ok(())
    }

    pub fn list_chat_messages(&self, episode_key: &str) -> Result<Vec<StoredChatMessage>, String> {
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        let mut stmt = guard
            .conn
            .prepare(
                "SELECT id, episode_key, role, content, model, duration_sec, thinking_tokens,
                        tool_steps_json, attached_frame_path, cue_id, timestamp_sec, selected_text, created_at
                 FROM chat_messages WHERE episode_key = ?1 ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![episode_key], |row| {
                Ok(StoredChatMessage {
                    id: row.get(0)?,
                    episode_key: row.get(1)?,
                    role: row.get(2)?,
                    content: row.get(3)?,
                    model: row.get(4)?,
                    duration_sec: row.get(5)?,
                    thinking_tokens: row.get(6)?,
                    tool_steps_json: row.get(7)?,
                    attached_frame_path: row.get(8)?,
                    cue_id: row.get(9)?,
                    timestamp_sec: row.get(10)?,
                    selected_text: row.get(11)?,
                    created_at: row.get(12)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut items = Vec::new();
        for r in rows {
            items.push(r.map_err(|e| e.to_string())?);
        }
        Ok(items)
    }

    pub fn save_note(&self, note: &SavedNote) -> Result<(), String> {
        let (media_size, media_hash) = crate::media_hash::compute_fast_hash(
            std::path::Path::new(&note.media_path),
        )
        .map(|(sz, h)| (Some(sz as i64), Some(h)))
        .unwrap_or((None, None));
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        guard
            .conn
            .execute(
                r#"
            INSERT INTO notes (
                id, media_path, media_title, season, episode, timestamp_sec,
                selected_text, lemma, sentence_primary, sentence_secondary,
                ai_summary, frame_image_path, created_at, media_hash, media_size
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
            ON CONFLICT(id) DO UPDATE SET
                ai_summary = excluded.ai_summary,
                frame_image_path = excluded.frame_image_path,
                media_hash = COALESCE(excluded.media_hash, notes.media_hash),
                media_size = COALESCE(excluded.media_size, notes.media_size)
            "#,
                params![
                    note.id,
                    note.media_path,
                    note.media_title,
                    note.season,
                    note.episode,
                    note.timestamp_sec,
                    note.selected_text,
                    note.lemma,
                    note.sentence_primary,
                    note.sentence_secondary,
                    note.ai_summary,
                    note.frame_image_path,
                    note.created_at,
                    media_hash,
                    media_size
                ],
            )
            .map_err(|e| format!("save note: {e}"))?;
        Ok(())
    }

    pub fn list_notes(&self, media_path: Option<&str>) -> Result<Vec<SavedNote>, String> {
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        let mut items = Vec::new();
        if let Some(mp) = media_path {
            let mut stmt = guard
                .conn
                .prepare(
                    "SELECT id, media_path, media_title, season, episode, timestamp_sec,
                            selected_text, lemma, sentence_primary, sentence_secondary,
                            ai_summary, frame_image_path, created_at
                     FROM notes WHERE media_path = ?1 ORDER BY created_at DESC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![mp], map_note_row)
                .map_err(|e| e.to_string())?;
            for r in rows {
                items.push(r.map_err(|e| e.to_string())?);
            }
        } else {
            let mut stmt = guard
                .conn
                .prepare(
                    "SELECT id, media_path, media_title, season, episode, timestamp_sec,
                            selected_text, lemma, sentence_primary, sentence_secondary,
                            ai_summary, frame_image_path, created_at
                     FROM notes ORDER BY created_at DESC LIMIT 300",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map([], map_note_row).map_err(|e| e.to_string())?;
            for r in rows {
                items.push(r.map_err(|e| e.to_string())?);
            }
        }
        Ok(items)
    }

    pub fn delete_note(&self, note_id: &str) -> Result<(), String> {
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        guard
            .conn
            .execute("DELETE FROM notes WHERE id = ?1", params![note_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Unified Media-Identity Reconciliation for an existing video file on disk.
    /// Self-heals ALL 4 video-bound records via 128KB content fingerprint:
    /// 1) `history` (watch progress + `sub_offset_sec`)
    /// 2) `notes` (vocabulary notes + frame links)
    /// 3) `chat_messages` & `episode_sessions` (dual-key: `media_hash` survives arbitrary renames,
    ///    while `episode_key` still survives 1080p->4K quality upgrades!)
    pub fn reconcile_existing_media(
        &self,
        current_path: &str,
        current_episode_key: Option<&str>,
    ) -> Result<Option<String>, String> {
        let path_obj = std::path::Path::new(current_path);
        if !path_obj.is_file() {
            return Ok(None);
        }
        let Ok((size, hash)) = crate::media_hash::compute_fast_hash(path_obj) else {
            return Ok(None);
        };
        let guard = self.inner.lock().map_err(|e| e.to_string())?;

        // Ensure current path row (if present) has its fingerprint backfilled
        let _ = guard.conn.execute(
            "UPDATE history SET media_hash = ?1, media_size = ?2 WHERE media_path = ?3 AND (media_hash IS NULL OR media_hash = '')",
            params![hash, size as i64, current_path],
        );
        let _ = guard.conn.execute(
            "UPDATE notes SET media_hash = ?1, media_size = ?2 WHERE media_path = ?3 AND (media_hash IS NULL OR media_hash = '')",
            params![hash, size as i64, current_path],
        );

        let mut healed_old_path: Option<String> = None;

        // Check if current_path already exists in history
        let has_exact: bool = guard
            .conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM history WHERE media_path = ?1)",
                params![current_path],
                |r| r.get(0),
            )
            .unwrap_or(false);

        if !has_exact {
            // Find any moved/renamed history entry with the same content fingerprint
            let old_match: Option<String> = guard
                .conn
                .query_row(
                    "SELECT media_path FROM history WHERE media_hash = ?1 AND media_path != ?2 ORDER BY updated_at DESC LIMIT 1",
                    params![hash, current_path],
                    |r| r.get(0),
                )
                .ok();
            if let Some(old_path) = old_match {
                if !std::path::Path::new(&old_path).exists() {
                    let _ = guard.conn.execute(
                        "UPDATE history SET media_path = ?1 WHERE media_path = ?2",
                        params![current_path, old_path],
                    );
                    let _ = guard.conn.execute(
                        "UPDATE notes SET media_path = ?1 WHERE media_path = ?2 OR media_hash = ?3",
                        params![current_path, old_path, hash],
                    );
                    crate::diag_log::info(
                        "storage",
                        &format!("self-healed moved video: {old_path} -> {current_path}"),
                    );
                    healed_old_path = Some(old_path);
                }
            }
        }

        // Also self-heal orphaned notes matching this fingerprint
        let _ = guard.conn.execute(
            "UPDATE notes SET media_path = ?1 WHERE media_hash = ?2 AND media_path != ?1",
            params![current_path, hash],
        );

        // Dual-key AI chat & session reconciliation
        if let Some(ep_key) = current_episode_key.filter(|s| !s.trim().is_empty()) {
            reconcile_chat_identity(&guard.conn, ep_key, &hash);
        }

        Ok(healed_old_path)
    }

    /// Resolves a media path before opening: if missing on disk, searches `root_dir` by content fingerprint
    /// and updates history (incl. sub_offset_sec), notes, and AI chats automatically.
    pub fn resolve_media_path(
        &self,
        requested_path: &str,
        root_dir: Option<&str>,
        episode_key: Option<&str>,
    ) -> Result<String, String> {
        if std::path::Path::new(requested_path).is_file() {
            let _ = self.reconcile_existing_media(requested_path, episode_key);
            return Ok(requested_path.to_string());
        }

        let Some(root) = root_dir.filter(|s| !s.trim().is_empty()) else {
            return Ok(requested_path.to_string());
        };

        // Look up stored (media_size, media_hash) from history or notes
        let fingerprint: Option<(u64, String)> = {
            let guard = self.inner.lock().map_err(|e| e.to_string())?;
            guard
                .conn
                .query_row(
                    "SELECT media_size, media_hash FROM history WHERE media_path = ?1 AND media_hash IS NOT NULL AND media_size > 0",
                    params![requested_path],
                    |r| Ok((r.get::<_, i64>(0)? as u64, r.get::<_, String>(1)?)),
                )
                .ok()
                .or_else(|| {
                    guard
                        .conn
                        .query_row(
                            "SELECT media_size, media_hash FROM notes WHERE media_path = ?1 AND media_hash IS NOT NULL AND media_size > 0 LIMIT 1",
                            params![requested_path],
                            |r| Ok((r.get::<_, i64>(0)? as u64, r.get::<_, String>(1)?)),
                        )
                        .ok()
                })
        };

        if let Some((size, hash)) = fingerprint {
            if let Some(found) =
                crate::media_hash::locate_moved_video(std::path::Path::new(root), size, &hash)
            {
                let new_str = found.to_string_lossy().into_owned();
                let guard = self.inner.lock().map_err(|e| e.to_string())?;
                // Avoid PK conflict if new_str already exists in history (preserve non-zero sub_offset_sec)
                let new_exists: bool = guard
                    .conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM history WHERE media_path = ?1)",
                        params![new_str],
                        |r| r.get(0),
                    )
                    .unwrap_or(false);
                if new_exists {
                    let old_offset: f64 = guard
                        .conn
                        .query_row(
                            "SELECT COALESCE(sub_offset_sec, 0) FROM history WHERE media_path = ?1",
                            params![requested_path],
                            |r| r.get(0),
                        )
                        .unwrap_or(0.0);
                    if old_offset.abs() >= 0.01 {
                        let _ = guard.conn.execute(
                            "UPDATE history SET sub_offset_sec = CASE WHEN ABS(COALESCE(sub_offset_sec, 0)) < 0.01 THEN ?1 ELSE sub_offset_sec END WHERE media_path = ?2",
                            params![old_offset, new_str],
                        );
                    }
                    let _ = guard.conn.execute(
                        "DELETE FROM history WHERE media_path = ?1",
                        params![requested_path],
                    );
                } else {
                    let _ = guard.conn.execute(
                        "UPDATE history SET media_path = ?1 WHERE media_path = ?2",
                        params![new_str, requested_path],
                    );
                }
                let _ = guard.conn.execute(
                    "UPDATE notes SET media_path = ?1 WHERE media_path = ?2 OR media_hash = ?3",
                    params![new_str, requested_path, hash],
                );
                crate::diag_log::info(
                    "storage",
                    &format!("relocated missing video via hash: {requested_path} -> {new_str}"),
                );
                return Ok(new_str);
            }
        }

        Ok(requested_path.to_string())
    }

    /// Updates history & notes paths immediately after an in-app rename of a file or directory.
    pub fn update_renamed_paths(&self, old_path: &str, new_path: &str) -> Result<(), String> {
        let guard = self.inner.lock().map_err(|e| e.to_string())?;
        // Exact file match
        let _ = guard.conn.execute(
            "UPDATE history SET media_path = ?1 WHERE media_path = ?2",
            params![new_path, old_path],
        );
        let _ = guard.conn.execute(
            "UPDATE notes SET media_path = ?1 WHERE media_path = ?2",
            params![new_path, old_path],
        );
        // Folder prefix match (e.g. renamed a season folder containing multiple episodes)
        let old_prefix = format!("{}\\", old_path.trim_end_matches(['\\', '/']));
        let new_prefix = format!("{}\\", new_path.trim_end_matches(['\\', '/']));
        let like_pattern = format!("{old_prefix}%");

        let mut hist_updates: Vec<(String, String)> = Vec::new();
        if let Ok(mut stmt) = guard
            .conn
            .prepare("SELECT media_path FROM history WHERE media_path LIKE ?1")
        {
            if let Ok(rows) = stmt.query_map(params![like_pattern], |r| r.get::<_, String>(0)) {
                for p in rows.flatten() {
                    if let Some(rest) = p.strip_prefix(&old_prefix) {
                        hist_updates.push((p.clone(), format!("{new_prefix}{rest}")));
                    }
                }
            }
        }
        for (o, n) in hist_updates {
            let _ = guard.conn.execute(
                "UPDATE history SET media_path = ?1 WHERE media_path = ?2",
                params![n, o],
            );
        }

        let mut note_updates: Vec<(String, String)> = Vec::new();
        if let Ok(mut stmt) = guard
            .conn
            .prepare("SELECT id, media_path FROM notes WHERE media_path LIKE ?1")
        {
            if let Ok(rows) = stmt.query_map(params![like_pattern], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            }) {
                for (id, p) in rows.flatten() {
                    if let Some(rest) = p.strip_prefix(&old_prefix) {
                        note_updates.push((id, format!("{new_prefix}{rest}")));
                    }
                }
            }
        }
        for (id, n) in note_updates {
            let _ = guard.conn.execute(
                "UPDATE notes SET media_path = ?1 WHERE id = ?2",
                params![n, id],
            );
        }
        Ok(())
    }

    /// Backfills content fingerprints for legacy rows created before media_hash existed.
    pub fn backfill_missing_hashes(&self) {
        let pending_paths: Vec<String> = {
            let Ok(guard) = self.inner.lock() else {
                return;
            };
            let mut paths = Vec::new();
            if let Ok(mut stmt) = guard.conn.prepare(
                "SELECT media_path FROM history WHERE media_hash IS NULL OR media_hash = '' LIMIT 200",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for p in rows.flatten() {
                        paths.push(p);
                    }
                }
            }
            if let Ok(mut stmt) = guard.conn.prepare(
                "SELECT DISTINCT media_path FROM notes WHERE media_hash IS NULL OR media_hash = '' LIMIT 200",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for p in rows.flatten() {
                        if !paths.contains(&p) {
                            paths.push(p);
                        }
                    }
                }
            }
            paths
        };

        let mut computed: Vec<(String, i64, String)> = Vec::new();
        for p in pending_paths {
            let po = std::path::Path::new(&p);
            if po.is_file() {
                if let Ok((sz, h)) = crate::media_hash::compute_fast_hash(po) {
                    computed.push((p, sz as i64, h));
                }
            }
        }
        if !computed.is_empty() {
            if let Ok(guard) = self.inner.lock() {
                for (p, sz, h) in &computed {
                    let _ = guard.conn.execute(
                        "UPDATE history SET media_hash = ?1, media_size = ?2 WHERE media_path = ?3",
                        params![h, sz, p],
                    );
                    let _ = guard.conn.execute(
                        "UPDATE notes SET media_hash = ?1, media_size = ?2 WHERE media_path = ?3",
                        params![h, sz, p],
                    );
                }
                crate::diag_log::info(
                    "storage",
                    &format!("backfilled content hashes for {} existing videos", computed.len()),
                );
            }
        }

        // Also backfill `media_hash` onto existing `episode_sessions` & `chat_messages`
        // by deriving `episode_key` from already-fingerprinted `history` rows!
        if let Ok(guard) = self.inner.lock() {
            let mut ep_hashes: Vec<(String, String)> = Vec::new();
            if let Ok(mut stmt) = guard.conn.prepare(
                "SELECT title, season, episode, media_hash FROM history WHERE media_hash IS NOT NULL AND media_hash != '' ORDER BY updated_at DESC",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<u32>>(1)?,
                        r.get::<_, Option<u32>>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                }) {
                    for (title, season, episode, hash) in rows.flatten() {
                        let ep_key = derive_episode_key(&title, season, episode);
                        ep_hashes.push((ep_key, hash));
                    }
                }
            }
            let mut linked_chats = 0usize;
            for (ep_key, hash) in ep_hashes {
                if let Ok(n) = guard.conn.execute(
                    "UPDATE episode_sessions SET media_hash = ?1 WHERE episode_key = ?2 AND (media_hash IS NULL OR media_hash = '')",
                    params![hash, ep_key],
                ) {
                    linked_chats += n;
                }
                let _ = guard.conn.execute(
                    "UPDATE chat_messages SET media_hash = ?1 WHERE episode_key = ?2 AND (media_hash IS NULL OR media_hash = '')",
                    params![hash, ep_key],
                );
            }
            if linked_chats > 0 {
                crate::diag_log::info(
                    "storage",
                    &format!("backfilled media_hash onto {linked_chats} existing AI episode sessions"),
                );
            }
        }
    }

    /// One-shot migration of legacy `prefs.json` `subOffsets` entries into `history.sub_offset_sec`
    /// so existing subtitle timing tweaks automatically benefit from content-hash self-healing.
    pub fn migrate_legacy_sub_offsets(&self, prefs_val: &serde_json::Value) {
        let Some(map) = prefs_val.get("subOffsets").and_then(|v| v.as_object()) else {
            return;
        };
        if map.is_empty() {
            return;
        }
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let mut migrated = 0usize;
        for (path, val) in map {
            let Some(off) = val.as_f64() else { continue };
            if !off.is_finite() || off.abs() < 0.01 {
                continue;
            }
            let rounded = (off * 10.0).round() / 10.0;
            // Only write if history doesn't already have a non-zero offset for this path
            let already_set: bool = self
                .inner
                .lock()
                .ok()
                .and_then(|g| {
                    g.conn
                        .query_row(
                            "SELECT ABS(COALESCE(sub_offset_sec, 0)) >= 0.01 FROM history WHERE media_path = ?1",
                            params![path],
                            |r| r.get(0),
                        )
                        .ok()
                })
                .unwrap_or(false);
            if already_set {
                continue;
            }
            let stem = std::path::Path::new(path)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(path);
            if self
                .save_sub_offset(path, stem, None, None, rounded, now_ms)
                .is_ok()
            {
                migrated += 1;
            }
        }
        if migrated > 0 {
            crate::diag_log::info(
                "storage",
                &format!("migrated {migrated} legacy prefs.subOffsets into SQLite history"),
            );
        }
    }
}

/// Derives the same canonical `episode_key` format as frontend `mediaMeta.ts`
/// (`<lowercased_title_underscored>::SxxEyy | Exx | MOVIE`).
fn derive_episode_key(title: &str, season: Option<u32>, episode: Option<u32>) -> String {
    let ep_tag = match (season, episode) {
        (Some(s), Some(e)) => format!("S{:02}E{:02}", s, e),
        (None, Some(e)) => format!("E{:02}", e),
        _ => "MOVIE".to_string(),
    };
    let clean_title: String = title
        .trim()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("_");
    format!("{clean_title}::{ep_tag}")
}

fn lookup_hash_for_episode_key(conn: &Connection, episode_key: &str) -> Option<String> {
    if let Ok(h) = conn.query_row(
        "SELECT media_hash FROM episode_sessions WHERE episode_key = ?1 AND media_hash IS NOT NULL AND media_hash != ''",
        params![episode_key],
        |r| r.get::<_, String>(0),
    ) {
        return Some(h);
    }
    if let Ok(mut stmt) = conn.prepare(
        "SELECT title, season, episode, media_hash FROM history WHERE media_hash IS NOT NULL AND media_hash != '' ORDER BY updated_at DESC LIMIT 200",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<u32>>(1)?,
                r.get::<_, Option<u32>>(2)?,
                r.get::<_, String>(3)?,
            ))
        }) {
            for (title, season, episode, hash) in rows.flatten() {
                if derive_episode_key(&title, season, episode) == episode_key {
                    return Some(hash);
                }
            }
        }
    }
    None
}

/// Reconciles AI chat messages & session binding under dual-key rules:
/// - If `episode_key` already has rows -> tags them with `current_hash` (supports 1080p->4K upgrades).
/// - Else if `current_hash` matches rows under an OLD `episode_key` -> seamlessly re-keys them to `episode_key`!
fn reconcile_chat_identity(conn: &Connection, episode_key: &str, current_hash: &str) {
    let has_chat_for_key: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM chat_messages WHERE episode_key = ?1) OR EXISTS(SELECT 1 FROM episode_sessions WHERE episode_key = ?1)",
            params![episode_key],
            |r| r.get(0),
        )
        .unwrap_or(false);

    if has_chat_for_key {
        let _ = conn.execute(
            "UPDATE episode_sessions SET media_hash = ?1 WHERE episode_key = ?2",
            params![current_hash, episode_key],
        );
        let _ = conn.execute(
            "UPDATE chat_messages SET media_hash = ?1 WHERE episode_key = ?2 AND (media_hash IS NULL OR media_hash = '' OR media_hash != ?1)",
            params![current_hash, episode_key],
        );
        return;
    }

    // No rows under new episode_key yet -> check if this exact video file had chats under an old filename!
    let old_key: Option<String> = conn
        .query_row(
            "SELECT episode_key FROM episode_sessions WHERE media_hash = ?1 AND episode_key != ?2 ORDER BY updated_at DESC LIMIT 1",
            params![current_hash, episode_key],
            |r| r.get(0),
        )
        .ok()
        .or_else(|| {
            conn.query_row(
                "SELECT episode_key FROM chat_messages WHERE media_hash = ?1 AND episode_key != ?2 ORDER BY created_at DESC LIMIT 1",
                params![current_hash, episode_key],
                |r| r.get(0),
            )
            .ok()
        });

    if let Some(old_ep_key) = old_key {
        let _ = conn.execute(
            "UPDATE episode_sessions SET episode_key = ?1 WHERE episode_key = ?2",
            params![episode_key, old_ep_key],
        );
        let _ = conn.execute(
            "UPDATE chat_messages SET episode_key = ?1 WHERE episode_key = ?2",
            params![episode_key, old_ep_key],
        );
        crate::diag_log::info(
            "storage",
            &format!("self-healed AI chat episode_key via media_hash: {old_ep_key} -> {episode_key}"),
        );
    }
}

fn open_and_init(data_dir: &PathBuf) -> Result<Connection, String> {
    std::fs::create_dir_all(data_dir).map_err(|e| format!("create data dir: {e}"))?;
    let frames = data_dir.join("frames");
    let _ = std::fs::create_dir_all(&frames);

    crate::diag_log::set_data_dir(data_dir.clone());

    let db_path = data_dir.join("sublens.db");
    let conn = Connection::open(&db_path).map_err(|e| format!("open sqlite: {e}"))?;
    conn.execute_batch(
        r#"
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS history (
            media_path TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            season INTEGER,
            episode INTEGER,
            last_position_sec REAL NOT NULL DEFAULT 0,
            duration_sec REAL NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS episode_sessions (
            episode_key TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS chat_messages (
            id TEXT PRIMARY KEY,
            episode_key TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            model TEXT,
            duration_sec REAL,
            thinking_tokens INTEGER,
            tool_steps_json TEXT,
            attached_frame_path TEXT,
            cue_id TEXT,
            timestamp_sec REAL,
            selected_text TEXT,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_ep ON chat_messages(episode_key, created_at);
        CREATE TABLE IF NOT EXISTS notes (
            id TEXT PRIMARY KEY,
            media_path TEXT NOT NULL,
            media_title TEXT NOT NULL,
            season INTEGER,
            episode INTEGER,
            timestamp_sec REAL NOT NULL,
            selected_text TEXT NOT NULL,
            lemma TEXT,
            sentence_primary TEXT NOT NULL,
            sentence_secondary TEXT,
            ai_summary TEXT,
            frame_image_path TEXT,
            created_at INTEGER NOT NULL
        );
        "#,
    )
    .map_err(|e| format!("init schema: {e}"))?;

    // Additive, backwards-compatible schema migration for unified content-addressed media identity
    let _ = conn.execute("ALTER TABLE history ADD COLUMN media_hash TEXT", []);
    let _ = conn.execute("ALTER TABLE history ADD COLUMN media_size INTEGER", []);
    let _ = conn.execute("ALTER TABLE history ADD COLUMN sub_offset_sec REAL NOT NULL DEFAULT 0", []);
    let _ = conn.execute("CREATE INDEX IF NOT EXISTS idx_history_hash ON history(media_hash)", []);
    let _ = conn.execute("ALTER TABLE notes ADD COLUMN media_hash TEXT", []);
    let _ = conn.execute("ALTER TABLE notes ADD COLUMN media_size INTEGER", []);
    let _ = conn.execute("CREATE INDEX IF NOT EXISTS idx_notes_hash ON notes(media_hash)", []);
    let _ = conn.execute("ALTER TABLE episode_sessions ADD COLUMN media_hash TEXT", []);
    let _ = conn.execute("CREATE INDEX IF NOT EXISTS idx_sessions_hash ON episode_sessions(media_hash)", []);
    let _ = conn.execute("ALTER TABLE chat_messages ADD COLUMN media_hash TEXT", []);
    let _ = conn.execute("CREATE INDEX IF NOT EXISTS idx_chat_hash ON chat_messages(media_hash)", []);

    // Daily automatic database backup (`sublens.db.bak`) so long-term notes & progress are safe
    maybe_backup_database(&conn, &db_path);

    // Collect note-protected frame filenames & prune unreferenced temp frames older than 30 days in background
    let protected_frames = collect_note_frame_names(&conn);
    std::thread::spawn(move || {
        prune_old_temp_frames(&frames, &protected_frames, 30);
    });

    Ok(conn)
}

fn maybe_backup_database(conn: &Connection, db_path: &PathBuf) {
    let bak_path = db_path.with_extension("db.bak");
    let should_backup = match std::fs::metadata(&bak_path).and_then(|m| m.modified()) {
        Ok(modified) => std::time::SystemTime::now()
            .duration_since(modified)
            .map(|d| d.as_secs() >= 20 * 3_600)
            .unwrap_or(true),
        Err(_) => true,
    };
    if !should_backup {
        return;
    }
    // Atomic SQLite VACUUM INTO backup (safe even on live WAL databases, zero torn pages)
    let tmp_bak = db_path.with_extension("db.bak.tmp");
    let _ = std::fs::remove_file(&tmp_bak);
    let tmp_str = tmp_bak.to_string_lossy().into_owned();
    match conn.execute("VACUUM INTO ?1", params![tmp_str]) {
        Ok(_) => {
            if std::fs::rename(&tmp_bak, &bak_path).is_err() {
                let _ = std::fs::copy(&tmp_bak, &bak_path);
                let _ = std::fs::remove_file(&tmp_bak);
            }
            crate::diag_log::info(
                "storage",
                &format!("daily atomic backup updated: {}", bak_path.display()),
            );
        }
        Err(e) => {
            let _ = std::fs::remove_file(&tmp_bak);
            crate::diag_log::warn("storage", &format!("daily backup failed: {e}"));
        }
    }
}

fn collect_note_frame_names(conn: &Connection) -> std::collections::HashSet<String> {
    let mut set = std::collections::HashSet::new();
    let Ok(mut stmt) = conn.prepare(
        "SELECT frame_image_path FROM notes WHERE frame_image_path IS NOT NULL AND frame_image_path != ''",
    ) else {
        return set;
    };
    let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) else {
        return set;
    };
    for p in rows.flatten() {
        if let Some(name) = std::path::Path::new(&p)
            .file_name()
            .and_then(|n| n.to_str())
        {
            set.insert(name.to_lowercase());
        }
    }
    set
}

fn prune_old_temp_frames(
    frames_dir: &PathBuf,
    protected_names: &std::collections::HashSet<String>,
    max_age_days: u64,
) {
    let Ok(entries) = std::fs::read_dir(frames_dir) else {
        return;
    };
    let max_age_secs = max_age_days * 86_400;
    let now = std::time::SystemTime::now();
    let mut removed = 0usize;

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if protected_names.contains(&name.to_lowercase()) {
            continue;
        }
        if let Ok(modified) = entry.metadata().and_then(|m| m.modified()) {
            if let Ok(age) = now.duration_since(modified) {
                if age.as_secs() >= max_age_secs && std::fs::remove_file(&path).is_ok() {
                    removed += 1;
                }
            }
        }
    }
    if removed > 0 {
        crate::diag_log::info(
            "storage",
            &format!("pruned {removed} unreferenced temp frames older than {max_age_days}d"),
        );
    }
}

fn map_note_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SavedNote> {
    Ok(SavedNote {
        id: row.get(0)?,
        media_path: row.get(1)?,
        media_title: row.get(2)?,
        season: row.get(3)?,
        episode: row.get(4)?,
        timestamp_sec: row.get(5)?,
        selected_text: row.get(6)?,
        lemma: row.get(7)?,
        sentence_primary: row.get(8)?,
        sentence_secondary: row.get(9)?,
        ai_summary: row.get(10)?,
        frame_image_path: row.get(11)?,
        created_at: row.get(12)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncate_chat_from_removes_tail_and_clears_session() {
        let tmp = std::env::temp_dir().join(format!(
            "sublens_storage_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let storage = Storage::open(tmp.clone()).expect("open temp storage");
        storage
            .set_episode_session("ep1", "conv-old", 100)
            .expect("set session");

        for (id, role, ts) in [
            ("u1", "user", 1000),
            ("a1", "assistant", 1001),
            ("u2", "user", 2000),
            ("a2", "assistant", 2001),
        ] {
            storage
                .save_chat_message(&StoredChatMessage {
                    id: id.to_string(),
                    episode_key: "ep1".to_string(),
                    role: role.to_string(),
                    content: format!("msg-{id}"),
                    model: None,
                    duration_sec: None,
                    thinking_tokens: None,
                    tool_steps_json: None,
                    attached_frame_path: None,
                    cue_id: None,
                    timestamp_sec: None,
                    selected_text: None,
                    created_at: ts,
                })
                .expect("save msg");
        }

        storage.truncate_chat_from("ep1", 2000).expect("truncate");
        let kept = storage.list_chat_messages("ep1").expect("list");
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].id, "u1");
        assert_eq!(kept[1].id, "a1");
        assert_eq!(
            storage.get_episode_session("ep1").expect("session"),
            None
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn unified_hash_heals_progress_offset_notes_and_ai_chat_on_arbitrary_rename() {
        let base = std::env::temp_dir().join(format!(
            "sublens_unified_heal_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let data_dir = base.join(".sublens");
        let dir_old = base.join("OldShow");
        let dir_new = base.join("Organized").join("Season 4");
        std::fs::create_dir_all(&dir_old).unwrap();
        std::fs::create_dir_all(&dir_new).unwrap();

        let old_file = dir_old.join("[SampleGroup] Sample Show S04E01.mkv");
        let mut bytes = vec![0u8; 180_000];
        for (i, b) in bytes.iter_mut().enumerate() {
            *b = ((i * 19 + 3) % 251) as u8;
        }
        std::fs::write(&old_file, &bytes).unwrap();
        let old_path = old_file.to_string_lossy().into_owned();

        let storage = Storage::open(data_dir).expect("open storage");
        storage
            .save_progress(&HistoryEntry {
                media_path: old_path.clone(),
                title: "Rick and Morty".to_string(),
                season: Some(4),
                episode: Some(1),
                last_position_sec: 420.5,
                duration_sec: 1350.0,
                updated_at: 1000,
                sub_offset_sec: None,
            })
            .unwrap();
        storage
            .save_sub_offset(&old_path, "Rick and Morty", Some(4), Some(1), -1.4, 1001)
            .unwrap();
        storage
            .save_note(&SavedNote {
                id: "n1".to_string(),
                media_path: old_path.clone(),
                media_title: "Rick and Morty".to_string(),
                season: Some(4),
                episode: Some(1),
                timestamp_sec: 120.0,
                selected_text: "sterilize".to_string(),
                lemma: None,
                sentence_primary: "test".to_string(),
                sentence_secondary: None,
                ai_summary: None,
                frame_image_path: None,
                created_at: 1002,
            })
            .unwrap();
        storage
            .set_episode_session("rick_and_morty::S04E01", "conv-abc", 1003)
            .unwrap();
        storage
            .save_chat_message(&StoredChatMessage {
                id: "m1".to_string(),
                episode_key: "rick_and_morty::S04E01".to_string(),
                role: "user".to_string(),
                content: "这是什么梗？".to_string(),
                model: None,
                duration_sec: None,
                thinking_tokens: None,
                tool_steps_json: None,
                attached_frame_path: None,
                cue_id: None,
                timestamp_sec: None,
                selected_text: None,
                created_at: 1004,
            })
            .unwrap();

        // External Agent moves & completely renames the file to Chinese (changing both path AND episode_key!)
        let new_file = dir_new.join("瑞克和莫蒂_第一集.mkv");
        std::fs::rename(&old_file, &new_file).unwrap();
        let new_path = new_file.to_string_lossy().into_owned();

        // User opens the newly renamed file -> ALL 4 records must self-heal!
        let resolved = storage
            .resolve_media_path(&new_path, Some(&base.to_string_lossy()), Some("瑞克和莫蒂_第一集::MOVIE"))
            .unwrap();
        assert_eq!(resolved, new_path);

        let hist = storage.get_history(10).unwrap();
        assert_eq!(hist.len(), 1);
        assert_eq!(hist[0].media_path, new_path);
        assert!((hist[0].last_position_sec - 420.5).abs() < 0.01);
        assert_eq!(hist[0].sub_offset_sec, Some(-1.4));

        let notes = storage.list_notes(Some(&new_path)).unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].selected_text, "sterilize");

        assert_eq!(
            storage.get_episode_session("瑞克和莫蒂_第一集::MOVIE").unwrap(),
            Some("conv-abc".to_string())
        );
        let chats = storage.list_chat_messages("瑞克和莫蒂_第一集::MOVIE").unwrap();
        assert_eq!(chats.len(), 1);
        assert_eq!(chats[0].content, "这是什么梗？");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn ai_chat_survives_quality_upgrade_via_episode_key() {
        let base = std::env::temp_dir().join(format!(
            "sublens_upgrade_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let data_dir = base.join(".sublens");
        std::fs::create_dir_all(&base).unwrap();

        let f1080 = base.join("K-On! E01.mkv");
        std::fs::write(&f1080, vec![1u8; 160_000]).unwrap();
        let storage = Storage::open(data_dir).unwrap();
        storage
            .save_progress(&HistoryEntry {
                media_path: f1080.to_string_lossy().into_owned(),
                title: "K-On!".to_string(),
                season: None,
                episode: Some(1),
                last_position_sec: 100.0,
                duration_sec: 1400.0,
                updated_at: 1000,
                sub_offset_sec: None,
            })
            .unwrap();
        storage.set_episode_session("k-on!::E01", "conv-kon", 1001).unwrap();

        // Replace with a 4K rip (completely different bytes/hash, same episode_key!)
        let f4k = base.join("K-On! [4K] E01.mkv");
        std::fs::write(&f4k, vec![9u8; 220_000]).unwrap();
        let _ = storage
            .resolve_media_path(&f4k.to_string_lossy(), Some(&base.to_string_lossy()), Some("k-on!::E01"))
            .unwrap();

        assert_eq!(
            storage.get_episode_session("k-on!::E01").unwrap(),
            Some("conv-kon".to_string())
        );
        let _ = std::fs::remove_dir_all(&base);
    }
}
