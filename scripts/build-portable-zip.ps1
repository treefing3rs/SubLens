param(
    [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
$PkgJson = Get-Content (Join-Path $RepoRoot 'package.json') -Raw | ConvertFrom-Json
$Version = if ($PkgJson.version) { $PkgJson.version } else { '0.1.0' }

$OutRoot = Join-Path $RepoRoot 'dist-portable'
$StageDir = Join-Path $OutRoot "SubLens-v$Version-win64-portable"
$ZipPath = Join-Path $OutRoot "SubLens-v$Version-win64-portable.zip"
$ExeSource = Join-Path $RepoRoot 'src-tauri\target\release\sublens.exe'
$ResSource = Join-Path $RepoRoot 'src-tauri\resources'

if (-not $SkipBuild) {
    Write-Host "[SubLens] Building Release binary for portable v$Version..." -ForegroundColor Cyan
    Push-Location $RepoRoot
    try {
        & npx tauri build --no-bundle
        if ($LASTEXITCODE -ne 0) {
            throw "tauri build failed with exit code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }
}

if (-not (Test-Path $ExeSource)) {
    throw "Release binary not found at $ExeSource. Run without -SkipBuild first."
}
if (-not (Test-Path (Join-Path $ResSource 'mpv\mpv.exe'))) {
    throw "Missing src-tauri/resources/mpv/mpv.exe. Run `npm run setup:resources` first."
}
if (-not (Test-Path (Join-Path $ResSource 'dict\sublens_dict.db'))) {
    throw "Missing src-tauri/resources/dict/sublens_dict.db. Run `python scripts/build_dict.py` first."
}

if (Test-Path $StageDir) { Remove-Item -Recurse -Force $StageDir }
if (Test-Path $ZipPath) { Remove-Item -Force $ZipPath }
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null

Copy-Item -Path $ExeSource -Destination (Join-Path $StageDir 'sublens.exe') -Force

# Copy bundled resources (mpv, offline dictionary, optional ffmpeg)
$ResTarget = Join-Path $StageDir 'resources'
if (Test-Path $ResSource) {
    Copy-Item -Path $ResSource -Destination $ResTarget -Recurse -Force
}

$QuickStart = @"
SubLens v$Version (Windows 64-bit Portable)
===========================================

1. Double-click `sublens.exe` to launch (no installation required, zero clutter on C: drive).
2. Click "打开片库目录" to pick your local video folder — watch progress, notes & AI chats are stored inside `<your-folder>/.sublens/`.
3. AI Companion supports:
   - Local Subscription CLIs (Zero API cost): Antigravity CLI (Google), Codex CLI (ChatGPT), Claude Code CLI
   - Universal OpenAI-compatible APIs: DeepSeek, Google Gemini, OpenRouter, Qwen, or local Ollama
   - Offline mode works out of the box with 0ms built-in ECDICT + JMdict dictionaries & Japanese furigana!
4. iPhone LAN Companion & Subtitle Auto-Sync require `ffmpeg` + `ffprobe` in `resources/ffmpeg/` or system PATH.

License: MIT
"@
Set-Content -Path (Join-Path $StageDir 'README.txt') -Value $QuickStart -Encoding UTF8

Write-Host "[SubLens] Compressing portable archive..." -ForegroundColor Cyan
Compress-Archive -Path "$StageDir\*" -DestinationPath $ZipPath -CompressionLevel Optimal

$sizeMb = [math]::Round((Get-Item $ZipPath).Length / 1MB, 1)
Write-Host "[SubLens] Portable release ready!" -ForegroundColor Green
Write-Host "  ZIP Path : $ZipPath ($sizeMb MB)"
