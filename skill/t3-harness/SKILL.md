---
name: t3-harness
description: Start, follow and answer runs of the user's multi-model T3 Code harness workflow (explore, clarifying questions, plan with decision cards and approval, HTML mockups with options to pick, build, cross-vendor review, browser test, CodeRabbit, PR). Use when the user says "run the harness", "use the full/quick harness", "$t3-harness <task>", or asks to change which model or prompt a harness step uses.
---

# T3 harness

The workflow is `~/.t3/workflows/harness.ts` (source and installer: the `t3-harness` repo). Its settings live outside the file, so editing them needs no version bump:

| What | Where |
|---|---|
| Model, effort and permission mode per step (a model profile) | `~/.t3/harness/models/<name>.json` (`default`, `quick`, `neon`; `"inherits"` reuses another, roles merge per role; `"allowSameModelCheck": true` keeps checkers on the same model in fresh read-only worktrees) |
| Model profile, stages on/off, loop limits | `~/.t3/harness/harnesses/<name>.json` (`full`, `quick`; `"models": "<profile>"`; `"inherits"` reuses another) |
| Prompt per step (`{{placeholders}}`; `common.md` goes first) | `~/.t3/harness/prompts/<step>.md` |
| Per project: harness and profile choice, and overrides | `<project>/.t3/harness.json`, e.g. `{ "harness": "quick", "models": "neon", "roles": { "review": { "instanceId": "cursor", "model": "gpt-6.3-astra", "options": [{ "id": "reasoning", "value": "high" }] } } }` |
| Per-project prompt | `<project>/.t3/harness/prompts/<step>.md` |
| Run files (plans, mockups, findings, screenshots, test reports) | `<project>/.t3/harness/runs/<run id>/` (kept out of git through `.git/info/exclude`) |

Model ids and option ids come from the provider instances in T3 (`claudeAgent`: `effort`; `codex`: `reasoningEffort`; `antigravity`: `thought_level`; `cursor`: `reasoning` for GPT models, `reasoning_effort` for others). The cached lists are in `~/.t3/caches/<instance>.json`.

## Start a run

The project must be a T3 project (`t3 project add <path>` if not). Use an absolute path and a fresh key:

```sh
t3 workflow start harness --input '{"project":"/abs/path","task":"<what to build>"}' --key <project>-<short-slug>-<yyyymmdd-hhmm>
```

Without a `harness` in the input or the project's `.t3/harness.json`, the run starts with **triage**: a cheap model picks a preset (`full`, `quick`, `bug` for repro-first bug fixes with review/PR, `design-doc` for a written design with no build, `setup` for tool setup with no PR) and the stages to drop. When `confident !== false`, triage auto-proceeds with the picked preset; only when `confident === false` does it show `triage-pick` ("Run <preset>", another preset, or Stop). `"stages": { "triage": false }` in a harness turns it off.

**From an orchestrator thread** (a thread that starts runs and waits for them), pass `"notifyThread": "<this thread's id>"` in the input. The harness then messages that thread when the run asks the owner something, waits for quota, or ends. Several questions asked together come as one message with their options (put them to the owner all at once; the cards then open one after another). Model swaps are not messaged; they are in the run's result. End your turn and wait for those messages; never arm `schedule` or sleep polling timers while a `notifyThread` run is active. Queued `ask`/`pause` alerts that are already resolved are dropped by `limit-watchdog` before delivery. A question the harness reports is the owner's to answer, unless the owner told you to answer.

Optional input: `"harness": "quick"` (else the project's `.t3/harness.json`, else `full`), `"baseRef": "main"` (else the project's current branch), `"merge": false` (open PR, wait for checks, and fix serious PR CodeRabbit comments before stopping prior to merge and deploy), `"deploy": false` (stop after merge), `"checks": ["..."]` (override base-branch deterministic checks for this run, e.g. greenfield rewrites), `"reflect": true` (forces the end-of-run `reflect` step even on shorter runs), and `"thread": "<thread id>"` to explore inside an existing thread (ids from `t3 thread list --project <path> --json`). From inside a T3 thread, the T3 tools can start and manage runs too (needs Full access).

## Follow and answer

