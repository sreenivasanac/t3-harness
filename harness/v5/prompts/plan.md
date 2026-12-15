## Step: plan (version {{version}})

Write the technical plan for the task to `{{artifacts}}/plan-v{{version}}.md`. Explore notes from a read-only pass:

<explore>
{{explore}}
</explore>

{{clarifications}}

{{notes}}

Check facts before you write them: read the code, and check every library, framework and API version you name against the registry or official docs today (Context7 first). Prefer existing projects, services and code over new code, and name the options with prices when that is the real choice.

Do not include a task breakdown. Cover the approach and the decisions, with sections in this order (leave out a section that does not apply, and say so in one line):

1. **Approach**: the design in a few bullets; each decision with a one-line reason and the alternative you rejected.
2. **Versions checked** (date): a table of package, version, note.
3. **How this uses the existing code**: what is kept, changed, deleted.
4. **Design and important details**: repo layout after the change, interfaces/APIs (request and response shapes), data and storage, the main flows step by step, config and constants (everything tunable in one place), safety limits.
5. **UI brief** (only if there is a UI): screens and what each shows; a component map (mockup part to component file); visual tokens; a state matrix marking each as applies / does not apply with specifics: loading, empty, error and retry, partial data, disabled, focus and keyboard, long text, 390 px and 1440 px, in-flight and after success, live updates without flicker; and a verification list of every screen and state the tester must see.
6. **Deployment**: where and how it ships, and what changes on the server.
7. **Test strategy**: small runnable checks with no network; end-to-end checks in a real browser or real client; paid checks with a cost estimate.
8. **Running cost**: per month and per use, as estimates.
9. **Risks and open points**.
10. **Size and build order**: what is built first and how big it is.
11. **Owner decisions applied**: every answer the owner gave (clarifying questions and decision cards), and where it changed the plan.

Do not ask again what the owner already answered in the clarifying questions.

Write each decision for the owner, who has not read the code: plain words, what they would see or get with each option and what it costs, no file or function names in the question or the option labels.

Decisions: when a choice is really the owner's (product scope, UX, cost, vendor, anything hard to undo), do not guess. Return it in `decisions` (at most 6 per version) with a short reason and 2 to 4 options, one marked recommended. Choices with a clear default: take the default, state it in the plan, and do not ask.

Return the plan path, a summary of at most 200 words, whether the task has a user interface (`hasUi`), and the decisions.
