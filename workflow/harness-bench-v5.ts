// Harness v5, frozen on 2026-12-15 as its own workflow ("harness-v5") so it can be benchmarked against v6.
// It reads its own snapshot of the v5 prompts and presets from ~/.t3/harness/v5 and is never edited.
// Start: t3 workflow start harness-v5 --input '{"project":"/abs/path","task":"..."}' --key <key>
// Multi-model coding harness, modelled on the Vorflux flow:
//   explore -> clarifying questions -> plan (checked by a second model; decision cards, approval, revisions)
//   -> HTML mockups -> build (worktree)
//   -> cross-vendor review/fix loop -> simplify -> browser test/fix loop -> out-of-scope findings -> CodeRabbit
//   -> PR description with a risk score -> PR (asks first) -> project memory
//
// Everything you are likely to change lives outside this file, so editing it needs no version bump:
//   ~/.t3/harness/harnesses/<name>.json        model per step, runtime modes, stages on/off, loop limits
//   ~/.t3/harness/prompts/<step>.md            prompt per step ({{placeholders}}; common.md is prepended)
//   <project>/.t3/harness.json                 per project: { "harness": "quick", ...overrides }
//   <project>/.t3/harness/prompts/<step>.md    per-project prompt override
//
// Start a run:
//   t3 workflow start harness --input '{"project":"/abs/path","task":"..."}' --key <unique-key>
//   optional input: "harness": "quick", "baseRef": "main", "thread": "<id of a thread to explore in>",
//                   "autopilot": true (answer every question but the PR one with the recommended option)
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";

const { workflow, step, agent, ask, stop, title, tags, subject } = T3;

// Same home as install.sh and the Console: T3CODE_HOME when set, else ~/.t3.
const HARNESS_HOME = join(globalThis.process?.env?.T3CODE_HOME ?? join(homedir(), ".t3"), "harness", "v5");
// Shown as a link on every question card. The Harness Console (`t3-harness-console`) answers the same
// questions with checkboxes, side-by-side mockups and inline plan review.
const CONSOLE_URL = `http://127.0.0.1:${globalThis.process?.env?.HARNESS_CONSOLE_PORT ?? 4317}/#inbox`;
const CONSOLE_LINK = [{ label: "Open in Harness Console", url: CONSOLE_URL }];
const PROMPTS = ["common", "explore", "clarify", "plan", "plancheck", "design", "build", "review", "fix", "simplify", "test", "coderabbit", "risk", "pr", "learn"];
// Most out-of-scope findings put to the owner in one run, and the most questions a tester may ask.
const MAX_SCOPE_ITEMS = 6;
const DEFAULT_TEST_QUESTIONS = 2;
const ROLES = ["explore", "plan", "design", "build", "review", "test"];
// Written into each run folder by setup, so the Console can show a step's model and mode after its thread is gone.
const RUN_CONFIG_FILE = "config.json";

const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {});

// Two-level merge: a key in `b` replaces the same key in `a`, except plain objects, which merge one level
// (so { "roles": { "review": {...} } } replaces only the review role).
function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) {
    const both = v && a[k] && typeof v === "object" && typeof a[k] === "object" && !Array.isArray(v);
    out[k] = both ? { ...a[k], ...v } : v;
  }
  return out;
}

function loadHarness(name, seen = []) {
  if (seen.includes(name)) throw new Error(`harness "inherits" loop: ${[...seen, name].join(" > ")}`);
  const file = join(HARNESS_HOME, "harnesses", `${name}.json`);
  if (!existsSync(file)) throw new Error(`no harness config at ${file}`);
  const own = readJson(file);
  return own.inherits ? merge(loadHarness(own.inherits, [...seen, name]), own) : own;
}

