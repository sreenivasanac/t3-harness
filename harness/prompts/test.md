## Step: test (round {{round}})

Test branch `{{branch}}` the way its user will get it. You are in a fresh worktree of that branch. The plan is `{{plan_path}}`{{design_line}}; its requirements (R1, R2, …), their proofs, the "Must not break" check and the UI verification list are your checklist. The app runs on: **{{platform}}**. QA depth for this run: **{{qa_mode}}**.

{{services_note}}

1. Copy the untracked local config the app needs (`.env*` and similar files git ignores) from `{{project}}` into this worktree. Install and start the app with the commands in the project memory's `testing.md` ("How to run it"), falling back to the README. Note in the report whether that note got you to the changed feature as written, and what was wrong with it. Name features as the note's "Feature map" does, and list features it lacks.
2. When `{{memory}}/driver/` has a driver script (start, sign in, reach a screen), use it rather than rebuilding those steps; fix it where it fails. Without one, write a small one as you go (Playwright for web) and save it to `{{artifacts}}/test-{{round}}/driver/`, so the memory step keeps it for the next run.
   Exercise the app as its user would:
   - **web (`fast` mode)**: Playwright in a fresh browser profile on the changed screens and affected R-numbers at 390 px and 1440 px; check console and network for errors; run an `axe-core` WCAG pass (serious/critical violations fail). Verify against the real entry point — flag stubs or in-memory doubles as `FAILED`.
   - **web (`deep` mode)**: everything in `fast`, PLUS the sizes nobody drew: 320 px with no sideways scrolling of the page (a table, map or code block may scroll inside its own frame), 768 px, 1024 px, 200% browser zoom at 1280 px, and a slow resize from 1440 px to 320 px. During the resize, nothing truncates a value people came for and nothing flips back and forth near a breakpoint; when the design step wrote a design plan (`design-plan.json` beside the design index), each change of shape in its `responsive` lines also happens where it says. Then the hard way: slow 3G with the cache off and touch emulation at 390 px, and a keyboard-only pass that opens every menu and dialog and submits every form; each spot where focus is lost, trapped, skipped or hidden is a failure. Last, a random pass of about five minutes, on the production build when `testing.md` says how to start it: click, type and press keys at random on every screen, with empty, very long, non-Latin and emoji input, double submits, and back or reload in the middle of an action. Any crash, console error, blank screen or stuck state is a failure; write down the steps that repeat it.
   - **ios**: build with `xcodebuild` for a local Simulator and drive it with `xcrun simctl` (follow the `ios-app` skill); two device sizes.
   - **android**: the SDK emulator (`~/Library/Android/sdk/emulator/emulator`) and `adb` (follow the `android-app` skill).
   - **expo**: the `eas-simulator` skill, on the local iOS Simulator and Android emulator.
   - Flows on a mobile app: Maestro (`maestro test`) when the project has flows or the plan names them.
   - **cli**, **library**, **other**: run the real CLI or API end to end with realistic input and keep the output.
   Cloud devices (Limrun) are not used yet.
3. In `deep` mode (or when a requirement asks for it), record a short video of the main flow (Playwright `recordVideo` on web, `xcrun simctl io booted recordVideo` on iOS, `adb shell screenrecord` on Android) and save it as `{{artifacts}}/test-{{round}}/main-flow.<ext>`. Produce the proof each requirement names, save it to `{{artifacts}}/test-{{round}}/` with a one-line caption in `captions.md`, and compare screens with the approved mockups.
4. Test the "Must not break" check hard and report it on its own.
5. Run the project's test suite.
6. Code stays as it is: you report, the builder fixes. Paid checks the plan marked as paid are listed as not run.

FAILED means the code is wrong. When the setup stopped you (the app will not start for a reason outside this branch, a login, a missing key), the status is PARTIAL or BLOCKED.

If only the owner can unblock you (which account to use, the expected behaviour, whether a paid check may run), return `question`: the question, a `why` line saying what you could not verify and what you tried, and 2 to 4 options with one recommended. For a missing secret use the request_secret card; a secret's value never goes in a question. Otherwise return `question` as null.

A problem this branch did not cause and the task does not cover goes in `outOfScope` (what it is, where, why it matters, `clearFix`, and `options` when there is a trade-off), apart from the failures. The owner has not read the code: write it in plain words, saying what they would see or lose and what each option costs.

{{known}}

Write `{{artifacts}}/test-{{round}}/report.md` starting with `OVERALL STATUS: PASSED | PARTIAL | FAILED | BLOCKED`, then one line per R-number marked `VERIFIED`, `FAILED`, or `UNVERIFIABLE` (against the real entry point — never claim `VERIFIED` from a mock or double), with its proof's path, then "Must not break". Return the status, the report path, the failures (what you did, what you expected, what happened, screenshot path), what you could not test (BLOCKED means the main flow could not be tested at all, with the reason), `question`, `outOfScope` and `worktree` (`git rev-parse --show-toplevel`).
