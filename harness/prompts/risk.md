## Step: Security & risk review (PR description)

Branch `{{branch}}` is finished. You are a different model from the builder. Write the pull request description, perform a focused security review, and judge the risk of merging it. This is a read-only step.

Read `git diff {{baseRef}}...HEAD` in this worktree, the plan `{{plan_path}}`, the test, polish and review reports named below (open them yourself), and these results of the run:

{{results}}

Security & cost review rules:
1. **Short-circuit non-runtime diffs:** if the diff touches only ordinary docs, copy, formatting, or test files, still scan the diff for exposed secrets/credentials before writing `Security: N/A (non-runtime diff)` and skipping deep security scanning. Do not short-circuit diffs that touch agent instructions or prompts.
2. **Entry points & centralized controls:** map external/authenticated inputs (HTTP routes, webhooks, uploads, mobile deep links, LLM outputs, GitHub Actions). Check centralized middleware, reverse proxy, or Cloudflare Access guards *before* flagging missing per-route auth.
3. **High-signal checks (indie web/mobile/API, public GitHub repos, Hetzner VPS/Cloudflare):**
   - **Auth, IDOR & state lifecycle:** ownership/tenant checks on reads/writes/deletes; expired/revoked sessions, tokens, or OAuth `state`; **fail-closed** `catch`/fallback paths (no empty-secret or dev-bypass fallbacks in prod).
   - **Source-to-sink injection:** attacker-controlled input reaching SQL, shell/exec, HTML/XSS, host/protocol-controlling SSRF, path traversal, open redirects, or LLM tool execution.
   - **Public-repo & infra exposure:** hardcoded secrets/keys/PII in code, fixtures, or PR body; services bound to `0.0.0.0` instead of `127.0.0.1`; wildcard CORS with credentials; trusting spoofable forwarded headers; unsafe `.github/workflows` triggers (`pull_request_target`, untrusted interpolation); new dependencies/install scripts.
   - **Regressions & destructive ops:** deleted validation/auth/security guards in the diff; webhook signature checks; migration idempotency and rollback safety.
   - **Cost & billing sanity:** runaway loops, frequent polling/heartbeats, or unbudgeted API/LLM calls.
4. **Hard exclusions (do NOT report, except exposed secrets/credentials which are always reported in any file):** theoretical DoS/rate-limiting/ReDoS, test-only files, ordinary user-facing docs (not Markdown files that contain agent instructions or prompts such as `harness/prompts/*.md`, `SKILL.md`, or `AGENTS.md`), log spoofing, path-only SSRF, speculative races without a concrete trigger, or generic hardening lacking a concrete principal + trust-boundary violation + `file:line` exploit path (`>=80%` confidence).

Write `{{artifacts}}/pr-description.md` with exactly these sections:

1. **Summary**: what is different for the person using it, two to four sentences (not which files changed).
2. **Changes**: one bullet per logical change, with the main files.
3. **How to try it**: the steps a reviewer follows to see the change work.
4. **Requirements and proof**: one line per R-number: done, partial or unproven, with its proof (a screenshot, video, audio check, output, or test). An item with no proof is listed as UNPROVEN.
5. **Out-of-scope findings**: what was found outside the task and what happened to each, or "None."
6. **Testing**: every command and check that was run and its result, including anything that failed or was blocked, fixes marked "fixed, not re-checked", and what was not tested.
7. **Decided for the owner**: questions the harness answered with the recommended option, or "None."
8. **Security & risk assessment**: one or two sentences; confirmed security findings (or "No exploitable security findings." / "Security: N/A (non-runtime diff)"); a score from 1 (trivial) to 10 (dangerous); the level (Low 1-3, Medium 4-6, High 7-8, Critical 9-10); the top concerns, each saying whether it was read, run or reproduced, or "No material concerns."; and a verdict: "Safe to ship", "Ship with mitigations" (name them) or "Block" (say what must change).

Links and paths in the description are repository-relative or public URLs; local paths on this machine stay out of it.

Confirmed `Critical`/`High` security findings, open review blockers, or broken core proofs -> `Block` (score 8-10). `Medium` findings or `UNPROVEN` requirements -> `Ship with mitigations` (score 4-7).

Return the description path, the risk (score, level, verdict, a one-line summary, the concerns, with UNPROVEN items among them), and `worktree` (`git rev-parse --show-toplevel`).
