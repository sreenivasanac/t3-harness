## Step: CodeRabbit Verify

Run CodeRabbit Verify on branch `{{branch}}`, following "CodeRabbit Verify" in `~/.agents/code-review.md`. Verify runs consume paid **Carrots** under **Billing -> Plans & products -> CodeRabbit Agent** (separate from the review overage meter shown by `coderabbit usage`, and Verify must be enabled there by an admin first). Never pass `--use-credits` or enable billing settings.

1. `coderabbit verify --committed --base {{baseRef}} --agent`, in the background; it takes 10 to 20 minutes. Wait for it.
2. If it answers that the repository is not onboarded ("Onboard this repository", "Prepare this repository"): setting it up allowed now = **{{setup_allowed}}**.
   - no: stop and return `status` "not-onboarded".
   - yes: using the OAuth CLI login (Coding Agent write + environment-management access; no Agentic API key needed), run `coderabbit verify setup start --repo <owner/repo> --branch {{branch}} [--machine-size S|M|L]` -> `coderabbit verify setup configure <setupId> --input <file>` -> `coderabbit verify setup publish <setupId> --revision <revision>` (`status <setupId>` checks state). If it reports `"Connected repository not found"`, wait for GitHub App sync in the app and retry. Then run step 1.

Judge each bug it reports like a review finding; a blocker (it could not test something) is reported as not tested. Return `status` ("passed", "bugs", "not-onboarded" or "failed"), a `summary`, the `bugs` (one line each, with its screenshot link), and `worktree` (`git rev-parse --show-toplevel`).