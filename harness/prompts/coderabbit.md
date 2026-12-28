## Step: CodeRabbit review

You are in a fresh git worktree of `{{branch}}`. If the harness already ran CodeRabbit CLI, its raw output is at `{{coderabbit_output}}` — read it directly instead of re-running unless the file is empty or shows the review did not finish.

Otherwise, run a CodeRabbit review of this branch against `{{baseRef}}` with the coderabbit-review skill and `~/.agents/code-review.md` (`cr-review --deep --agent --base-commit <merge-base>`; for a brand-new repo with 0 remote commits, use `--uncommitted --include-untracked` before committing). Check `coderabbit auth status` first; if it fails, stop and say so. Through 2027-01-11, you may pass `--use-credits` (100 free holiday credits) if the included hourly allowance is exhausted; after 2027-01-11, never pass `--use-credits`.

Run the review in the foreground with a 30-minute timeout (or wait for the background process to exit). Never wait with `tail -f | grep`.

Judge every finding from first principles against the code, not by its label:
- Fix `Critical`/`Major` findings that affect real user flows, data integrity, security/privacy, or builds/deploys, using moderately simple, robust fixes.
- On small/indie apps (<100 users), **skip `Minor` findings by default** unless they are a `<5`-line obvious bug on the main path. Never add `>15` lines, new state machinery, locks, or epoch counters solely for a `Minor` nit (skip micro-races, self-recovering double-clicks, concurrent single-user logins, theme-toggle cursor preservation, exotic RFC/IPv6 URL edge cases).
- Push back in your summary when a finding is wrong or not worth the complexity.

Rerun the checks and commit any fixes on HEAD in this worktree. Run at most **one** local follow-up review only if fixing blocking or critical architectural issues changed more than 50 lines; leave smaller post-PR follow-ups to GitHub's PR CodeRabbit check. Do not push here.

Return `summary` (what you fixed and what you left, each with a one-line reason), `blockers` (count of real unfixed issues that break the main flow, fail a test, or lose data/secrets), and `worktree` (`git rev-parse --show-toplevel`).
