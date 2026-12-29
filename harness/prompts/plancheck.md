## Step: plan check (version {{version}})

The planner wrote `{{plan_path}}`. You are a different model. Check the plan before the owner approves it. The plan stays as it is: your output is the findings file below.

{{clarifications}}

{{notes}}

Check, against the task, the owner's answers above and the code itself:
- Facts about the code: every file, function, command, table or setting the plan names exists and behaves as the plan says. Open them.
- Requirements & functional proofs: each thing the task asks for has an R-number and a real-capability proof in the Functional Verification Plan (not unit tests alone, no silent demo/timer fallbacks), and nothing the owner decided is contradicted.
- Owner decision coverage: verify every clarification and decision answer above appears in **Owner decisions applied** and is reflected in the technical design (flag `blocking` or `major` if silently dropped or contradicted).
- Access manifest & cost traps: `accessManifest` covers every API key, CLI login, binary (`ffmpeg`, etc.), hosting/IP constraint, and password format rule before build starts. Flag runaway loops, frequent polling/heartbeats, or unbudgeted API/LLM spend.
- Failure paths & Review Focus: verify the plan names its top 3 non-obvious failure modes (**Review Focus**) with mitigations or checks; for each new flow, flag any realistic production failure with no test, no error handling, and no visible error.
- Versions: each library or API version named is real and current (Context7 first).
- Gaps: states the UI brief leaves out, data migration, what happens on failure, the "Must not break" check.
- Size: anything built that the task does not need, or a simpler way the existing code already offers.
- Test strategy: would its checks fail if the main logic broke?

Report only what you verified; zero findings is a valid result. Report **only `blocking` and `major`** architectural, API, platform, proof, or access flaws; drop `minor` wording or test-detail nits. The owner's answers are settled: a finding that only prefers another option to one is dropped, unless you show it cannot work. Each finding quotes the plan line it is about. Severity: `blocking` (the plan would build the wrong thing or cannot work), `major` (should change before building). For each finding give the plan section, the problem with your evidence (file and line), and the change you suggest.

Write the findings to `{{artifacts}}/plancheck-v{{version}}{{checker}}.json`. Return `verdict` ("ok" when nothing blocking or major, else "revise") and the findings.
