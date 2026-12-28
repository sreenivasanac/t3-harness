## Step: test (round {{round}})

Test branch `{{branch}}` the way its user will get it. You are in a fresh worktree of that branch. The plan is `{{plan_path}}`{{design_line}}; its requirements (R1, R2, …), their proofs, the "Must not break" check and the UI verification list are your checklist. The app runs on: **{{platform}}**. QA depth for this run: **{{qa_mode}}**.

{{services_note}}

1. Copy the untracked local config the app needs (`.env*` and similar files git ignores) from `{{project}}` into this worktree. Install and start the app with the commands in the project memory's `testing.md` ("How to run it"), falling back to the README. Note in the report whether that note got you to the changed feature as written, and what was wrong with it. Name features as the note's "Feature map" does, and list features it lacks.
2. When `{{memory}}/driver/` has a driver script (start, sign in, reach a screen), use it rather than rebuilding those steps; fix it where it fails. Without one, write a small one as you go (Playwright for web) and save it to `{{artifacts}}/test-{{round}}/driver/`, so the memory step keeps it for the next run.
   Exercise the app as its user would:
   - **web (`fast` mode)**: Playwright in a fresh browser profile on the changed screens and affected R-numbers at 390 px and 1440 px; check console and network for errors; run an `axe-core` WCAG pass (serious/critical violations fail). Verify against the real entry point — flag stubs or in-memory doubles as `FAILED`.
   - **web (`deep` mode)**: everything in `fast`, PLUS the sizes nobody drew: 320 px with no sideways scrolling of the page (a table, map or code block may scroll inside its own frame), 768 px, 1024 px, 200% browser zoom at 1280 px, and a slow resize from 1440 px to 320 px. During the resize, nothing truncates a value people came for and nothing flips back and forth near a breakpoint; when the design step wrote a design plan (`design-plan.json` beside the design index), each change of shape in its `responsive` lines also happens where it says. Then the hard way: slow 3G with the cache off and touch emulation at 390 px, and a keyboard-only pass that opens every menu and dialog and submits every form; each spot where focus is lost, trapped, skipped or hidden is a failure. Last, a random pass of about five minutes, on the production build when `testing.md` says how to start it: click, type and press keys at random on every screen, with empty, very long, non-Latin and emoji input, double submits, and back or reload in the middle of an action. Any crash, console error, blank screen or stuck state is a failure; write down the steps that repeat it.
   - **Real Capability & Anti-Greenwash Gate** (applies in both `fast` and `deep`):
     - *Audio/video apps*: on web apps, assert a real `<audio>`/`<video>` element exists, `readyState >= 2`, `duration > 0`, `currentTime` advances during Play, and speed/seek controls change `playbackRate`/`currentTime`; on native iOS/Android apps, verify playback through T3 device tools (`device_open` + screenshot/recording). Run `ffprobe -v error -show_format -show_streams -of json <file>` on generated/served media files. Run `ffmpeg -i <file> -af volumedetect -f null -` (`mean_volume > -45 dB`) only when the plan requires audio output, and assert HTTP `206` with `Content-Range` only when the plan requires byte-range seeking/streaming.
     - *External API integrations*: when the plan permits paid checks and real `.env` keys are configured, run one cheap (<$0.05) live smoke call against each provider and record the HTTP status and response shape. If the plan marks the check as paid and unapproved, leave it listed as not run.
     - *Silent fake fallbacks*: `setInterval`-simulated playback or placeholder ASCII bytes masquerading as media are immediate `FAILED` defects.
   - **ios / android / expo**: use T3 Code's device tools (`device_list` -> `device_open` -> bound `agent-device` command -> `device_screenshot`) per runtime rules; use `xcodebuild`/`simctl`/`adb` only for builds, installs, port forwards, and logs.
   - **cli**, **library**, **other**: run the real CLI or API end to end with realistic input and keep the output.
   Cloud devices (Limrun) are not used yet.
3. Produce the proof each requirement in the Functional Verification Plan names, saved in `{{artifacts}}/test-{{round}}/` with a one-line caption per file in `captions.md`, and compare screens with the approved mockups:
   - Static UI: PNG screenshots at `1440x900` and `390x844`.
   - Interactive, animated, audio/video, or `deep` main flow: record a short video (<=20 s), transcode to H.264 MP4 (`ffmpeg -i in.webm -c:v libx264 -preset fast -crf 22 -pix_fmt yuv420p -movflags +faststart {{artifacts}}/test-{{round}}/main-flow.mp4`), and generate a contact sheet (`ffmpeg -i {{artifacts}}/test-{{round}}/main-flow.mp4 -vf "fps=1/3,scale=640:-1,tile=2x3" -frames:v 1 {{artifacts}}/test-{{round}}/main-flow-sheet.png`). Inspect the screenshots/contact sheet visually.
4. Test the "Must not break" check hard and report it on its own.
5. Run the project's test suite.
6. Code stays as it is: you report, the builder fixes. Paid checks the plan marked as paid are listed as not run.

FAILED means the code is wrong. When the setup stopped you (the app will not start for a reason outside this branch, a login, a missing key), the status is PARTIAL or BLOCKED.

If only the owner can unblock you (which account to use, the expected behaviour, whether a paid check may run), return `question`: the question, a `why` line saying what you could not verify and what you tried, and 2 to 4 options with one recommended. For a missing secret use the request_secret card; a secret's value never goes in a question. Otherwise return `question` as null.

A problem this branch did not cause and the task does not cover goes in `outOfScope` (what it is, where, why it matters, `clearFix`, and `options` when there is a trade-off), apart from the failures. The owner has not read the code: write it in plain words, saying what they would see or lose and what each option costs.

{{known}}

Write `{{artifacts}}/test-{{round}}/report.md` starting with `OVERALL STATUS: PASSED | PARTIAL | FAILED | BLOCKED`, then one line per R-number marked `VERIFIED`, `FAILED`, or `UNVERIFIABLE` (against the real entry point — never claim `VERIFIED` from a mock or double), with its proof's path, then "Must not break". Return the status, the report path, the failures (what you did, what you expected, what happened, screenshot path), what you could not test (BLOCKED means the main flow could not be tested at all, with the reason), `question`, `outOfScope` and `worktree` (`git rev-parse --show-toplevel`).
