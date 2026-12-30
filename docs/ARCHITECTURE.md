# t3-harness architecture and stage reference (v24)

This document holds the detailed workflow stages, guards, config schemas, and file layout moved out of `README.md`.

## Detailed workflow diagram

```mermaid
flowchart TD
  subgraph P1["1. Intake and setup"]
    setup["setup (config, baseRef checks, memory)"] --> triage["triage (Haiku auto-proceeds when confident)"]
    triage --> preflight["preflight (git, auth, readiness)"]
  end

  subgraph P2["2. Explore, plan, and design"]
    explore["explore (read-only)"] --> clarify["clarify (playback + visuals)"]
    clarify --> plan["plan (8 sections + accessManifest)"]
    plan --> decideA["decisions (up to 3 rounds)"]
    decideA --> plancheck["plancheck (blocking/major + Review Focus)"]
    plancheck --> decideB["decisions (if check raised new asks)"]
    decideB --> design["design (HTML/Paper or real UI options)"]
    design --> approve["approval (Plannotator over Tailscale)"]
    approve -->|"Revise"| plan
  end

  subgraph P3["3. Access gate, build, harden, and verify"]
    gate["access-gate (env, CLI auth, binaries)"] --> build["build (worktree, Karpathy + ZERO_RUN)"]
    build --> simplify["simplify (opt-in, >= 400 lines)"]
    simplify --> checksBuild["checks-build (clean tree, ZERO_RUN guard)"]
    checksBuild --> review["review (max 2 rounds; fresh fixer worktree)"]
    review -->|"changed + checks + diff-growth guard"| review
    review --> scope["out-of-scope triage (max 6)"]
    scope --> cr["CodeRabbit CLI (fresh worktree, skip if clean)"]
    cr --> polish["UI polish (opt-in; folded into test)"]
    polish --> test["test (visual grading, proof, targeted r2)"]
    test -->|"FAILED + changed"| test
    test --> checksFinal["checks-final (verifiedSha)"]
  end

  subgraph P4["4. Ship, learn, and reflect"]
    risk["security + risk (PR body, OWASP 2025, cost)"]
    pr["PR (push + secret check)"]
    verify["CodeRabbit Verify (opt-in PR run, Carrots)"]
    merge["CI + PR comments + exact-SHA merge"]
    deploy["deploy (web, optional)"]
    learn["learn (post-deploy memory + SHA stamp)"]
    reflect["reflect (gated long-run Inbox digest)"]
    finish["cleanup, time-and-tokens.md, metrics.jsonl"]
    risk --> pr
    pr --> verify
    verify --> merge
    merge --> deploy
    deploy --> learn
    learn --> reflect
    reflect --> finish
  end

  preflight --> explore
  approve -->|"Approve"| gate
  checksFinal --> risk
```

## Stage reference

All orchestration lives in `workflow/harness.ts` (`version: 24`). Steps exchange typed `Schema.Struct` outputs, and owner questions pause cleanly through T3 Code's `ask` primitive so runs survive restarts.

### 1. Intake and setup

| Step | Who runs it | Behavior |
|---|---|---|
| `setup` | Code step | Loads preset, model profile, prompts, and project memory from `~/.agents/projects/<name>/`. Reads `checks` and `.t3/services.yaml` from `baseRef` when it resolves locally (else working copy); payload `checks` overrides base checks for greenfield rewrites. Starts per-run `caffeinate -ims` on macOS. Writes `config.json` in the run folder and adds run/follow-up paths to `.git/info/exclude`. |
| `triage` | `triage` (Haiku) | Classifies task type, picks a preset, and suggests optional stage skips (never `coderabbit`, `pr`, or `merge`). Auto-proceeds when `confident !== false`; shows `triage-pick` only when `confident === false`. Skipped when the run or `.t3/harness.json` already names a preset. |
| `preflight` | Code step | Stops if the repo has no commit, sits on a detached HEAD without `baseRef`, or fails `t3 project add`. Offers to disable affected stages when `coderabbit` (`coderabbit`, `verify`), `gh`, or a git remote (`pr`, `verify`, `merge`, `deploy`) is missing. Emits non-blocking readiness warnings for missing `testing.md`, checks, or Playwright Chromium. |