- `t3 workflow list`, `t3 workflow show <run>`; each agent step is an ordinary thread you can open from **Open workflows** in the command palette.
- Clarifying questions (`clarify-N`, after explore), decision cards, mockup option picks (`variant-vV-N`), plan approval, a blocked tester's questions (`test-question-N`), out-of-scope findings (`scope-N`: Save for a new run / Fix now / Ignore), setup problems a reviewer hit (`setup-rR-N`, asked right after that round), and the unified PR merge question (`merge-anyway`, including any serious PR CodeRabbit comments left after one fix round) appear under **Needs you** (web, desktop and phone) or `t3 workflow questions`. Answer in the app, or `t3 workflow signal '{"choice":"Approve"}' --run <run> --wait <name>`; "Revise", "Other" and "Several" (multi-select questions: name the options that apply) need a reason: `'{"choice":"Revise","reason":"..."}'`. `stages.clarify` turns the clarifying step on or off.
- A failed or timed-out agent step pauses the run: open its thread, fix the cause, then `t3 workflow resume <run>`.

- **Night hours (10 PM to 8 AM in California):** questions, plan approval included, take their recommended option instead of waiting, and one left open in the evening does so at 10 PM (or half an hour after it was asked, if that is later). A first deploy goes ahead at its recommended address. A doubtful merge gets a second opinion from a model other than the builder (`review-merge-anyway`, prompt `mergecheck.md`), which leans towards merging; secrets in git always wait for the owner. Change or switch them off in `~/.t3/harness/quiet-hours.json` (`from`, `to`, `timeZone`, `"off": true`).
- **What was decided for the owner:** the run's result (`decidedForYou`), `decided-for-you.md` in the run folder, and the end message to `notifyThread` list each question with the option taken and the options not taken. Show the owner that list in full in your final report, don't summarise it away.

## Key stages and defaults (v23)

