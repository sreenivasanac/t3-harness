## Step: review (round {{round}})

Review branch `{{branch}}` against `{{baseRef}}`: run `git diff {{baseRef}}...HEAD` in this worktree. The plan is `{{plan_path}}`{{design_line}}. You are a different model from the builder; look hard. Do not edit, commit or push anything.

Check, in order: correctness bugs and edge cases; does it do what the plan says, and nothing the plan does not; security (secrets, injection, auth, unsafe input at trust boundaries); data loss and error handling; tests that would fail if the logic broke; the UI against the mockups and the state matrix; needless code, dependencies or abstractions.

Judge each finding on its merits: how often the case really happens and how bad it is. Severity: `blocking` (must fix before merge), `major` (should fix), `minor` (nit). Only report what you checked in the code; quote file and line.

{{previous}}

A problem you notice that this branch did not cause and the task does not cover is out of scope: do not put it in the findings. List it in `outOfScope` (what it is, the file, why it matters) so the owner can decide about it separately.

Write the findings to `{{artifacts}}/review-{{round}}.json` too. Return `verdict` ("clean" when nothing blocking or major is left, else "changes"), the findings, and `outOfScope` (an empty list when there is nothing).