### 2. Explore, plan, and design

| Step | Who runs it | Behavior |
|---|---|---|
| `explore` | `explore` (read-only) | Maps the repository and project memory. Reuses an existing T3 thread when `thread` is passed. |
| `clarify` | `explore` thread | Returns a short `understanding` playback and asks only questions whose answers change the plan (no fixed cap; 0 is valid when clear), including API keys, hosting/IP constraints, password rules, and HTML/SVG/PNG visual options when helpful. |
| `plan` | `plan` | Writes a streamlined 8-section `plan-v<N>.md` with R-numbered requirements, a Functional Verification Plan table, `accessManifest`, `Review Focus`, platform, `uiExists`, and self-rated risk (`low`, `medium`, `high`). |
| `decisions` | Owner + `plan` | Opens one decision card per owner choice, then folds answers back into the plan (up to 3 rounds before and after `plancheck`). |
| `plancheck` | `planReview` (+ `planReview2`) | Skipped on `low` risk. Reports only `blocking` and `major` architectural, API, platform, proof, access, owner-decision-coverage, `Review Focus`, or runaway-cost flaws (drops `minor` nits). Uses 2 parallel checkers when `limits.planCheckers >= 2` (for example `design-doc`). |
| `design` | `design` | Runs when `hasUi` is true. New UI uses static HTML (or Paper when `designIn === "paper"` / `paperFileId` is set, loading `paper-design.md` conditionally) at 1440 px and 390 px; existing UI builds real-component options on a throwaway worktree. |
| `approval` | Owner (Plannotator) | Opens Plannotator over Tailscale HTTPS (`--tailscale --result-file`, loopback fallback) when mockups exist or `build` is off, attaching the `https://...ts.net` URL directly on the approval card. `design-doc` runs finish here. |

### 3. Access gate, build, harden, and verify

