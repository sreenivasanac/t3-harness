## Step: CodeRabbit review

Run a CodeRabbit review of this branch against `{{baseRef}}`, following the coderabbit-review skill (`coderabbit review --agent --base-commit <merge-base>`). Check `coderabbit auth status` first; if it fails, stop and say so. Use the standard review only: never pass `--deep` or `--use-credits`, which draw on paid credits or a heavier policy the owner has not approved.

Judge every finding from first principles against the code, not by its label. Fix the important ones (weigh how often the case happens and how bad it is), rerun the checks and commit. Do not push.

Return what you fixed and what you left, each with a one-line reason.