const git = (cwd, args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

// Reads config and prompts once per run; the result is journaled, so replays use the same values.
function setupRun(payload, runId) {
  const project = resolve(payload.project.replace(/^~(?=\/|$)/, homedir()));
  if (!existsSync(project)) throw new Error(`project folder not found: ${project}`);
  const local = readJson(join(project, ".t3", "harness.json"));
  const harness = payload.harness ?? local.harness ?? "full";
  const { harness: _ignored, ...overrides } = local;
  const config = merge(loadHarness(harness), overrides);
  for (const r of ROLES) if (!config.roles?.[r]?.model) throw new Error(`harness "${harness}" has no model for role "${r}"`);

  const baseRef = payload.baseRef ?? git(project, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const artifacts = join(project, ".t3", "harness", "runs", runId);
  mkdirSync(artifacts, { recursive: true });
  // Model names and modes only: no prompts, no secrets.
  const record = { harness, exploreThread: payload.thread ?? null, roles: config.roles, runtimeModes: config.runtimeModes ?? {} };
  writeFileSync(join(artifacts, RUN_CONFIG_FILE), JSON.stringify(record, null, 2) + "\n");
  const memory = join(project, ".t3", "harness", "memory");
  mkdirSync(memory, { recursive: true });
  // Keep run files, memory and saved follow-ups out of git with the local exclude file (never touches tracked files).
  const exclude = resolve(project, git(project, ["rev-parse", "--git-path", "info/exclude"]));
  mkdirSync(dirname(exclude), { recursive: true });
  const excluded = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  for (const entry of [".t3/harness/runs/", ".t3/harness/memory/", ".t3/harness/follow-ups.json"]) {
    if (!excluded.includes(entry)) appendFileSync(exclude, `\n${entry}\n`);
  }

  const prompts = {};
  for (const name of PROMPTS) {
    const file = [join(project, ".t3", "harness", "prompts", `${name}.md`), join(HARNESS_HOME, "prompts", `${name}.md`)].find(existsSync);
    if (!file) throw new Error(`missing prompt ${name}.md`);
    prompts[name] = readFileSync(file, "utf8");
  }
  return { project, artifacts, memory, date: new Date().toISOString().slice(0, 10), baseRef, harness, config: JSON.stringify(config), prompts };
}

// Appends the findings the owner saved for later to the project's follow-ups file, which the Console lists.
function saveFollowUps(project, runId, date, items) {
  const file = join(project, ".t3", "harness", "follow-ups.json");
  const all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  const next = [...all, ...items.map((it, i) => ({ id: `${runId.slice(0, 8)}-${i + 1}`, runId, date, ...it }))];
  writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
  return { saved: items.length, file };
}

// Two reports of one problem, usually one from the reviewer and one from the tester: the same file
// (ignoring a line number) and mostly the same words.
// ponytail: word-overlap heuristic; have a model merge the list if this starts misjudging.
const words = (s) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
function sameFinding(a, b) {
  const file = (x) => (x.file ?? "").replace(/:\d+.*$/, "");
  if (file(a) !== file(b)) return false;
  if (a.summary.trim().toLowerCase() === b.summary.trim().toLowerCase()) return true; // also covers text with no Latin words
  const wa = words(a.summary);
  const wb = words(b.summary);
  const shared = [...wa].filter((w) => wb.has(w)).length;
  return shared / Math.max(1, Math.min(wa.size, wb.size)) >= 0.5;
}

const render = (tpl, vars) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] === undefined ? "" : String(vars[k])));

