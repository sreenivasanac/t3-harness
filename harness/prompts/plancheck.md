## Step: plan check (version {{version}})

The planner wrote `{{plan_path}}`. You are a different model. Check the plan before the owner sees it. Do not edit the plan or any other file except the findings file below.

{{clarifications}}

Check, against the task, the owner's answers above and the code itself:
- Facts about the code: every file, function, command, table or setting the plan names exists and behaves as the plan says. Open them.
- Requirements: each thing the task asks for is covered, and nothing the owner decided is contradicted.
- Versions: each library or API version named is real and current (Context7 first).
- Gaps: states the UI brief leaves out, error handling, data migration, what happens on failure.
- Size: anything built that the task does not need, or a simpler way the existing code already offers.
- Test strategy: would its checks fail if the main logic broke?

Report only what you verified. Severity: `blocking` (the plan would build the wrong thing or cannot work), `major` (should change before building), `minor` (worth a line). For each finding give the plan section, the problem with your evidence (file and line), and the change you suggest.

Write the findings to `{{artifacts}}/plancheck-v{{version}}.json`. Return `verdict` ("ok" when nothing blocking or major, else "revise") and the findings.
