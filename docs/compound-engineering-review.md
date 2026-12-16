# Compound Engineering vs our harness: what to take

Source: Every's Compound Engineering plugin v3.41.0, read at commit `6ac8fc3`. I read the three pages you sent, and I read the actual SKILL.md files and their reference files for the core skills. This compares it with t3-harness v7 (`workflow/harness.ts`, `harness/prompts/*.md`) and our skills and instructions under `~/.agents`.

## The short answer

Don't install the plugin. It has 39 skills, and most of them repeat what we already have: the harness, impeccable, coderabbit, `/ship`, `/steward`, avoid-slop, `correct`, `reflect`, `diagnosing-bugs`. Its multi-model build (ce-work through acpx) does what T3 already does natively. Its routing would also fight ours: Plannotator, CodeRabbit-only review, T3 workflows.

Its ideas are good, though. About six of them fit our prompts as a few lines each. One fact from our own data matters more than any of them:

> **The harness has finished 4 real runs (all demos). 14 more were cancelled probes.** Almost all of our real work happens in interactive Claude Code and T3 threads. The harness's `learn` step only compounds what harness runs teach, so right now it compounds almost nothing.

Compound Engineering's main claim is that every unit of work leaves the next one easier. That only holds where the work actually happens. For us, that is interactive sessions.

## Their loop, step by step, against ours

