# t3-harness

A multi-model coding harness for [T3 Code](https://github.com/pingdotgg/t3code), with a local page to run it from. One workflow takes a task through explore, clarifying questions, a written plan checked by a second model, HTML mockups, build, review by a different vendor's model, browser testing, CodeRabbit and a pull request with a risk score. You choose the model for each step and answer its questions as it goes.

It is for people who already use T3 Code with more than one agent (Claude, Codex, Grok, Antigravity) and want each step done by the model that is best at it.

## Screenshots

| | |
|---|---|
| ![Needs you: a multi-select clarifying question](docs/screenshots/inbox-multi.png) | ![Mockup options side by side](docs/screenshots/inbox-variant.png) |
| A clarifying question where several options can apply | Picking between mockup directions |
| ![Harness settings](docs/screenshots/harness.png) | ![Prompt editor in dark mode](docs/screenshots/prompts-dark.png) |
| Model, effort and permission mode for each step | The prompt for each step |
| ![A review in Plannotator with a note pinned to a mockup heading](docs/screenshots/plan-review.png) | ![The Console at phone width](docs/screenshots/harness-phone.png) |
| A note pinned to a mockup, next to a comment on a line of the plan | Phone width |
| ![A run with each step's model, permission mode, time and thread link](docs/screenshots/runs.png) | |
| Each step of a run with its model, mode, time and T3 Code thread | |

## What it does

**The workflow** (`workflow/harness.ts`, a T3 Code workflow):

0. **Triage.** A cheap model (Haiku) reads the task and the project's notes, sorts it as a new app, a change to a live app, a redesign, a library or algorithm design, a setup or tool evaluation, or a small fix, and picks the preset and steps it needs. One card shows the pick ("Running quick: explore, plan, build, ... Change?"); autopilot accepts it. It takes under a minute and is skipped when the run or the project names a harness.
1. **Explore** the project, read-only.
2. **Ask clarifying questions** where the task is ambiguous: product, design or technical. Each has options, a recommended one, and room for your own answer.
3. **Plan.** A written technical plan with versions checked against the registry, a UI state matrix, test strategy, running cost and risks. A model from another vendor checks it against your request and the code, and the planner fixes what it finds, before you see it. Choices that are yours come back as decision cards.
4. **Mockups** for work with a UI: static HTML for each screen, state and width, with two or three directions where there is a real visual choice, and a short list of how the layout changes between the drawn widths. You pick one.
5. **Approval.** Approve, or send notes and get the next plan version.
6. **Build** in its own git worktree.
7. **Simplify & deterministic checks.** For diffs of 80+ lines, one simplification pass runs before review so every edit is reviewed and tested. Project checks (`checks` in `.t3/harness.json`, `.t3/services.yaml`, or auto-detected `typecheck`/`lint`/`test`/`uv run pytest`) run as a code step before spending review tokens.
8. **Review** by another model in a fresh worktree; findings go back to the builder, for up to three rounds (round 2+ checks round 1 fixes and new diff only; a diff-growth guard stops runaway fix loops). Hot-zone files (auth, billing, migrations, infra, hooks, secrets, plus `hotZones` from `baseRef`) bump risk to `high` and trigger two cross-vendor reviewers with a security checklist. Read-only steps are guarded against modifying their worktrees.
9. **Test** in a real browser (`fast` QA on low/medium risk, `deep` QA on high risk, new apps, or redesigns), with failures going back to the builder. A tester that is blocked asks you a question instead of giving up.
10. **Out-of-scope findings.** Problems the reviewer or tester noticed outside the task are put to you one by one: fix now, save for a new run, or ignore. Saved ones appear in the Console under New run. A setup problem that kept a reviewer from checking something (a missing key, a service that is down) is asked right after that review round.
11. **CodeRabbit**, then a **pull request** once you say so. CodeRabbit CLI runs as a code step first and skips the builder turn when clean. Risk scoring and project memory run in parallel. Before merging, the harness reads CodeRabbit's comments on the pull request, re-runs deterministic checks after any post-PR fix, and verifies the GitHub PR head SHA matches the verified commit SHA.
12. **Project memory.** Runs in parallel with risk scoring and writes what the run had to find out (how to run and test the app, known traps, your recurring decisions, plus run outcomes in `metrics.jsonl`) into `~/.agents/projects/<name>/`, which every step of later runs reads first.

**Running several at once.** Every agent waits for a place in its provider account's pool, shared by all harness runs: 4 on Claude, 3 each on Codex and Antigravity, 2 on Grok. Change them in `~/.t3/harness/pools.json`, for example `{"claudeAgent": 2}` (keys are T3 provider instance ids). Give a run `"lock": true` (or put it in `.t3/harness.json`) and its build-to-merge part waits for any other locked run on the same repository; a string, such as `"lock": "auth"`, makes every run with that name take turns, across projects too. Questions asked while a run holds the lock keep holding it.

**Night hours.** From 10 PM to 8 AM in California the harness doesn't wait for you: each question takes its recommended option and the plan is approved. A question you left open in the evening does the same at 10 PM (one asked after 9:30 PM stays open for at least half an hour). Outside those hours it waits for you. A first deploy goes ahead at its recommended address. A merge the harness has doubts about goes to a second opinion: a model other than the builder checks each doubt, the builder fixes what it finds, and it looks once more. It leans towards merging and holds only for a confirmed blocker or considerable risk (lost data, a security hole, a broken app); secret files in git always wait for you. When the run ends you get the list of what was decided, each with the options you didn't get to weigh: in the message to the thread that started the run, in the run's result, and as `decided-for-you.md` in the run folder. Change the hours in `~/.t3/harness/quiet-hours.json`, for example `{"from": "23:00", "to": "07:00", "timeZone": "America/New_York"}`, or turn them off with `{"off": true}`; runs already going follow the change.

**Autopilot** takes the recommended options at any hour, for runs while you are away. In the daytime it leaves a doubtful merge as an open pull request and passes over the first-deploy question (the run ends without deploying). Switch it on per run or in a harness.

Each step's model, reasoning effort and permission mode live in a model profile (`default`, `quick`, `v5`; a profile can inherit another and change a few steps). A harness is a JSON file that names its profile and says which stages run and how many rounds the loops get; `quick` inherits from `full` and switches most stages off. `bug` runs a repro-first fix with cross-vendor review, CodeRabbit, testing, and a PR (no clarify, approval, mockups, or polish). `design-doc` stops after the plan: two other models check it (one when both checkers run on the same provider account, none when the planner rates the plan low-risk), and you review it in Plannotator until you approve. `setup` evaluates, applies and commits on a local branch, with no review, test, CodeRabbit or pull request. A project can pick its harness and profile and override any part of them (plus optional `hotZones`, `checks`, and `.t3/services.yaml` for start/stop/healthcheck/off-limits), and one run can take another profile.

**Usage limits.** A step's model in the profile is the first choice. When a model hits its 5-hour or weekly limit, the step moves to a stand-in from `fallbacks.json` that still has quota, and the next step goes back to the profile's model once the limit resets. The harness learns about limits from T3's own usage readings and from the error a thread stops on. On a hit it moves the same thread, so the worktree and the work so far are kept, and it lists every move in the run's result. A recorded limit gives way to a newer reading that shows quota, so a limit reset early is noticed. After a model's own stand-ins, any model on your approved accounts with quota may take over (`anyModel`), so a step only waits when every account is out, and a run never pauses on a limit. Reviewers and testers never run on the model that finished the build. A separate `limit-watchdog` workflow does the same every 5 minutes for threads you started yourself, such as an orchestrator, and moves them back after the reset. It also resumes a harness run that paused on a limit, and tells the run's `notifyThread` about any other pause.

**The Harness Console** (`console/`, plain Node and one HTML page, no dependencies):

- **Needs you:** every open workflow question, with checkboxes when several options can apply.
- **Mockup options** shown side by side in sandboxed frames.
- **Plan and mockup review with inline comments**, through [Plannotator](https://github.com/backnotprop/plannotator): select lines of the plan, pin notes on a mockup, then Approve or Send feedback. The Console passes the result to the run.
- **Runs:** the latest runs; open one to see each agent, question and wait (a checkbox adds the harness's own bookkeeping steps), with its status, model and effort, permission mode, how long it took, and a link to its T3 Code thread. A live run refreshes every 5 seconds. Once a step's thread is gone, its model and mode come from the settings the run recorded when it started.
- **New run:** project, task, harness, model profile (for this run only), branch, and optionally an existing thread to explore in.
- **Workflow:** the run's steps in order for a harness (and optionally a project): which are on, each step's model, effort and permission mode, and its prompt, with a link to edit it.
- **Harnesses:** which model profile a harness or a project uses, mockups in HTML or Paper, stages and loop limits.
- **Models:** each model profile as a table of steps with provider, model, effort and permission mode, read from T3's own model lists. Saving writes only what differs from the parent profile.
- **Prompts:** an editor for each step's prompt, shared or per project.

Questions also appear in T3 Code's own "Needs you" list, on desktop and phone, so the Console is optional for answering.

## Status

Checked on macOS with T3 Code 0.1.13 and Plannotator 0.29.15:

- Two full runs of the workflow (a `quick` one and a `full` one) on demo projects, including decision cards, a plan revision, a review that found a real bug and a test that found another.
- The Console in Chromium at 1440 px and 390 px, light and dark: answering single and multi-select questions, picking a mockup option, starting a review, editing a harness and a prompt.
- The Runs detail in Chromium (1440 px light, 390 px dark) on a live run: model, mode, time and thread links, refreshing in place.
- `node --test console/test.mjs` covers answer formatting, harness and profile diffs, validation, the file-access check, step durations, the mapping from step names to roles, and that the Workflow page's step order matches `workflow/harness.ts`.

Not checked: Windows and Linux; T3 Code versions other than 0.1.13; the `auto-accept-edits` and `approval-required` permission modes in a full run.

Known limits:

- T3 Code workflow questions take one choice. A multi-select answer is sent as the choice `Several` with the picked options in its reason. `docs/upstream-requests.md` links the feature requests for native support.
- The Console reads T3's project list from its SQLite database, read-only. If that schema changes, the project picker goes empty and you type the folder path instead.

## Quick start

Needs T3 Code with its `t3` command, Node 24 or newer, and git. Plannotator is optional (inline reviews only).

```sh
git clone https://github.com/sreenivasanac/t3-harness
cd t3-harness
./install.sh
t3-harness-console
```

A run finishes on the workflow version it started with, and T3 Code rejects a workflow file that drops a version with unfinished runs. So when you upgrade while a harness run is unfinished, `install.sh` keeps the installed version beside the new one as `harness-v<N>.ts`: that run finishes on it, and new runs use the newest. The next `install.sh` with no run open removes the old file.

`install.sh` copies the workflow to `~/.t3/workflows/`, adds the harness presets and prompts to `~/.t3/harness/` where you have none, and links the skill and the `t3-harness-console` command. A preset or prompt of yours that differs from this repo's version is kept and listed; after an upgrade, `UPDATE=1 ./install.sh` replaces those and keeps each old file as a backup beside it.

`t3-harness-console` prints a link with an access token. Open it once, in T3 Code's browser panel or any browser.

On macOS, `install.sh` also installs the Console as a login service (`~/Library/LaunchAgents/com.pragnyalabs.t3-harness-console.plist`), so it keeps running through sleep, logout and crashes; its log is `~/.t3/harness/console.log`, without the token. With the service running, `t3-harness-console` prints the sign-in link and exits. `NO_LAUNCHD=1 ./install.sh` skips the service. A plan review open in Plannotator when the Console stops is reopened when it starts again, as long as its question is still open, and Plannotator offers back the draft comments it saved.

To start a run without the Console:

```sh
t3 workflow start harness --input '{"project":"/abs/path/to/project","task":"What to build"}' --key my-project-$(date +%s)
```

The harness presets name models that exist on the author's machine (`claude-opus-5-6`, `gemini-4-neon` and others). Open **Models** in the Console and pick the ones your T3 Code lists.

## Preparing a project

Build, review and test each run in a fresh git worktree. A new worktree has no installed dependencies and none of the files git ignores, such as `.env`. The simplest fix covers every project at once. `install.sh` puts a script at `~/.t3/harness/worktree-setup.sh` that prepares a worktree in two steps. It copies the files git ignores from the main checkout (`.env`, local config, keys), skipping dependency, build and cache folders and anything over 5 MB. Then it installs dependencies wherever it finds a lockfile up to three folders deep (pnpm, npm, yarn, bun or uv). Agents working in the worktree can read the copied files; put `COPY_IGNORED=0` in front of the command to leave them out. With `T3CODE_HOME` set, the script is under that folder instead; use its real path below. In T3 Code, open Settings → Projects → Actions with "All projects" selected, add an action whose command is `"$HOME/.t3/harness/worktree-setup.sh"`, and set it to run when a worktree is created. The worktrees this workflow creates get it in both Auto and Full access.

For one project only, give the project a `t3.json` instead. This one is for a pnpm project; use your project's own install command:

```json
{
  "$schema": "https://t3.codes/schema/t3.json",
  "scripts": [
    {
      "name": "Setup",
      "command": "cp \"$T3CODE_PROJECT_ROOT/.env\" .env 2>/dev/null; pnpm install --frozen-lockfile",
      "runOnWorktreeCreate": true,
      "async": false
    }
  ]
}
```

Then import the script in T3 Code under Settings → Projects → Actions; the file alone does not register it.

T3 Code skips setup scripts for a worktree that an agent starts by itself below Full access, for example with `t3 thread start --worktree`. Leave the `cp` out if agents should not see the project's secrets.

## Layout

```
workflow/harness.ts      the T3 Code workflow
workflow/limit-watchdog.ts  moves threads you started to a stand-in model on a usage limit, and back after
workflow/lib/model-limits.mjs  usage readings and the stand-in picker, shared by both workflows (with its tests)
workflow/lib/findings.mjs    matching reports of one problem, and CodeRabbit's serious pull request comments (with its tests)
workflow/lib/run-report.mjs  time and tokens per step (with its tests)
workflow/lib/guards.mjs  hot-zone risk floor, diff-growth guard, services.yaml parser, check detection, readiness warnings, CodeRabbit output parser (with its tests)
workflow/lib/t3-cli.mjs  the t3 CLI calls both workflows make, all asynchronous (a synchronous one would block the T3 server)
harness/fallbacks.json   stand-in models per model, for 5-hour and weekly limits
harness/harnesses/       full.json, quick.json, bug.json, design-doc.json, setup.json
harness/models/          model profiles: default.json, quick.json, v5.json
harness/prompts/         one Markdown prompt per step; common.md is prepended to each
harness/worktree-setup.sh  copies ignored files and installs dependencies in a new worktree
console/server.mjs       the Console's server (Node, no dependencies)
console/public/          the page: index.html, app.css, app.js, shared.mjs
console/test.mjs         checks for the shared logic
skill/t3-harness/        a skill so agents can start and answer runs
bin/t3-harness-console   the launcher
install.sh
DESIGN.md                the Console's design rules
```

Where things live once installed:

| What | Where |
|---|---|
| Harness settings | `~/.t3/harness/harnesses/<name>.json` |
| Model profiles | `~/.t3/harness/models/<name>.json` |
| Agents at once per provider account | `~/.t3/harness/pools.json` (optional) |
| Night hours, when questions take their recommended option | `~/.t3/harness/quiet-hours.json` (optional) |
| Stand-in models for usage limits | `~/.t3/harness/fallbacks.json` |
| Limits seen hit, and threads the watchdog moved | workflow store: `t3 workflow store list limits/`, `t3 workflow store list watchdog/` |
| Plan reviews the Console reopens after a restart | `~/.t3/harness/console-reviews.json` |
| Prompts | `~/.t3/harness/prompts/<step>.md` |
| A project's own harness choice and overrides | `<project>/.t3/harness.json` |
| A project's own prompts | `<project>/.t3/harness/prompts/<step>.md` |
| A run's plans, mockups, notes and test reports | `<project>/.t3/harness/runs/<run id>/`, kept out of git through `.git/info/exclude` |
| Time and tokens per step, and how long the run waited for you | `<project>/.t3/harness/runs/<run id>/time-and-tokens.md` |
| The models and permission modes a run started with (the Runs view uses them once a step's thread is gone) | `<project>/.t3/harness/runs/<run id>/config.json` |
| Project memory and saved follow-ups | `<project>/.t3/harness/memory/` and `<project>/.t3/harness/follow-ups.json`, also kept out of git |

## How it runs

Nothing is deployed. The workflow runs inside your T3 Code server, and the Console is a process on your machine, bound to `127.0.0.1:4317` (`HARNESS_CONSOLE_PORT` changes the port; set it for the T3 Code server as well, because the links on question cards are built there).

## Data

- The Console sends nothing off the machine. It runs the `t3` command, reads and writes the files in the table above, and reads T3 Code's database read-only for the project list.
- It serves files only from projects' `.t3/harness/runs/` folders, and serves mockups with a sandbox policy so agent-written HTML cannot call the Console.
- Every question card links to the Console at `http://127.0.0.1:4317`; the link only works on the machine running it.
- Access needs the token in `~/.t3/harness/console-token` (set as a cookie on first open). Requests with another `Host` or `Origin` are refused.
- The worktree setup script copies git-ignored files, which can include secrets, from a project's main checkout into its worktrees on the same machine. Nothing is sent anywhere, and git ignores the copies too.
- Plannotator is started with sharing, telemetry, its web reader and its AI helper switched off.
- The agents themselves send your code to whichever model providers you chose in T3 Code.

## Credits and licence

MIT. Built on [T3 Code](https://github.com/pingdotgg/t3code) workflows. Inline review is [Plannotator](https://github.com/backnotprop/plannotator) (MIT or Apache-2.0), run as a separate program. The flow follows the explore, plan, design, build, review, test shape of Vorflux.
