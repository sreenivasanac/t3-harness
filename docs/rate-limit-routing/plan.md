# Rate-limit routing for the harness (v2, as built)

v2 (2026-12-20): the single strength ranking in v1 is replaced by the owner's per-model stand-ins in `harness/fallbacks.json`:

- **Neon** (orchestration and planning) → Fable 5.2 → GPT-6.3 Astra.
- **Fable 5.2 or Opus 5.5** on the Claude subscription → Opus through Antigravity → GPT-6.3 Astra → Neon.
- **Review and test** use any model except the one that built the code.

The v1 text below is kept for the record. Where it disagrees with this note, this note wins:

- **On a hit, the same thread moves** to the stand-in (`t3 thread configure`) rather than starting a new one.
- **When every allowed model is out,** the step sleeps until the reset.

Goal: when a model hits its 5-hour or weekly limit, the work keeps going on the strongest model that still has quota, and goes back to the preferred model after the reset. This covers every harness step and any thread you started yourself, including an orchestrator.

## Your answers

- **Choosing a stand-in:** the strongest model with quota left, from any vendor. The model a profile names for a step stays the first choice.
- **Extra account:** Antigravity's Claude (Opus 5.5 and Sonnet 5.5 on Antigravity's own quota). Cursor, Grok and the second ChatGPT account stay out.
- **When to switch:** only after a hit. A step still starts on its preferred model unless that account is already known to be out (it reported a limit, or T3 shows 100% with the reset still ahead).
- **Threads you started:** switch them to a stand-in, then switch back after the reset once the thread is idle.

## What happened in the Workona thread (why this is needed)

- **The "Run schedule" items:** the orchestrator runs on Gemini in Antigravity, and Antigravity can't wait for a workflow to end. So it set a 15-minute timer 85 times since 18 Dec, and each wake-up spent the same Antigravity quota that ran out at 02:08 on 20 Dec.
- **The skipped risk step:** Phase 2's risk step was skipped because Codex was at 100% of its 5-hour window, so PR #2 went out with no risk score.
- **The repeated review:** `review-3-b` took 3 attempts across Codex resets.
- **No way to tell a limit from a crash:** the harness records "the agent's turn was cut short", the same as for a crash.
- **Account pools ignore usage:** they limit how many agents run at once per account and never look at quota.
- **Fix rounds stick to one provider:** they continue the build thread, so they can't move to another model.

## Data the harness reads (no new service)

- **Usage per account:** `~/.t3/caches/<account>.json` → `usageLimits.windows[]`, with `usedPercent`, `resetsAt` and `checkedAt`.
  - Claude (`claudeAgent`): `five_hour`, `seven_day`, and `seven_day_fable`, which applies only to Fable.
  - Antigravity: `gemini-5h` and `gemini-weekly` for Gemini models; `3p-5h` and `3p-weekly` for its Claude models.
  - Codex: `primary` (5 hours) and `secondary` (weekly).
- **Limit hits:** `t3 thread show <thread> --json` → `error`. This holds the provider's message, for example "You've hit your usage limit … try again at 5:35 AM". The harness takes the reset time from the cache, or failing that from the message, or failing that assumes 1 hour.
- **Known-out accounts:** the workflow store keeps `limits/<account>/<window>` = `{ resetAt, seenAt }`, so every run shares what one run learned.

## Model list (new file `~/.t3/harness/models/ranking.json`, editable in the Console)

Strongest first. Each model lists the accounts that serve it and the effort scale each account uses. **The order is my draft; please correct it.**

| Rank | Model | Served by |
|---|---|---|
| 1 | claude-fable-5-2 | claudeAgent (also uses the Fable weekly window) |
| 2 | claude-opus-5-5 | claudeAgent, then antigravity (3p) |
| 3 | gpt-6.3-astra | codex |
| 4 | gemini-4-neon | antigravity |
| 5 | gpt-6.2-sol | codex |
| 6 | claude-sonnet-5-5 | claudeAgent, then antigravity (3p) |
| 7 | gemini-4-carbon | antigravity |

