## Step: pull request description and risk

Branch `{{branch}}` is finished. You are a different model from the builder. Write the pull request description and judge the risk of merging it. Do not change code, commit or push.

Read `git diff {{baseRef}}...HEAD` in this worktree, the plan `{{plan_path}}`, and these results of the run:

{{results}}

Write `{{artifacts}}/pr-description.md` with exactly these sections:

1. **Summary**: what changed and why, two to four sentences.
2. **Changes**: one bullet per logical change, with the main files.
3. **Out-of-scope findings**: problems noticed outside the task and what the owner chose for each, or "None."
4. **Testing**: every command and check that was run and its result, including anything that failed or was blocked, and what was not tested.
5. **Risk assessment**: one or two sentences; a score from 1 (trivial) to 10 (dangerous); the level (Low 1-3, Medium 4-6, High 7-8, Critical 9-10); the top concerns, or "No material concerns."; and a verdict: "Safe to ship", "Ship with mitigations" (name them) or "Block" (say what must change).

Score the risk from what the diff touches, not from its size alone: how much code and how many users a mistake would reach, data migrations or deletions, auth, payments and secrets, how easily it can be rolled back, and how well the tests cover the change. Open review findings and failed or blocked tests raise the score.

Return the description path and the risk: score, level, verdict, a one-line summary and the concerns.