const Setup = Schema.Struct({
  project: Schema.String,
  artifacts: Schema.String,
  memory: Schema.String,
  date: Schema.String,
  baseRef: Schema.String,
  harness: Schema.String,
  config: Schema.String,
  prompts: Schema.Record(Schema.String, Schema.String),
});
const Option_ = Schema.Struct({ label: Schema.String, description: Schema.String, recommended: Schema.Boolean });
const Decision = Schema.Struct({ question: Schema.String, why: Schema.String, options: Schema.Array(Option_) });
const Question = Schema.Struct({
  question: Schema.String,
  why: Schema.String,
  area: Schema.Literals(["product", "design", "technical"]),
  multiSelect: Schema.Boolean,
  options: Schema.Array(Option_),
});
const ClarifyOut = Schema.Struct({ questions: Schema.Array(Question), assumptions: Schema.Array(Schema.String) });
const VariantOption = Schema.Struct({ key: Schema.String, title: Schema.String, description: Schema.String, recommended: Schema.Boolean, link: Schema.String });
const VariantChoice = Schema.Struct({ key: Schema.String, title: Schema.String, question: Schema.String, options: Schema.Array(VariantOption) });
const PlanOut = Schema.Struct({ planPath: Schema.String, summary: Schema.String, hasUi: Schema.Boolean, decisions: Schema.Array(Decision) });
const DesignOut = Schema.Struct({
  indexPath: Schema.String,
  designPlanPath: Schema.String,
  screenshots: Schema.Array(Schema.String),
  summary: Schema.String,
  choices: Schema.Array(VariantChoice),
});
const BuildOut = Schema.Struct({
  branch: Schema.String,
  worktreePath: Schema.String,
  summary: Schema.String,
  checks: Schema.Array(Schema.String),
  notVerified: Schema.Array(Schema.String),
});
const Finding = Schema.Struct({
  severity: Schema.Literals(["blocking", "major", "minor"]),
  file: Schema.String,
  line: Schema.optional(Schema.NullOr(Schema.Number)),
  summary: Schema.String,
});
// A problem outside the task, reported apart from the findings so the owner decides about it separately.
const Scope = Schema.Struct({ summary: Schema.String, file: Schema.optional(Schema.NullOr(Schema.String)), why: Schema.String });
const ReviewOut = Schema.Struct({
  verdict: Schema.Literals(["clean", "changes"]),
  findings: Schema.Array(Finding),
  outOfScope: Schema.optional(Schema.Array(Scope)),
});
const PlanCheckOut = Schema.Struct({
  verdict: Schema.Literals(["ok", "revise"]),
  findings: Schema.Array(
    Schema.Struct({ severity: Schema.Literals(["blocking", "major", "minor"]), section: Schema.String, problem: Schema.String, suggestion: Schema.String }),
  ),
});
const TestQuestion = Schema.Struct({ question: Schema.String, why: Schema.String, options: Schema.Array(Option_) });
const TestOut = Schema.Struct({
  status: Schema.Literals(["PASSED", "PARTIAL", "FAILED", "BLOCKED"]),
  reportPath: Schema.String,
  failures: Schema.Array(Schema.String),
  notTested: Schema.Array(Schema.String),
  question: Schema.optional(Schema.NullOr(TestQuestion)),
  outOfScope: Schema.optional(Schema.Array(Scope)),
});
const Risk = Schema.Struct({
  score: Schema.Number,
  level: Schema.Literals(["Low", "Medium", "High", "Critical"]),
  verdict: Schema.Literals(["Safe to ship", "Ship with mitigations", "Block"]),
  summary: Schema.String,
  concerns: Schema.Array(Schema.String),
});
const RiskOut = Schema.Struct({ descriptionPath: Schema.String, risk: Risk });
const SaveOut = Schema.Struct({ saved: Schema.Number, file: Schema.String });
const Summary = Schema.Struct({ summary: Schema.String });
const PrOut = Schema.Struct({ url: Schema.String });

