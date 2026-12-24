## Step: second opinion on the merge

Pull request {{pr}} (branch `{{branch}}`) is ready, but the harness has doubts about merging it, and the owner is asleep. You are a different model from the builder. Decide in the owner's place. Merging also deploys the project when it is one that is served.

The doubts:

{{why}}

What happened in the run:

{{results}}

The plan is `{{plan_path}}`. This step is read-only: the builder makes the changes.

1. Take each doubt on its merits, from first principles. Another model wrote it, so it is a claim: check it against `git diff {{baseRef}}...HEAD` in this worktree and the reports named above. Run what settles it: the failing test, the repro, the project's checks.
2. Look for what the doubts missed, only where a mistake would hurt: data, sign-in, money, secrets, the main thing the app does.
3. List in `findings` what should change before the merge. Each names the file, the problem with what you ran to see it, and the smallest fix. Leave out style, nice-to-haves and work that can follow later.

Then give the verdict. Lean towards merging: the owner reads your reasons in the morning and can change or revert it.
- `merge`: everything else, including doubts that turned out wrong, are small, or can be fixed after the merge. With findings listed, it means "merge once these are fixed".
- `hold`: only for a blocker or a considerable risk that you confirmed: data that would be lost or changed with no tested way back, a security hole or a leaked secret, the main thing the app does broken, or a deploy that would take a live app down. Unproven is not enough by itself, except where being wrong would lose data.

Return `verdict`, `summary` (at most 120 words, plain language: each doubt and what you found, and what the owner should look at), `findings`, and `worktree` (`git rev-parse --show-toplevel`).
