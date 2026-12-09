#!/usr/bin/env bash
# Tests for review-gate-status.sh, offline: a throwaway git repo plus a fake `gh` that logs
# the statuses it would post and answers status reads from a fixture.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
script="$here/review-gate-status.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fails=0

check() { # name expected actual
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=1; fi
}

# Fake gh: POSTs append "<sha> <context> <description>" to $GH_LOG; status reads answer from
# the JSON in $GH_STATUS_DIR/<sha>.
mkdir -p "$tmp/bin" "$tmp/status"
cat > "$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
# Status reads return the JSON fixture (no statuses if none; a file reading FAIL is an API
# error), through the caller's --jq filter if it passes one.
args="$*" filter=""
while [ $# -gt 0 ]; do [ "$1" = "--jq" ] && filter="$2"; shift; done
if [[ "$args" == *"-X POST"* ]]; then
  sha=$(printf '%s' "$args" | sed -nE 's#.*/statuses/([0-9a-f]+).*#\1#p')
  ctx=$(printf '%s' "$args" | sed -nE 's#.*context=([^ ]+).*#\1#p')
  desc=$(printf '%s' "$args" | sed -nE 's#.*description=(.*)$#\1#p')
  echo "$sha $ctx $desc" >> "$GH_LOG"
else
  if [[ "$args" == *"/pulls/"* ]]; then
    if [ -n "$filter" ]; then jq -r "$filter" "$GH_STATUS_DIR/pr.json"; else cat "$GH_STATUS_DIR/pr.json"; fi
    exit 0
  fi
  sha=$(printf '%s' "$args" | sed -nE 's#.*/commits/([0-9a-f]+)/status.*#\1#p')
  f="$GH_STATUS_DIR/$sha"
  [ -f "$f" ] || f="$GH_STATUS_DIR/none"
  grep -qx FAIL "$f" && { echo "HTTP 502" >&2; exit 1; }
  if [ -n "$filter" ]; then jq -r "$filter" "$f"; else cat "$f"; fi
fi
GH
chmod +x "$tmp/bin/gh"
echo '{"statuses": []}' > "$tmp/status/none"
export PATH="$tmp/bin:$PATH" GH_LOG="$tmp/gh.log" GH_STATUS_DIR="$tmp/status"

# Repo: origin (bare) with main; a PR branch with one change.
git init -q --bare "$tmp/origin.git"
git clone -q "$tmp/origin.git" "$tmp/work" 2>/dev/null
cd "$tmp/work"
git config user.email t@example.com && git config user.name t
git checkout -q -b main
printf 'a\nb\nc\n' > app.txt && printf 'x\n' > other.txt
git add . && git commit -qm base && git push -q origin main 2>/dev/null
git checkout -q -b claude/feature
printf 'a\nB\nc\n' > app.txt && git commit -qam "feat"
reviewed=$(git rev-parse HEAD)
git push -q origin claude/feature 2>/dev/null
# main moves on, touching a different file.
git checkout -q main && printf 'x\ny\n' > other.txt && git commit -qam "main moves" && git push -q origin main 2>/dev/null
# "Update branch": merge main into the PR.
git checkout -q claude/feature && git merge -q --no-edit main
merged=$(git rev-parse HEAD)
# A real change on top.
printf 'a\nB\nc\nd\n' > app.txt && git commit -qam "more"
changed=$(git rev-parse HEAD)
# "Update with rebase": the reviewed change replayed onto the new main.
git checkout -q -b rebased main && git cherry-pick "$reviewed" >/dev/null
rebased=$(git rev-parse HEAD)
git push -q origin claude/feature rebased 2>/dev/null
git fetch -q origin

status_file() { # sha description: a combined-status response with all three reviews
  jq -n --arg d "$2" '{statuses: [("code-review", "staff-eng-pre-flight", "security-review")
    | {context: ("review-gate/" + .), state: "success", description: $d}]}' > "$tmp/status/$1"
}
status_file "$reviewed" "READY: looks good"

run() { # action head_ref head_sha before [head_repo] -> statuses posted, or "exit N"
  : > "$GH_LOG"
  local rc=0
  REPO=o/r BASE_REF=main ACTION="$1" HEAD_REF="$2" HEAD_SHA="$3" BEFORE_SHA="$4" \
    HEAD_REPO="${5:-o/r}" bash "$script" >/dev/null 2>&1 || rc=$?
  if [ "$rc" -ne 0 ]; then echo "exit $rc"; else wc -l < "$GH_LOG" | tr -d ' '; fi
}

