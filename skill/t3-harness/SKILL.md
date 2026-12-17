---
name: t3-harness
description: Start, follow and answer runs of the user's multi-model T3 Code harness workflow (explore, clarifying questions, plan with decision cards and approval, HTML mockups with options to pick, build, cross-vendor review, browser test, CodeRabbit, PR). Use when the user says "run the harness", "use the full/quick harness", "$t3-harness <task>", or asks to change which model or prompt a harness step uses.
---

# T3 harness

The workflow is `~/.t3/workflows/harness.ts` (source and installer: the `t3-harness` repo). Its settings live outside the file, so editing them needs no version bump:

| What | Where |
|---|---|
| Model, effort and permission mode per step (a model profile) | `~/.t3/harness/models/<name>.json` (`default`, `quick`, `v5`; `"inherits"` reuses another, roles merge per role) |
| Model profile, stages on/off, loop limits | `~/.t3/harness/harnesses/<name>.json` (`full`, `quick`; `"models": "<profile>"`; `"inherits"` reuses another) |
| Prompt per step (`{{placeholders}}`; `common.md` goes first) | `~/.t3/harness/prompts/<step>.md` |
| Per project: harness and profile choice, and overrides | `<project>/.t3/harness.json`, e.g. `{ "harness": "quick", "models": "v5", "roles": { "review": { "instanceId": "codex", "model": "gpt-6.2-sol", "options": [{ "id": "reasoningEffort", "value": "high" }] } } }` |
| Per-project prompt | `<project>/.t3/harness/prompts/<step>.md` |
| Run files (plans, mockups, findings, screenshots, test reports) | `<project>/.t3/harness/runs/<run id>/` (kept out of git through `.git/info/exclude`) |

Model ids and option ids come from the provider instances in T3 (`claudeAgent`: `effort`; `codex`: `reasoningEffort`; `antigravity`: `thought_level`; `grok`). The cached lists are in `~/.t3/caches/<instance>.json`.

## Start a run

The project must be a T3 project (`t3 project add <path>` if not). Use an absolute path and a fresh key:

```sh
t3 workflow start harness --input '{"project":"/abs/path","task":"<what to build>"}' --key <project>-<short-slug>-<yyyymmdd-hhmm>
```

Without a `harness` in the input or the project's `.t3/harness.json`, the run starts with **triage**: a cheap model picks a preset (`full`, `quick`, `design-doc` for a written design with no build, `setup` for tool setup with no PR) and the stages to drop, and shows one card, `triage-pick` ("Run <preset>", another preset, or Stop). `"stages": { "triage": false }` in a harness turns it off.

Optional input: `"harness": "quick"` (else the project's `.t3/harness.json`, else `full`), `"baseRef": "main"` (else the project's current branch) and `"thread": "<thread id>"` to explore inside an existing thread (ids from `t3 thread list --project <path> --json`). From inside a T3 thread, the T3 tools can start and manage runs too (needs Full access).

## Follow and answer

- `t3 workflow list`, `t3 workflow show <run>`; each agent step is an ordinary thread you can open from **Open workflows** in the command palette.
- Clarifying questions (`clarify-N`, after explore), decision cards, mockup option picks (`variant-vV-N`), plan approval, a blocked tester's questions (`test-question-N`), out-of-scope findings (`scope-N`: Save for a new run / Fix now / Ignore) and the PR question appear under **Needs you** (web, desktop and phone) or `t3 workflow questions`. Answer in the app, or `t3 workflow signal '{"choice":"Approve"}' --run <run> --wait <name>`; "Revise", "Other" and "Several" (multi-select questions: name the options that apply) need a reason: `'{"choice":"Revise","reason":"..."}'`. `stages.clarify` turns the clarifying step on or off.
- A failed or timed-out agent step pauses the run: open its thread, fix the cause, then `t3 workflow resume <run>`.

## Stages added in version 5

- `stages.planCheck`: a second model (`roles.planReview`, else the review role) checks each plan version before the owner sees it.
- `stages.memory`: a last step updates `<project>/.t3/harness/memory/` (`knowledge.md`, `testing.md`, `preferences.md`); every step reads that folder first.
- `"autopilot": true` in a harness file, or in a run's input, answers every question except `open-pr` with the recommended option and approves the plan unasked. The run's result lists what was auto-answered.
- The PR question shows a risk score; the description the risk step wrote is `pr-description.md` in the run folder. Findings saved for later are in `<project>/.t3/harness/follow-ups.json`.

## Harness Console

`t3-harness-console` starts a local page at `http://127.0.0.1:4317` and prints a link carrying its access token (open it once; a cookie keeps the session). The person uses it to answer questions with real multi-select, compare mockup options side by side, start runs (optionally with another model profile), see a harness's steps in order with each step's model and prompt (Workflow), and edit harnesses, model profiles (Models) and prompts. On macOS `install.sh` runs it as a login service; then `t3-harness-console` only prints the link. On a plan approval, **Review with inline comments** opens the plan and mockups in Plannotator; approving or sending feedback there answers the question (Approve, or Revise with the notes, which are also saved as `notes-<question>.md` in the run folder). The Console writes the same files listed above, so editing them by hand and using the Console are interchangeable.

## Changing harness.ts itself

Load the `t3-workflows` skill first. Raise `version` when changing the body while runs are unfinished, and keep the old version until they end.
