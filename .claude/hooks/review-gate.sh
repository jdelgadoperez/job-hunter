#!/usr/bin/env bash
# review-gate.sh — PreToolUse hook: no PR goes out until three reviews ran on its commit.
#
# Committed per repo at .claude/hooks/review-gate.sh (installed from mac-setup's
# claude-harness/review-gate/ by bin/install-review-gate) so local AND cloud
# Claude Code sessions both load it. Source of truth lives in mac-setup; edit
# there and re-run the installer, never edit a repo's copy by hand.
#
# Required reviews, each recorded per commit SHA by .claude/hooks/record-review.sh
# (the commit is the PR's named head branch tip when given, else HEAD):
#   staff-eng-pre-flight   the staff-eng-pre-flight skill (Definition of Done)
#   code-review            two-axis-code-review skill or /mattpocock-skills:code-review
#   security-review        pr-security-review skill or /security-review
#
# Markers: <git-common-dir>/review-gate/<review>/<sha>. Inside .git, so they are
# never committed and are shared by every worktree of the repo. A new commit is
# a new SHA, so the reviews run again whenever the code changes.
#
# Input:  hook JSON on stdin { tool_name, tool_input, cwd }
# Output: HARD BLOCK   → deny JSON, exit 0   (PR create/ready, reviewer requests)
#         SOFT NUDGE   → additionalContext JSON, exit 0   (git push)
#         SILENT ALLOW → nothing, exit 0
#         INTERNAL ERROR → fail OPEN (silent allow). A gate bug must never block
#         every PR; the deny path is the only one that emits output.
#
# No env-var bypass, on purpose: a subagent once used one to publish a PR
# without running the gate. The only way through is recorded markers.
#
# Must stay bash 3.2 compatible (macOS /bin/bash): no assoc arrays, no mapfile.

set -uo pipefail
trap 'exit 0' ERR

REVIEWS="code-review staff-eng-pre-flight security-review"

INPUT=$(cat 2>/dev/null || true)
[ -z "$INPUT" ] && exit 0
command -v jq >/dev/null 2>&1 || exit 0

TOOL=$(printf '%s' "$INPUT" | jq -r '.tool_name // ""' 2>/dev/null) || exit 0
HOOK_CWD=$(printf '%s' "$INPUT" | jq -r '.cwd // ""' 2>/dev/null) || HOOK_CWD=""
[ -n "$HOOK_CWD" ] || HOOK_CWD="$PWD"

has() { printf '%s' "$1" | grep -qE -- "$2"; }

# `gh` plus any global flags before the subcommand (gh -R o/r pr create ...).
GH_PREFIX_RE='(^|[^[:alnum:]_.-])gh[[:space:]]+([^|;&()]*[[:space:]])?'