| Step | Who runs it | Behavior |
|---|---|---|
| `access-gate` | Code step (+ owner) | Runs right after approval and before `build` (never auto-skipped at night). Checks `accessManifest` keys (`<project>/.env`, process env, `~/.agents/secrets.env`, never printing values), allowlisted CLI auth (`gh`, `coderabbit`, `gcloud`, `modal`, `wrangler`, `cf`), and binaries. Skips `requiredFor: "deploy"` when `deploy: false` or `merge: false`. Missing required items pause once with a batch list pointing to `~/.locker/keys.txt` or the Tailscale locker webhook (`:4319/deposit`). |
| `build` | `build` (worktree) | Builds in a fresh git worktree from `baseRef` with the resolved `{{checks}}` list injected, using inline Karpathy rules (surgical changes, no speculative bloat, 3-failed-fixes rethink rule) and conditional `paper-build.md` when Paper is used. Runs the Functional Verification Plan, bans silent fake fallbacks, enforces `ZERO_RUN`, and confirms commits ahead of `baseRef`. |
| `simplify` | `build` thread | Opt-in (`false` in `full.json`). When enabled, runs one cleanup pass before review on diffs of 400 or more changed lines (`SIMPLIFY_MIN_LINES = 400`). |
| `checks-build` | Code step | Runs configured or auto-detected checks in the clean build worktree (HEAD unchanged), failing runs that exit 0 with zero executed tests (`ZERO_RUN`). One fix turn on failure. If remaining failures are solely missing package scripts, asks the owner before dropping them for the run (never auto-dropped). |
| `review` + `fix` | `review` (+ `review2` on round 1) + fresh `build` | Up to `reviewRounds` (default 2; 1 on `low` risk; 2 vendors on round 1 when `risk` is `high` and providers differ, writing namespaced `review-<round>.json` and `review-<round>-b.json`, then single primary reviewer on delta rounds). Deduplicates non-minor findings before handing them to `fix-review-*`. Runs one verify-only pass (`review-verify`) when final-round fixes address blocking defects. Default profile uses `full-access` for Cursor review roles so `pnpm`/test repros run while `guardReadOnlyWorktree` keeps worktrees clean. Flags speculative over-abstraction and `ZERO_RUN` tests. Every fix turn runs in a fresh worktree, adds a regression test when applicable, follows the 3-failed-fixes rethink rule, and fast-forwards `branch` via `merge --ff-only`. Stops early if the fixer makes zero commits (no-edit rework guard) or if fixes trigger the diff-growth guard (`>= 200` lines and `> 1.5x` initial diff). |
| `out-of-scope` | Code step + owner | Deduplicates side findings across rounds (max 6 per run; overflow goes to `follow-ups.json`). Clear fixes run without asking; trade-offs ask fix/save/ignore. Choosing `Ignore` on a stale base check drops it from active checks for the rest of the run. |
| `coderabbit` | Code step + fresh `build` | Runs `cr-review --deep --agent --committed` once against merge base. Skips the agent when 0 findings. Fixes follow impact x probability (skipping `Minor` nits on indie apps unless `<5`-line obvious bugs). |
| `polish` | `polish` (UI only) | Opt-in (`false` in `full.json`); UI visual grading now runs inside `test` by default. When enabled, runs a single visual grading pass, one fix pass, and one re-shoot. |
| `test` + `fix` | `test` (read-only) + fresh `build` | Fresh worktree (up to 2 rounds; round 2 is targeted to fixed failures and regressions). Enforces cold-start smoke test, UI visual grading, `ZERO_RUN`, and the Real Capability & Anti-Greenwash Gate (audio `readyState >= 2`, `duration > 0`, advancing `currentTime`, `ffprobe`, `volumedetect` mean volume > `-45 dB`, HTTP `206`; live API `<$0.05` smoke call; `device_open` for iOS/Android). Captures PNGs or H.264 MP4 (`<=20s`) + `2x3` contact sheet PNG in `test-<N>/`. Stops early if a fixer makes zero commits. |
| `checks-final` | Code step | Re-runs checks if branch moved; binds `verifiedSha`. |

### 4. Ship, learn, and reflect

