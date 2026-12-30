#!/usr/bin/env python3
"""Builds the offline SQLite dictionary (EN->ZH via ECDICT + JA via JMdict) for SubLens."""

from __future__ import annotations

import csv
import io
import json
import os
import sqlite3
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "src-tauri" / "resources" / "dict"
OUT_DB = OUT_DIR / "sublens_dict.db"

ECDICT_URLS = [
    "https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv",
    "https://github.com/skywind3000/ECDICT/raw/master/ecdict.csv",
]
JMDICT_API = "https://api.github.com/repos/scriptin/jmdict-simplified/releases/latest"


def fetch_bytes(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "SubLens-DictBuilder"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read()


def init_db(db_path: Path) -> sqlite3.Connection:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    if db_path.exists():
        db_path.unlink()
    conn = sqlite3.connect(str(db_path))
    conn.execute("PRAGMA synchronous = OFF;")
    conn.execute("PRAGMA journal_mode = MEMORY;")
    conn.executescript(
        """
        CREATE TABLE en_dict (
            word TEXT PRIMARY KEY,
            display TEXT NOT NULL,
            phonetic TEXT,
            translation TEXT NOT NULL,
            tags TEXT
        ) WITHOUT ROWID;

        CREATE TABLE en_forms (
            form TEXT PRIMARY KEY,
            base_word TEXT NOT NULL
        ) WITHOUT ROWID;

        CREATE TABLE ja_dict (
            id INTEGER PRIMARY KEY,
            headword TEXT NOT NULL,
            reading TEXT NOT NULL,
            pos TEXT,
            gloss TEXT NOT NULL,
            common INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX idx_ja_headword ON ja_dict(headword);
        CREATE INDEX idx_ja_reading ON ja_dict(reading);
        """
    )
    return conn


def import_ecdict(conn: sqlite3.Connection) -> tuple[int, int]:
    print("Downloading ECDICT (EN->ZH)...")
    data = None
    for url in ECDICT_URLS:
        try:
            data = fetch_bytes(url)
            break
        except Exception as e:
            print(f"  WARN {url}: {e}")
    if data is None:
        raise RuntimeError("Failed to download ecdict.csv")

    print(f"Parsing ECDICT ({len(data) / 1024 / 1024:.1f} MB)...")
    text = data.decode("utf-8", errors="replace")
    reader = csv.DictReader(io.StringIO(text))

    en_rows: list[tuple[str, str, str, str, str]] = []
    form_rows: dict[str, str] = {}
    seen: set[str] = set()

    for row in reader:
        word = (row.get("word") or "").strip()
        trans = (row.get("translation") or "").strip()
        if not word or not trans or " " in word:
            continue

        # Keep common/useful vocabulary (Oxford, Collins, tagged, BNC/FRQ ranked)
        oxford = (row.get("oxford") or "").strip()
        collins = (row.get("collins") or "").strip()
        tag = (row.get("tag") or "").strip()
        bnc = (row.get("bnc") or "0").strip()
        frq = (row.get("frq") or "0").strip()

        bnc_n = int(bnc) if bnc.isdigit() else 0
        frq_n = int(frq) if frq.isdigit() else 0
        keep = bool(
            oxford == "1"
            or (collins.isdigit() and int(collins) > 0)
            or tag
            or (0 < bnc_n <= 45000)
            or (0 < frq_n <= 45000)
        )
        if not keep:
            continue

        key = word.lower()
        if key in seen:
            continue
        seen.add(key)

        phonetic = (row.get("phonetic") or "").strip()
        # Clean multiline translation into concise string
        clean_trans = trans.replace("\\n", "\n").strip()
        en_rows.append((key, word, phonetic, clean_trans, tag))

        # Parse exchange forms like "p:escaped/d:escaped/i:escaping/3:escapes"
        exchange = (row.get("exchange") or "").strip()
        if exchange:
            for item in exchange.split("/"):
                if ":" not in item:
                    continue
                kind, form_word = item.split(":", 1)
                form_key = form_word.strip().lower()
                if form_key and form_key != key and kind in {"p", "d", "i", "3", "r", "t", "s"}:
                    form_rows.setdefault(form_key, key)

    conn.executemany(
        "INSERT OR IGNORE INTO en_dict (word, display, phonetic, translation, tags) VALUES (?, ?, ?, ?, ?)",
        en_rows,
    )
    conn.executemany(
        "INSERT OR IGNORE INTO en_forms (form, base_word) VALUES (?, ?)",
        list(form_rows.items()),
    )
    conn.commit()
    return len(en_rows), len(form_rows)


def import_jmdict(conn: sqlite3.Connection) -> int:
    print("Fetching JMdict latest release info...")
    rel = json.loads(fetch_bytes(JMDICT_API).decode("utf-8"))
    assets = rel.get("assets", [])
    # Prefer full jmdict-eng zip for rich anime/drama coverage (~11MB), fallback to common
    asset = next(
        (a for a in assets if a["name"].startswith("jmdict-eng-3") and a["name"].endswith(".json.zip")),
        None,
    ) or next(
        (a for a in assets if "jmdict-eng-common" in a["name"] and a["name"].endswith(".json.zip")),
        None,
    )
    if not asset:
        raise RuntimeError("Could not find JMdict zip asset")

    print(f"Downloading {asset['name']} ({asset['size'] / 1024 / 1024:.1f} MB)...")
    zbytes = fetch_bytes(asset["browser_download_url"])
    with zipfile.ZipFile(io.BytesIO(zbytes)) as zf:
        json_name = next(n for n in zf.namelist() if n.endswith(".json"))
        jmdict = json.loads(zf.read(json_name).decode("utf-8"))

    words = jmdict.get("words", [])
    print(f"Importing {len(words)} JMdict entries...")
    rows: list[tuple[str, str, str, str, int]] = []

    for entry in words:
        kanji_list = entry.get("kanji") or []
        kana_list = entry.get("kana") or []
        senses = entry.get("sense") or []
        if not kana_list or not senses:
            continue

        reading = kana_list[0].get("text", "")
        common = 1 if (
            any(k.get("common") for k in kanji_list)
            or any(k.get("common") for k in kana_list)
        ) else 0

        # Build concise gloss string (top 3 senses)
        gloss_parts: list[str] = []
        pos_set: list[str] = []
        for s in senses[:3]:
            for p in s.get("partOfSpeech") or []:
                if p not in pos_set and len(pos_set) < 2:
                    pos_set.append(p)
            gtexts = [g.get("text", "") for g in (s.get("gloss") or [])[:4] if g.get("text")]
            if gtexts:
                gloss_parts.append("; ".join(gtexts))

        if not gloss_parts:
            continue
        gloss_str = " / ".join(gloss_parts)
        pos_str = ", ".join(pos_set)

        # Index primary kanji forms + primary kana form
        headwords: list[str] = []
        for k in kanji_list[:2]:
            t = k.get("text", "")
            if t and t not in headwords:
                headwords.append(t)
        if not headwords and reading:
            headwords.append(reading)

        for hw in headwords:
            rows.append((hw, reading, pos_str, gloss_str, common))

    conn.executemany(
        "INSERT INTO ja_dict (headword, reading, pos, gloss, common) VALUES (?, ?, ?, ?, ?)",
        rows,
    )
    conn.commit()
    return len(rows)


def main() -> None:
    conn = init_db(OUT_DB)
    try:
        en_cnt, form_cnt = import_ecdict(conn)
        ja_cnt = import_jmdict(conn)
        conn.execute("VACUUM;")
        size_mb = OUT_DB.stat().st_size / 1024 / 1024
        print(f"Done! EN={en_cnt} (+{form_cnt} forms), JA={ja_cnt} -> {OUT_DB} ({size_mb:.1f} MB)")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