| CE step | What it really does | Ours | Verdict |
|---|---|---|---|
| ce-brainstorm | One question per turn. Asks only decisions that the code and environment can't settle. A "settlement test" for whether a decision is really made. Writes a requirements doc with stable R-IDs. | `clarify` (≤8 cards, assumptions listed) plus plan section 1 (stable R-numbers with proofs) | **Ours is equal or better.** We batch the questions as cards on your phone, which suits how you answer. Nothing to take. |
| ce-plan | Durable plan with U-IDs (implementation units), KTDs, a "confidence check" that scores weak sections and sends up to 8 research agents to deepen them, then a mandatory doc review | `plan` plus `plancheck` by **another vendor's model**, with a revise loop | **Ours is stronger.** A check by a different model beats a same-model self-score. Take only two lines: "zero findings is valid", and settled decisions (#3 below). |
| ce-work | Evidence before changing behaviour (a failing test first); commits each unit; simplifies every ~30 lines; a hard receipt gate: "a mental self-review never qualifies" | `build` (TDD, break-it-once check, small commits) then `simplify` | **Equal.** Our "make each new check fail once" is the same idea. |
| ce-code-review | Personas picked from the diff; confidence anchors 0/25/50/75/100; **at 75 and above the reviewer must quote the exact triggering line**; findings below 75 are dropped unless P0; agreement raises confidence only when it comes from **a different model** | `review` (other vendor, repro required for blocking/major, two vendors on high risk) plus CodeRabbit | **Take the quote-the-line gate** (#2). Our repro rule is already stronger than their confidence score for blocking findings. |
| ce-simplify-code | Proof tests can't be touched; "never simplify away a safety check"; "net lines removed is not the success metric" | `simplify` already says this | Nothing to take. |
| ce-compound | **Counterfactual bar:** write only what a future agent would get wrong without the note. **Form ladder:** one way to do it > a check (test or lint rule, validated by making it fail on the defect in a throwaway copy) > a coding standard > a written note. A lesson that comes back means the note failed: escalate it to a check. | `learn` (memory files ≤150 lines; "a mistake that came back becomes a suggested check" that the *next* run builds) plus the `correct` skill (the same ladder, run by hand) | **Take this, it's the biggest win** (#1). Our learn step only *suggests* checks and waits for a future run, which in practice never comes. |
| ce-compound refresh | Every note checked against the default branch; Keep / Update / Consolidate / Replace / Delete; a rule now covered by a check gets deleted | `learn` says "delete a line whose file no longer exists" | Small take, folded into #1. |
| ce-debug | Causal chain with file:line and no gaps; escalate after 3 failed fixes; proposes the cheap signal (a log field, a metric) that would have shown the cause | `diagnosing-bugs` skill; `fix.md` "name the wrong assumption" | **Option** (#6): a bug route in the harness. |
| ce-retro (instruction audit) | Numbers every rule in AGENTS.md, dates it, mines about a month of sessions for whether each rule mattered, was enforced by a check, is now wrong, or showed no sign of mattering. Never removes rules that guard against harm. | `reflect` covers one session; nothing audits the rules themselves | **Take it as a one-off task** (#5). `~/.agents` holds about 800 lines that load in every session. |
| lfg / afg | Autonomous pipeline; afg runs on a schedule with token budgets per repo, trust levels per motion, and leases | Harness autopilot; the PR question still waits for you | **Skip afg.** We pay per seat, at low volume. lfg's routing (bug → debug, unsettled → brainstorm) is the useful part, covered by #6. |
| Compound Packs | Rule folders shared across repos, matched by `applies_when` | `~/.agents/*.md` plus `~/.agents/projects/` | **Skip.** One owner. `~/.agents` already is our pack. |
| Learnings store | `docs/solutions/<category>/<slug>.md` with YAML frontmatter, retrieved by grepping frontmatter fields (no embeddings) | One `knowledge.md` per project, ≤150 lines, read in full | **Keep ours.** At our size, reading 150 lines costs less than a retrieval system and misses nothing. Revisit when a project's memory outgrows 150 lines. |
| strategy / product-pulse / sweep / bakeoff / pov / retune / promote | Product-org and corpus-tuning tools | — | Skip for now. product-pulse (usage, errors, follow-ups) might suit live apps like Review Sieve and CallEnvoy later, once they have users. |

## Proposed changes, smallest first

1. **`learn.md`: build the check now, and validate it.** Replace "Suggested checks … the next run builds them" with this rule: when this run fixed a mistake an agent could make again, prefer this order — a test or lint rule in the branch (proved by making it fail on the defect, then restoring) > one line in the project's conventions > a memory note. Add the bar: "write only what the next agent would get wrong without it." Deferred suggested checks stay only for what needs product changes. *(This edits `learn.md`. The learn step runs after the PR, so the check would land in a follow-up commit or PR. Alternative: move check-building into `fix.md`, which runs before the PR. **I recommend `fix.md`:** a reviewer finding that got fixed is exactly the moment the defect's shape is known.)*
2. **`review.md`: quote the line.** Every blocking or major finding must quote the exact triggering line with file:line; one that can't is downgraded to minor. Same for `plancheck.md` (quote the plan line). This cuts the hand-wavy findings that waste fix rounds.
3. **Settled decisions in `review.md`, `simplify.md`, `plancheck.md`:** "A finding that only prefers an alternative to a decision the owner made (the plan's section 14) is dropped." Today nothing stops a reviewer from reopening your answers.
4. **`plancheck.md`: "Zero findings is a valid result."** One line. It stops a second model from inventing minors to look useful.
5. **One-off: audit `~/.agents/AGENTS.md` and the topic files** the way ce-retro does. For each rule: did it matter, is a check enforcing it, is it wrong today, or has it shown no sign of mattering over the last month of sessions. The output is a list of rules to cut or fix, for you to pick from, following your rule about removing things. It edits no code, so it's a good separate session.
6. **Option: a `bug` harness.** reproduce → root cause with a causal chain → fix with a regression test → review → PR, skipping clarify, plan and mockups. Today a bug task goes through the whole feature pipeline.
7. **Compounding outside the harness (the real gap).** Add one line to AGENTS.md: "When the owner corrects the same kind of mistake a second time, run the `correct` skill before you continue." `correct` already holds CE's ladder; nothing triggers it today.

## Not adopted, and why

- Installing the plugin: duplicate skills; 39 skill descriptions loaded into context in every session; its routing conflicts with ours.
- U-IDs and implementation units in plans: our plan is deliberately decisions, not a task list, and the builder orders the work. Add them if builds start losing track of large plans.
- The confidence-scoring deepening pass: a check by another vendor covers it, and at lower cost.
- afg budgets, leases and trust levels: built for an org running many unattended PRs, not for us.

## What I didn't verify

- I didn't install the plugin or run any of its skills. Everything here comes from reading the skill files.
- The claim that the harness gets few real runs comes from `t3 workflow list` on this Mac. Runs on other machines, or history the list has dropped, aren't counted.