- **Cheap steps:** triage keeps its own short list (Haiku 5.5 → Gemini 4 Carbon → gpt-6.2-sol), so it never moves up to a frontier model.
- **Effort level:** the step's effort carries over. Claude's `effort`, Codex's `reasoningEffort` and Antigravity's `thought_level` all take low, medium or high.

## Harness changes (`harness.ts` v11; runs already going stay on v10)

1. **`pick-<step>` before every agent step:** a journaled step reads the caches and the store, then returns the step's own model if its account isn't known out. Otherwise it returns the highest-ranked model whose account has quota and that keeps the **vendor rule**: review, planReview, risk and review2 never share a vendor (Anthropic, OpenAI or Google) with whoever built. Opus through Antigravity still counts as Anthropic.
2. **On failure:** `must` and `maybe` use `agent.try`. When the thread's error is a usage limit, the harness records the account as out, picks again and reruns the step under a new name (`build~2`). It does this at most 3 times, then falls back to today's behaviour: pause the run, or mark the step "not run" for optional steps. An optional step such as risk is no longer skipped just because its first model was out.
3. **Fix rounds that continue a thread:** when that thread's account is out, the fix runs in a new thread on the stand-in. Its brief names the run folder (plan, findings, diff) and the previous thread's last message.
4. **Back to the preferred model:** every step picks again, so the next step returns to the preferred model once its reset has passed.
5. **Report:** the run result gains `modelSwaps: ["build: Opus 5.5 → Opus via Antigravity (Claude 5-hour limit, resets 14:00)"]`, and the Console shows the swap on the step.
6. **Telling the orchestrator:** a new optional `notifyThread` in the run input. The harness sends a message to that thread with `t3 thread send` when the run ends, when it asks you something, and when it swaps a model. An orchestrator then waits for these messages and needs no timers.

## Limit watchdog (new workflow `limit-watchdog.ts`, every 5 minutes)

- **Finding stopped threads:** it lists threads whose latest turn ended with a usage-limit error. It reads T3's database read-only, which the harness already does for its cost report.
- **Switching to a stand-in:** for a thread you started, it runs `t3 thread configure --provider … --model …` to the stand-in, with T3 handing the context across as it did on 20 Dec. It then sends "You were moved to <model> because <model> hit its limit; continue where you stopped."
- **Bookkeeping:** it records `watchdog/swapped/<thread>` = `{ original, resetAt }`.
- **Switching back:** after the reset, once the thread is idle, it configures the thread back to the original model. It stays on the stand-in when the original account is still out.
- **What it leaves alone:** harness step threads (the harness handles those) and threads the user marked `pinned-model` (the store key `watchdog/skip/<thread>`).
- **Paused runs:** a harness run paused on a limit gets an Inbox note, and `t3 workflow resume` runs after the reset.

## Instruction updates

- **`~/.agents/AGENTS.md`:** add one line to "Tools and routing". It says the models in a harness profile are guidance; on a 5-hour or weekly limit the harness and the watchdog move work to the strongest model with quota and move it back after the reset; an orchestrator watching a harness run passes `notifyThread` and waits for the harness's messages rather than polling.
- **The `t3-harness` skill:** the same rule, the ranking file, `notifyThread`, and how to mark a thread `pinned-model`.
- **Repo files:** the `t3-harness` README and `harness-map.html` get the new step and the watchdog.

## Tests

- **Unit tests** for the picker: a cache with Claude at 100% gives Opus via Antigravity; Codex at 100% gives Gemini for a test step; the vendor rule holds for review. They also cover a cache older than 30 minutes (ignored, and only hits count) and a reset time taken from the message.
- **A live check:** a harness run on a scratch project, with `limits/claudeAgent/five_hour` set by hand in the store, shows build starting on the stand-in. Clearing the key brings the next step back.
- **The watchdog:** run against a scratch thread whose model is set to an account I mark as out.
- **Not testable on demand:** a real limit hit, which I can only watch for on the next one.

## Cost

- **Running cost:** nothing new is paid. The picker reads local files. The watchdog runs every 5 minutes as a workflow step without an agent, so it uses no model.
- **Switching cost:** each switch costs one handoff summary in the new thread.
