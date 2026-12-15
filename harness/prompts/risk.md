## Step: pull request description and risk

Branch `{{branch}}` is finished. You are a different model from the builder. Write the pull request description and judge the risk of merging it. This is a read-only step.

Read `git diff {{baseRef}}...HEAD` in this worktree, the plan `{{plan_path}}`, the test, polish and review reports named below (open them yourself), and these results of the run:

{{results}}

Write `{{artifacts}}/pr-description.md` with exactly these sections:

1. **Summary**: what is different for the person using it, two to four sentences (not which files changed).
2. **Changes**: one bullet per logical change, with the main files.
3. **How to try it**: the steps a reviewer follows to see the change work.
4. **Requirements and proof**: one line per R-number: done, partial or unproven, with its proof (a screenshot, an output, a test). An item with no proof is listed as UNPROVEN.
5. **Out-of-scope findings**: what was found outside the task and what happened to each, or "None."
6. **Testing**: every command and check that was run and its result, including anything that failed or was blocked, fixes marked "fixed, not re-checked", and what was not tested.
7. **Decided for the owner**: questions the harness answered with the recommended option, or "None."
8. **Risk assessment**: one or two sentences; a score from 1 (trivial) to 10 (dangerous); the level (Low 1-3, Medium 4-6, High 7-8, Critical 9-10); the top concerns, each saying whether it was read, run or reproduced, or "No material concerns."; and a verdict: "Safe to ship", "Ship with mitigations" (name them) or "Block" (say what must change).

Links and paths in the description are repository-relative or public URLs; local paths on this machine stay out of it.

Score the risk from what the diff touches, not from its size alone: how much code and how many users a mistake would reach, data migrations or deletions, auth, payments and secrets, how easily it can be rolled back, and how well the tests cover the change. Open review findings, unproven requirements, Verify bugs, unchecked fixes and failed or blocked tests raise the score.

Return the description path, the risk (score, level, verdict, a one-line summary, the concerns, with UNPROVEN items among them), and `worktree` (`git rev-parse --show-toplevel`).
