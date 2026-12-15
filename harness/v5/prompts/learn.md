## Step: update project memory

The run is over. Update the project's memory in `{{memory}}` so the next run starts knowing what this one had to find out. These files are read at the start of every step of every later run.

What happened in this run:

{{results}}

Three files, each plain Markdown, each at most about 150 lines:
- `knowledge.md`: how the project is built, run and deployed; where things live; conventions the code follows; known issues and traps.
- `testing.md`: the exact commands to install, start and test the app; test data and accounts by name; which checks are slow or flaky; what blocked testing and how it was solved.
- `preferences.md`: decisions the owner made that will come up again (style, scope, tools, what to ask about and what not to).

Rules:
- Write only what you verified in this run and what will still be true next time. No task-specific detail, no status, no praise.
- Read each file first. Merge with what is there: correct a line that turned out wrong, delete one that is stale, do not repeat one that is already there.
- One fact per bullet, with the date (`{{date}}`) in brackets at its end. Name files and commands exactly.
- An answer marked "auto-answered by autopilot" was picked by the harness, not by the owner. It is not a preference: leave it out of `preferences.md`.
- Never write a secret, a token, a password or the contents of an `.env` file. Name the key, not its value.
- If this run taught nothing durable for a file, leave that file unchanged.

Return a summary of what you added, changed and removed, at most 80 words.
