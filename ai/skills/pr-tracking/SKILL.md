---
name: pr-tracking
description: Verify GitHub issue coverage, delivery status and PR relationships for a branch or stack.
---

# Track delivery in GitHub

Read the assigned issue and the PR diff. For each branch in dependency order:

1. Match the change to the issue's problem and acceptance criteria. Reuse the
   existing PR for that issue. Use the [GitButler skill](../gitbutler/SKILL.md)
   for branch and stack operations.
2. Verify the PR targets its immediate prerequisite or the default branch for
   independent work. Check that its diff contains only its own changes.
3. Follow the repository PR template. Include `Closes #<issue>` in the PR body
   and assign the PR to its author. GitHub interprets closing keywords on the
   default branch; verify the association again after retargeting.
4. Check the issue's status against the actual delivery state. Keep priority and
   assignments under owner control.

Repeat after stack changes. Report discrepancies without posting comments,
merging or closing issues on the owner's behalf.
