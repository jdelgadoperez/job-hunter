# Update job-hunter to the latest version. Pulls the newest code, refreshes dependencies, and
# re-runs setup non-interactively (rebuilds the dashboard, refreshes the browser + skill dictionary;
# your saved settings, profile, and matches are preserved, and the database migrates on next start).
# Usage (PowerShell):  ./update.ps1
#
# The dashboard's "Update now" button runs this script too, with JOB_HUNTER_UPDATE_NO_RESTART=1 so
# it skips the service restart (the server restarts itself once the script exits). The server
# tracks progress by the "Pulling...", "Refreshing dependencies..." and "Re-running setup..." lines
# (src/server/update-job.ts), so keep them in step with update.sh.
$ErrorActionPreference = "Stop"

# git and npm write progress to stderr. When the dashboard runs this script with its output
# piped, Windows PowerShell 5.1 turns that stderr into error records, which "Stop" would treat as
# fatal even on success. So native steps run under "Continue" and each exit code is checked instead.
function Assert-LastExit([string]$Step) {
    if ($LASTEXITCODE -ne 0) {
        Write-Error "$Step failed (exit code $LASTEXITCODE)."
        exit $LASTEXITCODE
    }
}

Set-Location -Path $PSScriptRoot

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Error "git is required to update but was not found."
    exit 1
}

$ErrorActionPreference = "Continue"

Write-Host "Pulling the latest version..."
# An earlier npm install may have rewritten package-lock.json, which would block the pull.
node scripts/restore-lockfile.mjs
git pull --ff-only
Assert-LastExit "git pull"

Write-Host "Refreshing dependencies..."
# --no-save: some npm versions would otherwise rewrite package-lock.json and block the next update.
npm install --no-save
Assert-LastExit "npm install"

# npm can finish without the native SQLite binary, and then nothing can open the database.
node scripts/check-sqlite.mjs
if ($LASTEXITCODE -ne 0) {
    Write-Host "job-hunter can't run without it. Run 'npm rebuild better-sqlite3' in this folder, then ./update.ps1 again."
    Write-Host "If it still fails, see Troubleshooting in INSTALL.md."
    exit 1
}

Write-Host "Re-running setup..."
npm run setup -- --yes
Assert-LastExit "Setup"

# Setup only warns when the dashboard build fails; an update that leaves no dashboard is a failure.
if (-not (Test-Path (Join-Path $PSScriptRoot "web\dist\index.html"))) {
    Write-Host "The dashboard build failed (web\dist\index.html is missing). Run 'npm run build:web' to see why."
    exit 1
}

$ErrorActionPreference = "Stop"

if ($env:JOB_HUNTER_UPDATE_NO_RESTART -eq "1") {
    Write-Host "Update complete."
    exit 0
}

if (Get-ScheduledTask -TaskName "JobHunterDashboard" -ErrorAction SilentlyContinue) {
    Write-Host "Restarting the background service to pick up the update..."
    & "$PSScriptRoot\service-restart.ps1"
}
Write-Host "Update complete. If 'npm run serve' is running, restart it to pick up the changes."
