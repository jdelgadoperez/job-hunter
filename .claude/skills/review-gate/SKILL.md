---
name: review-gate
description: Run all three reviews the review gate requires (code review, staff-eng pre-flight, security review) on the commit going out and record them. Use before opening a PR, marking one ready, or requesting reviewers, or when the review gate blocked one of those.
---

# Review gate

Runs the three required reviews for the commit going out, in this order, and records each one that comes back
clean with `.claude/hooks/record-review.sh`. Arguments, if any, name the base to review against (default: the
repo's default branch).

## 0. Pin the commit and the base

From the repo root:

```bash
git status --short              # must be clean: reviews cover committed code only
sha=$(git rev-parse HEAD)
base=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null) ||
  base=origin/$(git ls-remote --symref origin HEAD 2>/dev/null | awk '/^ref:/ {sub("refs/heads/", "", $2); print $2}')
git fetch -q origin "${base#origin/}"   # make sure the base ref exists locally
git merge-base "$base" HEAD     # the fixed point; the diff must be non-empty
ls "$(git rev-parse --git-common-dir)/review-gate/"*/"$sha" 2>/dev/null   # already recorded reviews
ls ~/.claude/.staff-preflight/"$sha".done 2>/dev/null                     # also counts for staff-eng
```

If the user named a base, use it instead. If `$base` is still just `origin/` (no default branch found), stop
and ask which base to use. If the tree is dirty, stop and ask the user to commit or stash. Skip any review already recorded for `$sha`.
If HEAD changes at any point below, start again: markers are per commit.

## 1. Code review first, in this session

Run the `two-axis-code-review` skill (or `/mattpocock-skills:code-review`) against the merge-base. It starts
its own subagents, so it stays in the main session.

- **Blocking findings:** stop here. Report them and fix them (a fix is a new commit, so this skill starts over),
  or get the user to accept them. Don't start step 2 until code review is clean or accepted.
- **Clean or accepted:** `.claude/hooks/record-review.sh code-review "<one-line verdict>"`

Code review goes first because it is the step most likely to change the code, and a change would void the other
two reviews.

## 2. Staff-eng pre-flight and security review, in parallel subagents

Start both subagents in the same message so they run at the same time. Give each the commit SHA, the
merge-base, the diff command (`git diff <merge-base>...HEAD`), and a few lines on what the change is for and
any constraints the user stated: the subagent doesn't have this conversation.

- **Staff-eng subagent:** "Run the `staff-eng-pre-flight` skill on this diff (read
  `.claude/skills/staff-eng-pre-flight/SKILL.md` and follow it if you can't invoke skills) and return its verdict block
  (READY or FIX-FIRST with must-fix items). You are a subagent: skip its recording step and record nothing."
- **Security subagent:** "Run the `pr-security-review` skill against base <merge-base> (read
  `.claude/skills/pr-security-review/SKILL.md` and follow it if you can't invoke skills). Return its markdown
  report, or 'No high-confidence findings'. Do not record anything."

Subagents never record reviews. Wait for both, then in this session:

- READY staff-eng verdict: `.claude/hooks/record-review.sh staff-eng-pre-flight "READY: <summary>"`
- Security report with no findings, or findings the user accepted:
  `.claude/hooks/record-review.sh security-review "<verdict>"`

Anything blocking from either one: report it, fix it or ask the user, and don't record that review. A fix is a
new commit, so all three run again from step 0.

## 3. Report

Show one short table: review, verdict, recorded (yes/no), published (yes/no), for commit `<short sha>`. If all
three are recorded, the PR action the gate blocked can go ahead now. Any review recorded but not published (the
commit wasn't pushed yet) needs `git push` and then `.claude/hooks/record-review.sh --publish`, or the PR can't
merge: the `main` ruleset requires the `review-gate/*` statuses on its head commit. If `gh` can't write statuses
here, `--publish` comments the reviews on the branch's open PR and a workflow publishes them; it needs the PR to
exist, so open the draft PR first.
