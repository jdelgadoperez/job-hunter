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
# An earlier npm install may have rewritten package-lock.json, which would block the pull.
node scripts/restore-lockfile.mjs || true
git pull --ff-only

echo "Refreshing dependencies…"
# --no-save: some npm versions would otherwise rewrite package-lock.json and block the next update.
npm install --no-save

# npm can finish without the native SQLite binary, and then nothing can open the database.
if ! node scripts/check-sqlite.mjs; then
  echo "job-hunter can't run without it. Run 'npm rebuild better-sqlite3' in this folder, then ./update.sh again." >&2
  echo "If it still fails, see Troubleshooting in INSTALL.md." >&2
  exit 1
fi

echo "Re-running setup…"
npm run setup -- --yes

# Setup only warns when the dashboard build fails; an update that leaves no dashboard is a failure.
if [ ! -f web/dist/index.html ]; then
  echo "The dashboard build failed (web/dist/index.html is missing). Run 'npm run build:web' to see why." >&2
  exit 1
fi

if [ "${JOB_HUNTER_UPDATE_NO_RESTART:-}" = "1" ]; then
  echo "✓ Update complete."
  exit 0
fi

if [ -f "$HOME/Library/LaunchAgents/com.job-hunter.dashboard.plist" ]; then
  echo "Restarting the background service to pick up the update…"
  ./service-restart.sh || true
fi
echo "✓ Update complete. If 'npm run serve' is running, restart it to pick up the changes."
