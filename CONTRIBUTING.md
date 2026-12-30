# Contributing to SubLens

感谢你对 **SubLens** 的关注与贡献！本项目追求**「精巧、克制、高性能、零臃肿」**，在提交 PR 或 Issue 前，请先花 2 分钟阅读以下约定。

## 1. 开发原则
- 保持软件**精巧、克制、零臃肿**：所有 UI 优先复用现有暖纸墨/暖炭黑 CSS 变量与动效曲线；
- **C 盘洁癖与通用化**：严禁在源码中硬编码任何个人盘符、路径或私密凭据；用户配置统一存 `prefs.json`，重数据全部动态存放在 `<media_root>/.sublens/`；
- **安全红线**：局域网接口严格校验路径沙箱与鉴权，绝不向外暴露磁盘任意读取或删除接口。

## 2. 本地开发环境准备（Windows 10/11）
1. 安装 **Node.js 20+** 与 **Rust stable**（MSVC toolchain）。
2. 克隆仓库并安装前端依赖：
   ```powershell
   npm install
   ```
3. 运行资源检查脚本，准备第三方二进制与离线词典：
   ```powershell
   npm run setup:resources
   ```
   - `src-tauri/resources/mpv/mpv.exe`（Windows x86_64 mpv 构建）
   - `src-tauri/resources/dict/sublens_dict.db`（运行 `python scripts/build_dict.py` 一键构建 ECDICT + JMdict 离线 SQLite）
   - `ffmpeg` / `ffprobe`（用于手机端 MKV HLS 推流与 VAD 字幕自动对齐，放入 `src-tauri/resources/ffmpeg/` 或系统 `PATH`）
4. 启动开发模式：
   ```powershell
   # 纯浏览器 UI 预览（含模拟数据，加 ?mobile=1 预览 iPhone 布局）
   npm run dev

   # Windows 桌面真机热更新调试
   npm run tauri dev
   ```

## 3. 提交 PR 前自检
- 运行前端类型检查与单测：`npm run build; npm test`
- 运行 Rust 后端单测：`cargo test --manifest-path src-tauri\Cargo.toml --lib`
- 严禁硬编码个人路径、API Key 或敏感凭据；
- 新增功能、修复退化或修改架构时，请同步更新对应的 `docs/*.md` 文档。
