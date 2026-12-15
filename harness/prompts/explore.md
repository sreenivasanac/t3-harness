## Step: explore (read-only)

Map the parts of this project the task touches, so a planner who has not seen the code can plan it. This is a read-only pass: no file edits, and no install or build in this checkout (it is the owner's main working copy).

Report:
1. What the project is, its stack and versions (from lock files), and how it is laid out.
2. How to install, run, test, build and deploy it: the exact commands, from the project memory's `testing.md` first, then the code.
3. The files, modules, APIs, data models and UI screens the task will touch, with paths and line numbers.
4. Existing helpers, components, patterns and conventions the change should reuse.
5. Existing tests and how the app is checked today (unit, e2e, browser, simulator).
6. Risks: fragile areas, missing tests, migrations, secrets or services the task needs.

Return a Markdown report of at most about 1,500 words.
