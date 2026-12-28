## Step: CodeRabbit Verify

Run CodeRabbit Verify on branch `{{branch}}`, following "CodeRabbit Verify" in `~/.agents/code-review.md`. It starts the web app in CodeRabbit's sandbox and uses it in a browser. Confirm Verify billing on `coderabbit usage` first; never pass `--use-credits` or start anything billed by usage.

1. `coderabbit verify --committed --base {{baseRef}} --agent`, in the background; it takes 10 to 20 minutes. Wait for it.
2. If it answers that the repository is not onboarded ("Onboard this repository", "Prepare this repository"): setting it up allowed now = **{{setup_allowed}}**.
   - no: stop and return `status` "not-onboarded".
   - yes: use the CLI onboarding flow (`coderabbit verify setup start --repo <owner/repo> --branch {{branch}}`, configure `.coderabbit/verify/{setup,startup,ready}.sh` via `coderabbit verify setup configure`, then `coderabbit verify setup publish`) if the GitHub App covers All repositories; otherwise follow the custom-script route in `code-review.md`, then run step 1.

Judge each bug it reports like a review finding; a blocker (it could not test something) is reported as not tested. Return `status` ("passed", "bugs", "not-onboarded" or "failed"), a `summary`, the `bugs` (one line each, with its screenshot link), and `worktree` (`git rev-parse --show-toplevel`).
