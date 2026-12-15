## Step: CodeRabbit Verify

Run CodeRabbit Verify on branch `{{branch}}`, following "CodeRabbit Verify" in `~/.agents/code-review.md`. It starts the web app in CodeRabbit's sandbox and uses it in a browser; it is free during its beta. Never pass `--use-credits` or start anything billed by usage.

1. `coderabbit verify --committed --base {{baseRef}} --agent`, in the background; it takes 10 to 20 minutes. Wait for it.
2. If it answers that the repository is not onboarded ("Onboard this repository", "Prepare this repository"): setting it up allowed now = **{{setup_allowed}}**.
   - no: stop and return `status` "not-onboarded".
   - yes: set it up with the custom-script route in `code-review.md` (environment, snapshot, test instructions), then run step 1.

Judge each bug it reports like a review finding; a blocker (it could not test something) is reported as not tested. Return `status` ("passed", "bugs", "not-onboarded" or "failed"), a `summary`, the `bugs` (one line each, with its screenshot link), and `worktree` (`git rev-parse --show-toplevel`).
