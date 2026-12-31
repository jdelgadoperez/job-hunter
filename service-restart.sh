#!/usr/bin/env bash
# Restart the job-hunter dashboard service now (macOS). Usage: ./service-restart.sh
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=scripts/service/common.sh
. "scripts/service/common.sh"
require_macos
if [ ! -f "$PLIST" ]; then
  echo "Not installed. Run ./service-install.sh first." >&2
  exit 1
fi
# Delegate to the proven stop + start scripts rather than re-implementing the launchctl dance.
# bootout is asynchronous, and starting again before launchd has unloaded the agent fails. That's
# safe here because service-stop.sh waits for the unload first (wait_for_unload in
# scripts/service/common.sh).
./service-stop.sh
./service-start.sh
