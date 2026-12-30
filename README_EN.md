<div align="center">

<h1>SubLens</h1>

<p>A Windows local video player built with Tauri and <code>mpv</code> — bringing together high-bitrate playback, offline Japanese/English dictionaries, context-aware AI chat with video frames, and a built-in LAN web companion for watching your PC library on mobile.</p>

<p>
  <a href="./README.md">简体中文</a> ·
  <a href="./README_EN.md">English</a> ·
  <a href="#getting-started">Getting Started</a> ·
  <a href="#scope--alternatives">Scope & Alternatives</a> ·
  <a href="#building-from-source">Build</a>
</p>

<p>
  <img alt="Platform" src="https://img.shields.io/badge/Desktop-Windows%2010%2F11-262523?style=flat-square" />
  <img alt="Mobile" src="https://img.shields.io/badge/Mobile-LAN%20Web%20%2F%20PWA-C6613F?style=flat-square" />
  <img alt="Stack" src="https://img.shields.io/badge/Tauri%20v2-React%2019%20%2B%20mpv-5C764E?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/License-MIT-4A78B0?style=flat-square" />
</p>

</div>

---

<p align="center">
  <img src="./assets/screenshots/desktop-workspace.jpg" alt="SubLens desktop workspace with offline dictionary, Japanese furigana, and context-aware AI chat" width="100%" />
</p>

<p align="center">
  <img src="./assets/screenshots/cinema-overlay.jpg" alt="Clickable fullscreen cinema subtitles and floating mini dictionary card" width="75%" />
  &nbsp;
  <img src="./assets/screenshots/mobile-lan.jpg" alt="LAN mobile companion streaming from PC library" width="21.6%" />
</p>

## Features

### Local Playback & Subtitles
- **Embedded `mpv` (D3D11 `gpu-next`)**: Hardware-decoded local 4K HDR, 10-bit HEVC, and multi-audio MKV playback.
- **Clickable Fullscreen Subtitles**: In Cinema Mode, subtitles render in a transparent child window so words remain clickable without leaving fullscreen, with adjustable height, font size, backdrop/stroke toggle, and edge-reveal controls.
- **Subtitle Navigation & Auto-Sync**: Cycle `Bilingual / Target Only / Hidden`, jump by cue, replay, loop single lines, auto-pause per cue, hold `→` for 3x speed, and customize all 21 shortcuts. Automatically scans sidecar subtitles and embedded MKV text tracks, with optional 5.1 center-channel (`FC`) VAD auto-sync and one-click manual cue alignment.

### Offline Dictionary & Notes
- **Zero-Latency Local Lookups**: Bundles **ECDICT** (English with inflection lemmatization), **JMdict** (Japanese), and **Lindera / IPADIC** offline Japanese tokenization and furigana rendering.
- **Notes & Open Export**: Saves selected terms with sentence context, timestamp, and video frame snapshot; supports search and export to **Markdown** or standard **Anki TSV** (`#columns` header for mapping to any personal note type).

### AI Chat
- **Context & Frame-Aware Conversations**: While a dictionary handles literal definitions, slang, nuance, cultural references, or plot questions need surrounding context. SubLens automatically packages the current episode, timestamp, surrounding subtitle lines, and an optional video frame snapshot right beside playback, with per-episode continuity and hover recall-to-edit.
- **Flexible Backends**:
  - **Local CLIs**: Reuse existing local installations of **Antigravity (`agy`)**, **Codex (`codex`)**, or **Claude Code (`claude`, experimental)** with no extra API billing.
  - **OpenAI-Compatible APIs**: Presets for DeepSeek, Gemini, OpenRouter, Qwen, and local Ollama (keyless), with streaming output and graceful text fallback for non-vision models.
- **No Lock-In**: Playback, offline dictionaries, furigana, subtitle sync, LAN streaming, and note export all work offline even without configuring an AI backend.

<p align="center">
  <img src="./assets/screenshots/desktop-chat.jpg" alt="Discussing plot details and puns with episode subtitle context" width="100%" />
