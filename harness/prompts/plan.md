## Step: plan (version {{version}})

Write the technical plan for the task to `{{artifacts}}/plan-v{{version}}.md`. Explore notes from a read-only pass:

<explore>
{{explore}}
</explore>

{{clarifications}}

{{notes}}

Check facts before you write them: read the code, and check every library, framework and API version you name against the registry or official docs today (Context7 first). Prefer existing projects, services and code over new code, and name the options with prices when that is the real choice.

The plan covers the approach and the decisions, not a task breakdown. Sections in this order (a section that does not apply gets one line saying so):

1. **Requirements**: numbered R1, R2, … Keep the numbers across plan versions (a dropped requirement keeps its number, marked dropped). Mark each requirement `MUST` (blocks done) or `SHOULD` (may defer with a reason). A conditional requirement gets one example ("when X, then Y"). Each `MUST` requirement names its **real entry point** (never an in-memory double or mock for final proof) and its **proof** (static UI: desktop 1440px and phone 390px PNG screenshots; interactive/animation/multi-step UI: short MP4 <=20s + 2x3 contact sheet PNG; audio/video pipeline: real media output + `ffprobe` (+ `ffmpeg -af volumedetect` loudness check when audio is required, + HTTP `206` Range check when byte-range streaming/seeking is required) + real playback; external API: one cheap <$0.05 live smoke call; CLI: command and real output; mobile: T3 `device_open` screenshot/video). If any test-only mechanism (seed, clock override, dev test-login) is needed, state its off-production boundary. "Tests passed" alone is not a proof.
   Add a compact **Functional Verification Plan** table right below the requirements (`R# | Flow Kind | Real Entry Point | Proof Artifact | Pass Criterion`) so every build phase proves its real user outcome.
2. **External access, API keys & software required**: list every API key, CLI login, system binary (`ffmpeg`, `yt-dlp`, etc.), OAuth console step, and password format rule (for example `12+ chars`) the build, test, or deploy needs, marking what agents can check/provision vs what requires the owner. Also return these items in the structured `accessManifest` output (`name`, `kind`: `env`|`cli_auth`|`binary`|`service`|`console_oauth`, `envVar`, `binary`, `cli`, `whereToGet`, `provisioner`: `auto_api`|`auto_cli`|`user_locker`|`grok_bot_browser`, `requiredFor`: `build`|`test`|`deploy`|`optional`). Return `[]` if nothing external is needed.
3. **Not in scope**: what this change leaves alone.
4. **Must not break**: the existing behaviour most at risk, and the check that proves it still works.
5. **Approach**: the design in a few bullets; each decision with a one-line reason and the alternative you rejected.
6. **Versions checked** (date): a table of package, version, note.
7. **How this uses the existing code**: what is kept, changed, deleted.
8. **Design and important details**: repo layout after the change, interfaces/APIs (request and response shapes), data and storage, the main flows step by step, config and constants (everything tunable in one place), safety limits.
9. **UI brief** (only with a UI): screens and what each shows; a component map; visual tokens; a state matrix marking each state as applies / does not apply, with specifics: loading, empty, error and retry, partial data, disabled, focus and keyboard, long text, 390 px and 1440 px, in-flight and after success, live updates without flicker; a state map for each flow with async data or several steps (its states, what moves it from one to the next, and the combinations that must never happen, each with the check that proves it can't); and the list of every screen and state the tester must see.
10. **Deployment**: where and how it ships, and what changes on the server.
11. **Test strategy**: core logic built test-first (the `tdd` skill), small runnable checks with no network, end-to-end checks in a real browser, simulator or client, and paid checks with a cost estimate.
12. **Running cost**: per month and per use, as estimates.
13. **Risks and open points**.
14. **Size and build order**: the riskiest unknown is built first; how big each part is.
15. **Owner decisions applied**: every answer the owner gave, and where it changed the plan.

What the owner already answered in the clarifying questions stays answered.

Write each decision for the owner, who has not read the code: plain words, what they would see or get with each option and what it costs, no file or function names in the question or the labels.

Decisions: a choice that is really the owner's (product scope, UX, cost, vendor, anything hard to undo) goes in `decisions` (at most 6 per version) with a short reason and 2 to 4 options, one marked recommended. Whenever a decision benefits from a UI comparison, chart, or architecture diagram, write self-contained HTML or SVG files under `{{artifacts}}/visuals/` and attach them via `visual` (shared) or per-option `link` (no declarative answer widgets, no `localhost` or `127.0.0.1` links). A choice with a clear default: take the default and state it in the plan.

Return the plan path, a summary of at most 200 words, `hasUi` (the task has a user interface), `uiExists` (the screens it changes already exist in the app), `platform` ("web", "ios", "android", "expo", "macos", "cli", "library" or "other": what the user runs), `risk` ("low": small, local, easy to undo; "high": data, money, security, auth, migrations, or many modules at once; else "medium"; it sets how hard the change is reviewed), `accessManifest`, and the decisions.
