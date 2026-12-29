## Step: update project memory

The run is finished (including PR, merge, and deploy when enabled). Update the project's memory in `{{memory}}` so the next run starts knowing what this one had to find out, including the live deploy URL, final merge outcome, and any durable post-PR lessons. Every step of every later run reads these files, and so does any agent working on this project.

What happened in this run:

{{results}}

Files, each plain Markdown and at most about 150 lines:
- `testing.md`: starts with a section "How to run it": how to start the app and reach each feature (a URL, a command, a seed login by name), written so a fresh agent with only this note gets there. Then the exact commands to install and test, test data and accounts by name, which checks are slow or flaky, what blocked testing and how it was solved. Fix this section wherever the tester said it was wrong. Include the command that builds and starts the production build. Then a section "Feature map": every feature as the user sees it, one line each with its name, where it lives (screen, route or command) and how to reach it; plans, tests and the owner use these names. Then a section "Driver": the path of the project's driver script in `{{memory}}/driver/` and how to call it; when the tester saved a new or better driver in the run folder, copy it there.
- `knowledge.md`: how the project is built, run and deployed; where things live; conventions the code follows; known traps. A section "Suggested checks" lists checks (a test, lint rule or hook) for mistakes that came back and that the fix step could not build here (it needed a new tool or a change outside the task); the next run builds them, so remove each one once it exists. Where the project has none yet, consider: a dead-code and unused-export detector (knip for TypeScript, vulture for Python), import-boundary rules between its layers, and banned APIs that agents misuse here, each as a lint rule whose message names the fix.
- `preferences.md`: decisions the owner made that will come up again (style, scope, tools, what to ask about and what not to).

Rules:
- The bar: would the next agent get this wrong without the note? A mistake that a check added in this run now catches needs no note; delete an older note that such a check now covers.
- A fact goes in only if the next agent wouldn't quickly find it in the code, README or tests, and it will still be true next time. No task-specific detail, no status, no praise.
- Read each file first. Merge with what is there: correct a line that turned out wrong, delete one whose file or command no longer exists, and keep each fact in one place.
- A mistake that came back despite a note becomes a suggested check (prefer writing the rule or test in `fix.md` when it fits), not a longer note.
- Agent-to-agent review chatter never becomes memory; keep only durable repo facts and owner-confirmed decisions.
- Preserve dismissal reasons in `ignored.md` so dismissed findings stay dismissed.
- One fact per bullet, with the date (`{{date}}`) in brackets at its end. Name files and commands exactly. Stamp `Last verified: {{date}} (<short HEAD SHA>)` at the top of `testing.md` and `knowledge.md` when you update them so stale commands are easy to spot.
- An answer marked as decided by the harness was not the owner's: it stays out of `preferences.md`.
- Name a key, never its value: no secret, token, password or `.env` contents.
- If this run taught nothing durable for a file, leave it unchanged.

Return a `summary` of what you added, changed and removed (at most 80 words), and `suggestedChecks` (the ones you listed, one line each).
