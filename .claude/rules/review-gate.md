# Review gate

Before you open a pull request, mark one ready for review, or request reviewers in this repository, run all
three reviews on the commit going out and record each one. The `review-gate` skill (`/review-gate`) does all of
this: code review first, then the other two in parallel subagents. By hand:

1. **code-review**: the `two-axis-code-review` skill (or `/mattpocock-skills:code-review`) against the
   merge-base with the default branch.
2. **staff-eng-pre-flight**: the `staff-eng-pre-flight` skill (or `anthropic-skills:staff-eng-pre-flight`).
3. **security-review**: the `pr-security-review` skill (or `/security-review`) against the same merge-base.

Fix blocking findings or get the user to accept them, then record each review from the repo root:

```bash
.claude/hooks/record-review.sh <staff-eng-pre-flight|code-review|security-review> "<one-line verdict>"
```

A new commit needs fresh reviews. There is no bypass, including for doc-only changes. Only the main session
records, and only after the review actually ran on this commit; subagents never record.

Recording also posts the review as a `review-gate/<review>` commit status, and the `main` ruleset requires all
three on a `claude/*` PR's head before it can merge. A status can only go on a pushed commit, so if recording
says "not published", push and then run `.claude/hooks/record-review.sh --publish`. Where `gh` can't write
statuses at all (project cloud threads get a 403), `--publish` posts the reviews as one comment on the branch's
open PR instead, and the `Review gate (comment)` workflow turns it into the statuses: open the draft PR first,
then publish, then check the PR shows the three `review-gate/*` checks. The `Review gate` workflow
(`.github/workflows/review-gate.yml`) carries the statuses to a new head when the PR's own diff is unchanged,
such as "Update branch" merging in `main`, and marks them "not required" on PRs from other branches. It runs on
`pull_request_target`, which GitHub blocks in public repositories unless an Actions policy allows it: if its runs
end in `startup_failure`, the repository's Settings > Actions > Policies is missing that allowance (see the
workflow's header). Tell the user; it's a settings change, not a code fix.

`.claude/hooks/review-gate.sh` enforces this where repository hooks run (local sessions and single-repo cloud
sessions). Project cloud threads don't run repository hooks, so there the merge check above is the only hard
stop: follow this rule anyway, and publish the statuses before marking a PR ready.
The session-start dependency check doesn't run there either, so if a skill named above is missing, tell the user.
