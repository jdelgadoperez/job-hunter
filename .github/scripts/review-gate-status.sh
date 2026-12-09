#!/usr/bin/env bash
# review-gate-status.sh — keep the review-gate statuses on a PR's head commit.
#
# The main ruleset requires three commit statuses on a PR's head:
#   review-gate/code-review  review-gate/staff-eng-pre-flight  review-gate/security-review
# Agent sessions post them with `.claude/hooks/record-review.sh` after each review runs
# (see .claude/rules/review-gate.md). This script, run by .github/workflows/review-gate.yml,
# covers the two cases no session is around for:
#
#   exempt  The gate applies to PRs from agent branches (`claude/*`) in this repo. Any other
#           PR (Dependabot, people, forks) gets the three statuses as "not required".
#   carry   A push that leaves the PR's own diff unchanged, such as "Update branch" merging in
#           the base, or a rebase onto it, keeps the reviews of the previous head. The diff is
#           compared by `git patch-id`, so line offsets don't matter; any change to the PR's
#           own lines (new code, a hand-resolved conflict) needs fresh reviews. patch-id keeps
#           context lines, so a rebase where the base changed lines right next to a hunk
#           doesn't carry either; that errs toward reviewing again.
#
# Runs under pull_request_target, so it never executes or sources code from the PR: it only
# reads commits with git and calls the statuses API.
#
# Env: REPO, BASE_REF, HEAD_SHA, HEAD_REF, HEAD_REPO, ACTION, BEFORE_SHA (synchronize only).
set -euo pipefail

REVIEWS="code-review staff-eng-pre-flight security-review"
GATED_PREFIX="claude/"
TAB=$(printf '\t')
# Description of an exempt status. Matched below: an exempt status never counts as a review.
EXEMPT_DESC="Not required: not an agent branch"

post() { # review description [state]
  gh api -X POST "repos/$REPO/statuses/$HEAD_SHA" \
    -f state="${3:-success}" -f context="review-gate/$1" -f description="$2" >/dev/null
}

# A commit exempted on another PR can later become an agent branch's head. Its "Not required"
# statuses would then pass the ruleset, so replace them with a failure the reviews overwrite.
# If the statuses can't be read, it marks all three as required and fails the job: an exempt
# status left in place would pass the ruleset, while a real review is just published again.
revoke_exempt() {
  local json exempted r
  if ! json=$(gh api "repos/$REPO/commits/$HEAD_SHA/status?per_page=100"); then
    for r in $REVIEWS; do
      post "$r" "Review required: run the review gate on this commit" failure || true
    done
    echo "couldn't read the statuses on $HEAD_SHA; marked all three as required" >&2
    return 1
  fi
  exempted=$(printf '%s' "$json" | jq -r --arg exempt "$EXEMPT_DESC" \
    '.statuses[] | select((.description // "") == $exempt) | .context | ltrimstr("review-gate/")')
  for r in $exempted; do
    post "$r" "Review required: run the review gate on this commit" failure
  done
}

# The PR's own change: its diff from where it meets the base, as a stable patch id.
pr_patch_id() { # sha
  local base
  base=$(git merge-base "origin/$BASE_REF" "$1") || return 1
  git diff "$base" "$1" | git patch-id --stable | cut -d' ' -f1
}

# Successful review statuses on a commit, as "<context>\t<description>" (latest per context).
# Exempt "Not required" statuses don't count: statuses belong to the commit, not the PR, so
# they must never stand in for a review on an agent branch.
reviewed_on() { # sha
  gh api "repos/$REPO/commits/$1/status?per_page=100" \
    | jq -r --arg exempt "$EXEMPT_DESC" \
      '.statuses[] | select(.state == "success" and (.description // "") != $exempt) | "\(.context)\t\(.description // "")"'
}

carry() {
  local before="${BEFORE_SHA:-}"
  if [ "$ACTION" != "synchronize" ] || [ -z "$before" ] || [ "$before" = "0000000000000000000000000000000000000000" ]; then
    echo "gated: nothing to carry forward ($ACTION); reviews must be recorded on $HEAD_SHA"
    return 0
  fi

  local have r missing=""
  have=$(reviewed_on "$before" || true)
  for r in $REVIEWS; do
    case "$have" in *"review-gate/$r$TAB"*) ;; *) missing="$missing $r" ;; esac
  done
  if [ -n "$missing" ]; then
    echo "no carry: previous head ${before:0:12} was missing:$missing"
    return 0
  fi

  # The old head of a force-push may no longer be fetchable; that just means no carry.
  if ! git fetch -q --no-tags origin "$BASE_REF" "$before" "$HEAD_SHA"; then
    echo "no carry: couldn't fetch ${before:0:12}; run the reviews on $HEAD_SHA"
    return 0
  fi
  local old new
  old=$(pr_patch_id "$before" || true)
  new=$(pr_patch_id "$HEAD_SHA" || true)
  if [ -z "$old" ] || [ "$old" != "$new" ]; then
    echo "no carry: the PR's diff changed since ${before:0:12}; run the reviews on $HEAD_SHA"
    return 0
  fi

  # Each status names the commit that review actually ran on, even across several carries.
  local desc reviewed_sha
  for r in $REVIEWS; do
    desc=$(printf '%s\n' "$have" | grep "^review-gate/$r$TAB" | cut -f2-)
    reviewed_sha=$(printf '%s' "$desc" | sed -nE 's/^Carried from ([0-9a-f]+):.*/\1/p')
    [ -n "$reviewed_sha" ] || reviewed_sha="${before:0:12}"
    post "$r" "Carried from $reviewed_sha: PR diff unchanged"
  done
  echo "carried: all three reviews from the previous head ${before:0:12} (PR diff unchanged)"
}

main() {
  : "${REPO:?}" "${BASE_REF:?}" "${HEAD_SHA:?}" "${HEAD_REF:?}" "${HEAD_REPO:?}" "${ACTION:?}"

  if [ "$HEAD_REPO" != "$REPO" ] || [ "${HEAD_REF#"$GATED_PREFIX"}" = "$HEAD_REF" ]; then
    # Statuses belong to the commit, not the PR: never mark an agent branch's tip exempt,
    # even when another PR points at the same commit.
    if [ -n "$(git for-each-ref --points-at "$HEAD_SHA" "refs/remotes/origin/$GATED_PREFIX" 2>/dev/null)" ]; then
      echo "not exempt: $HEAD_SHA is also the tip of an agent branch"
      return 0
    fi
    for r in $REVIEWS; do post "$r" "$EXEMPT_DESC"; done
    echo "exempt: $HEAD_REPO:$HEAD_REF is not a $GATED_PREFIX branch of $REPO"
    return 0
  fi

  revoke_exempt
  carry
}

# Sourced by the test for its helpers; run directly by the workflow.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; fi