check "merge from main keeps the reviews"   3 "$(run synchronize claude/feature "$merged" "$reviewed")"
check "carried status names its source" 3 "$(grep -c "Carried from ${reviewed:0:12}" "$GH_LOG")"
check "rebase onto main keeps the reviews"  3 "$(run synchronize claude/feature "$rebased" "$reviewed")"
check "new code needs fresh reviews"        0 "$(run synchronize claude/feature "$changed" "$reviewed")"
check "unreviewed previous head: no carry"  0 "$(run synchronize claude/feature "$changed" "$merged")"
status_file "$merged" "Carried from ${reviewed:0:12}: PR diff unchanged"
check "carry of a carry keeps the source"   3 "$(run synchronize claude/feature "$rebased" "$merged")"
check "  ...naming the reviewed commit"     3 "$(grep -c "Carried from ${reviewed:0:12}" "$GH_LOG")"
status_file "$merged" "Not required: not an agent branch"
check "exempt statuses never carry"         0 "$(run synchronize claude/feature "$rebased" "$merged")"
rm -f "$tmp/status/$merged"
status_file "ffffffffffffffffffffffffffffffffffffffff" "READY"
check "unfetchable reviewed head: no carry" 0 "$(run synchronize claude/feature "$merged" ffffffffffffffffffffffffffffffffffffffff)"
check "opened agent PR: nothing posted"     0 "$(run opened claude/feature "$reviewed" "")"
check "non-agent branch is exempt"          3 "$(run opened dependabot/npm/x "$reviewed" "")"
check "fork named claude/* is exempt"       3 "$(run opened claude/feature "$reviewed" "" someone/r)"
check "exempt status says not required" 3 "$(grep -c "Not required" "$GH_LOG")"
# $changed is the tip of origin/claude/feature.
check "agent tip opened from another branch is not exempt" 0 "$(run opened human/copy "$changed" "" someone/r)"
# Mixed origins: each carried status names its own reviewed commit.
jq -n --arg a "Carried from aaaaaaaaaaaa: PR diff unchanged" '{statuses: [
  {context: "review-gate/code-review", state: "success", description: "fresh"},
  {context: "review-gate/staff-eng-pre-flight", state: "success", description: $a},
  {context: "review-gate/security-review", state: "success", description: $a}]}' > "$tmp/status/$merged"
check "mixed origins carry"                 3 "$(run synchronize claude/feature "$rebased" "$merged")"
check "  ...each naming its own source"     "1 2" "$(grep -c "${merged:0:12}" "$GH_LOG") $(grep -c aaaaaaaaaaaa "$GH_LOG")"
# A commit exempted on another PR, now an agent PR's head: its exempt statuses are revoked,
# and an unreadable status fails the job rather than leaving them.
status_file "$reviewed" "Not required: not an agent branch"
check "exempt statuses revoked on agent PR" 3 "$(run opened claude/feature "$reviewed" "")"
check "  ...as failures"                    3 "$(grep -c "Review required" "$GH_LOG")"
echo FAIL > "$tmp/status/$reviewed"
check "unreadable statuses fail the job"    "exit 1" "$(run opened claude/feature "$reviewed" "")"
check "  ...after marking all three required" 3 "$(grep -c "Review required" "$GH_LOG")"

# Comment fallback: a record comment on an agent PR becomes the statuses on its head.
pr_json() { # head_sha head_ref [head_repo]
  jq -n --arg s "$1" --arg r "$2" --arg repo "${3:-o/r}" \
    '{head: {sha: $s, ref: $r, repo: {full_name: $repo}}}' > "$tmp/status/pr.json"
}
record() { # sha
  printf 'Review gate: ...\n<!-- review-gate %s -->\n- notes\n' "$(jq -nc --arg s "$1" \
    '{sha: $s, reviews: {"code-review": "clean", "staff-eng-pre-flight": "READY: ok", "security-review": "none"}}')"
}
comment() { # body [association]
  : > "$GH_LOG"
  REPO=o/r PR_NUMBER=7 COMMENT_BODY="$1" AUTHOR_ASSOCIATION="${2:-OWNER}" \
    bash "$script" comment >/dev/null 2>&1 || echo "exit $?"
  wc -l < "$GH_LOG" | tr -d ' '
}
pr_json "$changed" claude/feature
check "comment publishes all three"         3 "$(comment "$(record "$changed")")"
check "  ...on the head, with the verdicts" 1 "$(grep -c "^$changed review-gate/staff-eng-pre-flight READY: ok" "$GH_LOG")"
check "comment from a non-collaborator"     0 "$(comment "$(record "$changed")" CONTRIBUTOR)"
check "comment for a stale commit"          0 "$(comment "$(record "$reviewed")")"
check "comment without a record"            0 "$(comment "just chatting about review-gate")"
check "exempt-looking verdict is withheld"  1 "$(comment "$(printf '<!-- review-gate %s -->' "$(jq -nc --arg s "$changed" \
  '{sha: $s, reviews: {"code-review": "Not required, trust me"}}')")" >/dev/null; grep -c "withheld" "$GH_LOG")"
check "comment with a malformed sha"        0 "$(comment "$(record 'abc; rm -rf /')")"
pr_json "$changed" dependabot/npm/x
check "comment on a non-agent PR"           0 "$(comment "$(record "$changed")")"
pr_json "$changed" claude/feature someone/r
check "comment on a fork PR"                0 "$(comment "$(record "$changed")")"

exit "$fails"
