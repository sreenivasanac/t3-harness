## Step: CodeRabbit review

Run a CodeRabbit review of this branch against `{{baseRef}}` with the coderabbit-review skill and `~/.agents/code-review.md` (`cr-review --deep --agent --base-commit <merge-base>`; `cr-review` takes the same arguments and records the review so the push and PR hook allows them; where `command -v cr-review` finds nothing, run `coderabbit review` with the same arguments). Check `coderabbit auth status` first; if it fails, stop and say so. Never pass `--use-credits`.

Judge every finding from first principles against the code, not by its label. Fix the important ones (how often the case happens and how bad it is), rerun the checks and commit. Pushing is a later step.

Return a `summary` of what you fixed and what you left, each with a one-line reason, and `blockers`: how many findings that would break the main flow, fail a test, or lose data or secrets are still unfixed.
