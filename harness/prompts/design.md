## Step: design (version {{version}})

The plan is at `{{plan_path}}`. Design the user interface it describes before the build. Load and follow the `impeccable` skill and `~/.agents/design-ui.md`. Reuse the project's existing design system, tokens and components where it has them.

{{notes}}

Mode for this run: **{{design_mode}}**, drawn in **{{design_in}}**.

**new-ui** (no screen exists yet): quick static HTML mockups, for the owner to pick a direction at a high level. The build later makes real components from the picked direction.
1. One self-contained HTML file per screen, state and width in `{{artifacts}}/design/`, named `<screen>-<state>-<width>.html`; a screen drawn in several directions adds the direction's key: `<screen>-<state>-<direction>-<width>.html`.

**existing-ui** (the screens exist in the app): you are in a throwaway git worktree of the app. Build the options as real components in the app's own code, with real interface copy (headings, labels, buttons, empty and error messages) and realistic fake data from a fixture, plus one worst-case row per list (long names, zero items, a huge count; the `break-ui` skill). Add a preview route (for example `/states`, development builds only) that shows every option and state side by side, start the app, and screenshot it. Commit on this worktree's branch.
1. Screenshots go to `{{artifacts}}/design/`, named `<screen>-<state>-<direction>-<width>.png`.

**paper** (only when the mode line says paper): put the directions and states on frames in the Paper file open in Paper Desktop, through the Paper MCP (call `get_basic_info` first; if Paper is not open, draw in HTML instead and say so). The free plan allows 100 tool calls a week across all agents: plan the frames, batch writes, and stop at 80 calls. Build from components, not loose layers: when the app already has the components a screen uses, bring each into Paper once with `write_jsx_component` (read the "components/creating" guide first), link it to its file with `set_component_link` only after checking the export, and draw the frames from instances (`write_jsx`, props through `update_props`). Components already in the file (`get_basic_info` lists them) are reused, not redrawn. List the frame names in the index so the build can read them back with `export_jsx`, which names each instance's linked component and its props.

For every mode:
2. **Options**: wherever the plan leaves a real visual or product choice (aesthetic, theme, colour direction, layout, density, navigation, onboarding flow), make 2 clearly different directions of the primary screen, or 3 when a third is genuinely distinct: a different idea, not a recoloured copy. Mark one recommended. Choices the plan or the owner already made stay made. Draw every state of the matrix for the recommended direction; the others need the primary screen only (the remaining states are drawn once a direction is picked).
3. `{{artifacts}}/design/design-plan.json`: `{ "tokens": {...}, "sections": [ { "title", "key", "description", "variations": [ { "title", "key", "html_link", "is_recommended" } ] } ] }`.
4. `{{artifacts}}/design/index.html` linking every mockup, screenshot or frame, grouped by screen.
5. Render or screenshot everything at 390 px and 1440 px with Playwright, save PNGs beside it, and look at each one yourself. Fix overlap, clipping, contrast, misaligned spacing and AI-design tells before you return. Cut taglines, helper text and secondary labels a clear layout makes unneeded; form labels, error messages, prices and trust facts stay.

Return the index path, the design-plan path, the PNG paths, a summary of at most 150 words, `choices` (one per section with variations: `key`, `title`, a one-line `question` for the owner, and `options` with `key`, `title`, `description`, `recommended`, `link` to its HTML or PNG; an empty list when there is nothing to choose), and for existing-ui the worktree's `branch` (`git branch --show-current`) and `worktree` (`git rev-parse --show-toplevel`).
