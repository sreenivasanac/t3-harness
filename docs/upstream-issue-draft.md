# Draft issue for pingdotgg/t3code (not filed yet)

**Title:** [Feature]: workflows: multi-select choices on `ask()`

### Area
Workflows

### Problem or use case
A workflow question takes one choice. Some owner questions have several right answers at once: "Which platforms should the first version support?" (Web, iPhone, Android), "Which states need mockups?".

Today a workflow has to fake it. Mine adds a `Several` choice with `requireReason: true`, and the person types the option names into the reason box. On the phone that means typing what could be three taps, and the workflow gets free text back instead of the option values.

Thread questions already have this (#26401, #31991): `ask_question` from an agent renders checkboxes. Workflow `ask()` does not.

### Proposed solution
Let `ask()` take `multiple: true`:

```ts
const answer = yield* ask("platforms", {
  title: "Which platforms should the first version support?",
  multiple: true,
  choices: [{ value: "Web" }, { value: "iPhone" }, { value: "Android" }],
});
// answer.value.choices: ["Web", "Android"]
```

- "Needs you" shows checkboxes on web, desktop and mobile.
- `t3 workflow signal '{"choices":["Web","Android"]}' --run <id> --wait platforms` answers it from a script.
- `reason` and `requireReason` keep working alongside the picks.

### Smallest useful scope
`multiple: true` on `ask()`, `choices: string[]` in the answer and in `signal`, checkboxes in the question card. No min/max counts.

### Alternatives considered
- One `ask()` per option (yes/no each): many cards for one decision.
- The `Several` + reason workaround described above.
- A separate local page that renders checkboxes and answers with `t3 workflow signal` (what I use now: https://github.com/sreenivasanac/t3-harness). It works on a desktop but not from the phone app.

### Related
- #42487 added choice descriptions, required reasons and links to workflow questions.
- #40222 (plugin system) would let an extension render its own question card; this request is the small built-in piece.