| Step | Who runs it | Behavior |
|---|---|---|
| `risk` | `risk` | Focused Security & Risk review (non-runtime short-circuit, OWASP 2025 centralized-auth and fail-closed checks, removed-control check, public-repo/Hetzner `127.0.0.1`/Actions/cost checks, hard exclusions for noise). Writes `pr-description.md`. |
| `pr` | fresh `build` worktree | Pushes branch from a fresh build worktree (`ff-pr` fast-forwards any `.gitignore`/cleanup commits and re-runs checks when changed), opens PR using `pr-description.md`, links the run via `subject()`, and reports tracked secret files. On every open PR with no tracked secrets (including when `merge: false`), waits 90s for check registration when `verify` did not run (`pr-register`), waits up to 1 hour for GitHub checks (`pr-checks`), and fixes serious PR CodeRabbit comments once in a fresh worktree (`fix-pr-comments`, running `checks-post-pr`, `pr-settle`, `pr-checks-2`, and `pr-comments-2` only when commits were added). |
| `verify` | `test` role (PR, web UI) | Opt-in (`false` in `full.json`, default recommendation `"Not for this project"`). Runs after `pr` using `coderabbit verify pr start` / `follow` / `results` because local CLI `verify --committed` is disabled upstream. Verify runs consume paid Carrots under **Billing -> Plans & products -> CodeRabbit Agent** (separate from `coderabbit usage`'s review overage meter, and must be admin-enabled with PR testing turned on in repo Verify settings). Onboarding uses OAuth CLI login for `coderabbit verify setup start/configure/publish/status`. |
| `merge` | Code step | Skipped when `merge: false` (after `pr-checks` and `fix-pr-comments` finish). Checks passing PR status, asks once through the unified `merge-anyway` gate if doubts or unresolved PR CodeRabbit comments remain (or runs independent `mergecheck` at night), re-checks `pr-checks-3` after an override, verifies live PR head SHA equals `expectedSha`, and merges atomically via GitHub REST API with `sha`. Tracked secrets wait for the owner. |
| `deploy` | New `build` thread | Web projects only unless `deploy: false`. Asks subdomain and public/login once per project under `pragnyalabs.com` and saves in `settings.json`. |
| `learn` | `memory` | Runs after `pr`, `merge`, and `deploy`. Updates `~/.agents/projects/<name>/` with `Last verified: <date> (<SHA>)` stamps. (`quick.json` runs `memory` on Gemini 4 Neon.) |
| `reflect` | Code gate + `reflect` | Balanced gate (`shouldReflectRun`): runs on `full` when `activeMinutes >= 25`, `agentSteps >= 8`, or `reworkEvents >= 2 && diffLines >= 150` (or forced via payload `"reflect": true`). `buildReflectDigest()` writes a redacted, capped (24k char) dossier deduped against `~/.agents/retro/dismissed.md`. The read-only agent writes `reflect-report.md` and sends 0 to 5 concrete proposals as a `:::question-multi` block to Plannotator Inbox over Tailscale HTTPS (no self-mutation). |
| `cleanup`, `usage`, `metrics` | Code step | Removes read-only and fixer worktrees (plus build worktree when merged), writes `time-and-tokens.md`, appends `metrics.jsonl`, and writes `decided-for-you.md` outcome header. |

## Project configuration

`<project>/.t3/harness.json`:

```json
{
  "harness": "full",
  "models": "default",
  "designIn": "html",
  "deploy": true,
  "lock": true,
  "checks": ["pnpm run typecheck", "pnpm run lint", "pnpm test"]
}
```

`<project>/.t3/services.yaml`:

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

`checks` and `.t3/services.yaml` are read from `baseRef` when `baseRef` resolves locally. Override any prompt per project at `<project>/.t3/harness/prompts/<step>.md`. Global overrides (`pools.json`, `quiet-hours.json`, `fallbacks.json`) live in `~/.t3/harness/`.

## Safety guards

- Base-branch trust boundary (`readFromBase` / `hasInBase`) for `checks` and `services.yaml`, with an explicit run-input `checks` override for greenfield rewrites.
- macOS sleep prevention (`startRunCaffeinate` / `stopRunCaffeinate` / `reconcileRunCaffeinate`): holds `caffeinate -ims -w <serverPid>` for active runs and wraps deterministic checks and local CodeRabbit CLI runs in `caffeinate -is`.
- Stale outbox dropping (`shouldDropOutboxEntry`): removes queued `ask` and `pause` notices once the question or pause resolves, with a 30-second grace window and fail-safe handling when `t3 workflow questions` is unavailable.
- Deterministic check auto-detection across root `package.json` (`typecheck`, `lint`, `test`, or non-watch/non-E2E `test:*`) and root/`backend/` Python `pyproject.toml` (`ruff` and non-duplicate `pytest`), with clean-tree and unchanged-`HEAD` verification.
- Zero-test guard (`detectZeroTestsRun` / `ZERO_RUN`): flags pytest, vitest, jest, mocha, playwright, bun, cargo, go, and `node --test` commands that exit 0 after executing zero tests.
- Diff-growth circuit breaker (`>= 200` lines and `> 1.5x` initial build diff).
- Read-only worktree guard (stashes edits as `harness/readonly-edit-<step>` and reports `HEAD` drift).
- No-edit rework guard (breaks out of review/test loops if a fresh fixer commits nothing).
- Exact-SHA atomic merge via GitHub REST API `sha` parameter.
- Usage-limit routing across `fallbacks.json` (preferring `cursor`/`gpt-6.3-astra` before `codex`/`gpt-6.3-astra`), T3 usage caches, and shared `limits/` store marks, plus `limit-watchdog.ts` every 5 minutes.
- Reflection gate and secret redaction (`shouldReflectRun`, `buildReflectDigest`, `redactSecrets`): caps dossiers at 24k chars, trims results per section so late summaries stay intact, normalizes errors before slicing, redacts credentials, and deduplicates against `~/.agents/retro/dismissed.md`.
- Provider concurrency pools (`DEFAULT_POOLS`: `claudeAgent: 4`, `codex: 3`, `antigravity: 3`, `cursor: 2`, others `3`) and optional repo/named build-to-merge locks.

## Unattended behavior

| Situation | Daytime | Autopilot or away mode | Night hours (22:00-08:00 PT) |
|---|---|---|---|
| Clarify, decisions, mockups, scope, later questions | Waits for owner | Recommended option | Recommended option |
| Plan approval | Waits for owner | Approves (keeps Plannotator notes) | Approves (keeps Plannotator notes) |
| Missing `access-gate` required items | Waits for owner | Waits for owner | Waits for owner |
| First deploy (DNS change) | Waits for owner | Skipped | Recommended address |
| Doubtful merge | Waits for owner | Leaves PR open | Independent `mergecheck` |
| Tracked secrets in git | Waits for owner | Leaves PR open | Leaves PR open |

## Repository layout and installed paths

```text
workflow/harness.ts             main T3 Code workflow (v24)
workflow/limit-watchdog.ts      5-minute quota watchdog, caffeinate reconciler, and outbox delivery (v3)
workflow/lib/guards.mjs         accessManifest, ZERO_RUN, caffeinate, outbox filter, shouldReflectRun, diff-growth, services.yaml, check detection, CodeRabbit parser (+ tests)
workflow/lib/owner-away.mjs     quiet hours, risk-ranked decided-for-you list (+ tests)
workflow/lib/model-limits.mjs   usage readings and stand-in picker (+ tests)
workflow/lib/findings.mjs       finding deduplication and PR comment severity parser (+ tests)
workflow/lib/run-report.mjs     time/tokens per step, redactSecrets, buildReflectDigest (+ tests)
workflow/lib/t3-cli.mjs         async t3 CLI wrappers
harness/harnesses/              full.json, quick.json, bug.json, design-doc.json, setup.json
harness/models/                 default.json, quick.json, neon.json
harness/prompts/                one Markdown prompt per step; common.md is prepended; paper-design.md and paper-build.md load conditionally; reflect.md runs post-deploy
harness/fallbacks.json          stand-in models for usage limits (cursor Astra before codex Astra)
harness/worktree-setup.sh       copies ignored files and installs dependencies in new worktrees
console/server.mjs              zero-dependency Node server (Tailscale Host/Origin + media playback)
console/public/                 index.html, app.css, app.js, shared.mjs
console/test.mjs                shared logic tests
skill/t3-harness/               agent skill
bin/t3-harness-console          Tailscale-aware CLI launcher
install.sh                      installer, backup rotation (5 newest), Tailscale Serve + LaunchAgent
```

Installed runtime paths:

- `~/.t3/workflows/` (`harness.ts`, `limit-watchdog.ts`, `lib/*.mjs`)
- `~/.t3/harness/` (`harnesses/`, `models/`, `prompts/`, `fallbacks.json`, `console-url`, `console-token`, `console-reviews.json`, `worktree-setup.sh`)
- `~/.t3/backups/install-<timestamp>/` (5 newest backups kept)
- `~/.agents/projects/<name>/` (`knowledge.md`, `testing.md`, `preferences.md`, `settings.json`, `ignored.md`, `metrics.jsonl`, `driver/`)
- `<project>/.t3/harness/runs/<runId>/` (git-excluded run artifacts, plans, mockups, `.mp4`/`.png` proofs, `time-and-tokens.md`, `decided-for-you.md`)
