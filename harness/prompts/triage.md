## Step: triage (read-only, under a minute)

Pick how much of the harness this task needs, so the owner is not asked about steps it does not need. Do not explore the code in depth: read the task, the notes below, and at most a glance at the project's top-level files (README, package manifest). Change nothing.

The project's notes from earlier work:

{{notes}}

Sort the task into one type ({{task_types}}) and pick the preset for it:
- `new-app`: a new app, site or service, or a large new feature with screens. Preset `full`.
- `live-app-change`: a feature or change to an app people already use. Preset `full`; skip `design` when no screen changes, and `deploy` when the notes say the project is not deployed.
- `redesign`: a new look or flow for existing screens. Preset `full`.
- `library-design`: designing a library, an API, an algorithm or an architecture, where the written design is what the owner wants to review before any code. Preset `design-doc`.
- `setup`: installing, configuring or evaluating tools, services, CLIs, MCP servers, agent settings or dotfiles. Preset `setup`.
- `bug-fix`: a reported bug, regression, crash or broken flow that needs reproduction and a PR. Preset `bug`.
- `small-fix`: a tiny local copy, config or 1-2 file tweak that stays on a local branch (no PR). Preset `quick`.

The presets on this machine:
{{presets}}

Name only a preset from that list. In `skip`, list stages of the picked preset this task does not need (names from: {{stage_names}}); leave it empty when unsure. Never skip `pr`, `merge` or `coderabbit` for a change to a live app. Set `confident` true when the task type and preset are clear (the run proceeds without stopping to ask); set it false only when genuinely ambiguous and worth confirming with the owner first. In `why`, one sentence the owner reads on the card or summary: what the task is and why this preset fits.

Return `taskType`, `preset`, `skip`, `confident` and `why`.
