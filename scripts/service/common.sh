# shellcheck shell=bash
# scripts/service/common.sh
# Shared helpers for the job-hunter dashboard service scripts (macOS). Sourced, not executed.

# LABEL and PLIST are consumed by the scripts that source this file.
# shellcheck disable=SC2034
LABEL="com.job-hunter.dashboard"
# shellcheck disable=SC2034
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

require_node() {
  if ! command -v node >/dev/null 2>&1; then
    echo "Node.js is required but was not found. Install Node 24 (see .nvmrc) from https://nodejs.org and re-run." >&2
    exit 1
  fi
  local major
  major="$(node -p 'process.versions.node.split(".")[0]')"
  if [ "$major" -lt 22 ]; then
    echo "job-hunter needs Node 22 or newer (found $(node -v)). Install Node 24 (see .nvmrc) from https://nodejs.org and re-run." >&2
    exit 1
  fi
}

repo_dir() {
  # This file lives at <repo>/scripts/service/common.sh
  # An exported CDPATH makes `cd` echo the resolved directory, which would leak into the captured
  # path — clear it and silence `cd` so only `pwd` reaches stdout.
  CDPATH='' cd -- "$(dirname "${BASH_SOURCE[0]}")/../.." >/dev/null && pwd
}

data_dir() {
  if [ -n "${JOB_HUNTER_HOME:-}" ]; then
    printf '%s' "$JOB_HUNTER_HOME"
  else
    printf '%s' "$HOME/.job-hunter"
  fi
}

log_file() {
  local dir
  dir="$(data_dir)/logs"
  mkdir -p "$dir"
  printf '%s' "$dir/dashboard.log"
}

node_bin() { command -v node; }

serve_entry() { printf '%s' "$(repo_dir)/src/cli/main.ts"; }

# The service is a launchd agent, so these scripts only work on macOS. Elsewhere (Linux), say so
# before writing anything, instead of leaving a plist behind and failing on a missing launchctl.
require_macos() {
  if [ "$(uname -s)" != "Darwin" ]; then
    echo "The background service needs macOS (launchd) or Windows. On this system, run the dashboard with: job-hunter serve" >&2
    exit 1
  fi
}

agent_loaded() { launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; }

# Load the agent; one that's already loaded is fine. `bootstrap` can report that case with the same
# generic error as a real failure, so when it fails, check whether launchd has the agent. If not,
# retry once in case the failure was temporary.
load_agent() {
  local attempt error=""
  for attempt in 1 2; do
    if error="$(launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>&1)" || agent_loaded; then
      return 0
    fi
    [ "$attempt" -eq 2 ] || sleep 2
  done
  echo "launchd couldn't load the dashboard service ($PLIST). launchctl said:" >&2
  echo "${error:-(no error message)}" >&2
  return 1
}

# `launchctl bootout` returns before launchd has finished unloading the agent. Starting it again
# too soon fails (a restart exited 37 on macOS CI), so wait until launchd no longer knows it.
wait_for_unload() {
  local _
  for _ in $(seq 1 20); do
    agent_loaded || return 0
    sleep 0.5
  done
  echo "launchd still lists $LABEL after 10s." >&2
}
