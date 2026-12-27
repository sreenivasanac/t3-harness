# t3-harness

A multi-model coding harness and software factory built on [T3 Code](https://github.com/pingdotgg/t3code) workflows (`v16`). One durable run takes a task from a short brief through exploration, clarifying questions, cross-model plan review, optional UI mockups, isolated git worktree builds, deterministic checks, cross-vendor code review, real-user QA, exact-commit merge, and deploy.

It is for developers who run T3 Code across more than one provider (Claude, Antigravity/Gemini, Codex, Grok) and want each stage handled by a separate model and verified before code reaches `main`.

[Workflow](#how-the-software-factory-works) · [Step by step](#workflow-stages) · [Presets and models](#presets-and-model-profiles) · [Safety guards](#safety-guards-and-checks) · [Unattended runs](#running-unattended) · [Quick start](#quick-start) · [Harness Console](#harness-console)

## How the software factory works

Every code-changing step runs before the test loop, so the commit that passes QA is the commit that ships. The only post-PR edit allowed is fixing serious CodeRabbit PR comments, which triggers fresh deterministic checks and rebinds the merge SHA. Checker roles avoid the model that finished the build or plan whenever another allowed model can run; if none is available, the checker falls back to its primary model and records that fallback under `modelSwaps`.

```mermaid
flowchart TD
  subgraph P1["1. Intake and setup"]
    setup["setup (config, baseRef rules, memory)"] --> triage["triage (Haiku picks preset)"]
    triage --> preflight["preflight (git, auth, readiness)"]
  end

  subgraph P2["2. Explore, plan, and design"]
    explore["explore (read-only)"] --> clarify["clarify (up to 8 questions)"]
    clarify --> plan["plan (versioned R-numbers, risk)"]
    plan --> decideA["decisions (up to 3 rounds)"]
    decideA --> plancheck["plan check (1 or 2 vendors)"]
    plancheck --> decideB["decisions (if check raised new asks)"]
    decideB --> design["design (HTML/Paper or real UI options)"]
    design --> approve["approval (Plannotator when UI or doc)"]
    approve -->|"Revise"| plan
  end

  subgraph P3["3. Build, harden, and verify"]
    build["build (fresh git worktree)"] --> hz["hot-zones (blast-radius risk floor)"]
    hz --> simplify["simplify (diffs >= 80 lines)"]
    simplify --> checksBuild["checks-build (clean tree, fix once on fail)"]
    checksBuild --> review["review (1-3 rounds; 2 vendors on high risk)"]
    review -->|"changes + checks + diff-growth guard"| review
    review --> scope["out-of-scope triage (max 6)"]
    scope --> cr["CodeRabbit CLI (skip builder if clean)"]
    cr --> polish["UI polish (1 pass, re-shoot)"]
    polish --> test["test (fast or deep QA, 1-2 rounds)"]
    test -->|"FAILED (builder fixes + checks)"| test
    test --> verify["CodeRabbit Verify (web, optional)"]
    verify --> checksFinal["checks-final (verifiedSha)"]
  end

  subgraph P4["4. Ship and learn"]
    risk["risk (PR body + 1-10 verdict)"]
    learn["learn (project memory + driver/)"]
    pr["PR (push + secret check)"]
    merge["CI + PR comments + exact-SHA merge"]
    deploy["deploy (web, optional)"]
    finish["cleanup, time-and-tokens.md, metrics.jsonl"]
    risk --> pr
    learn --> pr
    pr --> merge
    merge --> deploy
    deploy --> finish
  end

  preflight --> explore
  approve -->|"Approve"| build
  checksFinal --> risk
  checksFinal --> learn
```

## Workflow stages

All step logic lives in [`workflow/harness.ts`](workflow/harness.ts). Steps exchange typed outputs (`Schema.Struct`), and every decision point pauses cleanly through T3 Code's `ask` primitive so runs survive restarts.

### 1. Intake and setup

| Step | Who runs it | What happens and gates |
|---|---|---|
| `setup` | Code step | Loads the preset, model profile, prompts, and project memory from `~/.agents/projects/<name>/`. Reads `hotZones`, `checks`, and `.t3/services.yaml` from `baseRef` when `baseRef` resolves to a commit (otherwise falls back to the working copy without a preflight error), records `config.json` in the run folder, and adds run/follow-up paths to `.git/info/exclude`. |
| `triage` | `triage` (Haiku) | Classifies the task into `new-app`, `live-app-change`, `redesign`, `library-design`, `setup`, `bug-fix`, or `small-fix`, picks a preset, and suggests optional stage skips (never `coderabbit`, `pr`, or `merge`). Shows one confirmation card. Skipped if the run or `.t3/harness.json` already names a preset. |
| `preflight` | Code step | Stops if the repo has no commit, sits on a detached HEAD with no `baseRef`, or fails `t3 project add`. If `coderabbit auth`, `gh auth`, or a git remote is missing, asks before disabling the affected stages. Emits non-blocking readiness warnings when `testing.md`, deterministic checks, or Playwright Chromium are missing. |

### 2. Explore, plan, and design

| Step | Who runs it | What happens and gates |
|---|---|---|
| `explore` | `explore` (read-only) | Surveys the repository and project notes. When `thread` is supplied in the run input, continues that existing T3 Code thread and keeps its model unless it hits a usage limit. |
| `clarify` | `explore` thread | Returns up to 8 product, design, or technical questions (single or multi-select) plus assumptions taken without asking. |
| `plan` | `plan` | Writes a versioned plan (up to `planVersions`, default 6) with numbered requirements (R1, R2, ...), proof steps, a "Must not break" check, UI state matrix, platform (`web`, `ios`, `android`, `expo`, `macos`, `cli`, `library`, `other`), `uiExists`, and self-rated risk (`low`, `medium`, `high`). |
| `decisions` | Owner + `plan` | Opens one decision card per owner choice, then folds answers into the plan (up to 3 rounds before `plancheck` and 3 after). When `decisions` is off, takes the recommended option and logs it. Stops if open decisions remain after 3 rounds. |
| `plancheck` | `planReview` (+ `planReview2`) | Skipped on `low` risk. Checks the plan against the request, decisions, and code. Setting `limits.planCheckers` to 2 runs a second checker in parallel when it uses a different provider account. The planner accepts or rejects each comment with evidence in a "Plan check" section. |
| `design` | `design` | Runs when `hasUi` is true. For new UI, builds static HTML (or Paper frames when `designIn` is `"paper"`) at 1440 px and 390 px plus responsive breakpoint rules in `design-plan.json`. For existing UI (`uiExists: true`), builds options as real components on a throwaway worktree. Side-by-side variant cards capture each pick. |
| `approval` | Owner (Plannotator) | Opens Plannotator automatically when mockups exist or `build` is off. Choices: Approve, Approve with notes, Revise (creates `plan-v<N+1>`), or Stop. Comments sent in Plannotator merge into the notes. `design-doc` runs finish here. |

### 3. Build, harden, and verify

When `"lock"` is set on the run or in `.t3/harness.json`, the workflow holds that lock from `build` through `merge` so concurrent runs touching the same code take turns.

| Step | Who runs it | What happens and gates |
|---|---|---|
| `build` | `build` (worktree) | Implements the plan in a fresh git worktree from `baseRef`. If blocked on an unknown, asks up to `laterQuestions` (default 3) before stopping. `check-branch` confirms the returned branch exists and has commits ahead of `baseRef` whenever downstream stages read the branch. |
| `hot-zones` | Code step | Matches changed files against built-in high-blast-radius paths and `baseRef` `hotZones` globs. Floors effective risk at `high`. Recomputed after simplify and build checks, each review fix, CodeRabbit/polish, and each test fix. |
| `simplify` | `build` thread | Runs one cleanup pass on diffs of 80 or more changed lines before review, so every edited line passes through review and QA. |
| `checks-build` | Code step | Runs configured or auto-detected checks inside the build worktree, requiring a clean working tree and unchanged `HEAD`. On failure, the builder fixes once and checks re-run. Unresolved failures carry forward into `unchecked` and the review brief. |
| `review` | `review` (+ `review2`) | Fresh read-only worktree per round, capped at 1 round on `low` risk and up to 3 otherwise. On `high` risk, two reviewers from different provider accounts run in parallel with a hot-zone security checklist. Round 2+ checks prior findings plus only the diff since `prevReviewSha`. Fixes run checks and halt early if the diff-growth guard trips. |
| `out-of-scope` | Code step + owner | Setup problems (missing keys, down services) are asked right after the review round that hits them. Other findings are deduplicated across rounds and capped at 6 per run (overflow goes to `follow-ups.json`). Clear fixes before test run without asking; trade-offs ask whether to fix now, save for later, or ignore in `ignored.md`. |
| `coderabbit` | Code step (+ `build`) | Runs `cr-review --deep --agent --committed` against the merge base first and skips the builder turn when it finishes with 0 findings. Runs checks again after any fix. |
| `polish` | `polish` (UI only) | A second model grades desktop and phone screenshots once. The builder fixes clear issues, followed by one re-shoot. Never loops. |
| `test` | `test` (read-only) | Runs in a fresh worktree of the build branch (up to 2 rounds). Uses `fast` QA on low/medium risk and `deep` QA on high risk, `new-app`, `redesign`, or new UI (`hasUi` with `uiExists === false`). Reuses or writes `driver/` scripts. Covers web (Playwright + `axe-core`), iOS Simulator, Android emulator, Expo, and CLI/library targets. Only `FAILED` triggers a builder fix round and checks; `PARTIAL`/`BLOCKED` do not. A blocked tester may ask up to `testQuestions` (default 2). Tester out-of-scope findings are saved or asked, never fixed in the same run. |
| `verify` | `test` role (web UI) | Optional CodeRabbit Verify browser pass. Unonboarded web repositories trigger a one-time setup offer per project, remembered in `settings.json`. |
| `checks-final` | Code step | Checks whether `lastChecks` passed on the current branch HEAD. Runs checks again if the branch moved, then records `verifiedSha` (or flags `finalChecksFailed`). |

### 4. Ship and learn

| Step | Who runs it | What happens and gates |
|---|---|---|
| `risk` + `learn` | Parallel (`risk` + `memory`) | `risk` runs in a read-only worktree to write the PR body and a 1-10 risk verdict (`Safe to ship`, `Ship with mitigations`, `Block`). `learn` updates `~/.agents/projects/<name>/` (`knowledge.md`, `testing.md`, `preferences.md`), keeps any `driver/` script, and suggests deterministic checks. |
| `pr` | `build` thread | Pushes the branch, opens a PR using the risk body, ties the run URL via `subject()`, and reports any secret files tracked in git. |
| `merge` | Code step (+ `build`) | Auto-merges only when there are no tracked secrets, final checks passed (or no checks are configured, reported as `none configured`), test status is `PASSED` (if run), CodeRabbit left 0 blockers, risk verdict is not `Block`, and `unchecked` is empty. Waits up to 1 hour for GitHub PR checks, reads CodeRabbit's serious PR comments, gives the builder one fix and check pass if needed (updating `verifiedSha`/`mergeTargetSha`), checks that live GitHub PR head SHA matches `expectedSha`, and merges atomically via GitHub REST API with `sha`. Doubts ask the owner (or run `mergecheck` at night). Tracked secrets always wait for the owner. |
| `deploy` | New `build` thread | Runs for web projects after merge unless `deploy: false` is set. Asks subdomain and public vs login once per project under `pragnyalabs.com` and saves the answer in `settings.json`. |
| `cleanup`, `usage`, `metrics` | Code step | Removes read-only worktrees (and the build worktree once merged), writes `time-and-tokens.md` from T3's SQLite turn records, appends a JSON line to `metrics.jsonl`, and prepends the run outcome to `decided-for-you.md` when decisions were taken automatically. |

## Presets and model profiles

Each preset is a JSON file in [`harness/harnesses/`](harness/harnesses/) that sets `models`, `stages`, and `limits`. Child presets use `"inherits": "full"` and override only what changes.

| Preset | Intended task | Model profile | Key stages on | Key stages off | Limits (`plan` / `review` / `test`) | Output |
|---|---|---|---|---|---|---|
| `full` | New apps, UI features, redesigns, risky live-app changes | `default` | All stages (`triage`, `clarify`, `decisions`, `planCheck`, `design`, `planApproval`, `build`, `simplify`, `coderabbit`, `polish`, `verify`, `memory`, `pr`, `merge`, `deploy`) | None | `6` / `3` / `2` (`planCheckers: 1`) | PR, merge, deploy (web) |
| `quick` | Small copy, config, or 1-2 file tweaks | `quick` | `triage`, `build`, `memory` (plus `explore`, `plan`, `review`, `test`) | `clarify`, `decisions`, `planCheck`, `planApproval`, `design`, `simplify`, `coderabbit`, `polish`, `verify`, `pr`, `merge`, `deploy` | `1` / `2` / `1` | Local branch |
| `bug` | Bug fixes and regressions needing a failing repro test first | `default` | `triage`, `build`, `coderabbit`, `memory`, `pr`, `merge`, `deploy` (plus `explore`, `plan`, `review`, `test`) | `clarify`, `decisions`, `planCheck`, `planApproval`, `design`, `simplify`, `polish`, `verify` | `1` / `2` / `1` | PR, merge, deploy (web) |
| `design-doc` | Libraries, APIs, algorithms, or architecture specs before coding | `default` | `triage`, `clarify`, `decisions`, `planCheck`, `planApproval` (plus `explore`, `plan`) | `design`, `build`, `simplify`, `coderabbit`, `polish`, `verify`, `memory`, `pr`, `merge`, `deploy` | `6` / `-` / `-` (`planCheckers: 2`) | Approved plan in Plannotator |
| `setup` | Tool installs, CLIs, MCP servers, dotfiles, evaluations | `quick` | `triage`, `clarify`, `decisions`, `build`, `memory` (plus `explore`, `plan`) | `planCheck`, `planApproval`, `design`, `simplify`, `coderabbit`, `polish`, `verify`, `pr`, `merge`, `deploy` | `1` / `0` / `0` | Local branch + changes outside repo |

### Model profiles

[`harness/models/default.json`](harness/models/default.json) assigns roles across two primary vendors (Claude and Antigravity/Gemini), keeping Codex as a fallback stand-in:

| Role | Provider | Model | Effort / thought level | Runtime mode | Notes |
|---|---|---|---|---|---|
| `triage` | `claudeAgent` | `claude-haiku-5-5` | `effort: low` | `auto` | Cheap routing under a minute |
| `explore` | `claudeAgent` | `claude-opus-5-6` | `effort: medium` | `auto` | Also hosts `clarify` |
| `plan` | `antigravity` | `gemini-4-neon` | `thought_level: medium` | `full-access` | Versioned plans and decisions |
| `planReview` | `claudeAgent` | `claude-fable-5-2` | `effort: medium` | `auto` | First plan checker |
| `planReview2` | `antigravity` | `claude-opus-5-5` | `thought_level: medium` | `auto` (from `risk`) | Second checker when `planCheckers: 2` |
| `design` | `claudeAgent` | `claude-opus-5-6` | `effort: medium` | `auto` | HTML, Paper, or real UI options |
| `build` | `claudeAgent` | `claude-opus-5-6` | `effort: medium` | `auto` | Build, simplify, fixes, PR, deploy |
| `review` | `antigravity` | `gemini-4-neon` | `thought_level: high` | `full-access` | Primary reviewer and `mergecheck` |
| `review2` | `claudeAgent` | `claude-fable-5-2` | `effort: medium` | `auto` (from `risk`) | Second reviewer on `high` risk |
| `polish` | `antigravity` | `gemini-4-neon` | `thought_level: medium` | `full-access` | Desktop and phone screenshot grading |
| `test` | `antigravity` | `gemini-4-neon` | `thought_level: high` | `full-access` | QA and CodeRabbit Verify |
| `risk` | `antigravity` | `gemini-4-neon` | `thought_level: medium` | `auto` | PR body and 1-10 verdict |
| `memory` | `claudeAgent` | `claude-opus-5-6` | `effort: medium` | `auto` | Writes `~/.agents/projects/<name>/` |

Three extra profiles ship beside `default`: `quick` inherits `default` and switches `memory` to `claude-sonnet-5-5` (`effort: medium`); `neon` runs every role on `gemini-4-neon` (low/medium/high, with `allowSameModelCheck: true` so checkers run in fresh read-only threads and worktrees on `gemini-4-neon`, while night-time `mergecheck` still requires an independent model); `v5` inherits `default` and swaps `plan` to `claude-fable-5-2` (`auto`) and `planReview`/`review`/`polish` to `codex` / `gpt-6.2-astra` (`reasoningEffort: high`, `auto`). A frozen `harness-v5` workflow ([`workflow/harness-bench-v5.ts`](workflow/harness-bench-v5.ts)) stays installed for before/after comparisons. Because model IDs match the author's T3 setup, open **Models** in the Console after installing and pick the models available on your machine.

## Safety guards and checks

Deterministic checks and merge rules live in [`workflow/lib/guards.mjs`](workflow/lib/guards.mjs) and [`workflow/harness.ts`](workflow/harness.ts) so they hold even when an agent misses an instruction.

| Guard | Mechanism |
|---|---|
| Base-branch trust boundary | When `baseRef` resolves to a commit, `setup` reads `hotZones`, `checks`, and `.t3/services.yaml` from `baseRef` (via `git show`) rather than the working copy. Passing a trusted branch that resolves locally (such as `main` or `origin/main`) keeps a feature branch or stray local file from weakening checks or clearing hot-zone paths; omitting `baseRef` defaults to the checked-out branch, and an unresolved `baseRef` falls back to reading the working copy without a preflight error. |
| Hot-zone risk floor | Built-in patterns match auth/session/oauth/jwt/rbac/crypto/webhooks, billing/payments/stripe/checkout/pricing, migrations/schemas, and `.github/workflows/`, `nginx`, `Dockerfile`, `docker-compose`, `wrangler.*`, `caddy`, `systemd`, `hooks/`, and secrets, plus repo-defined `hotZones` globs. A match before review forces `high` risk (adding a reachability/taint security checklist, `deep` QA, and a second parallel reviewer when `review` and `review2` resolve to different provider accounts). A hot-zone edit introduced later (during CodeRabbit, polish, or test fixes) raises effective risk and QA depth to `deep` without restarting review. |
| Deterministic check receipts | Commands resolve in order: `.t3/harness.json` `checks`, `.t3/services.yaml` `checks`, or auto-detection across root `package.json` (`typecheck`, `lint`, `test`, or non-watch/non-E2E `test:*` scripts when `test` is absent) plus root and `backend/` `pyproject.toml` with `tests/` (`uv run ruff check .` and non-duplicate `uv run pytest`). A receipt counts only if the worktree stays clean (`git status --porcelain` empty) and `HEAD` does not move during the run. |
| Diff-growth guard | Stops the review-fix loop early when fixes add at least 200 lines and push the diff above 1.5x the initial build size (or reach 400 lines when the initial diff was 0). |
| Read-only worktree guard | After `review`, `review2`, `polish`, `test`, `risk`, and `mergecheck`, dirty edits are stashed as `harness/readonly-edit-<step>` and `HEAD` drift is flagged in `notRun`. |
| Exact-commit atomic merge | Verifies the live GitHub PR head SHA equals `verifiedSha` (or `mergeTargetSha` on an explicit override) and sends `-f sha=<expectedSha>` to GitHub's REST merge endpoint using the repo's allowed merge method (`merge`, `squash`, or `rebase`). Late pushes cannot bypass verification. |
| Usage-limit routing | Uses [`harness/fallbacks.json`](harness/fallbacks.json) (`byModel`, `checkers`, `anyModel`), T3's live usage readings, and shared `limits/` store marks (older marks yield to newer readings showing quota). A hit swaps the same thread to a stand-in, keeping its worktree and progress; when every allowed account is out, the step sleeps until reset (up to 12 waits) and returns to the primary model afterward. Checkers avoid the model that finished the build or plan when another allowed model is available; otherwise the checker falls back to its primary model (recorded under `modelSwaps`), while night-time `mergecheck` still refuses to approve on a model that touched the code. A separate `limit-watchdog` workflow runs every 5 minutes for user-started threads and paused runs. |
| Concurrency pools and locks | All runs share provider account pools (`DEFAULT_POOLS`: `claudeAgent: 4`, `codex: 3`, `antigravity: 3`, `cursor: 2`, and `3` for other providers; override in `~/.t3/harness/pools.json`). Setting `"lock": true` serializes build-to-merge per repository; `"lock": "<name>"` serializes across repositories sharing that name. |

## Running unattended

Before every question card, `askOwner` reads `harness/away` and [`workflow/lib/owner-away.mjs`](workflow/lib/owner-away.mjs). Night hours apply first, then autopilot, then away mode.

| Situation | Daytime (default) | Autopilot or away mode | Night hours (22:00-08:00 PT default) |
|---|---|---|---|
| Clarifying, decision, variant, scope, and later questions | Waits for owner | Takes recommended option | Takes recommended option |
| Plan approval | Waits for owner | Approves (keeping any Plannotator comments as notes) | Approves (keeping any Plannotator comments as notes) |
| Question left open from evening | Stays open until night hours start (at least 30 min if asked after 21:30) | Answered immediately | Answered immediately |
| First deploy (adds DNS record) | Waits for owner | Skipped (run ends without deploying) | Goes ahead at recommended address |
| Doubtful merge | Waits for owner | Leaves PR open | Runs second-vendor `mergecheck` (1 fix round, then re-check); merges unless confirmed blocker or high risk remains |
| Secret files tracked in git | Waits for owner | Leaves PR open | Leaves PR open (never bypassed) |

Turn away mode on or off for running workflows with:

```sh
t3 workflow store set harness/away true
t3 workflow store set harness/away false
```

Change night hours in `~/.t3/harness/quiet-hours.json` (for example `{"from": "23:00", "to": "07:00", "timeZone": "America/New_York"}`), or disable them with `{"off": true}`; running workflows pick up edits at the next question.

Every auto-taken answer is written to `<project>/.t3/harness/runs/<run id>/decided-for-you.md` (ranked highest risk first, listing the options not taken and the final PR/deploy outcome), returned in `decidedForYou`, and sent to `notifyThread` through the `watchdog/outbox/` queue so active question cards never drop the delivery.

## Quick start

Prerequisites: T3 Code with its `t3` CLI, Node 24+, and git. Optional: [Plannotator](https://github.com/backnotprop/plannotator) (inline plan/mockup review), `gh` (PR and merge stages), and `coderabbit` / `cr-review` (CodeRabbit stages).

```sh
git clone https://github.com/sreenivasanac/t3-harness
cd t3-harness
./install.sh
t3-harness-console
```

`install.sh` copies `workflow/harness.ts` and `workflow/limit-watchdog.ts` to `~/.t3/workflows/` (plus `harness-bench-v5.ts` and shared helpers tagged with `?h=<hash>`), seeds `~/.t3/harness/` where files do not exist, and symlinks the `t3-harness` skill and `t3-harness-console` launcher. If a local preset, prompt, or `fallbacks.json` differs from the repo copy, it is kept and reported; `UPDATE=1 ./install.sh` replaces those after saving `.bak-<timestamp>` backups.

If you upgrade while harness runs are still open, `install.sh` preserves the running version as `harness-v<N>.ts` so in-flight runs finish on the version they started with, and cleans it up on a later install once no run is open.

On macOS, `install.sh` registers the Console as a login service (`~/Library/LaunchAgents/com.pragnyalabs.t3-harness-console.plist`, logging to `~/.t3/harness/console.log` without the token). Pass `NO_LAUNCHD=1 ./install.sh` to skip launchd. Running `t3-harness-console` prints a tokenized URL; open it once in T3 Code's browser panel or any browser.

Start a run from the CLI:

```sh
t3 workflow start harness \
  --input '{"project":"/abs/path/to/project","task":"What to build","baseRef":"main"}' \
  --key my-project-$(date +%s)
```

Optional input keys: `harness` (preset name), `models` (profile name), `baseRef` (trusted base branch; defaults to the currently checked-out branch), `thread` (existing explore thread ID), `autopilot` (boolean), `deploy` (`false` skips deploy), `lock` (`true` for repo lock or a string lock name), and `notifyThread` (thread ID for status messages).

### Preparing a project (worktree setup)

Build, review, and test run in fresh git worktrees, which start without installed dependencies or git-ignored files such as `.env`.

For all projects at once, open T3 Code **Settings -> Projects -> Actions** ("All projects"), add an action running `"$HOME/.t3/harness/worktree-setup.sh"`, and set it to run on worktree creation (use `T3CODE_HOME` path if customized). That script copies git-ignored files under 5 MB (skipping dependency, build, and cache folders) and installs dependencies wherever it finds a lockfile up to 3 directories deep (pnpm, npm, yarn, bun, or uv). Prefix with `COPY_IGNORED=0` to omit ignored files.

For a single project, add `t3.json` and import it under **Settings -> Projects -> Actions** (the file alone does not register it):

```json
{
  "$schema": "https://t3.codes/schema/t3.json",
  "scripts": [
    {
      "name": "Setup",
      "command": "cp \"$T3CODE_PROJECT_ROOT/.env\" .env 2>/dev/null; pnpm install --frozen-lockfile",
      "runOnWorktreeCreate": true,
      "async": false
    }
  ]
}
```

T3 Code skips setup scripts below Full access for worktrees started by agents directly (`t3 thread start --worktree`).

## Project configuration

Add `<project>/.t3/harness.json` to pin defaults or supply base-branch guards:

```json
{
  "harness": "full",
  "models": "default",
  "designIn": "html",
  "deploy": true,
  "lock": true,
  "hotZones": ["packages/billing/**", "src/auth/**"],
  "checks": ["pnpm run typecheck", "pnpm run lint", "pnpm test"]
}
```

Optional `<project>/.t3/services.yaml` tells QA and builders how to start, stop, and health-check services and lists off-limits resources:

```yaml
checks:
  - pnpm run typecheck
  - pnpm test
offLimits:
  - production database
services:
  web:
    port: 3000
    start: pnpm dev
    stop: pkill -f "next dev"
    healthcheck: curl -sf http://127.0.0.1:3000/api/health
```

Remember that `hotZones`, `checks`, and `.t3/services.yaml` are read from `baseRef`, so edits take effect once committed to the base branch. To override any step prompt for one project, create `<project>/.t3/harness/prompts/<step>.md`. Global overrides (`pools.json`, `quiet-hours.json`, `fallbacks.json`) live in `~/.t3/harness/`.

## Harness Console

The Console (`console/`, zero-dependency Node server and single-page HTML app on `127.0.0.1:4317`) is optional because T3 Code's native "Needs you" list answers the same workflow cards on desktop and phone. It adds multi-select checkboxes, side-by-side sandboxed mockup pickers, Plannotator inline review wiring (automatically reopening unfinished reviews after a restart), a live Runs view refreshing every 5 seconds with step models, modes, durations, and thread links, New run (including saved follow-ups), a Workflow step inspector, and editors for Harnesses, Models, and Prompts.

| | |
|---|---|
| ![Needs you: a multi-select clarifying question](docs/screenshots/inbox-multi.png) | ![Mockup options side by side](docs/screenshots/inbox-variant.png) |
| Multi-select clarifying question | Side-by-side mockup options |
| ![Harness settings](docs/screenshots/harness.png) | ![Prompt editor in dark mode](docs/screenshots/prompts-dark.png) |
| Model, effort, and permission mode per step | Prompt editor (dark mode) |
| ![A review in Plannotator with a note pinned to a mockup heading](docs/screenshots/plan-review.png) | ![The Console at phone width](docs/screenshots/harness-phone.png) |
| Plannotator inline plan and mockup review | Phone width |
| ![A run with each step's model, permission mode, time and thread link](docs/screenshots/runs.png) | |
| Run detail with step model, mode, duration, and T3 thread link | |

## Status

Verified on macOS with T3 Code `0.1.17` and Plannotator `0.29.53` (workflow `v16`):

- `node --test workflow/lib/*.test.mjs console/test.mjs` passes all 55 tests covering `findings`, `guards`, `model-limits`, `owner-away`, `run-report`, and Console shared logic.
- Full and `quick` workflow runs completed on demo and real projects, including Paper design mode, decision cards, plan revisions, cross-vendor review bugs caught, and browser QA bugs caught. The `v16` workflow changes (`neon` profile, `HARNESS_CONSOLE_URL`, monorepo check detection) are covered by unit tests and pending a fresh install smoke check.
- Console screens checked in Chromium at 1440 px and 390 px, light and dark.

Not checked: Windows and Linux; `auto-accept-edits` and `approval-required` permission modes across a full run.

Known limits:

- T3 Code workflow questions take one choice natively, so multi-select submits `Several` with the picked options in the reason (see [`docs/upstream-requests.md`](docs/upstream-requests.md)).
- The Console reads T3's project list read-only from SQLite; if that schema changes, the picker falls back to typing a folder path.

## Layout

```text
workflow/harness.ts             main T3 Code workflow (v16)
workflow/limit-watchdog.ts      5-minute quota watchdog and outbox delivery
workflow/harness-bench-v5.ts    frozen v5 workflow for comparisons
workflow/lib/guards.mjs         hot-zone risk floor, diff-growth guard, services.yaml, check detection, CodeRabbit parser (+ tests)
workflow/lib/owner-away.mjs     quiet hours, risk-ranked decided-for-you list (+ tests)
workflow/lib/model-limits.mjs   usage readings and stand-in picker (+ tests)
workflow/lib/findings.mjs       finding deduplication and PR comment severity parser (+ tests)
workflow/lib/run-report.mjs     time and tokens per step (+ tests)
workflow/lib/t3-cli.mjs         async t3 CLI wrappers
harness/harnesses/              full.json, quick.json, bug.json, design-doc.json, setup.json
harness/models/                 default.json, quick.json, neon.json, v5.json
harness/prompts/                one Markdown prompt per step; common.md is prepended
harness/v5/                     frozen v5 snapshot
harness/fallbacks.json          stand-in models for usage limits
harness/worktree-setup.sh       copies ignored files and installs dependencies in new worktrees
console/server.mjs              zero-dependency Node server
console/public/                 index.html, app.css, app.js, shared.mjs
console/test.mjs                shared logic tests
skill/t3-harness/               skill for agents starting or answering runs
bin/t3-harness-console          CLI launcher
install.sh                      installer and macOS LaunchAgent setup
DESIGN.md                       Console design rules
```

Installed paths:

| What | Where |
|---|---|
| Harness presets, model profiles, prompts | `~/.t3/harness/harnesses/`, `models/`, `prompts/` |
| Optional global overrides | `~/.t3/harness/pools.json`, `quiet-hours.json`, `fallbacks.json` |
| Open Plannotator reviews kept across restarts | `~/.t3/harness/console-reviews.json` |
| Quota marks and watchdog state | T3 workflow store (`t3 workflow store list limits/`, `watchdog/`) |
| Project memory, settings, ignored items, metrics, drivers | `~/.agents/projects/<name>/` (`knowledge.md`, `testing.md`, `preferences.md`, `settings.json`, `ignored.md`, `metrics.jsonl`, `driver/`) |
| Per-project overrides and prompts | `<project>/.t3/harness.json`, `.t3/services.yaml`, `.t3/harness/prompts/<step>.md` |
| Run artifacts (excluded from git) | `<project>/.t3/harness/runs/<run id>/` (`config.json`, `time-and-tokens.md`, `decided-for-you.md`, plans, mockups, test reports) |
| Saved out-of-scope follow-ups (excluded from git) | `<project>/.t3/harness/follow-ups.json` |

## How it runs

Nothing is deployed to a remote server. Workflows execute inside your local T3 Code server, and the Console binds to `127.0.0.1:4317` (`HARNESS_CONSOLE_PORT` changes the port; set it for the T3 Code server too, because question card links are generated there. Set `HARNESS_CONSOLE_URL` on the T3 Code server to override the base link with a Tailscale HTTPS address for mobile).

## Data and privacy

- The Console sends nothing off your machine. It runs `t3`, reads and writes the local paths listed above, and opens T3's SQLite database read-only for the project list.
- File serving is limited to projects' `.t3/harness/runs/` folders, and HTML mockups render inside sandboxed frames so agent-written markup cannot call the Console API.
- Question cards link to `http://127.0.0.1:4317` and require the token stored in `~/.t3/harness/console-token` (saved as a cookie on first open). Requests with another `Host` or `Origin` are refused.
- `worktree-setup.sh` copies git-ignored files locally from the main checkout into worktrees on the same machine; git ignores those copies too.
- Plannotator runs with sharing, telemetry, web reading, and its AI helper switched off.
- Agent turns send code to the model providers configured in your T3 Code instance.

## Credits and licence

MIT. Built on [T3 Code](https://github.com/pingdotgg/t3code) workflows. Inline reviews run through [Plannotator](https://github.com/backnotprop/plannotator) (MIT or Apache-2.0) as a separate program. The explore, plan, design, build, review, test shape follows Vorflux.
