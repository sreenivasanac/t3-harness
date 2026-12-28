## Step: build

Implement the approved plan `{{plan_path}}`{{design_line}}. You are in your own git worktree on a new branch, based on `{{baseRef}}`.

{{build_notes}}

{{services_note}}

- First copy the untracked local config the app needs (`.env*` and similar files git ignores) from the main checkout `{{project}}` into this worktree.
- Build in the plan's order, riskiest unknown first. Copy tokens and structure from the approved mockups or options; the design is decided.
- On the web, decide the sizes between the drawn widths: follow the `responsive` lines in `design-plan.json` beside the design index when the design step wrote one, otherwise measure where the content stops fitting.
  - A component that changes shape asks its own container (`@container`, queries in rem); only the page shell uses media queries (in em). Write queries as ranges, `(width >= 48em)`, in one direction per component, mobile-first unless the plan says otherwise.
  - A shell breakpoint sits 8 to 16 px above the width where the main column's content would break, so the two don't flip together.
  - Fluid sizes are `clamp()` with the minimum, the maximum and the middle term's intercept in rem (never `vw` alone), and a maximum at most 2.5 times the minimum, so browser zoom still reaches 200%. In an app only page gutters, section spacing and page titles are fluid; control text, icons and padding inside controls stay fixed.
  - Flex and grid children that hold text get `min-width: 0` (`minmax(0, 1fr)` tracks), and user content such as URLs, emails and names gets `overflow-wrap: anywhere`, so one long word can't widen the page.
- On a web or native app screen (not a landing page), follow the ten "App screens" rules in `~/.agents/design-ui.md`; an approved mockup that breaks one wins, and you name it in your summary.
- When the design was drawn in Paper (the first line above names a Paper file), the frames are the source, not the PNGs: the owner may have edited them since. Call `get_basic_info` to check that file is open. Find each picked option's `key` in the design plan's variations; its frames are named `<screen>-<state>-<key>-<width>` and listed with their node IDs under `paper.frames`. A section with no choice to make uses its recommended variation's key. Read each of those frames with `export_jsx` (`styles: "tailwind"` in a Tailwind project), the tokens with `get_tokens` (`css` or `tailwind` format), and the owner's open comment threads with `list_comment_threads` (`get_comment_thread` where the preview is cut off). Map each instance to the component it links to in the code instead of pasting the exported markup. Treat the comments as owner notes and resolve each one you apply with `set_comment_thread_status`. Keep to about 15 Paper calls (the free plan has 100 a week across all agents). If Paper or the file is not open, build from the PNGs and the design plan's tokens and list the frames under what you did not verify.
- Core logic named in the plan's test strategy is built test-first (the `tdd` skill). Make each new check fail once by breaking the code it covers, then restore it. Where a function has a rule that holds for every input (parse then print gives the input back, the output stays sorted, any string is handled without a crash), add a property-based test with the project's library, or fast-check / Hypothesis as a dev dependency. A check whose expected value comes from the code under test, or from a mock, proves nothing.
- Keep the diff small: reuse what exists, add no dependency a few lines can replace, no speculative abstractions.
- If the project memory lists suggested checks (under "Suggested checks" in `knowledge.md`) that are not built yet, build them in this branch and list them in your summary as out-of-scope fixes.
- Run the checks, with the lint and type checks the project has. Execute the plan's **Functional Verification Plan** for what you built (real entry point, not mocked unit tests): for static UI save desktop/phone PNGs; for interactive, animated, or audio/video flows capture a short MP4 (<=20s) + contact sheet PNG and confirm real playback/output (no silent `setInterval` simulated playback, no hardcoded ASCII/offline placeholder bytes pretending to be audio or media). For external API integrations, run one cheap (<$0.05) real smoke call when keys are present.
- Ban silent fake fallbacks: if real media, keys, or backend data are missing, surface an explicit error or disabled state instead of pretending playback/processing succeeded.
- Report concrete verification receipts in `checks` (`<command> -> exit <code> (<short observation>)`). List anything undone, stubbed, or unverified explicitly in `notVerified`; never present a stub or in-memory double as real behavior.
- When behaviour that the README or docs describe changes, update them.
- Commit on this branch in small, clear commits, staging the files you changed by name. The config you copied in stays unstaged: if `.gitignore` does not cover it yet, add the pattern (`.env*` with `!.env.example`) in your first commit. CodeRabbit, pushing, pull requests and deploys are later steps, whatever your own instructions say about reviewing before you finish; everything outside this worktree stays as it is.

If only the owner can unblock you (a product choice the plan left open, an account), return `question` with a `why` line and 2 to 4 options, one recommended, and stop there; otherwise return `question` as null.

Return the branch name (`git branch --show-current`), the worktree path, a summary of at most 200 words, the checks you ran with their result, what you did not verify, and `question`.
