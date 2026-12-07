# Review gate

Before you open a pull request, mark one ready for review, or request reviewers in this repository, run all
three reviews on the commit going out and record each one. The `review-gate` skill (`/review-gate`) does all of
this: code review first, then the other two in parallel subagents. By hand:

1. **staff-eng-pre-flight**: the `staff-eng-pre-flight` skill (or `anthropic-skills:staff-eng-pre-flight`).
2. **code-review**: the `two-axis-code-review` skill (or `/mattpocock-skills:code-review`) against the
   merge-base with the default branch.
3. **security-review**: the `pr-security-review` skill (or `/security-review`) against the same merge-base.

Fix blocking findings or get the user to accept them, then record each review from the repo root:

```bash
.claude/hooks/record-review.sh <staff-eng-pre-flight|code-review|security-review> "<one-line verdict>"
```

A new commit needs fresh reviews. There is no bypass. Record a review only after it actually ran on this commit.

`.claude/hooks/review-gate.sh` enforces this where repository hooks run (local sessions and single-repo cloud
sessions). Project cloud threads don't run repository hooks, so there this rule is the gate: follow it anyway.
Doc-only and comment-only changes don't need the reviews.
