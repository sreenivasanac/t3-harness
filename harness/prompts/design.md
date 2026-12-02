## Step: design (version {{version}})

The plan is at `{{plan_path}}`. Design the user interface it describes as static HTML mockups, before any app code is written. Load and follow the ui-craft skill (and frontend-design where available). Reuse the project's existing design system, tokens and components if it has them.

{{notes}}

1. Write one self-contained HTML file per screen, state and width to `{{artifacts}}/design/`, named `<screen>-<state>-<width>.html` (for example `settings-error-390.html`). A screen drawn in more than one direction (step 2) adds the direction's key: `<screen>-<state>-<direction>-<width>.html`, so no direction overwrites another. Cover every row of the plan's state matrix that applies, at 390 px and 1440 px.
2. Options for the owner: wherever the plan leaves a real visual or product choice (aesthetic, theme, colour direction, layout, density, navigation, onboarding flow), make 2 clearly different directions of the screens that choice affects, or 3 when a third is genuinely distinct. Different means a different idea, not a recoloured copy. Mark one as recommended. Do not invent choices where the plan or the owner already decided.
3. Write `{{artifacts}}/design/design-plan.json`: `{ "tokens": {...}, "sections": [ { "title", "key", "description", "variations": [ { "title", "key", "html_link", "is_recommended" } ] } ] }`.
4. Write `{{artifacts}}/design/index.html` that links every mockup, grouped by screen, so the owner can review them in a browser.
5. Render every mockup with Playwright at its width, save PNGs next to the HTML, and look at each one yourself. Fix overlap, clipping, contrast, misaligned spacing and AI-design tells before you return.

Return the index path, the design-plan path, the PNG paths, a summary of at most 150 words, and `choices`: one entry per section that has variations, with its `key`, `title`, a one-line `question` for the owner, and `options` (`key`, `title`, `description`, `recommended`, `link` to the variation's HTML). Return an empty list when there is nothing to choose.
