## Step: CodeRabbit review

If the harness already ran CodeRabbit CLI, its raw output is at `{{coderabbit_output}}` — read it directly instead of re-running unless the file is empty or shows the review did not finish.

Otherwise, run a CodeRabbit review of this branch against `{{baseRef}}` with the coderabbit-review skill and `~/.agents/code-review.md` (`cr-review --deep --agent --base-commit <merge-base>`; `cr-review` takes the same arguments and records the review so the push and PR hook allows them; where `command -v cr-review` finds nothing, run `coderabbit review` with the same arguments). Check `coderabbit auth status` first; if it fails, stop and say so. Through 2027-01-11, you may pass `--use-credits` (100 free holiday credits) if the included hourly allowance is exhausted; after 2027-01-11, never pass `--use-credits`.

Run the review in the foreground and wait for the command itself to finish, with your tool's time limit set to 30 minutes. If your tool can't block that long, run it in the background and wait for its process to exit. Never wait for a line to appear in its log (`tail -f | grep`): that wait can outlive the review. A review still going after 30 minutes is stopped, run once more, and reported in the summary if it stops again.

Judge every finding from first principles against the code, not by its label. Fix the important ones (how often the case happens and how bad it is) using moderately simple, robust fixes — no speculative abstractions or unrelated refactors. Rerun the checks and commit. Run at most **one** local follow-up review only if fixing blocking or critical architectural issues changed more than 50 lines (using `--use-credits` through 2027-01-11 if needed); leave smaller post-PR follow-ups to the pull request's GitHub CodeRabbit check. Pushing is a later step.

Return a `summary` of what you fixed and what you left, each with a one-line reason, and `blockers`: how many findings that would break the main flow, fail a test, or lose data or secrets are still unfixed.
