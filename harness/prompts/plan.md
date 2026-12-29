## Step: plan (version {{version}})

Write the technical plan for the task to `{{artifacts}}/plan-v{{version}}.md`. Explore notes from a read-only pass:

<explore>
{{explore}}
</explore>

{{clarifications}}

{{notes}}

Check facts before you write them: read the code, and check every library, framework and API version you name against the registry or official docs today (Context7 first). Prefer existing projects, services and code over new code, and name the options with prices when that is the real choice.

The plan covers the approach and the decisions, not a task breakdown. Sections in this order (a section that does not apply gets one line saying so):

1. **Requirements & Functional Verification Plan**: numbered R1, R2, ... kept across versions (dropped items keep their number, marked dropped). Mark each `MUST` (blocks done) or `SHOULD` (may defer with a reason); give conditional items one example. Each `MUST` names its **real entry point** (never a mock or in-memory double) and its **proof** (static UI: 1440px and 390px PNGs; interactive/animated/multi-step UI: MP4 <=20s + 2x3 contact sheet PNG; audio/video: real media output + `ffprobe` (+ `ffmpeg -af volumedetect` when audio is required, + HTTP `206` Range check when byte-range streaming/seeking is required) + real playback; external API: one cheap <$0.05 live smoke call when paid checks are approved; CLI: command and real output; mobile: T3 `device_open` screenshot/video). Follow with a compact table: `R# | Flow Kind | Real Entry Point | Proof Artifact | Pass Criterion`.
2. **External access, API keys & software required**: list every external API key, CLI login, system binary (`ffmpeg`, `yt-dlp`, etc.), OAuth console step, and password format rule (`12+ chars`, etc.) needed for build, test, or deploy, marking what agents can check vs what needs the owner. Also return these in `accessManifest` (`name`, `kind`: `env`|`cli_auth`|`binary`|`service`|`console_oauth`, `envVar`, `binary`, `cli`, `whereToGet`, `provisioner`: `auto_api`|`auto_cli`|`user_locker`|`grok_bot_browser`, `requiredFor`: `build`|`test`|`deploy`|`optional`). Exclude locally-generatable secrets and dev defaults (`openssl rand` session/JWT keys, local `RP_ID`, `PUBLIC_ORIGIN`, local dev DB URLs, test passwords) from `accessManifest`; mark production-only items `requiredFor: "deploy"` so non-deploy runs skip them. Return `[]` if nothing external is needed.
3. **Approach, scope & versions checked**: key design bullets (one-line reason + rejected alternative each), what is out of scope, and a compact table of checked package/API versions with today's date.
4. **Technical design & must not break**: repo layout after the change, interfaces/APIs, data/storage, step-by-step main flows, config/constants, safety limits, plus the existing behavior most at risk and the check that proves it still works.
5. **UI scope** (only with a UI): screens, key user flows, and the states to cover (loading, empty, error/retry, partial, disabled, keyboard/focus, long text, 390 px and 1440 px). Detailed visual tokens, component maps, and responsive breakpoints belong in the `design` step.
6. **Test strategy, Review Focus & rollout**: core logic built test-first (`tdd`), no-network runnable checks, real-browser/device E2E checks, paid checks with cost estimate, **Review Focus** (top 3 non-obvious failure modes tests alone might miss), deployment target, and estimated monthly/per-use running cost.
7. **Risks & build order**: open points and build order (riskiest unknown first) with rough size per part. For greenfield rewrites and large multi-phase builds, split v1 archive/cleanup plus scaffold/auth/infra into a separate reviewable PR ahead of core feature phases so no single PR balloons past tens of thousands of lines.
8. **Owner decisions applied**: every answer the owner gave, and where it changed the plan.

What the owner already answered in the clarifying questions stays answered.

Write each decision for the owner, who has not read the code: plain words, what they would see or get with each option and what it costs, no file or function names in the question or the labels.

Decisions: a choice that is really the owner's (product scope, UX, cost, vendor, anything hard to undo) goes in `decisions` (at most 6 per version) with a short reason and 2 to 4 options, one marked recommended. Whenever a decision benefits from a UI comparison, chart, or architecture diagram, write self-contained HTML or SVG files under `{{artifacts}}/visuals/` and attach them via `visual` (shared) or per-option `link` (no declarative answer widgets, no `localhost` or `127.0.0.1` links). A choice with a clear default: take the default and state it in the plan.

Return the plan path, a summary of at most 200 words, `hasUi` (the task has a user interface), `uiExists` (the screens it changes already exist in the app), `platform` ("web", "ios", "android", "expo", "macos", "cli", "library" or "other": what the user runs), `risk` ("low": small, local, easy to undo; "high": data, money, security, auth, migrations, or many modules at once; else "medium"; it sets how hard the change is reviewed), `accessManifest`, and the decisions.