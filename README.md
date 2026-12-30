<div align="center">

<h1>SubLens</h1>

<p>基于 Tauri 与 <code>mpv</code> 的 Windows 本地视频播放器——集高码率观影、离线英日词典、结合上下文台词与画面的 AI 对话，以及局域网手机续看于一体。</p>

<p>
  <a href="./README.md">简体中文</a> ·
  <a href="./README_EN.md">English</a> ·
  <a href="#使用方式">使用方式</a> ·
  <a href="#定位与同类参考">定位与同类参考</a> ·
  <a href="#从源码构建">从源码构建</a>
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
  <img src="./assets/screenshots/desktop-workspace.jpg" alt="SubLens 桌面端主界面：离线查词、日语振假名与结合语境的 AI 对话" width="100%" />
</p>

<p align="center">
  <img src="./assets/screenshots/cinema-overlay.jpg" alt="全屏影院悬浮可点字幕与迷你离线词卡" width="75%" />
  &nbsp;
  <img src="./assets/screenshots/mobile-lan.jpg" alt="手机局域网续看电脑片库" width="21.6%" />
</p>

## 主要功能

### 本地播放与字幕
- **内嵌 `mpv`（D3D11 `gpu-next`）**：直接硬解本地 4K HDR、10-bit HEVC 与多音轨 MKV，不经过转码压缩。
- **全屏可点字幕**：影院全屏模式通过独立透明子窗口渲染字幕，不切出全屏即可单击查词；支持拖拽字幕高度、调整字号、切换底框或纯净描边，以及边缘呼出控制栏。
- **精听与字幕工具**：一键切换 `双语 / 仅外语 / 无字幕`；支持按台词跳转上一句/下一句、重播、单句循环、逐句播完自动暂停、长按 `→` 临时 3 倍速，21 项快捷键均可在设置中自定义。
- **自动扫描与字幕对齐**：自动加载同目录外挂字幕（`.ass`/`.srt`/`.ssa`/`.vtt`）及 MKV 内封软字幕并识别常见编码；字幕偏移时，可对 5.1/7.1 音轨抽取中置人声声道（`FC`）自动对齐，或在字幕列表中一键「对齐到此」。

### 离线词典与笔记
- **本地词典与日语注音**：内置 **ECDICT**（英语，支持词形还原）、**JMdict**（日语）SQLite 词典与 **Lindera / IPADIC** 离线日语分词振假名，查词完全离线且无网络延迟。
- **笔记与导出**：收藏词句时自动附带原句、释义、时间点与当前帧截图，支持检索以及导出为 **Markdown** 或带 `#columns` 标准头的 **Anki TSV** 文件（导入 Anki 时可自由映射到个人卡片模板）。

### AI 对话
- **带着上下文台词与画面直接聊**：词典能解决字面释义，但遇到俚语、语气、文化梗，或者看到一半想顺手讨论剧情细节时，提问会自动附带当前剧集、进度、前后 8 句字幕上下文以及可选的当前视频帧截图，不用反复复制切窗口；支持按集续聊与悬停撤回重编。
- **多种接入方式**：
  - **复用本机 CLI**：支持直接调用本机已登录的 **Antigravity (`agy`)**、**Codex (`codex`)** 或 **Claude Code (`claude`，实验性)**，无需额外购买 API。
  - **通用 OpenAI 兼容接口**：内置 DeepSeek、Gemini、OpenRouter、通义千问与本地 Ollama（免 Key）预设，支持流式输出与纯文本模型自动降级。
- **不强制绑定**：未配置任何 AI 服务时，播放、离线词典、日语振假名、字幕对齐、局域网播放与笔记导出均可正常离线使用。

<p align="center">
  <img src="./assets/screenshots/desktop-chat.jpg" alt="结合当前剧集与台词上下文讨论剧情与彩蛋" width="100%" />
</p>

### 局域网手机端
- **直接观看电脑片库**：电脑端内嵌局域网服务（二维码 / 4 位 PIN 配对），离开电脑后，手机或平板在同一 Wi-Fi 下扫码即可直接串流电脑硬盘里的视频，无需拷贝文件或部署 Jellyfin / Plex。
- **智能双路推流**：单音轨标准 MP4 走 HTTP 206 分片直出；MKV 或多音轨走 FFmpeg fMP4 HLS 实时转流（自动检测可用硬件编码并按需回退软解）。
- **同步与远程电源控制**：观看进度、字幕设置与笔记和电脑端实时同步，同时支持词典查词与 AI 对话；内置定时关机、本集播完自动关机及电脑睡眠。兼容任意现代手机浏览器，并对 iOS Safari PWA 的全面屏与一键横屏做了额外适配。

