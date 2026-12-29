## Step: build

Implement the approved plan `{{plan_path}}`{{design_line}}. You are in your own git worktree on a new branch, based on `{{baseRef}}`.

{{build_notes}}

{{services_note}}

{{checks}}

- First copy the untracked local config the app needs (`.env*` and similar files git ignores) from the main checkout `{{project}}` into this worktree.
- Build in the plan's order, riskiest unknown first. Copy tokens and structure from the approved mockups or options; the design is decided.
- **Simplicity First & Surgical Changes**: write the minimum code that solves the problem (no speculative abstractions, single-use wrappers, or unrelated edits). Clean up imports, variables, or helpers your own edits made unused.
- On the web, follow `design-plan.json`'s `responsive` lines and `~/.agents/design-ui.md`'s ten "App screens" rules (an approved mockup that breaks one wins; note it in your summary). Keep layouts clean from 390 px to 1440 px and at 200% zoom, with `min-width: 0` on text-bearing flex/grid children and `overflow-wrap: anywhere` on user content.
- Load the `better-microcopy` skill for any interface text you write or change. Approved mockup wording stays unless the code does something different; note it in your summary.
{{paper_notes}}
- Core logic named in the plan's test strategy is built test-first (the `tdd` skill). Make each new check fail once by breaking the code it covers, then restore it. Where a function has a pure invariant, add a property-based test if the repo has one or easily supports it. A check whose expected value comes from the code under test, or from a mock, proves nothing. A test command running 0 tests (`ZERO_RUN`) never counts as passing.
- **3-failed-fixes rethink rule**: if three fix attempts fail on the same bug, stop patching symptoms and re-examine the root assumption or architecture before trying again.
- Keep the diff small: reuse what exists and add no dependency a few lines can replace.
- If the project memory lists suggested checks (under "Suggested checks" in `knowledge.md`) that are not built yet, build them in this branch and list them in your summary as out-of-scope fixes.
- Run the checks, with the lint and type checks the project has. Execute the plan's **Functional Verification Plan** for what you built (real entry point, not mocked unit tests): for static UI save desktop/phone PNGs; for interactive, animated, or audio/video flows capture a short MP4 (<=20s) + contact sheet PNG and confirm real playback/output (no silent `setInterval` simulated playback, no hardcoded ASCII/offline placeholder bytes pretending to be audio or media). For external API integrations, run one cheap (<$0.05) real smoke call when keys are present and paid checks are approved; otherwise skip the paid call and report it in `notVerified`.
- Ban silent fake fallbacks: if real media, keys, or backend data are missing, surface an explicit error or disabled state instead of pretending playback/processing succeeded.
- Report concrete verification receipts in `checks` (`<command> -> exit <code> (<short observation>)`). List anything undone, stubbed, or unverified explicitly in `notVerified`; never present a stub or in-memory double as real behavior.
- When behaviour that the README or docs describe changes, update them.
- Commit on this branch in small, clear commits, staging the files you changed by name. The config you copied in stays unstaged: if `.gitignore` does not cover it yet, add the pattern (`.env*` with `!.env.example`) in your first commit. CodeRabbit, pushing, pull requests and deploys are later steps, whatever your own instructions say about reviewing before you finish; everything outside this worktree stays as it is.

If only the owner can unblock you (a product choice the plan left open, an account), return `question` with a `why` line and 2 to 4 options, one recommended, and stop there; otherwise return `question` as null.

Return the branch name (`git branch --show-current`), the worktree path, a summary of at most 200 words, the checks you ran with their result, what you did not verify, and `question`.
