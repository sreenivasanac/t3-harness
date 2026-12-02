## Step: test (round {{round}})

Test branch `{{branch}}` the way its user will get it. You are in a fresh worktree of that branch. The plan is `{{plan_path}}`{{design_line}}; its test strategy and UI verification list are your checklist.

1. Install and start the app from this worktree with the project's own commands. Use a fresh browser profile.
2. UI: use Playwright (or Chrome DevTools) to go through every screen and state in the verification list at 390 px and 1440 px. Save a screenshot of each to `{{artifacts}}/test-{{round}}/` with a one-line caption in `captions.md`. Check the console and network for errors. Compare the screens with the approved mockups.
3. No UI: run the real CLI or API end to end with realistic input and keep the output.
4. Run the project's test suite.
5. Do not change code. Do not run paid checks the plan marked as paid; list them as not run.

FAILED means the code is wrong. When the setup is what stopped you (the app will not start for a reason outside this branch, a login, a missing key), the status is PARTIAL or BLOCKED, not FAILED.

If only the owner can unblock you (which account to use, what the expected behaviour is, whether a paid check may run), return it in `question`: the question, a `why` line saying what you could not verify and what you tried, and 2 to 4 options with one recommended. For a missing secret use the request_secret card instead; never ask for a secret's value in a question. Otherwise return `question` as null.

A problem you find that this branch did not cause and the task does not cover goes in `outOfScope` (what it is, where, why it matters), not in the failures.

Write `{{artifacts}}/test-{{round}}/report.md` starting with `OVERALL STATUS: PASSED | PARTIAL | FAILED | BLOCKED`. Return the status, the report path, the failures (what you did, what you expected, what happened, screenshot path), what you could not test (BLOCKED means you could not test the main flow at all, with the reason), `question` and `outOfScope`.
