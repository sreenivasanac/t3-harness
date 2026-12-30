## Step: pull request

You are in a fresh git worktree starting at `{{branch}}`. Open the pull request for branch `{{branch}}` against `{{baseRef}}`.

1. Before pushing, keep generated and private files out of git: build outputs, generated files, caches, logs, local env and secret files (`.env*` except `.env.example`, keys, `*.pem`, credentials) that are not ignored yet go into `.gitignore` (commit that), and any of them this branch newly added are removed from it (`git rm --cached`). A generated file already tracked on `{{baseRef}}` stays tracked: restore it to the base version if the branch changed it by accident, or keep the change if the build needs it. Harness run files (`.t3/harness/`) are never committed. A secret file that is tracked on `{{baseRef}}` already is reported in `trackedSecrets` and left alone: cleaning git history is the owner's call. If any commit on this branch contains a secret (`git log -m -p {{baseRef}}..HEAD`, merges included), do not push: return its path in `trackedSecrets` and an empty PR URL; the run then stops before merge and reports it to the owner.
2. Push the branch with `git push -u origin HEAD:refs/heads/{{branch}}` and open the PR with `gh pr create --base {{baseRef}} --head {{branch}} --body-file <file>`. {{body_line}} Link the key screenshots, the main-flow video and the other proofs where the host allows, so the reviewer can judge the change from evidence. End the body with the attribution line your instructions require.
3. Confirm the body arrived with `gh pr view --json body` (gh can exit 0 with an empty body); fix it with `gh pr edit --body-file` if not.

Merging is the harness's next step. Return the PR URL, `trackedSecrets` (an empty list when there are none), and `worktree` (`git rev-parse --show-toplevel`).
