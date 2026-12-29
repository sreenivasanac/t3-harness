## Step: design (version {{version}})

The plan is at `{{plan_path}}`. Design the user interface it describes before the build. Load and follow the `impeccable` skill and `~/.agents/design-ui.md`. Reuse the project's existing design system, tokens and components where it has them.

{{notes}}

Mode for this run: **{{design_mode}}**, drawn in **{{design_in}}**.

**new-ui** (no screen exists yet): quick static HTML mockups, for the owner to pick a direction at a high level. The build later makes real components from the picked direction.
1. One self-contained HTML file per screen, state and width in `{{artifacts}}/design/`, named `<screen>-<state>-<width>.html`; a screen drawn in several directions adds the direction's key: `<screen>-<state>-<direction>-<width>.html`.

**existing-ui** (the screens exist in the app): you are in a throwaway git worktree of the app. Build the options as real components in the app's own code, with real interface copy (headings, labels, buttons, empty and error messages) and realistic fake data from a fixture, plus one worst-case row per list (long names, zero items, a huge count; the `break-ui` skill). Add a preview route (for example `/states`, development builds only) that shows every option and state side by side, start the app, and screenshot it. Commit on this worktree's branch.
1. Screenshots go to `{{artifacts}}/design/`, named `<screen>-<state>-<direction>-<width>.png`.

{{paper_notes}}

For every mode:
2. **No `speechSynthesis`**: never use browser `window.speechSynthesis` / Web Speech API in HTML prototypes or mockups (it sounds robotic); use real audio clips or clean visual waveform/transcript playback states instead.
3. **Options**: wherever the plan leaves a real visual or product choice (aesthetic, theme, colour direction, layout, density, navigation, onboarding flow), make 2 clearly different directions of the primary screen, or 3 when a third is genuinely distinct: a different idea, not a recoloured copy. Mark one recommended. Choices the plan or the owner already made stay made. Draw every state of the matrix for the recommended direction; the others need the primary screen only (the remaining states are drawn once a direction is picked).
4. `{{artifacts}}/design/design-plan.json`: `{ "tokens": {...}, "responsive": [...], "sections": [ { "title", "key", "description", "variations": [ { "title", "key", "html_link", "is_recommended" } ] } ] }`.
   `responsive` decides the sizes nobody draws, since the designs cover 390 px and 1440 px only. For a web UI it holds about fifteen one-line decisions:
   - where the page shell changes shape (sidebar to rail, rail to bottom tab bar or drawer) and at what width, measured from the content (the parts' minimum widths, gaps and padding), never a device width such as 768 or 1024;
   - each component that changes shape (a table to cards, list and detail to one pane with Back, a two-column form to one, a toolbar into a More menu, a dialog to a bottom sheet), the container it measures and its narrow shape, keeping the same content in the same order;
   - the height unit of each full-height screen (`dvh` for an app shell with a bottom bar, `svh` for a hero), what stays above the on-screen keyboard, and which bars need safe-area padding;
   - for everything that appears only on hover, how touch and keyboard users reach it.
   A native app leaves it empty.
5. `{{artifacts}}/design/index.html` linking every mockup, screenshot or frame PNG, grouped by screen, with the `responsive` lines at the top.
6. Render or screenshot everything at 390 px and 1440 px with Playwright (Paper frames: the exported PNGs), save PNGs beside it, and look at each one yourself. Fix overlap, clipping, contrast, misaligned spacing and AI-design tells before you return. Check app screens against the ten "App screens" rules in `~/.agents/design-ui.md`. Cut taglines, helper text and secondary labels a clear layout makes unneeded; form labels, error messages, prices and trust facts stay.

Return the absolute paths of the index, the design plan and the PNGs, a summary of at most 150 words, `choices` (one per section with variations: `key`, `title`, a one-line `question` for the owner, and `options` with `key`, `title`, `description`, `recommended`, `link` to its HTML or PNG; an empty list when there is nothing to choose), `paperFileId` when the frames are in Paper (otherwise null), and for existing-ui the worktree's `branch` (`git branch --show-current`) and `worktree` (`git rev-parse --show-toplevel`).
