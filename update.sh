#!/usr/bin/env bash
# Update job-hunter to the latest version. Pulls the newest code, refreshes dependencies, and
# re-runs setup non-interactively (rebuilds the dashboard, refreshes the browser + skill dictionary;
# your saved settings, profile, and matches are preserved, and the database migrates on next start).
# Usage:  ./update.sh        (or:  bash update.sh)
#
# The dashboard's "Update now" button runs this script too, with JOB_HUNTER_UPDATE_NO_RESTART=1 so
# it skips the service restart (the server restarts itself once the script exits). The server
# tracks progress by the "Pulling…", "Refreshing dependencies…" and "Re-running setup…" lines
# (src/server/update-job.ts), so keep them in step with update.ps1.
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v git >/dev/null 2>&1; then
  echo "git is required to update but was not found." >&2
  exit 1
fi

echo "Pulling the latest version…"
git pull --ff-only

echo "Refreshing dependencies…"
npm install

echo "Re-running setup…"
npm run setup -- --yes

if [ "${JOB_HUNTER_UPDATE_NO_RESTART:-}" = "1" ]; then
  echo "✓ Update complete."
  exit 0
fi

if [ -f "$HOME/Library/LaunchAgents/com.job-hunter.dashboard.plist" ]; then
  echo "Restarting the background service to pick up the update…"
  ./service-restart.sh || true
fi
echo "✓ Update complete. If 'npm run serve' is running, restart it to pick up the changes."
