<#
.SYNOPSIS
    Checks (and optionally builds) third-party binary & dictionary resources required to build SubLens from source.
.DESCRIPTION
    SubLens keeps large binaries (`mpv.exe`, `ffmpeg.exe`, `sublens_dict.db`) out of Git.
    Run this script after `git clone` to verify your local `src-tauri/resources/` layout.
#>

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$ResRoot = Join-Path $RepoRoot 'src-tauri\resources'

$MpvExe = Join-Path $ResRoot 'mpv\mpv.exe'
$DictDb = Join-Path $ResRoot 'dict\sublens_dict.db'
$FfmpegExe = Join-Path $ResRoot 'ffmpeg\ffmpeg.exe'
$FfprobeExe = Join-Path $ResRoot 'ffmpeg\ffprobe.exe'

Write-Host '=== SubLens Resource Readiness Check ===' -ForegroundColor Cyan

if (Test-Path $MpvExe) {
    Write-Host "[OK] mpv.exe found: $MpvExe" -ForegroundColor Green
} else {
    Write-Host "[MISSING] mpv.exe -> Download Windows x86_64 mpv build (e.g. shinchiro mpv-winbuild) and extract mpv.exe into:" -ForegroundColor Yellow
    Write-Host "          $ResRoot\mpv\"
}

if (Test-Path $DictDb) {
    $mb = [math]::Round((Get-Item $DictDb).Length / 1MB, 1)
    Write-Host "[OK] Offline dictionary found: $DictDb ($mb MB)" -ForegroundColor Green
} else {
    Write-Host "[MISSING] Offline dictionary ($DictDb)." -ForegroundColor Yellow
    Write-Host "          Run: python scripts/build_dict.py" -ForegroundColor Yellow
}

$sysFfmpeg = Get-Command ffmpeg -ErrorAction SilentlyContinue
if ((Test-Path $FfmpegExe) -and (Test-Path $FfprobeExe)) {
    Write-Host "[OK] Bundled ffmpeg + ffprobe found: $ResRoot\ffmpeg\" -ForegroundColor Green
} elseif ($sysFfmpeg) {
    Write-Host "[OK] System ffmpeg found in PATH: $($sysFfmpeg.Source)" -ForegroundColor Green
} else {
    Write-Host "[OPTIONAL] ffmpeg / ffprobe not found (needed for iPhone LAN HLS transcoding & VAD subtitle auto-sync)." -ForegroundColor Yellow
    Write-Host "           Install via `winget install Gyan.FFmpeg` or drop ffmpeg.exe + ffprobe.exe into $ResRoot\ffmpeg\"
}
