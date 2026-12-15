## Step: pull request

Open the pull request for branch `{{branch}}` against `{{baseRef}}`.

1. Before pushing, keep generated and private files out of git: build outputs, generated files, caches, logs, local env and secret files (`.env*` except `.env.example`, keys, `*.pem`, credentials) that are not ignored yet go into `.gitignore` (commit that), and any of them staged or committed on this branch are removed from it (`git rm --cached`). Harness run files (`.t3/harness/`) are never committed. A secret file that is tracked on `{{baseRef}}` already is reported in `trackedSecrets` and left alone: cleaning git history is the owner's call.
2. Push the branch and open the PR with `gh pr create --body-file <file>`. {{body_line}} Link the key screenshots and proofs where the host allows. End the body with the attribution line your instructions require.
3. Confirm the body arrived with `gh pr view --json body` (gh can exit 0 with an empty body); fix it with `gh pr edit --body-file` if not.

Merging is the harness's next step. Return the PR URL and `trackedSecrets` (an empty list when there are none).
