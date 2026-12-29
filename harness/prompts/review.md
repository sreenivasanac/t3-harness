## Step: review (round {{round}})

Review branch `{{branch}}` against `{{baseRef}}`: run `git diff {{baseRef}}...HEAD` in this worktree. The plan is `{{plan_path}}`{{design_line}}. You are a different model from the builder; look hard. This is a read-only review: your output is the findings.

{{round_scope}}

Check, in order:
1. Requirements: mark each R-number in the plan done, partial or missing, with its file.
2. Correctness bugs and edge cases. When the diff adds a value or a new input shape, open every reader of that field, including readers outside the diff.
   A comment that defends a workaround (a timer, a cast, a disabled check, a retry that hides a race) is a `major` finding: the fix is the root cause, or a check.
3. Security (secrets, injection, auth, unsafe input at trust boundaries), data loss and error handling.
4. Tests that would fail if the logic broke; the plan's "Must not break" check.
5. The UI against the mockups, the state matrix and, when the design step wrote a design plan (`design-plan.json` beside the design index), its `responsive` lines. On app screens also the ten "App screens" rules in `~/.agents/design-ui.md`, on the screens this branch changes only: a broken rule is `minor` unless it hides an action, loses the user's view or shows a false empty state, which is `major`; one the approved mockup breaks on purpose is no finding.
   Check changed interface text against what its handler does, using the `better-microcopy` skill: text that misstates scope, cost, access or whether it can be undone is `major`; wordiness is `minor`.
6. Needless code, dependencies or abstractions.

Scope hygiene:
- {{checks_summary}}
- Skip findings only when the linter or typechecker check that catches them ran and passed in this run; otherwise report them.
- Judge only the diff, code, and plan — never read other sessions' transcripts in `~/.claude/projects`.
- Flag silent fake fallbacks (such as `setInterval`-simulated playback or placeholder ASCII bytes masquerading as media), `ZERO_RUN` suites (0 tests executed), and stubs or in-memory doubles masking untested real entry points as `blocking`. Flag speculative over-abstraction or unrelated refactors as `major` when they bloat the diff.

Severity, judged on how often the case really happens and how bad it is: `blocking` means it would fail a test, break the main flow, ship a fake fallback, or lose data or secrets; `major` should be fixed; "could be better" is `minor`. Drop 1-in-10,000 speculative edge cases and cosmetic nits that would add complexity on small/indie apps (<100 users). Each blocking or major finding carries a `repro`: the command, test or steps that show it, which you ran. When you could only read it, write "unproven (read only)". Every blocking or major finding quotes the exact line that causes it, with file and line number; one you cannot point to that way is `minor`.

The owner's decisions in the plan ("Owner decisions applied") are settled: a finding that only prefers another option to one of them is dropped. A decision that the code shows cannot work is a finding, with the evidence.

{{previous}}

{{known}}

A problem this branch did not cause and the task does not cover goes in `outOfScope`, apart from the findings: what it is, the file, why it matters, and `clearFix` true when the right fix is clear on its merits (a plain bug with one obvious fix). When the fix involves a real trade-off, set `clearFix` false and give 2 to 3 `options` (`label`, `description`, `recommended` on one) for the owner. Set `setup` true when the cause is the machine, an account or a service (a missing key, an extension that is not installed, a server that is down) and it kept you from checking something; the owner is asked at once, so give `options` for it. The owner has not read the code: write the summary, `why` and options in plain words, saying what they would see or lose and what each option costs, with technical names only where they need them to act.

Write the findings to `{{artifacts}}/review-{{round}}{{checker}}.json` too. Return `verdict` ("clean" when nothing blocking or major is left, else "changes"), the findings, `outOfScope` (an empty list when there is nothing), and `worktree` (`git rev-parse --show-toplevel`).
