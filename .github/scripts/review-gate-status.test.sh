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

# Fake gh: POSTs append "<sha> <context> <description>" to $GH_LOG; status reads print the
# contexts listed in $GH_STATUS_DIR/<sha>.
mkdir -p "$tmp/bin" "$tmp/status"
cat > "$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
args="$*"
if [[ "$args" == *"-X POST"* ]]; then
  sha=$(printf '%s' "$args" | sed -nE 's#.*/statuses/([0-9a-f]+).*#\1#p')
  ctx=$(printf '%s' "$args" | sed -nE 's#.*context=([^ ]+).*#\1#p')
  desc=$(printf '%s' "$args" | sed -nE 's#.*description=(.*)$#\1#p')
  echo "$sha $ctx $desc" >> "$GH_LOG"
else
  sha=$(printf '%s' "$args" | sed -nE 's#.*/commits/([0-9a-f]+)/status.*#\1#p')
  cat "$GH_STATUS_DIR/$sha" 2>/dev/null || true
fi
GH
chmod +x "$tmp/bin/gh"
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

for r in code-review staff-eng-pre-flight security-review; do echo "review-gate/$r"; done > "$tmp/status/$reviewed"

run() { # action head_ref head_sha before [head_repo]
  : > "$GH_LOG"
  REPO=o/r BASE_REF=main ACTION="$1" HEAD_REF="$2" HEAD_SHA="$3" BEFORE_SHA="$4" \
    HEAD_REPO="${5:-o/r}" bash "$script" >/dev/null
  wc -l < "$GH_LOG" | tr -d ' '
}

check "merge from main keeps the reviews"   3 "$(run synchronize claude/feature "$merged" "$reviewed")"
check "carried status names its source" 3 "$(grep -c "Carried from ${reviewed:0:12}" "$GH_LOG")"
check "rebase onto main keeps the reviews"  3 "$(run synchronize claude/feature "$rebased" "$reviewed")"
check "new code needs fresh reviews"        0 "$(run synchronize claude/feature "$changed" "$reviewed")"
check "unreviewed previous head: no carry"  0 "$(run synchronize claude/feature "$changed" "$merged")"
check "opened agent PR: nothing posted"     0 "$(run opened claude/feature "$reviewed" "")"
check "non-agent branch is exempt"          3 "$(run opened dependabot/npm/x "$changed" "")"
check "fork named claude/* is exempt"       3 "$(run opened claude/feature "$changed" "" someone/r)"
check "exempt status says not required" 3 "$(grep -c "Not required" "$GH_LOG")"

exit "$fails"