</p>

### LAN Mobile Companion
- **Watch Your PC Library Over Wi-Fi**: Built-in LAN server (QR code / 4-digit PIN pairing) lets any phone or tablet stream videos directly from your PC hard drive without copying files or configuring Jellyfin/Plex.
- **Dual-Path Streaming**: Native single-audio MP4s stream via HTTP 206 byte-range direct play; MKVs and multi-audio files remux/transcode on the fly to fMP4 HLS with hardware encoder probing and automatic software fallback.
- **Synced Progress & Power Controls**: Watch progress, subtitle settings, dictionary lookup, and AI chat stay synced with the desktop database. Includes remote PC sleep, timed shutdown, and shutdown-after-episode. Works in any modern mobile browser, with extra full-screen and landscape layout polish for iOS Safari PWA.

---

## Storage & Privacy

- **Media-Adjacent Storage**: Only `%LOCALAPPDATA%\com.sublens.player\prefs.json` (~3 KB) is stored on the system drive. The SQLite database, frame snapshots, logs, and temporary HLS segments live inside `<your-media-root>/.sublens/`.
- **Rename-Resilient Tracking**: Watch progress, subtitle offsets, notes, and per-episode AI sessions are linked via a fast 128 KB head+tail content hash so renaming or reorganizing files outside SubLens preserves your history.
- **Hidden Folders**: Dot-directories and Windows hidden folders are excluded by default from browsing, history, and notes (temporarily toggleable on desktop, or PIN-gated per session on mobile).

---

## Scope & Alternatives

SubLens focuses on everyday local viewing, instant offline lookups, context-aware AI chat, and LAN mobile continuation:
- Desktop hosting relies on Win32 `mpv` window embedding and currently targets **Windows 10/11** (the LAN web UI is platform-agnostic).
- It does not include live speech-to-text (Whisper ASR) or bitmap subtitle OCR (PGS/VobSub). For Blu-ray bitmap tracks, pair an external text subtitle or switch to native `mpv` subtitle rendering.

If you specifically need live ASR transcription, bitmap OCR, or hardcore Anki sentence-mining workflows, check out these great open-source projects:
- **[LLPlayer](https://github.com/umlx5h/LLPlayer)** — Windows language-learning player with real-time Whisper ASR, bitmap OCR, AI translation, and Yomitan support.
- **[Memento](https://github.com/ripose-jp/Memento)** — Cross-platform `mpv`-based Japanese study player with built-in Yomitan lookup and AnkiConnect mining.
- **[asbplayer](https://github.com/asbplayer/asbplayer)** / **[mpvacious](https://github.com/tatsumoto-ren/mpvacious)** — Mature sentence-mining workflows for web streams and vanilla `mpv`.

---

## Getting Started

1. Download `SubLens-v*-win64-portable.zip` from **[Releases](../../releases)** and extract anywhere.
2. Launch `sublens.exe` and open a local media folder or drag-and-drop a video file.
3. For MKV LAN streaming and VAD subtitle auto-sync, ensure `ffmpeg` and `ffprobe` are available on `PATH` (e.g. `winget install Gyan.FFmpeg`) or placed under `resources/ffmpeg/`.
4. Click the phone icon in the top bar and scan the QR code from your phone on the same Wi-Fi network.

---

## Building from Source

Requires Windows 10/11, Node.js 20+, Rust stable, `mpv.exe`, and `sublens_dict.db`.

```powershell
npm install
npm run setup:resources     # verify mpv.exe, sublens_dict.db, optional ffmpeg
npm run dev                 # browser UI preview (?mobile=1 for mobile layout)
npm run tauri dev           # Windows desktop dev runtime
npm test
cargo test --manifest-path src-tauri\Cargo.toml --lib
npm run build:portable      # builds dist-portable/SubLens-v*-win64-portable.zip
```

## Contributing & License

Issues and pull requests are welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md).

Licensed under the [MIT License](./LICENSE).
