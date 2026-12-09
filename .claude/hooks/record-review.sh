#!/usr/bin/env bash
# record-review.sh — record that a required review ran cleanly on HEAD.
#
# Usage: .claude/hooks/record-review.sh <review> ["<one-line verdict>"]
#   <review> is one of: staff-eng-pre-flight code-review security-review
#
# Writes <git-common-dir>/review-gate/<review>/<HEAD sha>, which review-gate.sh
# checks before letting a PR out. Run it only after the review actually ran on
# this HEAD and its blocking findings are fixed or accepted by the user.
#
# Installed per repo from mac-setup's claude-harness/review-gate/.
set -uo pipefail

REVIEWS="staff-eng-pre-flight code-review security-review"

review="${1:-}"
note="${2:-clean}"

[ -n "$review" ] || { echo "usage: $0 <review> [verdict]  (reviews: $REVIEWS)" >&2; exit 2; }
case " $REVIEWS " in
  *" $review "*) ;;
  *) echo "unknown review '$review' (expected one of: $REVIEWS)" >&2; exit 2 ;;
esac

sha=$(git rev-parse HEAD 2>/dev/null) || { echo "not inside a git repo with a commit" >&2; exit 2; }
common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || { echo "cannot find .git dir" >&2; exit 2; }
branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?')

dir="$common/review-gate/$review"
mkdir -p "$dir"
{
  echo "review: $review"
  echo "sha: $sha"
  echo "branch: $branch"
  echo "recorded: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "note: $note"
} > "$dir/$sha"

echo "recorded $review for $(printf '%s' "$sha" | cut -c1-12) on $branch"