- `stages.planCheck`: for medium/high-risk plans (low-risk plans skip it), a second model (`roles.planReview`, else the review role) checks the plan before the owner sees it (blocking/major findings, owner decision coverage, and `Review Focus`).
- `access-gate`: after plan approval and before `build`, checks `accessManifest` keys/CLIs/binaries in one upfront batch (never auto-skipped during night hours; ignores `requiredFor: "deploy"` when `deploy: false` or `merge: false`; deposits go to `~/.locker/keys.txt` or Tailscale webhook `:4319/deposit`).
- macOS sleep prevention: holds `caffeinate -ims -w <serverPid>` while runs execute or wait on agents (cleaned up in `onEnd` and reconciled by `limit-watchdog`), and wraps deterministic checks and local CodeRabbit CLI runs with `caffeinate -is`.
- `build`: receives the resolved `{{checks}}` list from the harness (override with `"checks": [...]` in run input for intentional greenfield rewrites; if remaining failures after build are solely missing package scripts, or the owner picks `Ignore` on one in scope triage, the owner can drop it for that run).
- `review`: dual-vendor reviewers on round 1 only when high risk (writing `review-1.json` and `review-1-b.json`), single primary reviewer on round 2+, deduplicated non-minor findings passed to `fix-review-*`, and one verify-only pass (`review-verify`) when final-round fixes address blocking defects; Cursor review roles run in `full-access` mode (`guardReadOnlyWorktree` keeps worktrees clean), and usage/reflect reports fall back to thread `modelSelection` when Cursor turns omit `turn.model`.
- `stages.simplify` / `stages.polish`: both default to `false` in `full.json` (Karpathy rules sit inline in `build`/`review`; UI visual grading runs inside `test`). Enable them per run/project when wanted (`simplify` runs on diffs >= 400 lines).
- `stages.verify`: defaults to `false` in `full.json` (default recommendation `"Not for this project"`). Runs after `pr` (before `merge`) using `coderabbit verify pr start` / `follow` / `results` because local CLI `verify --committed` is disabled upstream. CodeRabbit Verify consumes paid **Carrots** under **Billing -> Plans & products -> CodeRabbit Agent** (separate from `coderabbit usage`'s review overage meter, and must be admin-enabled plus have PR testing toggled on in repo Verify settings). Onboarding uses OAuth CLI login (`coderabbit verify setup start/configure/publish/status`).
- `risk`: combined Security & Risk review (OWASP 2025, Hetzner/public-repo exposure, cost sanity, hard exclusions for noise).
- `stages.memory`: runs after `pr`, `merge`, and `deploy`, updating `~/.agents/projects/<name>/` (`knowledge.md`, `testing.md`, `preferences.md`); every step reads that folder first. (`quick` model profile uses Gemini 4 Neon for `memory`.)
- `stages.reflect`: enabled in `full.json` with a balanced gate (`activeMinutes >= 25`, `agentSteps >= 8`, or `reworkEvents >= 2 && diffLines >= 150`, or `"reflect": true` in run input). Writes a redacted, capped digest and posts 0 to 5 concrete proposals as `:::question-multi` to Plannotator Inbox over Tailscale HTTPS (read-only; never edits harness files itself).
- `"autopilot": true` in a harness file, or in a run's input, answers every question except `deploy-first` (which only the night answers) with the recommended option and approves the plan unasked. The run's result lists what was auto-answered.
- The PR question shows a risk score; the description the risk step wrote is `pr-description.md` in the run folder. Findings saved for later are in `<project>/.t3/harness/follow-ups.json`.

## Usage limits (5-hour and weekly)

A step's model in the profile is the first choice. When a model hits a usage limit, work moves to a stand-in and comes back after the reset. You don't have to do anything for this:

- **Harness steps.**
  - Before a step starts, the harness skips any account it already knows is out. It knows this from T3's usage readings in `~/.t3/caches/<instance>.json`, or from a limit an earlier step hit (store `limits/<instance>/<bucket>`).
  - When a step hits a limit mid-turn, the harness moves the same thread to the next stand-in with `t3 thread configure`. The worktree and the work so far stay. The step then carries on, and shows up as `<step>~2`.
  - A turn that stalls or is cut short on a model whose account is out (or at 95% or more) counts as a limit hit too: some providers time out instead of reporting their quota.
  - Any other failure gets one more try on a different model before the step gives up.
  - Before a required step's last-resort turn, the harness moves its thread off a model that is out. A run never pauses on a usage limit; if every allowed model is out, the step sleeps until the first reset.
  - The next step picks again, so it returns to the profile's model once that limit has reset.
  - The run's result lists every move under `modelSwaps`.
  - A recorded limit is dropped once a T3 reading at least an hour newer shows every window that limit covers (the account's, or one model family's) under 95% used, so a limit reset early needs no cleanup.
- **Threads you started** (an orchestrator, a long chat).
  - The `limit-watchdog` workflow runs every 5 minutes. It moves a thread stopped on a limit to a stand-in, tells it to continue, and moves it back after the reset once the thread is idle.
  - It also watches harness runs started with `notifyThread`. When one pauses because its step's model is out of quota, it moves that step's thread to a model with quota and resumes the run. It reports any other pause to the notify thread once, drops stale `ask`/`pause` outbox notices once resolved, and reconciles per-run `caffeinate -ims` markers.
  - To leave a thread alone: `t3 workflow store set watchdog/skip/<thread id> true`.
- **Who stands in** is set in `~/.t3/harness/fallbacks.json`, by model:
  - Neon (orchestration and planning) → Fable 5.2 → GPT-6.3 Astra (`cursor` / Grok Build before `codex`).
  - Fable 5.2 or Opus 5.6 on the Claude subscription → Opus 5.5 through Antigravity → GPT-6.3 Astra (`cursor` / Grok Build before `codex`) → Neon.
  - After a model's own stand-ins comes the wide pool in `anyModel` (strongest first, preferring `cursor` / Grok Build Astra before `codex` Astra), so a step waits only when every approved account is out.
  - Checker roles (review, review2, polish, test, risk, plan checks) may also use any model in `checkers`. They never use the model that finished the build (or plan) they check; the other models that helped build it are used only when nothing else has quota. Among stand-ins, one from another vendor than the work it checks goes first.
  - A stand-in keeps the step's effort.
- **Helper code:** `~/.t3/workflows/lib/` (`model-limits`, `t3-cli`, `findings`, `run-report`, `owner-away`, `guards`). `install.sh` stamps the workflows' imports with a hash of the helpers, so a changed helper loads without restarting T3 Code.

## Harness Console

`t3-harness-console` prints a Tailscale HTTPS link (falling back to `http://127.0.0.1:4317` when Tailscale is unavailable) carrying its access token (open it once; a cookie keeps the session). The person uses it to answer questions with real multi-select, compare mockup options side by side, watch `.mp4`/`.m4a`/`.png` QA proofs, start runs (optionally with another model profile), see a harness's steps in order with each step's model and prompt (Workflow), and edit harnesses, model profiles (Models) and prompts. On macOS `install.sh` exposes port `4317` via `tailscale serve` and runs it as a login service; then `t3-harness-console` only prints the link. On a plan approval, **Review with inline comments** opens the plan and mockups in Plannotator over `--tailscale`; approving or sending feedback there answers the question (Approve, or Revise with the notes, which are also saved as `notes-<question>.md` in the run folder). The Console writes the same files listed above, so editing them by hand and using the Console are interchangeable.

## Changing harness.ts itself

Load the `t3-workflows` skill first. Raise `version` when changing the body while runs are unfinished, and keep the old version until they end.
