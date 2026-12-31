#!/usr/bin/env bash
# Tests for service-start.sh, offline and on any OS: a throwaway HOME plus fake `uname`, `sleep`
# and `launchctl`. The real launchd is covered by the macOS legs of install.yml.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
script="$here/../../service-start.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fails=0

check() { # name expected actual
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=1; fi
}

mkdir -p "$tmp/bin" "$tmp/home/Library/LaunchAgents"
touch "$tmp/home/Library/LaunchAgents/com.job-hunter.dashboard.plist"
printf '#!/bin/sh\necho Darwin\n' > "$tmp/bin/uname"
printf '#!/bin/sh\n' > "$tmp/bin/sleep"

# Fake launchctl: logs each verb and keeps "loaded" as a file. The first $BOOTSTRAP_FAILURES
# bootstraps fail with a numbered error, as does bootstrapping an agent that is already loaded.
# kickstart fails on an agent that isn't loaded, or is still unloading (<state>/unloading).
cat > "$tmp/bin/launchctl" <<'FAKE'
#!/usr/bin/env bash
echo "$1" >> "$STATE/calls"
case "$1" in
  print) [ -f "$STATE/loaded" ] ;;
  bootstrap)
    n=$(grep -c '^bootstrap$' "$STATE/calls")
    if [ -f "$STATE/loaded" ] || [ "$n" -le "$BOOTSTRAP_FAILURES" ]; then
      echo "Bootstrap failed: 5: Input/output error (attempt $n)" >&2
      exit 5
    fi
    touch "$STATE/loaded" ;;
  kickstart)
    [ -f "$STATE/loaded" ] || exit 113
    [ ! -f "$STATE/unloading" ] || exit 37 ;;
esac
FAKE
chmod +x "$tmp/bin/"*

run() { # state-dir bootstrap-failures; leaves $code, output in <state>/out and <state>/err
  code=0
  STATE="$1" BOOTSTRAP_FAILURES="$2" HOME="$tmp/home" PATH="$tmp/bin:$PATH" \
    "$script" > "$1/out" 2> "$1/err" || code=$?
}
count() { grep -c "^$2\$" "$1/calls" || true; } # state-dir verb

s="$tmp/stopped"; mkdir "$s"
run "$s" 0
check "stopped agent: succeeds" 0 "$code"
check "stopped agent: kickstarted" 1 "$(count "$s" kickstart)"
check "stopped agent: quiet on stderr" "" "$(cat "$s/err")"

s="$tmp/loaded"; mkdir "$s"; touch "$s/loaded"
run "$s" 0
check "already loaded: succeeds" 0 "$code"
check "already loaded: kickstarted" 1 "$(count "$s" kickstart)"
check "already loaded: quiet on stderr" "" "$(cat "$s/err")"

s="$tmp/once"; mkdir "$s"
run "$s" 1
check "bootstrap fails once: succeeds" 0 "$code"
check "bootstrap fails once: retried" 2 "$(count "$s" bootstrap)"
check "bootstrap fails once: kickstarted" 1 "$(count "$s" kickstart)"

s="$tmp/always"; mkdir "$s"
run "$s" 99
check "bootstrap keeps failing: exits 1" 1 "$code"
check "bootstrap keeps failing: retried only once" 2 "$(count "$s" bootstrap)"
check "bootstrap keeps failing: never kickstarted" 0 "$(count "$s" kickstart)"
check "bootstrap keeps failing: doesn't claim it started" "" "$(cat "$s/out")"
check "bootstrap keeps failing: shows launchctl's error" 1 \
  "$(grep -c 'Bootstrap failed: 5: Input/output error (attempt 2)' "$s/err" || true)"

# What a restart hits if launchd is still unloading the agent when wait_for_unload gives up.
s="$tmp/unloading"; mkdir "$s"; touch "$s/loaded" "$s/unloading"
run "$s" 0
check "still unloading: keeps kickstart's exit code" 37 "$code"
check "still unloading: doesn't claim it started" "" "$(cat "$s/out")"
check "still unloading: says what to do" 1 "$(grep -c 'run ./service-start.sh again' "$s/err" || true)"

exit "$fails"
