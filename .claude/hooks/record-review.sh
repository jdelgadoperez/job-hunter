#!/usr/bin/env bash
# record-review.sh — record that a required review ran cleanly on HEAD.
#
# Usage: .claude/hooks/record-review.sh <review> ["<one-line verdict>"]
#        .claude/hooks/record-review.sh --publish
#   <review> is one of: staff-eng-pre-flight code-review security-review
#
# Writes <git-common-dir>/review-gate/<review>/<HEAD sha>, which review-gate.sh
# checks before letting a PR out. Run it only after the review actually ran on
# this HEAD and its blocking findings are fixed or accepted by the user.
#
# It also posts the review as a `review-gate/<review>` commit status on GitHub,
# which the repo's ruleset can require before merging (CI's check, for sessions
# where review-gate.sh doesn't run). That needs the commit pushed and `gh` able
# to write statuses; when it can't, the local record still stands and
# `--publish` posts every review recorded for HEAD once the commit is pushed.
#
# Installed per repo from mac-setup's claude-harness/review-gate/.
set -uo pipefail

REVIEWS="staff-eng-pre-flight code-review security-review"

# owner/repo of origin, from https://github.com/o/r(.git), git@github.com:o/r.git
# or a proxy URL ending in /o/r.
repo_slug() {
  git remote get-url origin 2>/dev/null \
    | sed -nE 's#^.*[/:]([^/:]+)/([^/]+)$#\1/\2#p' | sed -E 's#\.git$##'
}

# publish <review> <sha> <note>: best effort, never fails the record.
publish() {
  local slug desc
  command -v gh >/dev/null 2>&1 || { echo "  (not published: gh not installed)"; return 1; }
  slug=$(repo_slug)
  [ -n "$slug" ] || { echo "  (not published: can't read owner/repo from origin)"; return 1; }
  desc=$(printf '%s' "$3" | tr '\n' ' ' | cut -c1-140)
  local err
  if err=$(gh api -X POST "repos/$slug/statuses/$2" -f state=success \
    -f context="review-gate/$1" -f description="$desc" 2>&1 >/dev/null); then
    echo "  published review-gate/$1 on $slug"
  else
    echo "  (not published: $(printf '%s' "$err" | head -n1))"
    echo "  (if the commit isn't pushed yet, push it, then run $0 --publish)"
    return 1
  fi
}

review="${1:-}"
note="${2:-clean}"

if [ "$review" = "--publish" ]; then
  sha=$(git rev-parse HEAD 2>/dev/null) || { echo "not inside a git repo with a commit" >&2; exit 2; }
  common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || { echo "cannot find .git dir" >&2; exit 2; }
  found=0 failed=0
  for r in $REVIEWS; do
    f="$common/review-gate/$r/$sha"
    [ -f "$f" ] || continue
    found=1
    publish "$r" "$sha" "$(sed -n 's/^note: //p' "$f")" || failed=1
  done
  [ "$found" -eq 1 ] || { echo "no reviews recorded for $(printf '%s' "$sha" | cut -c1-12)" >&2; exit 1; }
  exit "$failed"
fi

[ -n "$review" ] || { echo "usage: $0 <review> [verdict] | --publish  (reviews: $REVIEWS)" >&2; exit 2; }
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
publish "$review" "$sha" "$note" || true