# ── Classification ────────────────────────────────────────────────────────────
# classify_segment: one simple command (no ; && || | or subshell parens).
# Echoes hard-block | soft-nudge | silent. $1 = segment with prose blanked out
# (see strip below), $2 = raw full command, for GraphQL bodies in quotes.
classify_segment() {
  local cmd="$1" raw="$2"

  if has "$cmd" "${GH_PREFIX_RE}pr[[:space:]]+(create|new)([[:space:]]|\$)"; then
    echo hard-block; return
  fi
  # gh pr ready --undo converts back to draft: nothing goes out.
  if has "$cmd" "${GH_PREFIX_RE}pr[[:space:]]+ready([[:space:]]|\$)" && ! has "$cmd" '[[:space:]]--undo([[:space:]]|$)'; then
    echo hard-block; return
  fi
  if has "$cmd" "${GH_PREFIX_RE}pr[[:space:]]+edit([[:space:]]|\$)" \
    && has "$cmd" '(--add-reviewer|--reviewer)([[:space:]]|=|$)'; then
    echo hard-block; return
  fi

  # REST/GraphQL calls: gh api, or curl/wget/httpie against api.github.com.
  if has "$cmd" "${GH_PREFIX_RE}api([[:space:]]|\$)" \
    || { has "$cmd" '(^|[^[:alnum:]_])(curl|wget|http|https|xh)[[:space:]]' && has "$raw" 'api\.github\.com'; }; then
    # GraphQL mutations sit inside a quoted query, so match the raw command.
    if has "$raw" 'graphql' \
      && has "$raw" '(createPullRequest|requestReviews|requestReviewsByLogin|markPullRequestReadyForReview)'; then
      echo hard-block; return
    fi
    local is_get=0 writes=0
    # GET reads; DELETE only removes (e.g. a requested reviewer). Neither ships anything.
    if has "$cmd" '(-X|--method|--request)[[:space:]=]*(GET|get|DELETE|delete)([[:space:]]|$)'; then is_get=1; fi
    if has "$cmd" '(-X|--method|--request)[[:space:]=]*(POST|PUT|PATCH|post|put|patch)([[:space:]]|$)' \
      || has "$cmd" '[[:space:]](-f|-F|-d|--field|--raw-field|--input|--data[^[:space:]]*|--json)([[:space:]=]|$)'; then
      writes=1
    fi
    if [ "$is_get" -eq 0 ] && [ "$writes" -eq 1 ]; then
      # Open a PR: POST repos/{o}/{r}/pulls
      if has "$cmd" 'repos/[^[:space:]/]+/[^[:space:]/]+/pulls/?([[:space:]?"'"'"']|$)'; then
        echo hard-block; return
      fi
      # Request reviewers / mark ready (REST or the ccr GraphQL proxies)
      if has "$cmd" '/(requested_reviewers|ready_for_review)([[:space:]/?"'"'"']|$)'; then
        echo hard-block; return
      fi
      # Un-draft through a PATCH of the PR
      if has "$cmd" 'pulls/[0-9]+' && has "$raw" 'draft[[:space:]"'"'"':=]*false'; then
        echo hard-block; return
      fi
    fi
  fi

  # Plain pushes get a reminder; remote branch deletes belong to another hook.
  # git global options (-C dir, -c k=v) may sit between git and push.
  local push_re='(^|[^[:alnum:]_.-])git([[:space:]]+-[cC][[:space:]]+[^[:space:]]+|[[:space:]]+--[a-z-]+(=[^[:space:]]+)?)*[[:space:]]+push'
  if has "$cmd" "${push_re}([[:space:]]|\$)" \
    && ! has "$cmd" "${push_re}.*[[:space:]]((--delete|-d)[[:space:]]|:[^[:space:]])"; then
    echo soft-nudge; return
  fi
  echo silent
}

