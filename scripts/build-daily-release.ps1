param(
    [string]$InstallDir = ''
)

$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot

# Resolution order (zero hardcoded personal paths in Git!):
# 1. Explicit -InstallDir argument
# 2. SUBLENS_INSTALL_DIR environment variable
# 3. Gitignored .sublens.local.json { "installDir": "..." }
# 4. Fallback to <repo>/dist-portable/SubLens
if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    if (-not [string]::IsNullOrWhiteSpace($env:SUBLENS_INSTALL_DIR)) {
        $InstallDir = $env:SUBLENS_INSTALL_DIR
    } else {
        $LocalCfg = Join-Path $RepoRoot '.sublens.local.json'
        if (Test-Path $LocalCfg) {
            try {
                $parsed = Get-Content $LocalCfg -Raw | ConvertFrom-Json
                if ($parsed.installDir) {
                    $InstallDir = [string]$parsed.installDir
                }
            } catch {}
        }
    }
}
if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    $InstallDir = Join-Path $RepoRoot 'dist-portable\SubLens'
}

$ExeSource = Join-Path $RepoRoot 'src-tauri\target\release\sublens.exe'
$ResSource = Join-Path $RepoRoot 'src-tauri\resources'
$ExeTarget = Join-Path $InstallDir 'sublens.exe'
$ResTarget = Join-Path $InstallDir 'resources'

Write-Host '[SubLens] Building optimized Release binary (no installer bundle)...' -ForegroundColor Cyan
Push-Location $RepoRoot
try {
    & npx tauri build --no-bundle
    if ($LASTEXITCODE -ne 0) {
        throw "tauri build failed with exit code $LASTEXITCODE"
    }
} finally {
    Pop-Location
}

if (-not (Test-Path $ExeSource)) {
    throw "Release binary not found at $ExeSource"
}

# Stop existing SubLens & its mpv child process if running from $InstallDir
Get-Process -Name 'sublens', 'mpv' -ErrorAction SilentlyContinue | ForEach-Object {
    try {
        if ($_.Path -and $_.Path.StartsWith($InstallDir, [System.StringComparison]::OrdinalIgnoreCase)) {
            Write-Host "[SubLens] Stopping running process $($_.ProcessName) (PID $($_.Id))..." -ForegroundColor Yellow
            Stop-Process -Id $_.Id -Force
        }
    } catch {}
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

# Retry copy briefly so Windows releases the executable file handle cleanly
$copied = $false
for ($i = 0; $i -lt 15; $i++) {
    try {
        Copy-Item -Path $ExeSource -Destination $ExeTarget -Force -ErrorAction Stop
        $copied = $true
        break
    } catch {
        Start-Sleep -Milliseconds 400
    }
}
if (-not $copied) {
    throw "Could not overwrite $ExeTarget (file still locked by another process)"
}

if (Test-Path $ResSource) {
    Get-ChildItem -Path $ResSource -Recurse -File | ForEach-Object {
        $rel = $_.FullName.Substring($ResSource.Length).TrimStart('\')
        $destFile = Join-Path $ResTarget $rel
        $destDir = Split-Path -Parent $destFile
        if (-not (Test-Path $destDir)) {
            New-Item -ItemType Directory -Force -Path $destDir | Out-Null
        }
        $needCopy = $true
        if (Test-Path $destFile) {
            $dstInfo = Get-Item $destFile
            if ($dstInfo.Length -eq $_.Length -and $dstInfo.LastWriteTimeUtc -ge $_.LastWriteTimeUtc) {
                $needCopy = $false
            }
        }
        if ($needCopy) {
            Copy-Item -Path $_.FullName -Destination $destFile -Force
        }
    }
}

# Create/refresh Desktop shortcut pointing to the standalone binary
$DesktopDir = [Environment]::GetFolderPath('Desktop')
$ShortcutPath = Join-Path $DesktopDir 'SubLens.lnk'
$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = $ExeTarget
$Shortcut.WorkingDirectory = $InstallDir
$Shortcut.IconLocation = "$ExeTarget,0"
$Shortcut.Description = 'SubLens — AI Language Learning Video Player'
$Shortcut.Save()

Write-Host "[SubLens] Release updated successfully!" -ForegroundColor Green
Write-Host "  App Path : $ExeTarget"
Write-Host "  Shortcut : $ShortcutPath"
