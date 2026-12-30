use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictEntry {
    pub headword: String,
    pub reading: Option<String>,
    pub phonetic: Option<String>,
    pub pos: Option<String>,
    pub meaning: String,
    pub source: String,
}

pub struct DictEngine {
    conn: Mutex<Option<Connection>>,
}

impl DictEngine {
    pub fn open(app: &AppHandle) -> Self {
        let db_path = Self::resolve_dict_path(app);
        let conn = db_path.and_then(|p| {
            Connection::open_with_flags(p, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()
        });
        Self {
            conn: Mutex::new(conn),
        }
    }

    fn resolve_dict_path(app: &AppHandle) -> Option<PathBuf> {
        if let Ok(res_dir) = app.path().resource_dir() {
            let p1 = res_dir.join("resources").join("dict").join("sublens_dict.db");
            if p1.is_file() {
                return Some(p1);
            }
            let p2 = res_dir.join("dict").join("sublens_dict.db");
            if p2.is_file() {
                return Some(p2);
            }
        }
        if let Ok(cwd) = std::env::current_dir() {
            let candidates = [
                cwd.join("resources").join("dict").join("sublens_dict.db"),
                cwd.join("src-tauri")
                    .join("resources")
                    .join("dict")
                    .join("sublens_dict.db"),
            ];
            for c in candidates {
                if c.is_file() {
                    return Some(c);
                }
            }
        }
        None
    }

    pub fn lookup(
        &self,
        word: &str,
        lemma: Option<&str>,
        lang: &str,
    ) -> Result<Option<DictEntry>, String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        let Some(conn) = guard.as_ref() else {
            return Ok(None);
        };

        let trimmed = word.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }

        let is_ascii_word = trimmed.chars().all(|c| c.is_ascii());
        if lang == "en" || is_ascii_word {
            return lookup_english(conn, trimmed);
        }

        lookup_japanese(conn, trimmed, lemma)
    }
}

fn lookup_english(conn: &Connection, word: &str) -> Result<Option<DictEntry>, String> {
    let key = word.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '\'' && c != '-').to_lowercase();
    if key.is_empty() {
        return Ok(None);
    }

    if let Some(hit) = query_en_exact(conn, &key)? {
        return Ok(Some(hit));
    }

    // Check inflected form table (e.g., escaped -> escape, better -> good)
    let base: Option<String> = conn
        .query_row(
            "SELECT base_word FROM en_forms WHERE form = ?1",
            params![&key],
            |r| r.get(0),
        )
        .ok();
    if let Some(b) = base {
        if let Some(hit) = query_en_exact(conn, &b)? {
            return Ok(Some(hit));
        }
    }

    // Strip common contractions/possessives (e.g. Morty's -> morty)
    if let Some(stripped) = key.strip_suffix("'s").or_else(|| key.strip_suffix("’s")) {
        if let Some(hit) = query_en_exact(conn, stripped)? {
            return Ok(Some(hit));
        }
    }

    Ok(None)
}

fn query_en_exact(conn: &Connection, key: &str) -> Result<Option<DictEntry>, String> {
    let mut stmt = conn
        .prepare("SELECT display, phonetic, translation, tags FROM en_dict WHERE word = ?1")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query(params![key]).map_err(|e| e.to_string())?;
    if let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let display: String = row.get(0).map_err(|e| e.to_string())?;
        let phonetic: Option<String> = row.get(1).ok().filter(|s: &String| !s.is_empty());
        let translation: String = row.get(2).map_err(|e| e.to_string())?;
        let tags: Option<String> = row.get(3).ok().filter(|s: &String| !s.is_empty());
        return Ok(Some(DictEntry {
            headword: display,
            reading: None,
            phonetic,
            pos: tags,
            meaning: translation,
            source: "ECDICT".to_string(),
        }));
    }
    Ok(None)
}

fn lookup_japanese(
    conn: &Connection,
    word: &str,
    lemma: Option<&str>,
) -> Result<Option<DictEntry>, String> {
    let mut candidates = Vec::new();
    if let Some(l) = lemma {
        let lt = l.trim();
        if !lt.is_empty() {
            candidates.push(lt);
        }
    }
    if !candidates.contains(&word) {
        candidates.push(word);
    }

    for cand in &candidates {
        let mut stmt = conn
            .prepare(
                "SELECT headword, reading, pos, gloss FROM ja_dict
                 WHERE headword = ?1 ORDER BY common DESC, id ASC LIMIT 1",
            )
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![cand]).map_err(|e| e.to_string())?;
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            return Ok(Some(DictEntry {
                headword: row.get(0).map_err(|e| e.to_string())?,
                reading: row.get(1).ok().filter(|s: &String| !s.is_empty()),
                phonetic: None,
                pos: row.get(2).ok().filter(|s: &String| !s.is_empty()),
                meaning: row.get(3).map_err(|e| e.to_string())?,
                source: "JMdict".to_string(),
            }));
        }
    }

    // Fallback: search by kana reading
    for cand in &candidates {
        let mut stmt = conn
            .prepare(
                "SELECT headword, reading, pos, gloss FROM ja_dict
                 WHERE reading = ?1 ORDER BY common DESC, id ASC LIMIT 1",
            )
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![cand]).map_err(|e| e.to_string())?;
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            return Ok(Some(DictEntry {
                headword: row.get(0).map_err(|e| e.to_string())?,
                reading: row.get(1).ok().filter(|s: &String| !s.is_empty()),
                phonetic: None,
                pos: row.get(2).ok().filter(|s: &String| !s.is_empty()),
                meaning: row.get(3).map_err(|e| e.to_string())?,
                source: "JMdict".to_string(),
            }));
        }
    }

    Ok(None)
}
