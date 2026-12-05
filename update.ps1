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

# $ErrorActionPreference doesn't stop on a failing native command (git, npm) in Windows
# PowerShell, so check each exit code and stop on the first failure.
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

Write-Host "Pulling the latest version..."
git pull --ff-only
Assert-LastExit "git pull"

Write-Host "Refreshing dependencies..."
npm install
Assert-LastExit "npm install"

Write-Host "Re-running setup..."
npm run setup -- --yes
Assert-LastExit "Setup"

if ($env:JOB_HUNTER_UPDATE_NO_RESTART -eq "1") {
    Write-Host "Update complete."
    exit 0
}

if (Get-ScheduledTask -TaskName "JobHunterDashboard" -ErrorAction SilentlyContinue) {
    Write-Host "Restarting the background service to pick up the update..."
    & "$PSScriptRoot\service-restart.ps1"
}
Write-Host "Update complete. If 'npm run serve' is running, restart it to pick up the changes."
