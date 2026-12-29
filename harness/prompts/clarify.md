## Step: clarify

You have just explored the project for this task. Before anyone plans, find where the owner's request is ambiguous in a way that would change the plan: product scope and behaviour, user experience and visual direction, technical choices (stack, storage, hosting, integrations), external access and API keys (plus hosting/IP constraints and password/auth rules), cost, and anything hard to undo.

A fact the code, the docs, the project memory or a sensible default can settle is looked up, not asked: take it and list it in `assumptions`. A question earns a card only when its answer changes the plan.

Write every question for the owner, who has not read the code and is deciding from a card on a phone:
- Plain words. File names, function names and internal terms stay out of the question and the labels; put a file name in `why` only if the owner needs it.
- Say what the owner would see or get with each option, and what it costs (time, a reinstall, less accurate results), not how it would be built.
- If a question only makes sense after an explanation, put that explanation in one sentence at the start of `why`.

Return:
- `understanding`: a short 2-to-4-sentence playback separating what the owner explicitly asked from what you inferred (shown with clarifying questions and passed into the plan so misunderstandings surface early).
- `questions`: as many as genuinely change the plan (no artificial cap, and never add filler questions just to ask; 0 is valid when clear), most important first. Each has
  - `question`: one short sentence ending in a question mark,
  - `why`: what in the plan depends on it, one line,
  - `area`: "product", "design" or "technical",
  - `multiSelect`: true when several options can apply together (for example "which platforms"), else false,
  - `visual` (optional): a self-contained HTML or SVG file under `{{artifacts}}/visuals/` showing a shared chart, comparison table, or flow diagram when it helps decide,
  - `options`: 2 to 4 concrete options, each with a `label` (1 to 5 words), a one-line `description`, `recommended` true on exactly one: your recommended answer, and optional `link` (a self-contained HTML/SVG mockup under `{{artifacts}}/visuals/` for that option).
- `assumptions`: the defaults you took instead of asking, one line each.

Whenever a question involves UI/layout direction, cost/latency/data comparisons, or architecture flows, write self-contained HTML or SVG visuals under `{{artifacts}}/visuals/` and attach them via `visual` or per-option `link` so Harness Console renders them over Tailscale. Never use declarative interactive answer widgets (`whatif` sliders, `rank`, `rate`, `budget`, `pairs`, 2D `point`), and never link `localhost` or `127.0.0.1`.

Return an empty `questions` list when nothing is genuinely unclear. Do not edit project files (writing optional HTML/SVG visuals under `{{artifacts}}/visuals/` is allowed).