---

## 存储与隐私说明

- **数据随片库存放**：除 `%LOCALAPPDATA%\com.sublens.player\prefs.json`（约 3 KB 的界面偏好与快捷键）外，数据库、截图、日志与临时串流缓存默认保存在所选片库根目录的 `.sublens/` 文件夹中，便于迁移与清理。
- **重命名不丢记录**：通过读取文件局部内容指纹（头尾各 64 KB + 文件大小）关联观看进度、字幕偏移、笔记与对话，在外部重命名或整理视频目录后可自动重新匹配。
- **隐藏目录保护**：以 `.` 开头的目录及 Windows 隐藏属性目录默认不在片库、最近观看与笔记中显示；桌面端可通过设置或快捷键临时切换，手机端需输入 PIN 并在关闭页面后自动回锁。

---

## 定位与同类参考

SubLens 面向「日常本地观影 + 离线查词与上下文 AI 对话 + 局域网手机续看」，目前存在以下明确边界：
- 桌面端依赖 Win32 窗口嵌入 `mpv`，目前仅支持 **Windows 10/11**（局域网网页端不限平台）。
- 不包含本地语音转文字（Whisper ASR）及蓝光图形字幕（PGS/VobSub）实时 OCR；遇到蓝光图形字幕时可配外挂文本字幕，或切换至 `mpv` 原生字幕渲染直接观看。

如果你的核心需求是实时语音识别字幕、图形字幕 OCR 或重度 Anki 挖句制卡流程，下面这些成熟的开源项目可能更适合你：
- **[LLPlayer](https://github.com/umlx5h/LLPlayer)**：支持实时 Whisper 转写、图形字幕 OCR、AI 翻译与 Yomitan 集成的 Windows 语言学习播放器。
- **[Memento](https://github.com/ripose-jp/Memento)**：基于 `mpv`、专注日语 Yomitan 查词与 AnkiConnect 制卡的跨平台播放器。
- **[asbplayer](https://github.com/asbplayer/asbplayer)** / **[mpvacious](https://github.com/tatsumoto-ren/mpvacious)**：分别面向网页流媒体与原生 `mpv` 的成熟挖句制卡方案。

---

## 使用方式

1. 前往 **[Releases](../../releases)** 下载 Windows 便携包 `SubLens-v*-win64-portable.zip` 并解压到任意目录。
2. 运行 `sublens.exe`，打开本地影视文件夹或直接拖入视频文件。
3. 如需在手机上播放 MKV 或使用自动对齐字幕功能，请确保系统已安装 `ffmpeg` / `ffprobe`（可通过 `winget install Gyan.FFmpeg` 安装，或放入程序目录的 `resources/ffmpeg/`）。
4. 如需局域网手机端，点击顶栏手机图标扫码打开即可（iOS Safari 可通过「分享 → 添加到主屏幕」获得独立全屏体验）。

<details>
<summary><strong>常用默认快捷键（可在 <code>Ctrl+,</code> 设置中全部自定义）</strong></summary>

| 快捷键 | 功能 |
| :--- | :--- |
| `Space` / `←` `→` | 播放暂停 / 按秒快退快进（长按 `→` 临时 3x 倍速） |
| `A` / `D`（或 `,` / `.`） | 上一句 / 下一句字幕 |
| `S` / `R` / `Q` | 重播当前句 / 单句循环 / 逐句播完自动暂停 |
| `C` / `Z` `X` | 切换 `双语 / 仅外语 / 无字幕` / 微调字幕偏移 |
| `[` / `]` / `F` / 双击画面 | 上一集 / 下一集 / 系统全屏 / 影院模式 |
| `Ctrl+B` / `Ctrl+\` / `Ctrl+Shift+H` | 展开收起左右栏 / 本次会话临时显示隐藏目录 |

</details>

---

## 从源码构建

环境要求：Windows 10/11、Node.js 20+、Rust stable、`mpv.exe` 及离线词典 `sublens_dict.db`。

```powershell
# 安装前端依赖
npm install

# 检查第三方资源（mpv.exe、sublens_dict.db、可选 ffmpeg）
npm run setup:resources
# 从头生成离线词典：python scripts/build_dict.py

# 浏览器纯前端预览（加 ?mobile=1 预览手机布局）
npm run dev

# Windows 桌面端开发运行
npm run tauri dev

# 运行测试
npm test
cargo test --manifest-path src-tauri\Cargo.toml --lib

# 打包 Windows 便携版 ZIP（输出至 dist-portable/）
npm run build:portable
```

---

## 贡献与协议

欢迎提交 Issue 或 Pull Request，详情请见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

本项目基于 [MIT License](./LICENSE) 开源。
