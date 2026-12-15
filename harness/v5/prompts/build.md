## Step: build

Implement the approved plan `{{plan_path}}`{{design_line}}. You are in your own git worktree on a new branch, based on `{{baseRef}}`.

- Build in the plan's build order. Copy tokens and structure from the approved mockups; do not redesign.
- Keep the diff small: reuse what exists, add no dependency a few lines can replace, no speculative abstractions.
- Add the small runnable checks the plan's test strategy names, and run them, with the lint and type checks the project has.
- Start the app once and check that the main flow works.
- Commit your work on this branch in small, clear commits. Do not push, open a PR, deploy or change anything outside this worktree.

Return the branch name (`git branch --show-current`), the worktree path, a summary of at most 200 words, the checks you ran with their result, and what you did not verify.
