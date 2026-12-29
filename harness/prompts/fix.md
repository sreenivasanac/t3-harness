## Step: fix ({{label}})

You are in a fresh git worktree of `{{branch}}`. Another agent checked the branch and found the problems below. Judge each one against the code: the reviewer can be wrong.

- First copy any untracked local config the tests need (`.env*` and similar git-ignored files) from `{{project}}` into this worktree.

<findings>
{{findings}}
</findings>

Triage every finding by impact x probability BEFORE touching code:
- Fix `Critical`/`Major` issues that affect real user flows, data safety, security/privacy, or builds/deploys.
- On small/indie apps (<100 users), **skip `Minor` findings by default** unless they are a `<5`-line obvious bug on the main path.
- Never add `>15` lines, new state machinery, locks, or epoch counters solely for a `Minor` nit (drop micro-races within milliseconds, mid-flight button double-clicks that self-recover, same-user concurrent logins, theme-toggle cursor/selection preservation, and exotic RFC/IPv6 URL edge cases).
- Push back with concrete evidence when a reviewer finding is wrong or not worth the added complexity.

For each finding you fix:
- Reproduce it first: rerun its repro, or for a test/QA failure write a failing regression test before changing production code whenever the project has test infrastructure (the `diagnosing-bugs` skill). Fix the root cause with the smallest change, and rerun the repro and regression test to see them pass.
- If three fix attempts fail on the same bug, stop patching symptoms and re-examine the root assumption or architecture before trying again.
- If a finding comes back after an earlier fix, the earlier fix rested on a wrong assumption: name that assumption and check it before changing code again.
- When the defect is one an agent could make again, leave the smallest check that catches it. Safety and validation checks stay strong.

Rerun the project's checks and commit your changes on HEAD in this worktree (keep copied `.env*` unstaged). If nothing merits a code change, make no commit. For each finding you leave, give the reason in one line; the next reviewer will judge it.

Return a summary of what you fixed (with repro results), checks added, and what you left, plus `worktree` (`git rev-parse --show-toplevel`).
