<#
.SYNOPSIS
    Maintains a clean, privacy-safe `public` branch stripped of internal `docs/`, `AGENTS.md`,
    and historical development commits so GitHub never exposes old internal docs or personal emails.

    - First run: creates an orphan `public` branch with a single pristine snapshot commit.
    - Subsequent runs: creates a normal incremental commit on `public` matching the clean
      snapshot of `main` (no force-push needed once published!).

.PARAMETER Message
    Optional commit message for the public sync commit.

.PARAMETER ResetHistory
    Re-create `public` as a fresh single-commit orphan branch (only use before first public push).

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts/sync-public-branch.ps1
    git push origin public:main
#>
param(
    [string]$Message = "",
    [switch]$ResetHistory
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot

try {
    $status = git status --porcelain
    if ($status) {
        throw "Working tree is not clean. Commit or stash changes on main first."
    }

    $currentBranch = (git rev-parse --abbrev-ref HEAD).Trim()
    if ($currentBranch -ne 'main') {
        throw "Run this script from `main` (current branch: $currentBranch)."
    }

    $authorEmail = (git config user.email).Trim()
    if ($authorEmail -match 'qq\.com|163\.com|gmail\.com') {
        Write-Warning "Current git user.email is '$authorEmail'. Consider switching to your GitHub noreply email before syncing public."
    }

    $mainShortSha = (git rev-parse --short HEAD).Trim()
    $hasPublic = $false
    git show-ref --verify --quiet refs/heads/public
    if ($LASTEXITCODE -eq 0) { $hasPublic = $true }

    if ($ResetHistory -and $hasPublic) {
        Write-Host '[SubLens] Resetting existing `public` branch to fresh orphan history...' -ForegroundColor Yellow
        git branch -D public | Out-Null
        $hasPublic = $false
    }

    if (-not $hasPublic) {
        Write-Host '[SubLens] Creating pristine orphan `public` branch (zero internal history)...' -ForegroundColor Cyan
        git checkout --orphan public | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Failed to create orphan public branch" }
        git rm -rf --cached . | Out-Null
        git checkout main -- . | Out-Null
        git rm -rf --ignore-unmatch docs AGENTS.md | Out-Null
        $commitMsg = if ($Message) { $Message } else { "feat: SubLens initial public release" }
        git commit -m $commitMsg
        if ($LASTEXITCODE -ne 0) { throw "Initial commit on public branch failed" }
    } else {
        Write-Host '[SubLens] Updating `public` branch incrementally from `main`...' -ForegroundColor Cyan
        git checkout public | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Failed to checkout public branch" }

        # Replace index & working tree with clean snapshot from main
        git rm -rf --quiet . | Out-Null
        git checkout main -- . | Out-Null
        git rm -rf --ignore-unmatch docs AGENTS.md | Out-Null

        $staged = git diff --cached --name-only
        if ($staged) {
            $commitMsg = if ($Message) { $Message } else { "chore: sync public release from main ($mainShortSha)" }
            git commit -m $commitMsg
            if ($LASTEXITCODE -ne 0) { throw "Incremental commit on public branch failed" }
        } else {
            Write-Host '[SubLens] `public` branch is already up to date with `main`.' -ForegroundColor Green
        }
    }

    git checkout main | Out-Null
    Write-Host '[SubLens] `public` branch is ready! Verify with `git log public --stat -n 3` and push via:' -ForegroundColor Green
    Write-Host '  git push origin public:main' -ForegroundColor White
} finally {
    $cur = (git rev-parse --abbrev-ref HEAD 2>$null)
    if ($cur -and $cur.Trim() -ne 'main') {
        git checkout main 2>$null | Out-Null
    }
    Pop-Location
}
