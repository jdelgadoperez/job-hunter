#!/usr/bin/env bash
# Start the job-hunter dashboard service now (macOS). Usage: ./service-start.sh
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=scripts/service/common.sh
. "scripts/service/common.sh"
require_macos
if [ ! -f "$PLIST" ]; then
  echo "Not installed. Run ./service-install.sh first." >&2
  exit 1
fi
# stop does `bootout` (unload), so start must `bootstrap` (load) again — kickstart alone only works
# on an already-loaded agent. If it can't be loaded, this stops here with launchctl's error.
load_agent
launchctl kickstart -k "gui/$(id -u)/$LABEL" || {
  code=$?
  echo "launchd has the dashboard service but couldn't start it (launchctl exit code $code)." >&2
  echo "If it was just stopped, wait a few seconds and run ./service-start.sh again." >&2
  exit "$code"
}
echo "Started. Open http://localhost:48373"