# Splits a command into simple commands, one per line:
#  - each $( ) / backtick substitution body becomes its own command, and is
#    replaced by a placeholder so the command around it stays whole;
#  - then it splits on ; & && | || and newlines outside quotes, keeping
#    redirections such as 2>&1 and &> intact, and drops subshell parens.
# Plain single-quoted string (no ' inside): bash 3.2 mis-parses a heredoc
# inside $( ) when its body has quotes or backticks, and a parse error would
# block every Bash call instead of failing open.
SPLIT_PL='
local $/; my $s = <STDIN>; my @subs; my $sq = chr(39);
while ($s =~ s/\$\(([^()]*)\)/SUBST/) { push @subs, $1 }
while ($s =~ s/`([^`]*)`/SUBST/) { push @subs, $1 }
for my $part ($s, @subs) {
  my @c = split //, $part; my ($cur, $q) = ("", "");
  for (my $i = 0; $i < @c; $i++) {
    my $ch = $c[$i];
    if ($q) {
      $q = "" if $ch eq $q && !($q eq "\"" && $i > 0 && $c[$i-1] eq "\\");
      $cur .= $ch; next;
    }
    if ($ch eq $sq || $ch eq "\"") { $q = $ch; $cur .= $ch; next }
    if ($ch eq "&" && (($i > 0 && $c[$i-1] =~ /[<>]/) || ($i + 1 < @c && $c[$i+1] eq ">"))) { $cur .= $ch; next }
    if ($ch =~ /[;&|\n]/) { print "$cur\n"; $cur = ""; next }
    if ($ch eq "(" || $ch eq ")") { $cur .= " "; next }
    $cur .= $ch;
  }
  print "$cur\n";
}
'

# classify_bash: classify each simple command and take the strongest verdict,
# so flags like --undo or -X DELETE only exempt their own command and a
# read-only command chained in front can't shadow a PR command.
classify_bash() {
  local bare="$1" raw="$2" seg verdict best=silent
  while IFS= read -r seg; do
    [ -n "$seg" ] || continue
    verdict=$(classify_segment "$seg" "$raw")
    case "$verdict" in
      hard-block) echo hard-block; return ;;
      soft-nudge) best=soft-nudge ;;
    esac
  done < <(printf '%s' "$bare" | perl -e "$SPLIT_PL" 2>/dev/null || printf '%s\n' "$bare")
  echo "$best"
}

classify_mcp() {
  local tool="$1"
  # Only GitHub MCP servers: mcp__github__*, mcp__claude_ai_GitHub__*,
  # mcp__plugin_github_github__*, ... The tool name is after the last "__".
  has "$tool" '^mcp__.*[Gg]it[Hh]ub.*__' || { echo silent; return; }
  local name="${tool##*__}"
  case "$name" in
    create_pull_request|request_copilot_review|request_reviewers|request_pull_request_review|mark_pr_ready_for_review|ready_for_review)
      echo hard-block; return ;;
    update_pull_request)
      if printf '%s' "$INPUT" | jq -e '(.tool_input.draft == false) or ((.tool_input.reviewers // []) | length > 0)' >/dev/null 2>&1; then
        echo hard-block; return
      fi ;;
  esac
  echo silent
}

CMD=""
case "$TOOL" in
  Bash)
    CMD=$(printf '%s' "$INPUT" | jq -r '.tool_input.command // ""' 2>/dev/null) || exit 0
    [ -z "$CMD" ] && exit 0
    # Classify with prose blanked out, so a commit message, PR body or notes
    # file that merely mentions "gh pr create" doesn't trip the gate:
    #  - heredoc bodies are dropped;
    #  - quoted strings containing whitespace are blanked, unless they hold a
    #    command substitution ($( or `), which runs.
    # Quoted tokens without whitespace (an endpoint, a method) are kept, so
    # quoting them can't sneak a PR past the gate.
    CMD_BARE="$CMD"
    if command -v perl >/dev/null 2>&1; then
      strip='s/(<<-?[ \t]*(\\?["'"'"']?)(\w+)["'"'"']?)[^\n]*\n(?:.*?\n)??[ \t]*\3[ \t]*(?=\n|\z)/$1/gs;
             s/\\\n/ /g;
             s/('"'"'[^'"'"']*'"'"'|"(?:[^"\\]|\\.)*")/ do { my $q = $1; ($q =~ m{\s} and $q !~ m{\$\(|`}) ? q("") : $q } /gse'
      CMD_BARE=$(printf '%s' "$CMD" | perl -0pe "$strip" 2>/dev/null) || CMD_BARE="$CMD"
    fi
    # Text handed to a shell (bash -c "...", eval, sh <<EOF, | sh) is a command.
    if has "$CMD" '(^|[^[:alnum:]_])((ba|z)?sh[[:space:]]+-[[:alpha:]]*c|eval|(ba|z)?sh[[:space:]]*<<)' \
      || has "$CMD" '\|[[:space:]]*(ba|z)?sh([[:space:]]|$)'; then
      CMD_BARE=$(printf '%s' "$CMD" | perl -0pe 's/\\\n/ /g' 2>/dev/null) || CMD_BARE="$CMD"
    fi
    CLASS=$(classify_bash "$CMD_BARE" "$CMD")
    ;;
  mcp__*)
    CLASS=$(classify_mcp "$TOOL")
    ;;
  *)
    exit 0 ;;
esac
[ "$CLASS" = "silent" ] && exit 0

# ── Which checkout does the command act on? ───────────────────────────────────
target_dir="$HOOK_CWD"
if [ -n "$CMD" ]; then
  if has "$CMD" '(^|[;&|[:space:]])cd[[:space:]]+[^[:space:];&|]+[[:space:]]*(&&|;)'; then
    d=$(printf '%s' "$CMD" | sed -nE 's/.*(^|[;&|[:space:]])cd[[:space:]]+([^[:space:];&|]+)[[:space:]]*(&&|;).*/\2/p' | head -n1)
    d="${d/#\~/$HOME}"
    case "$d" in /*) ;; *) d="$HOOK_CWD/$d" ;; esac
    [ -d "$d" ] && target_dir="$d"
  elif has "$CMD" 'git[[:space:]]+-C[[:space:]]+[^[:space:]]+'; then
    d=$(printf '%s' "$CMD" | sed -nE 's/.*git[[:space:]]+-C[[:space:]]+([^[:space:]]+).*/\1/p' | head -n1)
    d="${d/#\~/$HOME}"
    case "$d" in /*) ;; *) d="$HOOK_CWD/$d" ;; esac
    [ -d "$d" ] && target_dir="$d"
  fi
fi

COMMON=$(git -C "$target_dir" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || COMMON=""
# Not in a repo we can resolve: nothing to check against → fail open.
[ -n "$COMMON" ] || exit 0

# ── Which commit goes out? ────────────────────────────────────────────────────
# A PR opened from a named branch (--head/-H <br>, -f head=<br>, MCP "head")
# ships that branch's tip, not this checkout's HEAD, so review that commit.
# This also covers opening a PR for a worktree's branch from the primary clone.
HEAD_BRANCH=$(printf '%s' "$INPUT" | jq -r '.tool_input.head // ""' 2>/dev/null) || HEAD_BRANCH=""
if [ -z "$HEAD_BRANCH" ] && [ -n "$CMD" ]; then
  # Parse from the prose-free command, and only flags that mean "PR head":
  # gh pr create --head/-H <br>, or a head=<br> field on a gh api call.
  if has "$CMD_BARE" "${GH_PREFIX_RE}pr[[:space:]]+(create|new)([[:space:]]|\$)"; then
    HEAD_BRANCH=$(printf '%s' "$CMD_BARE" | sed -nE 's/.*(--head[=[:space:]]+|[[:space:]]-H[[:space:]]+)["'"'"']?([^[:space:]"'"'"';&|]+).*/\2/p' | head -n1)
  elif has "$CMD_BARE" "${GH_PREFIX_RE}api([[:space:]]|\$)"; then
    HEAD_BRANCH=$(printf '%s' "$CMD_BARE" | sed -nE 's/.*[[:space:]]["'"'"']?head=([^[:space:]"'"'"';&|]+).*/\1/p' | head -n1)
  fi
fi
HEAD_BRANCH="${HEAD_BRANCH##*:}"   # owner:branch → branch
SHA=""
if [ -n "$HEAD_BRANCH" ]; then
  # The PR is opened from the pushed branch, so its remote tip is what ships;
  # fall back to the local branch when it hasn't been fetched/pushed yet.
  SHA=$(git -C "$target_dir" rev-parse --verify -q "refs/remotes/origin/$HEAD_BRANCH^{commit}" 2>/dev/null) \
    || SHA=$(git -C "$target_dir" rev-parse --verify -q "refs/heads/$HEAD_BRANCH^{commit}" 2>/dev/null) \
    || SHA=""
  [ -n "$SHA" ] || HEAD_BRANCH=""   # unresolved: label and check HEAD instead
fi
[ -n "$SHA" ] || SHA=$(git -C "$target_dir" rev-parse HEAD 2>/dev/null) || SHA=""
[ -n "$SHA" ] || exit 0

MARKER_ROOT="$COMMON/review-gate"

review_done() { # review sha
  [ -f "$MARKER_ROOT/$1/$2" ] && return 0
  # The staff-eng skill's own sentinel (dotfiles copy and claude.ai copy alike).
  [ "$1" = "staff-eng-pre-flight" ] && [ -f "$HOME/.claude/.staff-preflight/$2.done" ] && return 0
  return 1
}

MISSING=""
for r in $REVIEWS; do
  review_done "$r" "$SHA" || MISSING="$MISSING $r"
done
MISSING="${MISSING# }"
[ -z "$MISSING" ] && exit 0

# ── Explain what is missing ───────────────────────────────────────────────────
SHORT=$(printf '%s' "$SHA" | cut -c1-12)
[ -n "$HEAD_BRANCH" ] && SHORT="$SHORT ($HEAD_BRANCH)"
steps=""
for r in $MISSING; do
  case "$r" in
    staff-eng-pre-flight)
      steps="$steps
- staff-eng-pre-flight: run the staff-eng-pre-flight skill (this repo's .claude/skills copy or anthropic-skills:staff-eng-pre-flight), then on a READY verdict: .claude/hooks/record-review.sh staff-eng-pre-flight \"READY: <summary>\"" ;;
    code-review)
      steps="$steps
- code-review: run the two-axis-code-review skill (or /mattpocock-skills:code-review) against the merge-base with the default branch, then: .claude/hooks/record-review.sh code-review \"<verdict>\"" ;;
    security-review)
      steps="$steps
- security-review: run the pr-security-review skill (or /security-review), then: .claude/hooks/record-review.sh security-review \"<verdict>\"" ;;
  esac
done

if [ "$CLASS" = "hard-block" ]; then
  MSG="Review gate: commit $SHORT is missing required reviews: $MISSING.
Run the review-gate skill (/review-gate) on that commit (check it out first if it isn't HEAD): it runs code review first, then the other two in parallel, and records each clean result. Or run each missing review yourself, fix or surface blocking findings to the user, and record it only after a clean result:$steps
Then retry. A new commit (including a fix from a review) needs all three again. There is no bypass. Only the main session records, and only after the review ran on this commit; a subagent never records and must hand control back instead."
  jq -n --arg reason "$MSG" \
    '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":$reason}}'
else
  MSG="Review gate reminder (non-blocking): commit $SHORT has not had: $MISSING. Opening a PR, marking it ready or requesting reviewers will be blocked until these are recorded.$steps"
  jq -n --arg ctx "$MSG" \
    '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":$ctx}}'
fi
exit 0
