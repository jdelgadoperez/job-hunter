#!/usr/bin/env bash
# review-gate-deps.sh — SessionStart hook: say what the review gate needs but can't find.
#
# The gate fails open when jq is missing, and drops its quote-aware parsing when
# perl is missing, so a session without them is silently ungated. This makes that
# visible: it prints a note for Claude listing missing tools and skills, and is
# silent when everything is present.
#
# Installed per repo from mac-setup's claude-harness/review-gate/.
set -uo pipefail

dir="${CLAUDE_PROJECT_DIR:-$(pwd)}"
missing=""
for tool in jq perl git; do
  command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"
done
skills=""
# Keep in step with claude-harness/review-gate/skills/ (review-gate.test.sh checks).
for s in review-gate staff-eng-pre-flight two-axis-code-review pr-security-review; do
  [ -f "$dir/.claude/skills/$s/SKILL.md" ] || skills="$skills $s"
done
[ -f "$dir/.claude/hooks/record-review.sh" ] || skills="$skills record-review.sh"

[ -z "$missing$skills" ] && exit 0

msg="Review gate setup is incomplete in this session."
[ -n "$missing" ] && msg="$msg Missing tools:$missing (the gate fails open without jq; install them, e.g. in the cloud environment's setup script)."
[ -n "$skills" ] && msg="$msg Missing from .claude/:$skills (re-run mac-setup's bin/install-review-gate on this repo)."
msg="$msg Tell the user, and still run and record all three reviews before opening a PR (see .claude/rules/review-gate.md)."

if command -v jq >/dev/null 2>&1; then
  jq -n --arg ctx "$msg" '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":$ctx}}'
else
  # Plain stdout from a SessionStart hook is added to Claude's context.
  printf '%s\n' "$msg"
fi
exit 0
