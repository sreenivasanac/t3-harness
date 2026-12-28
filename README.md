# t3-harness

A multi-model coding harness and software factory for [T3 Code](https://github.com/pingdotgg/t3code) (`v17`). Give it a task and it handles clarifying questions, cross-model planning, UI mockups, an upfront API-key check, isolated builds, code review, real-user visual and audio QA, security checks, exact-commit merges, and deploys.

[Visual tour](#console-and-review-views) | [How it works](#how-it-works) | [Presets and models](#presets-and-default-models) | [Quick start](#quick-start) | [Architecture reference](docs/ARCHITECTURE.md)

## Console and review views

| | |
|---|---|
| ![Needs you: multi-select clarifying question](docs/screenshots/inbox-multi.png) | ![Mockup options side by side](docs/screenshots/inbox-variant.png) |
| Multi-select clarifying questions | Side-by-side mockup choices |
| ![Plannotator inline plan and mockup review](docs/screenshots/plan-review.png) | ![Run detail with model, mode, duration, and thread link](docs/screenshots/runs.png) |
| Inline plan and mockup comments in Plannotator | Live run status with model, duration, and thread links |
| ![Harness Console at phone width](docs/screenshots/harness-phone.png) | ![Prompt editor in dark mode](docs/screenshots/prompts-dark.png) |
| Mobile view over Tailscale | Prompt and profile editor |

## The problem

- Single-model coding runs miss their own bugs and silently ship placeholder fallbacks when unit tests mock out real media or APIs.
- Missing API keys, CLI logins, and format rules turn up hours into an overnight run instead of before coding starts.
- Localhost review links stop working the moment you leave your desk on a phone.
- Unfiltered review nitpicks add unnecessary state and complexity to small apps.

## How it works

Every code-changing step finishes before QA so the commit you test is the commit that ships (except when serious PR CodeRabbit comments or a merge-time second-opinion check request a post-QA fix, which reruns the configured deterministic checks before merge). Independent models check plans, diffs, visual/audio proofs, and security before an atomic merge.

```mermaid
flowchart LR
  A["1. Brief & Clarify<br/>ask only what changes the plan"] --> B["2. Plan, Check & Design<br/>proof table, access list, mockups"]
  B --> C["3. Access Gate & Build<br/>verify keys upfront, isolated worktree"]
  C --> D["4. Review & CodeRabbit<br/>fresh fixer worktrees, impact triage"]
  D --> E["5. Real-User QA & Proof<br/>screenshots, MP4 video, audio checks"]
  E --> F["6. Security, Merge & Deploy<br/>OWASP check, exact-SHA merge, live test"]
```

For step-by-step details, safety guards, config examples, and repository layout, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Presets and default models

| Preset | Best for | Behavior |
|---|---|---|
| `full` | Features, new apps, redesigns | Full pipeline with mockups, access gate, up to 2 review rounds, QA proofs, security review, PR, merge, and web deploy |
| `quick` | Small local changes | Skips approval, mockups, CodeRabbit, and PR; leaves changes on a local branch |
| `bug` | Regressions and bugs | Repro-first failing test before editing, cross-vendor review, CodeRabbit, QA, PR, merge |
| `design-doc` | Specs and architecture | Clarify, plan, 2-model plan check, Plannotator approval; stops before build |
| `setup` | Tooling and dotfiles | Evaluates and installs tools locally; no PR or deploy |

Default model profile (`default.json`):

- **Plan, explore, QA, polish, security/risk, memory, Review 2:** Gemini 4 Neon (`antigravity`)
- **UI/UX design, build, fixes, plan check 1:** Claude Opus 5.6 (`claudeAgent`)
- **Review 1, plan check 2:** GPT-6.3 Astra (`cursor` / Grok Build)
- **Triage:** Claude Haiku 5.5 (`claudeAgent`)

Also ships `quick` (Sonnet 5.5 memory) and `neon` (Gemini Neon across all roles with fresh read-only checkers). Stand-in models live in `fallbacks.json` and automatically swap when an account hits its 5-hour or weekly quota.

## Quick start

Requires T3 Code (`t3` CLI), Node 24+, and git. Optional: [Plannotator](https://github.com/backnotprop/plannotator), `gh`, `coderabbit` / `cr-review`, `ffmpeg`, and Tailscale.

```sh
git clone https://github.com/sreenivasanac/t3-harness
cd t3-harness
./install.sh
t3-harness-console
```

Start a run:

```sh
t3 workflow start harness \
  --input '{"project":"/abs/path/to/project","task":"What to build","baseRef":"main"}' \
  --key my-run-$(date +%s)
```

Pass `"models": "neon"` or `"harness": "quick"` to override defaults, `"deploy": false` to stop after merge, or `"notifyThread": "<id>"` when starting from an orchestrator thread.

On macOS, `install.sh` registers the Console LaunchAgent (`:4317`), publishes it over Tailscale HTTPS when available, and rotates replaced files into `~/.t3/backups/install-<timestamp>/` (keeping the 5 newest). Pass `UPDATE=1 ./install.sh` to overwrite modified local presets or prompts.

## Mobile and unattended runs

- Question cards, the Harness Console, and Plannotator reviews use your machine's Tailscale HTTPS URL (`https://<host>.ts.net:4317`) automatically when Tailscale is available, with loopback fallback.
- Missing required API keys, CLI logins, or binaries pause at `access-gate` before `build` starts and never auto-skip overnight. Deposit secrets through `~/.locker/keys.txt` or the Tailscale locker webhook (`:4319/deposit`) instead of pasting them in chat.
- During quiet hours (22:00-08:00 PT by default, editable in `~/.t3/harness/quiet-hours.json`), routine questions take their recommended option and record every choice in `decided-for-you.md`. Doubtful merges go to an independent model; tracked secrets wait for you.

## Status and privacy

- Tested on macOS with T3 Code `0.1.17` and Plannotator `0.29.56` (`v17`). Windows and Linux are untested.
- The Console runs locally (loopback bind, tailnet-only via `tailscale serve`), protects API calls with a token cookie and Host/Origin checks, serves only run artifacts, and renders HTML mockups in sandboxed frames.
- Plannotator runs with sharing, telemetry, web reading, and its AI helper disabled. Agent steps send code to the providers configured in T3 Code.

## Credits and licence

MIT. Built on [T3 Code](https://github.com/pingdotgg/t3code) workflows, with inline reviews by [Plannotator](https://github.com/backnotprop/plannotator) (MIT or Apache-2.0).