workflow(
  "harness-v5",
  {
    version: 1,
    payload: Schema.Struct({
      project: Schema.String,
      task: Schema.String,
      harness: Schema.optional(Schema.String),
      baseRef: Schema.optional(Schema.String),
      // An existing thread to explore in (its id), so the run starts from a chat you already had.
      thread: Schema.optional(Schema.String),
      // Answer every question except the pull-request one with the recommended option, and approve the plan unasked.
      autopilot: Schema.optional(Schema.Boolean),
    }),
    asks: {
      clarify: "Clarifying question",
      decision: "Plan decision",
      variant: "Mockup option",
      approval: "Approve plan and mockups",
      test: "Tester's question",
      scope: "Out-of-scope finding",
      pr: "Open pull request",
    },
  },
  Effect.fn(function* (payload, run) {
    yield* title(`Harness: ${payload.task.slice(0, 150)}`);
    const setup = yield* step("setup", { returns: Setup }, Effect.sync(() => setupRun(payload, run.id)));
    const cfg = JSON.parse(setup.config);
    // Autopilot: for runs while the owner is away. Set on the run, or as "autopilot": true in the harness file.
    const autopilot = payload.autopilot ?? cfg.autopilot ?? false;
    const autoAnswered = [];
    yield* tags([`harness:${setup.harness}`, ...(autopilot ? ["autopilot"] : [])]);

    const project = setup.project;
    const base = { task: payload.task, project, artifacts: setup.artifacts, memory: setup.memory, date: setup.date, baseRef: setup.baseRef };
    const brief = (name, vars = {}) => render(`${setup.prompts.common}\n\n${setup.prompts[name]}`, { ...base, ...vars });
    // A role an older harness file does not have (planReview, memory) uses the fallback role's model.
    const newThread = (r, fallback = r) => ({ project, model: cfg.roles[r] ?? cfg.roles[fallback], runtimeMode: cfg.runtimeModes?.[r] ?? "auto" });

    // One question card. Multi-select questions get a "Several" choice whose text names the options that apply
    // (the Harness Console sends real multi-select answers in that same shape). Returns "question\n  Owner: answer".
    const askOne = (name, kind, q) =>
      Effect.gen(function* () {
        if (autopilot) {
          // Never wait for a person on autopilot, even when a question came with no options.
          const pick = q.options.find((o) => o.recommended) ?? q.options[0];
          const said = pick ? pick.label : "no options were given: use your best judgement and say what you assumed";
          autoAnswered.push(`${q.question} -> ${said}`);
          return `- ${q.question}\n  Owner: ${said} (auto-answered by autopilot)`;
        }
        const choices = q.options.map((o) => ({ value: o.label, description: `${o.recommended ? "Recommended. " : ""}${o.description}` }));
        if (q.multiSelect) choices.push({ value: "Several", description: "More than one applies: name them", requireReason: true });
        choices.push({ value: "Other", description: "Give your own answer", requireReason: true });
        const answer = yield* ask(name, {
          kind,
          title: q.question.slice(0, 200),
          data: { why: q.why, area: q.area ?? null, multiSelect: !!q.multiSelect, options: q.options, ...(q.extra ?? {}) },
          links: CONSOLE_LINK,
          choices,
        });
        const said = Option.isNone(answer)
          ? "no answer: use the recommended option"
          : `${answer.value.choice}${answer.value.reason ? ` (${answer.value.reason})` : ""}`;
        return `- ${q.question}\n  Owner: ${said}`;
      });

    // 1. Explore (read-only by brief).
    const explore = payload.thread
      ? yield* agent("explore", { thread: { threadId: payload.thread, environmentId: null }, brief: brief("explore"), timeout: "1 hour" })
      : yield* agent("explore", { ...newThread("explore"), brief: brief("explore"), timeout: "1 hour" });

    // 1b. Clarifying questions on the explore thread, answered before anything is planned.
    let clarifications = "";
    if (cfg.stages.clarify) {
      const clarify = yield* agent("clarify", { thread: explore.thread, brief: brief("clarify"), returns: ClarifyOut, timeout: "1 hour" });
      const answers = [];
      for (const [i, q] of clarify.value.questions.slice(0, 8).entries()) answers.push(yield* askOne(`clarify-${i + 1}`, "clarify", q));
      const assumed = clarify.value.assumptions.map((a) => `- ${a}`).join("\n");
      clarifications =
        (answers.length ? `The owner answered these clarifying questions; follow the answers:\n${answers.join("\n")}\n` : "") +
        (assumed ? `\nAssumptions taken without asking (the owner may override them at approval):\n${assumed}\n` : "");
    }

    // 2. Plan, with decision cards, optional mockups and an approval gate. Each revision is a new plan file.
    let version = 1;
    let notes = "";
    let plan = yield* agent("plan-v1", {
      ...newThread("plan"),
      brief: brief("plan", { version, explore: explore.value, clarifications }),
      returns: PlanOut,
      timeout: "3 hours",
    });
    const planThread = plan.thread;
    // A second model checks each plan version against the request and the code before the owner sees it.
    // The planner then fixes what it agrees with. One round: the owner's review comes next anyway.
    const checkPlan = (v) =>
      Effect.gen(function* () {
        if (!cfg.stages.planCheck) return;
        const check = yield* agent(`plancheck-v${v}`, {
          ...newThread("planReview", "review"),
          brief: brief("plancheck", { version: v, plan_path: plan.value.planPath, clarifications }),
          returns: PlanCheckOut,
          timeout: "1 hour",
        });
        const open = check.value.findings.filter((f) => f.severity !== "minor");
        if (check.value.verdict === "ok" || open.length === 0) return;
        plan = yield* agent(`plan-v${v}-checked`, {
          thread: planThread,
          brief:
            `A reviewer from another model checked your plan before the owner sees it and found:\n${JSON.stringify(check.value.findings, null, 2)}\n\n` +
            `Check each finding against the code yourself. Where it is right, fix ${plan.value.planPath}. Where you disagree, say why in one line under "Risks and open points". ` +
            "Return the same fields.",
          returns: PlanOut,
          timeout: "2 hours",
        });
      });
    yield* checkPlan(version);
    let design = undefined;
    let designThread = undefined;
    let variantPicks = "";

    while (true) {
      // Owner decisions: one card per question, then the planner folds the answers in (at most 3 rounds).
      for (let round = 1; round <= 3 && plan.value.decisions.length > 0; round++) {
        const answers = [];
        for (const [i, d] of plan.value.decisions.entries()) {
          answers.push(yield* askOne(`decide-v${version}-r${round}-${i + 1}`, "decision", { ...d, multiSelect: false }));
        }
        plan = yield* agent(`plan-v${version}-decided-${round}`, {
          thread: planThread,
          brief:
            `The owner answered your decisions:\n${answers.join("\n")}\n\n` +
            `Update ${plan.value.planPath} with these answers, including the "Owner decisions applied" section. ` +
            "Return the same fields. List a decision again only if an answer raised a genuinely new owner question.",
          returns: PlanOut,
          timeout: "2 hours",
        });
      }

      // Mockups, only for work with a user interface.
      if (cfg.stages.design && plan.value.hasUi) {
        const designBrief = brief("design", {
          version,
          plan_path: plan.value.planPath,
          notes: notes ? `Owner notes on the previous version, apply them:\n${notes}` : "",
        });
        design = designThread
          ? yield* agent(`design-v${version}`, { thread: designThread, brief: designBrief, returns: DesignOut, timeout: "3 hours" })
          : yield* agent(`design-v${version}`, { ...newThread("design"), brief: designBrief, returns: DesignOut, timeout: "3 hours" });
        designThread = design.thread;
      } else {
        design = undefined; // a revised plan with no UI must not carry the earlier version's mockups forward
      }

      // Mockup options: one card per section with variations; the picks go to the builder.
      let picks = "";
      if (design && design.value.choices.length > 0) {
        const said = [];
        for (const [i, c] of design.value.choices.entries()) {
          said.push(
            yield* askOne(`variant-v${version}-${i + 1}`, "variant", {
              question: `${c.title}: ${c.question}`,
              why: `Mockups: ${design.value.indexPath}`,
              area: "design",
              multiSelect: false,
              // `link` is the mockup file, absolute, so the Console can show the options side by side.
              options: c.options.map((o) => ({
                label: o.title,
                description: `${o.description} (${o.link})`,
                recommended: o.recommended,
                link: resolve(dirname(design.value.indexPath), o.link),
              })),
              extra: { mockups: design.value.indexPath },
            }),
          );
        }
        picks = said.join("\n");
      }
      variantPicks = picks;

      if (!cfg.stages.planApproval) break;
      if (autopilot) {
        autoAnswered.push(`Plan v${version}${design ? " and mockups" : ""} -> approved`);
        break;
      }
      const verdict = yield* ask(`approve-v${version}`, {
        kind: "approval",
        title: `Approve plan v${version}${design ? " and mockups" : ""}?`,
        data: { summary: plan.value.summary, plan: plan.value.planPath, mockups: design ? design.value.indexPath : null },
        links: CONSOLE_LINK,
        choices: [
          { value: "Approve", description: "Build it" },
          { value: "Revise", description: "Write your notes; the planner writes the next version", requireReason: true },
          { value: "Stop", description: "End this run" },
        ],
      });
      if (Option.isNone(verdict) || verdict.value.choice === "Stop") return yield* stop("plan not approved");
      if (verdict.value.choice === "Approve") break;
      if (version >= cfg.limits.planVersions) return yield* stop(`no approval after ${version} plan versions`);
      notes = verdict.value.reason ?? "";
      version += 1;
      plan = yield* agent(`plan-v${version}`, {
        thread: planThread,
        brief: brief("plan", {
          version,
          explore: "(the explore notes are earlier in this thread)",
          notes:
            `Owner notes on version ${version - 1}, apply them and keep everything else:\n${notes}` +
            (variantPicks ? `\n\nThe owner's picks among the mockup options:\n${variantPicks}` : ""),
        }),
        returns: PlanOut,
        timeout: "3 hours",
      });
      yield* checkPlan(version);
    }

    const planVars = {
      plan_path: plan.value.planPath,
      design_line: design
        ? ` and the approved mockups in \`${design.value.indexPath}\`` +
          (variantPicks ? `. Where a screen has several mockup options, build the one the owner picked:\n${variantPicks}\n` : "")
        : "",
    };

    // 3. Build in its own worktree; later fix rounds continue this same thread and worktree.
    const build = yield* agent("build", {
      ...newThread("build"),
      brief: brief("build", planVars),
      workspace: { type: "worktree", baseRef: setup.baseRef },
      returns: BuildOut,
      timeout: "6 hours",
    });
    const branch = build.value.branch;
    const fix = (name, label, findings) =>
      agent(name, { thread: build.thread, brief: brief("fix", { label, findings }), returns: Summary, timeout: "3 hours" });

    // 4. Cross-vendor review, each round in a fresh worktree of the build branch.
    let review = undefined;
    let previous = "";
    const scope = []; // problems outside the task, from the reviewer and the tester
    for (let r = 1; r <= cfg.limits.reviewRounds; r++) {
      review = yield* agent(`review-${r}`, {
        ...newThread("review"),
        brief: brief("review", { ...planVars, round: r, branch, previous }),
        workspace: { type: "worktree", baseRef: branch },
        returns: ReviewOut,
        timeout: "2 hours",
      });
      scope.push(...(review.value.outOfScope ?? []));
      const open = review.value.findings.filter((f) => f.severity !== "minor");
      if (review.value.verdict === "clean" || open.length === 0 || r === cfg.limits.reviewRounds) break;
      yield* fix(`fix-review-${r}`, `review round ${r}`, JSON.stringify(review.value.findings, null, 2));
      previous = `Findings from round ${r}; check each one is really fixed:\n${JSON.stringify(open, null, 2)}`;
    }

    // 5. Simplify, by the builder.
    if (cfg.stages.simplify) {
      yield* agent("simplify", { thread: build.thread, brief: brief("simplify"), returns: Summary, timeout: "1 hour" });
    }

    // 6. Test the branch in a real browser; failures go back to the builder.
    let test = undefined;
    let asked = 0;
    for (let t = 1; t <= cfg.limits.testRounds; t++) {
      test = yield* agent(`test-${t}`, {
        ...newThread("test"),
        brief: brief("test", { ...planVars, round: t, branch }),
        workspace: { type: "worktree", baseRef: branch },
        returns: TestOut,
        timeout: "3 hours",
      });
      // A blocked tester asks the owner instead of giving up, then carries on in the same thread.
      while (test.value.question && asked < (cfg.limits.testQuestions ?? DEFAULT_TEST_QUESTIONS)) {
        asked += 1;
        scope.push(...(test.value.outOfScope ?? [])); // the follow-up reply replaces this one
        const answer = yield* askOne(`test-question-${asked}`, "test", { ...test.value.question, area: "technical", multiSelect: false });
        test = yield* agent(`test-${t}-answered-${asked}`, {
          thread: test.thread,
          brief:
            `The owner answered your question:\n${answer}\n\n` +
            "Continue testing from where you stopped, update the report, and return the same fields. Ask again only if you are blocked again.",
          returns: TestOut,
          timeout: "3 hours",
        });
      }
      scope.push(...(test.value.outOfScope ?? []));
      if (["PASSED", "BLOCKED"].includes(test.value.status) || t === cfg.limits.testRounds) break;
      yield* fix(`fix-test-${t}`, `test round ${t}`, `${test.value.failures.join("\n")}\n\nFull report: ${test.value.reportPath}`);
    }

    // 6b. Out-of-scope findings: the owner decides about each one. "Fix now" goes to the builder before
    // CodeRabbit runs; "save" goes to the project's follow-ups file, which the Console can start a run from.
    // A second report that looks like one already listed is folded into it, wording kept, so a wrong match
    // still shows the owner both texts instead of dropping one.
    const items = [];
    for (const s of scope) {
      const match = items.find((it) => sameFinding(it, s));
      if (!match) items.push({ ...s });
      else if (match.summary !== s.summary) match.why = `${match.why}\nAlso reported as: ${s.summary}`;
    }
    items.splice(MAX_SCOPE_ITEMS);
    const scopeLog = [];
    const fixNow = [];
    const saved = [];
    for (const [i, item] of items.entries()) {
      let choice = "Save for a new run";
      if (!autopilot) {
        const answer = yield* ask(`scope-${i + 1}`, {
          kind: "scope",
          title: `Outside this task: ${item.summary}`.slice(0, 200),
          data: { why: item.why, file: item.file ?? null },
          links: CONSOLE_LINK,
          choices: [
            { value: "Save for a new run", description: "Recommended. Keep it in the project's follow-ups list" },
            { value: "Fix now", description: "The builder fixes it on this branch before the pull request" },
            { value: "Ignore", description: "Drop it" },
          ],
        });
        if (Option.isSome(answer)) choice = answer.value.choice;
      }
      (choice === "Fix now" ? fixNow : choice === "Ignore" ? [] : saved).push(item);
      scopeLog.push(`- ${item.summary}${item.file ? ` (${item.file})` : ""}: ${choice}${autopilot ? " (auto-answered by autopilot, not the owner's choice)" : ""}`);
    }
    if (fixNow.length > 0) yield* fix("fix-scope", "problems outside the task that the owner chose to fix now", JSON.stringify(fixNow, null, 2));
    if (saved.length > 0) {
      yield* step("save-follow-ups", { returns: SaveOut }, Effect.sync(() => saveFollowUps(project, run.id, setup.date, saved)));
    }

    // 7. CodeRabbit before anything is pushed.
    const coderabbit = cfg.stages.coderabbit
      ? yield* agent("coderabbit", { thread: build.thread, brief: brief("coderabbit"), returns: Summary, timeout: "2 hours" })
      : undefined;

    // 8. Pull request, only after the owner says so.
    const openFindings = review ? review.value.findings.filter((f) => f.severity !== "minor").length : 0;
    // What happened, for the risk assessment and for project memory.
    const results = [
      `Build: ${build.value.summary}`,
      `Checks the builder ran: ${build.value.checks.join("; ") || "none"}`,
      `Not verified by the builder: ${build.value.notVerified.join("; ") || "nothing listed"}`,
      `Review: ${review ? `${review.value.verdict}, ${openFindings} blocking or major findings still open` : "not run"}${review && openFindings ? `\n${JSON.stringify(review.value.findings.filter((f) => f.severity !== "minor"), null, 2)}` : ""}`,
      `Test: ${test ? `${test.value.status}; report ${test.value.reportPath}; failures: ${test.value.failures.join("; ") || "none"}; not tested: ${test.value.notTested.join("; ") || "nothing listed"}` : "not run"}`,
      `CodeRabbit: ${coderabbit ? coderabbit.value.summary : "not run"}`,
      `Out-of-scope findings and the owner's choice:\n${scopeLog.join("\n") || "None."}`,
      clarifications ? `Owner's answers before planning:\n${clarifications}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    // 7b. A different model writes the pull request description and scores the risk of merging.
    const risk = cfg.stages.pr
      ? yield* agent("risk", {
          ...newThread("review"),
          brief: brief("risk", { ...planVars, branch, results }),
          workspace: { type: "worktree", baseRef: branch },
          returns: RiskOut,
          timeout: "1 hour",
        })
      : undefined;

    let prUrl = null;
    if (cfg.stages.pr) {
      const r = risk.value.risk;
      const go = yield* ask("open-pr", {
        kind: "pr",
        title: `Open a PR for ${branch}? Risk ${r.score}/10, ${r.verdict}. Tests ${test ? test.value.status : "not run"}, ${openFindings} open review findings`.slice(0, 200),
        links: CONSOLE_LINK,
        data: {
          risk: r,
          description: risk.value.descriptionPath,
          build: build.value.summary,
          test: test ? test.value.reportPath : null,
          coderabbit: coderabbit ? coderabbit.value.summary : null,
          notVerified: build.value.notVerified,
        },
        choices: [
          { value: "Open PR", description: "Push the branch and open a pull request" },
          { value: "Keep local", description: "Leave the branch in its worktree" },
        ],
      });
      if (Option.isSome(go) && go.value.choice === "Open PR") {
        const r2 = risk.value.risk;
        const body_line =
          `Use \`${risk.value.descriptionPath}\` as the body. Update it first if anything changed since it was written. ` +
          "If that file is missing or lacks a section, write the body yourself with these sections: Summary, Changes, Out-of-scope findings, " +
          `Testing (status ${test ? test.value.status : "not run"}${test ? `, report ${test.value.reportPath}` : ""}; every command run and its result), ` +
          `and Risk assessment (${r2.score}/10, ${r2.level}, ${r2.verdict}: ${r2.summary}).`;
        const pr = yield* agent("pr", { thread: build.thread, brief: brief("pr", { branch, body_line }), returns: PrOut, timeout: "1 hour" });
        prUrl = pr.value.url;
        // Ties the run to its pull request, so the PR's view and `t3 workflow list --subject <url>` show it.
        if (/^https?:\/\//.test(prUrl)) yield* subject(prUrl);
      }
    }

    // 9. Project memory: what this run had to find out, written down for the next one.
    const learned = cfg.stages.memory
      ? yield* agent("learn", {
          ...newThread("memory", "explore"),
          brief: brief("learn", { results: `${results}\n\nPull request: ${prUrl ?? "not opened"}\nRun files: ${setup.artifacts}` }),
          returns: Summary,
          timeout: "1 hour",
        })
      : undefined;

    return {
      branch,
      worktree: build.value.worktreePath,
      plan: plan.value.planPath,
      mockups: design ? design.value.indexPath : null,
      test: test ? test.value.status : null,
      testReport: test ? test.value.reportPath : null,
      openReviewFindings: openFindings,
      risk: risk ? risk.value.risk : null,
      followUpsSaved: saved.length,
      autoAnswered,
      memory: learned ? learned.value.summary : null,
      pr: prUrl,
      artifacts: setup.artifacts,
    };
  }),
);
